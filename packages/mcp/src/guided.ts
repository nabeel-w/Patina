// The guided mode for small models (#68). The model picks building blocks and their sizes, as data, and this writes the
// C# from them. It is an ordinary model file: it is built in the same sandbox, checked by the same checks, and saved the
// same way. Nothing here decides a result.
import { z } from "zod";
import { readModel, revisionOf, ToolError, writeModel } from "./project.ts";

/** Kept in the file, so that the pieces can be read back. A file that was edited by hand no longer matches them. */
const MARK = "// patina-guided: ";
const FILE = "Part.cs";
/** Far more than a part made of blocks needs. */
const MOST_PIECES = 100;

const number = z.number().min(-10_000).max(10_000);
const size = z.number().positive().max(10_000);
/** Not z.tuple, whose JSON schema has "items: false". llama.cpp's server refuses every request with that. */
const point = z
  .array(number)
  .length(3)
  .transform((it) => it as [number, number, number]);
type Point = z.infer<typeof point>;
const DIRECTIONS = {
  "+x": [1, 0, 0],
  "-x": [-1, 0, 0],
  "+y": [0, 1, 0],
  "-y": [0, -1, 0],
  "+z": [0, 0, 1],
  "-z": [0, 0, -1],
};
const direction = z.enum(Object.keys(DIRECTIONS) as [keyof typeof DIRECTIONS, ...(keyof typeof DIRECTIONS)[]]);
type Direction = z.infer<typeof direction>;
/** The same rule as for a region in requirements.yaml. It ends up in C#, so nothing else is let in. */
const word = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, "use letters, digits, - and _, starting with a letter");

const box = {
  from: point.describe("One corner, [x, y, z] in mm"),
  to: point.describe("The opposite corner, [x, y, z] in mm"),
};
const region = word.optional().describe("Marks a surface of this piece with a region's name from requirements.yaml");
const face = direction.optional().describe("Which face the region is, such as +z for the top");
const name = word.describe("Your own name for the piece. The same name again replaces it");

/** Each block: what the model gives, what it is for, and the C# it becomes. */
export const BLOCKS = {
  plate: {
    about:
      "A box between two opposite corners, such as a wall plate, a shelf or an arm. Its size in x, y and z is to minus " +
      "from, and one of the three should be thin. With region, give face too.",
    input: z.strictObject({ name, ...box, cornerRadius: z.number().min(0).max(1_000).optional(), region, face }),
  },
  post: {
    about: "A round post or rod that stands at a point and goes along a direction. A region is its flat end.",
    input: z.strictObject({ name, at: point, along: direction, diameter: size, length: size, region }),
  },
  rib: {
    about:
      "A triangle that stiffens the inside corner between two faces. at is the corner, in the middle of the rib's " +
      "thickness. One side goes firstLength along first, the other secondLength along second. A region is its slope.",
    input: z.strictObject({
      name,
      at: point,
      first: direction,
      firstLength: size,
      second: direction,
      secondLength: size,
      thickness: size,
      region,
    }),
  },
  lattice: {
    about: "A light box of crossed beams. beam is at most 0.35 of cell. With region, give face too.",
    input: z.strictObject({ name, ...box, cell: size, beam: size, region, face }),
  },
  gyroid: {
    about:
      "A light box of gyroid with a solid rim and holes that let powder out. wall is at most 0.35 of cell. With " +
      "region, give face too.",
    input: z.strictObject({ name, ...box, cell: size, wall: size, region, face }),
  },
  cut: {
    about: "A box that is taken away, such as a slot. It cuts every solid piece.",
    input: z.strictObject({ name, ...box }),
  },
  hole: {
    about:
      "A round hole. at is its centre where it starts, on the face of the part, and it goes length along a direction, " +
      "the full thickness of what it goes through. A region is its wall. The same region may be on several holes. A " +
      "hole on its side gets a pointed top, which prints without supports, unless round is true.",
    input: z.strictObject({
      name,
      at: point,
      along: direction,
      diameter: size,
      length: size,
      round: z.boolean().optional(),
      region,
    }),
  },
} as const;
export type Block = keyof typeof BLOCKS;
export type Piece = { [B in Block]: { block: B } & z.infer<(typeof BLOCKS)[B]["input"]> }[Block];

const Pieces = z
  .array(
    z.discriminatedUnion("block", [
      BLOCKS.plate.input.extend({ block: z.literal("plate") }),
      BLOCKS.post.input.extend({ block: z.literal("post") }),
      BLOCKS.rib.input.extend({ block: z.literal("rib") }),
      BLOCKS.lattice.input.extend({ block: z.literal("lattice") }),
      BLOCKS.gyroid.input.extend({ block: z.literal("gyroid") }),
      BLOCKS.cut.input.extend({ block: z.literal("cut") }),
      BLOCKS.hole.input.extend({ block: z.literal("hole") }),
    ]),
  )
  .max(MOST_PIECES);

const isSolid = (piece: Piece) => piece.block !== "cut" && piece.block !== "hole";
type Box = { min: Point; max: Point };
const boxOf = (a: Point, b: Point): Box => ({
  min: a.map((it, axis) => Math.min(it, b[axis] as number)) as Point,
  max: a.map((it, axis) => Math.max(it, b[axis] as number)) as Point,
});
const moved = (from: Point, along: Direction, length: number) =>
  from.map((it, axis) => it + (DIRECTIONS[along][axis] as number) * length) as Point;

/** The box that a piece fills. */
export function extentOf(piece: Piece): Box {
  if ("from" in piece) return boxOf(piece.from, piece.to);
  if (piece.block === "rib") {
    const ends = boxOf(
      moved(piece.at, piece.first, piece.firstLength),
      moved(piece.at, piece.second, piece.secondLength),
    );
    const across = [0, 1, 2].find((it) => !DIRECTIONS[piece.first][it] && !DIRECTIONS[piece.second][it]) ?? 0;
    ends.min[across] = (piece.at[across] as number) - piece.thickness / 2;
    ends.max[across] = (piece.at[across] as number) + piece.thickness / 2;
    return ends;
  }
  const { min, max } = boxOf(piece.at, moved(piece.at, piece.along, piece.length));
  const round = (it: number, axis: number, sign: number) =>
    DIRECTIONS[piece.along][axis] ? it : it + (sign * piece.diameter) / 2;
  return {
    min: min.map((it, axis) => round(it, axis, -1)) as Point,
    max: max.map((it, axis) => round(it, axis, 1)) as Point,
  };
}
const overlap = (a: Box, b: Box, by: number) =>
  a.min.every(
    (it, axis) => it <= (b.max[axis] as number) - by && (b.min[axis] as number) <= (a.max[axis] as number) - by,
  );

// Four decimals are a tenth of a micron. Without an exponent, which C# would read as well, but people less easily.
const inCode = (value: number) => `${Number(value.toFixed(4))}f`;
const vector = (it: readonly number[]) => `new Vector3(${it.map(inCode).join(", ")})`;
const towards = (it: Direction) => `${it[0] === "-" ? "-" : ""}Vector3.Unit${it[1]?.toUpperCase()}`;

function construct(piece: Piece): string {
  const box = "from" in piece ? boxOf(piece.from, piece.to) : undefined;
  const corners = box && `${vector(box.min)}, ${vector(box.max)}`;
  switch (piece.block) {
    case "plate":
      return `new Plate(${corners})${piece.cornerRadius ? ` { CornerRadius = ${inCode(piece.cornerRadius)} }` : ""}`;
    case "cut":
      return `new Plate(${corners})`;
    case "lattice":
      return `new BeamLattice(${corners}, ${inCode(piece.cell)}, ${inCode(piece.beam)})`;
    case "gyroid":
      return `new GyroidBlock(${corners}, ${inCode(piece.cell)}, ${inCode(piece.wall)})`;
    case "post":
      return `new Boss(${vector(piece.at)}, ${towards(piece.along)}, ${inCode(piece.diameter)}, ${inCode(piece.length)})`;
    case "rib": {
      const side = (along: Direction, length: number) => vector(DIRECTIONS[along].map((it) => it * length));
      return `new Rib(${vector(piece.at)}, ${side(piece.first, piece.firstLength)}, ${side(piece.second, piece.secondLength)}, ${inCode(piece.thickness)})`;
    }
    case "hole": {
      // 60° keeps clear of the usual overhang limit of 45°.
      const pointed = !piece.round && piece.along[1] !== "z" ? " { Teardrop = true, TeardropAngle = 60 }" : "";
      return `new BoltHole(${vector(piece.at)}, ${towards(piece.along)}, ${inCode(piece.diameter)}, ${inCode(piece.length)})${pointed}`;
    }
  }
}

/** The surface that a piece's region is. */
function surface(piece: Piece): string {
  if (piece.block === "hole") return "Wall(lib)";
  if (piece.block === "post") return "End(lib)";
  if (piece.block === "rib") return "Edge(lib)";
  return `Face(lib, ${towards(("face" in piece && piece.face) || "+z")})`;
}

/** The model file for these pieces. Solids are joined first, so that no later one fills a hole. */
export function codeFor(given: Piece[]): string {
  // Always in the same order of fields, so that the file can be compared with what it was made from.
  const pieces = Pieces.parse(given);
  const solids = pieces.filter(isSolid);
  if (!solids.length)
    throw new ToolError("A part needs at least one solid piece, such as a plate, before it can have holes or cuts.");
  const boxes = solids.map(extentOf);
  // A little more than the pieces, for the root that joins a post or a rib to its neighbour.
  const most = [0, 1, 2].map((axis) =>
    Math.ceil(
      Math.max(...boxes.map((it) => it.max[axis] as number)) -
        Math.min(...boxes.map((it) => it.min[axis] as number)) +
        2,
    ),
  );
  const lines: string[] = [];
  [...solids, ...pieces.filter((it) => !isSolid(it))].forEach((piece, index) => {
    const variable = `piece${index + 1}`;
    lines.push(`        // ${piece.name}`, `        var ${variable} = ${construct(piece)};`);
    if (index === 0) lines.push(`        var part = ${variable}.Build(lib);`);
    else lines.push(`        part.${isSolid(piece) ? "BoolAdd" : "BoolSubtract"}(${variable}.Build(lib));`);
    if ("region" in piece && piece.region)
      lines.push(`        Regions.Mark("${piece.region}", ${variable}.${surface(piece)});`);
  });
  return `// Patina wrote this from the pieces in the next line. After you edit it by hand, the guided mode leaves it alone.
${MARK}${JSON.stringify(pieces)}
using System.Numerics;
using Patina.Sdk;
using PicoGK;

[MaxSize(${most.join(", ")})]
public sealed class GuidedPart : IDesign
{
    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
${lines.join("\n")}
        return part;
    }
}
`;
}

/** The pieces in a model file, or undefined if the guided mode didn't write it exactly as it is. */
export function piecesIn(text: string): Piece[] | undefined {
  const plain = text.replaceAll("\r\n", "\n");
  const line = plain.split("\n").find((it) => it.startsWith(MARK));
  if (!line) return undefined;
  try {
    const parsed = Pieces.safeParse(JSON.parse(line.slice(MARK.length)));
    return parsed.success && codeFor(parsed.data) === plain ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The project's pieces, or none yet. It refuses a model that was written or edited as C#, rather than lose it. */
export async function readPieces(project: string): Promise<{ pieces: Piece[]; text: string | undefined }> {
  const model = await readModel(project);
  if (!model) return { pieces: [], text: undefined };
  const pieces = piecesIn(model.text);
  if (!pieces)
    throw new ToolError(
      `model/${model.file} was written or edited as C#, so the guided mode won't change it.\nNext: tell the user to go on without --guided, or to start in a new project folder.`,
    );
  return { pieces, text: model.text };
}

async function writePieces(project: string, pieces: Piece[], before: string | undefined) {
  await writeModel(project, {
    code: codeFor(pieces),
    ...(before === undefined ? { file: FILE } : { replaces: revisionOf(before) }),
  });
}

/** A mistake in one piece, in words that say what to change. */
function problemWith(piece: Piece): string | undefined {
  if (piece.block === "rib" && piece.first[1] === piece.second[1])
    return `The two sides of the rib "${piece.name}" must be square to each other, such as +x and -z.`;
  const { min, max } = extentOf(piece);
  if (min.some((it, axis) => it === max[axis]))
    return `"${piece.name}" has no thickness: from and to must differ in x, y and z.`;
  if ("face" in piece && piece.face && !piece.region) return `Give "region" as well as "face" for "${piece.name}".`;
  if ("from" in piece && "region" in piece && piece.region && !piece.face)
    return `Say which face of "${piece.name}" the region "${piece.region}" is, such as "face": "+z" for the top.`;
  return undefined;
}

export async function putPiece(project: string, piece: Piece): Promise<Piece[]> {
  const problem = problemWith(piece);
  if (problem) throw new ToolError(`Nothing was changed. ${problem}`);
  const { pieces, text } = await readPieces(project);
  const at = pieces.findIndex((it) => it.name === piece.name);
  const next = at < 0 ? [...pieces, piece] : pieces.with(at, piece);
  // A small model can otherwise go round and round, thinking that it changed something.
  if (text !== undefined && codeFor(next) === text)
    throw new ToolError(
      `Nothing changed: "${piece.name}" already has exactly these sizes.\nNext: change a number, or change another piece.`,
    );
  if (next.length > MOST_PIECES)
    throw new ToolError(`Nothing was changed. A part can have at most ${MOST_PIECES} pieces.`);
  await writePieces(project, next, text);
  return next;
}

export async function removePiece(project: string, name: string): Promise<Piece[]> {
  const { pieces, text } = await readPieces(project);
  if (!pieces.some((it) => it.name === name))
    throw new ToolError(
      `There is no piece called "${name}". ${pieces.length ? `There are: ${pieces.map((it) => it.name).join(", ")}.` : "There are no pieces yet."}`,
    );
  const next = pieces.filter((it) => it.name !== name);
  if (!next.some(isSolid))
    throw new ToolError(
      `Nothing was changed. "${name}" is the only solid piece. Put it again with other sizes instead.`,
    );
  await writePieces(project, next, text);
  return next;
}

const tidy = (value: number) => Number(value.toFixed(2));
const show = (value: unknown): string => (Array.isArray(value) ? `[${value.join(", ")}]` : String(value));

/**
 * The pieces as they are, and what plainly can't work, so that a mistake costs no build. `needed` are the regions that the
 * requirements name. The measured part is what counts: these are only hints from the pieces' boxes.
 */
export function describePieces(pieces: Piece[], needed: string[]): string[] {
  if (!pieces.length) return ["The part has no pieces yet."];
  const lines = ["The part's pieces, in mm:"];
  for (const piece of pieces) {
    const { block, name, ...rest } = piece;
    const given = Object.entries(rest)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key} ${show(value)}`);
    // The size of a box is easier to judge than its corners.
    const { min, max } = extentOf(piece);
    const size = "from" in piece ? [`size ${max.map((it, axis) => tidy(it - (min[axis] as number))).join(" × ")}`] : [];
    lines.push(`- ${name}: ${[block, ...size, ...given].join(", ")}`);
  }
  const solids = pieces.filter(isSolid);
  const boxes = solids.map(extentOf);
  const span = [0, 1, 2].map(
    (axis) =>
      Math.max(...boxes.map((it) => it.max[axis] as number)) - Math.min(...boxes.map((it) => it.min[axis] as number)),
  );
  lines.push(`Its size is about ${span.map(tidy).join(" × ")} mm.`);

  const hints: string[] = [];
  // Which solids can be reached from the first, through boxes that overlap. A post and a rib reach 1 mm further by themselves.
  const reached = new Set([0]);
  for (let grew = true; grew; ) {
    grew = false;
    boxes.forEach((it, index) => {
      if (reached.has(index)) return;
      const joins = [...reached].some((other) => {
        const rooted = [solids[index], solids[other]].some(
          (piece) => piece?.block === "post" || piece?.block === "rib",
        );
        return overlap(it, boxes[other] as Box, rooted ? 0 : 0.01);
      });
      if (joins) {
        reached.add(index);
        grew = true;
      }
    });
  }
  const loose = solids.filter((_, index) => !reached.has(index)).map((it) => it.name);
  if (loose.length)
    hints.push(
      `${loose.join(", ")} doesn't overlap the rest, so it would be a loose piece. Make it reach 1 mm into its neighbour.`,
    );
  // Only boxes, because a rib or a post doesn't fill its own.
  const contains = (outer: Box, inner: Box) =>
    outer.min.every(
      (it, axis) => it <= (inner.min[axis] as number) && (inner.max[axis] as number) <= (outer.max[axis] as number),
    );
  solids.forEach((piece, index) => {
    const around = solids.findIndex(
      (it, other) => it.block === "plate" && other !== index && contains(boxes[other] as Box, boxes[index] as Box),
    );
    if (
      around >= 0 &&
      !(piece.block === "plate" && around > index && contains(boxes[index] as Box, boxes[around] as Box))
    )
      hints.push(
        `${piece.name} is completely inside ${solids[around]?.name}, so it adds nothing. Make one of them smaller, or move it.`,
      );
  });
  for (const piece of pieces.filter((it) => !isSolid(it)))
    if (!boxes.some((it) => overlap(it, extentOf(piece), 0.01)))
      hints.push(`${piece.name} doesn't touch any solid piece, so it removes nothing. Move it.`);
  const marked = new Set(pieces.flatMap((it) => ("region" in it && it.region ? [it.region] : [])));
  const missing = needed.filter((it) => !marked.has(it));
  if (missing.length)
    hints.push(
      `requirements.yaml needs ${missing.length === 1 ? "the region" : "the regions"} ${missing.join(", ")}. Put the piece with that surface again, with "region" set. The check can't start before that.`,
    );
  if (hints.length) lines.push("To correct first:", ...hints.map((it) => `- ${it}`));
  return lines;
}

/** The slope of a bracket, unless it is asked to be steeper. */
const USUAL_SLOPE = 45;
const STEEPEST_SLOPE = 75;

/**
 * A whole bracket from a few plain sizes, because a small model can judge a thickness but hardly ever a position. It
 * becomes ordinary pieces, which can then be changed one by one.
 */
export const BRACKET = {
  about:
    "A whole bracket on a wall: a wall plate, an arm that reaches out from it, a slope under the arm, and screw holes. " +
    "You give only sizes, and Patina places everything. Start with this if the part is held on one side and loaded on " +
    "an arm. Call it again with other sizes to change it.",
  input: z.strictObject({
    reach: size.describe("How far it comes out from the wall, wall plate included. The size limit's first number"),
    width: size.describe("Of the wall plate, sideways. The size limit's second number"),
    height: size.describe("Of the wall plate, upwards. The size limit's third number"),
    wallThickness: size.describe("Of the wall plate, such as 5"),
    armThickness: size.describe("Of the arm, such as 5. Thicker is stronger"),
    armWidth: size.describe("Sideways. Leave room for the screws beside it: about width minus 4 screw diameters"),
    slope: z.boolean().optional().describe("The slope under the arm. true unless you say false"),
    slopeAngle: z
      .number()
      .min(USUAL_SLOPE)
      .max(STEEPEST_SLOPE)
      .optional()
      .describe("Of the slope to the ground, in degrees. 45 unless the overhang limit is steeper"),
    armTop: size.optional().describe("Height of the arm's top. At the top of the wall plate unless you say otherwise"),
    screwDiameter: size.describe("Of the holes, such as 4.5"),
    screws: z.union([z.literal(2), z.literal(4)]),
    loadRegion: word.optional().describe("The region that carries the load. It becomes the top of the arm"),
    screwRegion: word.optional().describe("The region that is held. It becomes the walls of the screw holes"),
  }),
};
export type Bracket = z.infer<typeof BRACKET.input>;
/** How far down a slope goes for each mm out, with a little room: 45.6° for 45°. A slope of 44° was too close to 45° to be sure. */
const downFor = (degrees: number) => Math.tan((degrees * Math.PI) / 180) * 1.02;
const degreesOf = (down: number, out: number) => (Math.atan2(down, out) * 180) / Math.PI;
/** To a tenth, so that what is named still fits. */
const roundedDown = (mm: number) => Math.floor(Number((mm * 10).toFixed(6))) / 10;
const roundedUp = (mm: number) => Math.ceil(Number((mm * 10).toFixed(6))) / 10;
/** Whether a size is as large as it has to be. (30 - 21.6) / 2 is stored as a little less than 4.2, and has to count as 4.2 (#255). */
const isAtLeast = (mm: number, least: number) => mm >= least - 1e-6;

/**
 * What to change when the slope under a bracket's arm is flatter than an overhang limit, worked out from the pieces. Undefined if the slope
 * is steep enough, so that something else must be too flat, or if the pieces are no longer a bracket. Advice only: the check decides.
 *
 * @param leastArmMm An arm thinner than this wouldn't pass the check of the walls.
 */
export function steeperSlope(pieces: Piece[], limitDegrees: number, leastArmMm = 1): string | undefined {
  const plate = (name: string) => pieces.flatMap((it) => (it.name === name && it.block === "plate" ? [it] : []))[0];
  const [wall, arm, slope] = [plate("wall"), plate("arm"), pieces.find((it) => it.name === "slope")];
  if (!wall || !arm || !(limitDegrees > 0 && limitDegrees <= STEEPEST_SLOPE)) return undefined;
  if (slope && !(slope.block === "rib" && slope.first === "+x" && slope.second === "-z")) return undefined;
  const [from, reach, floor, bottom, top] = [wall.to[0], arm.to[0], wall.from[2], arm.from[2], arm.to[2]];
  const [out, room, thick] = [reach - from, bottom - floor, top - bottom];
  if (out <= 0 || room <= 0) return undefined;
  const degrees = slope?.block === "rib" ? degreesOf(slope.secondLength, slope.firstLength) : 0;
  if (degrees >= limitDegrees) return undefined;

  const now = slope ? `the slope under the arm is only ${tidy(degrees)}°` : "the arm has no slope under it";
  // The bracket makes its usual slope by itself.
  const angle = limitDegrees > USUAL_SLOPE ? [`slopeAngle ${tidy(limitDegrees)}`] : [];
  const need = downFor(limitDegrees);
  if (out * need <= room)
    return slope && !angle.length
      ? `${now}. Put the piece "slope" again with firstLength ${tidy(out)} and secondLength ${tidy(Math.min(roundedUp(out * need), room))}.`
      : `${now}. Put the bracket again with ${["its slope", ...angle].join(" and ")}.`;
  const [shorter, thinner, higher] = [
    roundedDown(from + room / need),
    roundedDown(top - floor - out * need),
    roundedUp(out * need + thick),
  ];
  const fits = higher <= wall.to[2] - floor;
  const keeps = [
    ...(fits ? [`armTop at least ${tidy(higher)}`] : []),
    ...(thinner >= leastArmMm ? [`armThickness at most ${tidy(thinner)}, which is weaker`] : []),
  ];
  const ways = [
    ...keeps,
    ...(shorter > from + thick ? [`reach at most ${tidy(shorter)}, if the user doesn't need it longer`] : []),
    ...(fits
      ? []
      : [`height ${top < wall.to[2] ? "and armTop " : ""}at least ${tidy(higher)}, if the size limit allows it`]),
  ];
  return (
    `${now}, and there is no room for ${tidy(limitDegrees)}°. Put the bracket again with ` +
    `${angle.length ? `${angle[0]}, and ` : ""}${ways.join(", or ")}.` +
    (keeps.length
      ? ""
      : ` If it has to reach ${tidy(reach)} and can't be higher, tell the user that this bracket can't do it.`)
  );
}

const BRACKET_NAMES = ["wall", "arm", "slope", "screw_1", "screw_2", "screw_3", "screw_4"];

/** The bracket's pieces, and what the model should know about them. */
export function bracketPieces(it: Bracket): { pieces: Piece[]; notes: string[] } {
  const refuse = (what: string) => {
    throw new ToolError(`Nothing was changed. ${what}`);
  };
  const { reach, width, height, wallThickness: wall, armThickness: arm, armWidth, screwDiameter: hole } = it;
  const top = it.armTop ?? height;
  if (reach <= wall + arm)
    refuse(`The arm needs room: reach (${reach}) has to be more than wallThickness + armThickness.`);
  if (armWidth > width) refuse(`armWidth (${armWidth}) can't be more than width (${width}).`);
  if (top > height) refuse(`armTop (${top}) can't be higher than height (${height}).`);
  if (top <= arm) refuse(`armTop (${top}) has to be more than armThickness (${arm}).`);
  const middle = width / 2;
  const pieces: Piece[] = [
    { block: "plate", name: "wall", from: [0, 0, 0], to: [wall, width, height] },
    {
      block: "plate",
      name: "arm",
      from: [wall - Math.min(1, wall / 2), middle - armWidth / 2, top - arm],
      to: [reach, middle + armWidth / 2, top],
      ...(it.loadRegion ? { region: it.loadRegion, face: "+z" } : {}),
    },
  ];
  const notes: string[] = [];
  // As steep as the wall plate has room for, and a little more than was asked for if it can be.
  const angle = it.slopeAngle ?? USUAL_SLOPE;
  const out = reach - wall;
  const down = it.slope === false ? 0 : Math.min(out * downFor(angle), top - arm);
  if (down > 0) {
    pieces.push({
      block: "rib",
      name: "slope",
      at: [wall, middle, top - arm],
      first: "+x",
      firstLength: out,
      second: "-z",
      secondLength: down,
      thickness: armWidth,
    });
    const degrees = degreesOf(down, out);
    if (degrees < angle)
      notes.push(
        `The slope under the arm is only ${tidy(degrees)}° to the ground. An overhang limit of ${tidy(angle)}° needs reach at most ${tidy(roundedDown(wall + (top - arm) / downFor(angle)))} with this height.`,
      );
  } else notes.push("Without a slope, the arm hangs in the air when it is printed. It fails an overhang limit.");

  // Beside the arm if there is room, because a screwdriver has to get there. Otherwise above and below it.
  const beside = (width - armWidth) / 2;
  const free = top - arm - down;
  const spots: [number, number][] = [];
  const [fitsBeside, isHighEnough] = [isAtLeast(beside, hole + 3), isAtLeast(height, 5 * hole)];
  if (fitsBeside && isHighEnough) {
    const [low, high] = [1.5 * hole, height - 2 * hole];
    const [left, right] = [beside / 2, width - beside / 2];
    spots.push([left, low], [right, high]);
    if (it.screws === 4) spots.push([right, low], [left, high]);
  } else if (
    it.screws === 2 &&
    isAtLeast(width, hole + 3) &&
    isAtLeast(free, 3 * hole) &&
    isAtLeast(height - top, 3 * hole)
  )
    spots.push([middle, 1.5 * hole], [middle, height - 1.75 * hole]);
  else {
    // Only sizes that would work, because a small model takes them as they are. One of the two is always wrong here.
    const widest = roundedDown(width - 2 * (hole + 3));
    const change: string[] = [];
    if (!isHighEnough) change.push(`height at least ${tidy(roundedUp(5 * hole))}, or screwDiameter smaller`);
    if (!fitsBeside)
      change.push(
        widest >= 2
          ? `armWidth at most ${tidy(widest)}, so that they fit beside the arm`
          : `width at least ${tidy(roundedUp(armWidth + 2 * (hole + 3)))}, so that they fit beside the arm`,
      );
    // Above and below the arm there is also room if it is low enough, and short enough for its slope to end above the lower screw.
    const highest = roundedDown(height - 3 * hole);
    const under = Math.min(top, highest) - arm - 3 * hole;
    const shorter = it.slope === false ? reach : Math.min(reach, roundedDown(wall + under / downFor(angle)));
    const sizes = [
      ...(top > highest ? [`armTop at most ${tidy(highest)}`] : []),
      ...(shorter < reach ? [`reach at most ${tidy(shorter)}`] : []),
    ];
    refuse(
      `There is no room for ${it.screws} screws. Make ${change.join(", and ")}.${
        it.screws === 2 && isAtLeast(width, hole + 3) && under > 0 && shorter > wall + arm && sizes.length
          ? ` Or make room above and below it: ${sizes.join(" and ")}${shorter < reach ? ", if the user doesn't need it longer. Otherwise tell the user" : ""}.`
          : ""
      }`,
    );
  }
  spots.forEach(([y, z], index) => {
    pieces.push({
      block: "hole",
      name: `screw_${index + 1}`,
      at: [0, y, z],
      along: "+x",
      diameter: hole,
      length: wall,
      ...(it.screwRegion ? { region: it.screwRegion } : {}),
    });
  });
  return { pieces, notes };
}

/** Puts the bracket in place of an earlier one, and keeps the pieces that the model added itself. */
export async function putBracket(project: string, bracket: Bracket): Promise<{ pieces: Piece[]; notes: string[] }> {
  const made = bracketPieces(bracket);
  for (const piece of made.pieces) {
    const problem = problemWith(piece);
    if (problem) throw new ToolError(`Nothing was changed. ${problem}`);
  }
  const { pieces, text } = await readPieces(project);
  const next = [...made.pieces, ...pieces.filter((it) => !BRACKET_NAMES.includes(it.name))];
  if (text !== undefined && codeFor(next) === text)
    throw new ToolError("Nothing changed: the bracket already has exactly these sizes.\nNext: change a size.");
  await writePieces(project, next, text);
  return { pieces: next, notes: made.notes };
}

/** What the instructions show. Its sizes aren't those of any problem in the benchmark, and a test builds it. */
export const GUIDED_EXAMPLE: Bracket = {
  reach: 45,
  width: 50,
  height: 80,
  wallThickness: 4,
  armThickness: 4,
  armWidth: 26,
  screwDiameter: 5,
  screws: 4,
  loadRegion: "load",
  screwRegion: "screws",
};

export const GUIDED_INSTRUCTIONS = `Patina designs parts from building blocks. All sizes are in mm.

1. Call read_project. It shows the requirements. If they are approved, don't propose others.
2. Put the part. If it is held on one side and carries a load on an arm, call put_bracket. For example, for a part that may be 45 out from the wall, 50 wide and 80 tall: put_bracket ${JSON.stringify(GUIDED_EXAMPLE)}. Use your own sizes, and the region names from the requirements.
3. Call check. It says what failed, and by how much.
4. Change what failed. Too heavy: make wallThickness, armThickness or armWidth smaller. Too weak, or it bends too much: make them larger. Too large: make reach, width or height smaller. Then check again.

For anything else, put pieces yourself. x points out from the wall, y sideways and z up. A plate should be thin in one direction. Solid pieces overlap by 1 mm to join. Holes and cuts come last.

Only the user can approve requirements, and only Patina's checks can pass a design.`;
