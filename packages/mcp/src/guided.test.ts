import { expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Bracket,
  bracketPieces,
  codeFor,
  describePieces,
  extentOf,
  GUIDED_EXAMPLE,
  type Piece,
  piecesIn,
  putBracket,
  putPiece,
  readPieces,
  removePiece,
  steeperSlope,
} from "./guided.ts";

const wall: Piece = { block: "plate", name: "wall", from: [5, 30, 60], to: [0, 0, 0], cornerRadius: 3 };
const shelf: Piece = {
  block: "plate",
  name: "shelf",
  from: [4, 0, 54],
  to: [60, 30, 60],
  region: "shelf_face",
  face: "+z",
};
const wedge: Piece = {
  block: "rib",
  name: "wedge",
  at: [5, 15, 54],
  first: "+x",
  firstLength: 40,
  second: "-z",
  secondLength: 40,
  thickness: 30,
};
const screw: Piece = {
  block: "hole",
  name: "screw",
  at: [0, 15, 7],
  along: "+x",
  diameter: 4.5,
  length: 5,
  region: "wall_holes",
};
const newProject = () => mkdtemp(join(tmpdir(), "patina-guided-"));

test("pieces become a model with the solids first, so that nothing fills a hole", () => {
  const code = codeFor([wall, screw, shelf]);
  expect(code).toContain("new Plate(new Vector3(0f, 0f, 0f), new Vector3(5f, 30f, 60f)) { CornerRadius = 3f }");
  expect(code).toContain('Regions.Mark("shelf_face", piece2.Face(lib, Vector3.UnitZ));');
  expect(code.indexOf("BoolSubtract")).toBeGreaterThan(code.lastIndexOf("BoolAdd"));
  // On its side, so it gets a pointed top. An upright hole can't have one.
  expect(code).toContain("Vector3.UnitX, 4.5f, 5f) { Teardrop = true, TeardropAngle = 60 }");
  expect(codeFor([wall, { ...screw, along: "-z" }])).toContain("-Vector3.UnitZ, 4.5f, 5f);");
  // The box the part may fill, with a little to spare.
  expect(code).toContain("[MaxSize(62, 32, 62)]");
});

test("a part needs something solid before it can have a hole", () => {
  expect(() => codeFor([screw])).toThrow("at least one solid piece");
});

test("the pieces are read back from the file, unless someone edited it", () => {
  const code = codeFor([wall, shelf, wedge, screw]);
  expect(piecesIn(code)).toEqual([wall, shelf, wedge, screw]);
  expect(piecesIn(code.replaceAll("\n", "\r\n"))).toEqual([wall, shelf, wedge, screw]);
  expect(piecesIn(code.replace("4.5f", "5f"))).toBeUndefined();
  expect(piecesIn("public class Bracket {}")).toBeUndefined();
  // The line is a project's text, so it can say anything.
  expect(piecesIn(code.replace('"name":"wall"', '"name":"x\\"); Evil(\\""'))).toBeUndefined();
});

test("a rib's box and a post's box are where the block puts them", () => {
  expect(extentOf(wedge)).toEqual({ min: [5, 0, 14], max: [45, 30, 54] });
  const post: Piece = { block: "post", name: "p", at: [0, 0, 5], along: "-z", diameter: 8, length: 10 };
  expect(extentOf(post)).toEqual({ min: [-4, -4, -5], max: [4, 4, 5] });
});

test("putting a piece again replaces it, and removing one leaves the others", async () => {
  const project = await newProject();
  await putPiece(project, wall);
  await putPiece(project, shelf);
  const thicker: Piece = { ...shelf, from: [4, 0, 50] };
  expect(await putPiece(project, thicker)).toEqual([wall, thicker]);
  expect((await readPieces(project)).pieces).toEqual([wall, thicker]);
  expect(await removePiece(project, "wall")).toEqual([thicker]);
  expect(removePiece(project, "shelf")).rejects.toThrow("only solid piece");
  expect(removePiece(project, "roof")).rejects.toThrow("There are: shelf.");
});

test("a model written as C# is never changed", async () => {
  const project = await newProject();
  await putPiece(project, wall);
  const path = join(project, "model", "Part.cs");
  const edited = `${await readFile(path, "utf8")}// mine\n`;
  await writeFile(path, edited);
  expect(putPiece(project, shelf)).rejects.toThrow("without --guided");
  expect(await readFile(path, "utf8")).toBe(edited);
});

test("a piece that can't work is refused with what to change", async () => {
  const project = await newProject();
  const refused = (piece: Piece) => expect(putPiece(project, piece)).rejects;
  await refused({ ...wall, to: [5, 0, 0] }).toThrow("has no thickness");
  await refused({ ...wedge, second: "-x" }).toThrow("square to each other");
  const { face: _, ...faceless } = shelf as Extract<Piece, { block: "plate" }>;
  await refused(faceless).toThrow("Say which face");
  expect((await readPieces(project)).pieces).toEqual([]);
});

test("the list says what to correct before a build", () => {
  const good = describePieces([wall, shelf, wedge, screw], ["shelf_face", "wall_holes"]).join("\n");
  expect(good).toContain("Its size is about 60 × 30 × 60 mm.");
  expect(good).not.toContain("To correct first");
  const bad = describePieces(
    [wall, { ...shelf, from: [6, 0, 54] } as Piece, { ...screw, at: [0, 80, 7] } as Piece],
    ["shelf_face", "load_face"],
  ).join("\n");
  expect(bad).toContain("shelf doesn't overlap the rest");
  expect(bad).toContain("screw doesn't touch any solid piece");
  expect(bad).toContain("the region load_face");
});

test("a step that changes nothing, or adds nothing, is said so", async () => {
  const project = await newProject();
  await putPiece(project, wall);
  expect(putPiece(project, { ...wall })).rejects.toThrow("Nothing changed");
  const block: Piece = { block: "plate", name: "block", from: [0, 0, 0], to: [60, 30, 60] };
  expect(describePieces([block, wall], []).join("\n")).toContain("wall is completely inside block");
  // Two that are the same are named once.
  const same = describePieces([block, { ...block, name: "again" }], []).join("\n");
  expect(same.match(/completely inside/g)).toHaveLength(1);
  expect(same).toContain("- block: plate, size 60 × 30 × 60");
});

test("a bracket becomes pieces, with the screws where there is room", async () => {
  const { pieces, notes } = bracketPieces(GUIDED_EXAMPLE);
  expect(notes).toEqual([]);
  expect(describePieces(pieces, ["load", "screws"]).join("\n")).not.toContain("To correct first");
  expect(pieces.filter((it) => it.block === "hole")).toHaveLength(4);
  // The screws are beside the arm, which is in the middle.
  for (const piece of pieces)
    if (piece.block === "hole") expect(Math.abs(piece.at[1] - 25)).toBeGreaterThanOrEqual(13 + 2.5);
});

test("a bracket with a narrow wall plate has its screws above and below the arm", () => {
  const narrow = { ...GUIDED_EXAMPLE, reach: 24, width: 20, armWidth: 20, armTop: 55, screws: 2 as const };
  const holes = bracketPieces(narrow).pieces.flatMap((it) => (it.block === "hole" ? [it.at] : []));
  expect(holes).toEqual([
    [0, 10, 7.5],
    [0, 10, 71.25],
  ]);
});

test("a bracket that can't work is refused with sizes that would", () => {
  expect(() => bracketPieces({ ...GUIDED_EXAMPLE, armWidth: 50 })).toThrow("Make armWidth at most 34");
  expect(() => bracketPieces({ ...GUIDED_EXAMPLE, reach: 5 })).toThrow("The arm needs room");
  // A wall plate too low for screws, with an arm that is narrow enough. From a real model's try.
  const low = { ...GUIDED_EXAMPLE, reach: 100, width: 25, height: 6, armThickness: 4, armWidth: 11, screwDiameter: 4 };
  for (const screws of [2, 4] as const) {
    const refused = () => bracketPieces({ ...low, screws });
    expect(refused).toThrow("Make height at least 20, or screwDiameter smaller.");
    expect(refused).not.toThrow(/armWidth|armTop/);
  }
  expect(bracketPieces({ ...low, height: 20 }).pieces.filter((it) => it.block === "hole")).toHaveLength(4);
  expect(() => bracketPieces({ ...GUIDED_EXAMPLE, armWidth: 60 })).toThrow("can't be more than width");
  // 41 mm out from the wall plate, and only 36 mm of it under the arm.
  expect(bracketPieces({ ...GUIDED_EXAMPLE, height: 40 }).notes.join()).toContain("only 41.28° to the ground");
  expect(bracketPieces({ ...GUIDED_EXAMPLE, slope: false }).notes.join()).toContain("hangs in the air");
});

test("a slope that is too flat gets sizes that make it steep enough (#228)", () => {
  // As in the benchmark: 5 mm plates, 80 mm out and 50 mm high, so there are 45 mm for a slope of 75 mm.
  const long = { ...GUIDED_EXAMPLE, reach: 80, height: 50, wallThickness: 5, armThickness: 5 };
  const advice = steeperSlope(bracketPieces(long).pieces, 45);
  expect(advice).toStartWith("the slope under the arm is only 30.96°, and there is no room for 45°.");
  expect(advice).toContain("reach at most 49.1, if the user doesn't need it longer");
  expect(advice).toContain("height at least 81.5, if the size limit allows it");
  // No arm is thin enough, and a shorter one may not be what was asked for.
  expect(advice).not.toContain("armThickness");
  expect(advice).toContain("If it has to reach 80 and can't be higher, tell the user");

  // Just under the limit, so a thinner arm is enough.
  const near = { ...GUIDED_EXAMPLE, reach: 60, height: 60, wallThickness: 5, armThickness: 7 };
  expect(steeperSlope(bracketPieces(near).pieces, 45)).toContain("armThickness at most 3.9, which is weaker");
  expect(steeperSlope(bracketPieces(near).pieces, 45, 4)).not.toContain("armThickness");

  // Every size that is named does what it says.
  for (const it of [long, near]) {
    const said = steeperSlope(bracketPieces(it).pieces, 45) ?? "";
    const named = (what: RegExp) => Number(what.exec(said)?.[1]);
    expect(steeperSlope(bracketPieces({ ...it, reach: named(/reach at most ([\d.]+)/) }).pieces, 45)).toBeUndefined();
    expect(
      steeperSlope(bracketPieces({ ...it, height: named(/height at least ([\d.]+)/) }).pieces, 45),
    ).toBeUndefined();
  }
  expect(steeperSlope(bracketPieces({ ...near, armThickness: 3.9 }).pieces, 45)).toBeUndefined();

  // A steep one isn't the reason, and other pieces aren't a bracket.
  const { pieces } = bracketPieces(GUIDED_EXAMPLE);
  expect(steeperSlope(pieces, 45)).toBeUndefined();
  expect(
    steeperSlope(
      pieces.filter((it) => it.name !== "arm"),
      45,
    ),
  ).toBeUndefined();
  expect(steeperSlope([], 45)).toBeUndefined();
  // A steeper limit than the bracket is made for.
  expect(steeperSlope(pieces, 55)).toContain("Put the bracket again with its slope and slopeAngle 55.");
  expect(steeperSlope(bracketPieces({ ...GUIDED_EXAMPLE, slopeAngle: 55 }).pieces, 55)).toBeUndefined();
  const steep = { ...GUIDED_EXAMPLE, reach: 60, height: 80 };
  expect(steeperSlope(bracketPieces(steep).pieces, 60)).toContain("with slopeAngle 60, and reach at most 47");
  expect(steeperSlope(bracketPieces({ ...steep, reach: 47, slopeAngle: 60 }).pieces, 60)).toBeUndefined();

  // An arm below the top of the wall plate has room above it.
  const low = { ...GUIDED_EXAMPLE, reach: 80, height: 120, armTop: 50 };
  const raised = steeperSlope(bracketPieces(low).pieces, 45);
  expect(raised).toContain("armTop at least 81.6, or reach at most 49");
  expect(raised).not.toContain("height");
  expect(raised).not.toContain("tell the user");
  expect(steeperSlope(bracketPieces({ ...low, armTop: 81.6 }).pieces, 45)).toBeUndefined();
  expect(steeperSlope(bracketPieces({ ...low, height: 60 }).pieces, 45)).toContain("height and armTop at least 81.6");

  // A slope that the model put itself, longer than the arm. Its own length would make it too flat again.
  const own = pieces.map((it) => (it.block === "rib" ? { ...it, firstLength: 60, secondLength: 40 } : it));
  expect(steeperSlope(own, 45)).toContain('Put the piece "slope" again with firstLength 41 and secondLength 41.9.');
  expect(steeperSlope(bracketPieces({ ...GUIDED_EXAMPLE, slope: false }).pieces, 45)).toContain("with its slope");
});

test("a new bracket replaces the old one, and keeps what was added to it", async () => {
  const project = await newProject();
  await putBracket(project, GUIDED_EXAMPLE);
  const lip: Piece = { block: "plate", name: "lip", from: [42, 12, 78], to: [45, 38, 88] };
  await putPiece(project, lip);
  const { pieces } = await putBracket(project, { ...GUIDED_EXAMPLE, screws: 2, slope: false });
  expect(pieces.map((it) => it.name)).toEqual(["wall", "arm", "screw_1", "screw_2", "lip"]);
  expect(putBracket(project, { ...GUIDED_EXAMPLE, screws: 2, slope: false })).rejects.toThrow("Nothing changed");
});

test("A size that a refusal names is accepted, and no refusal is without one", () => {
  // From the benchmark (#255): (30 - 21.6) / 2 is stored as a little less than 4.2.
  const arm: Bracket = {
    reach: 80,
    width: 30,
    height: 30,
    wallThickness: 1.2,
    armThickness: 2,
    armWidth: 21.6,
    slope: true,
    slopeAngle: 45,
    screwDiameter: 1.2,
    screws: 4,
  };
  expect(bracketPieces(arm).pieces.filter((it) => it.block === "hole")).toHaveLength(4);

  const refusal = (it: Bracket) => {
    try {
      bracketPieces(it);
      return undefined;
    } catch (error) {
      return (error as Error).message;
    }
  };
  // What a small model does with it: it puts in every size that a sentence names, exactly as written.
  const followed = (it: Bracket, sentence: string): Bracket => ({
    ...it,
    ...Object.fromEntries(
      [...sentence.matchAll(/(\w+) at (?:least|most) ([\d.]+\d|\d)/g)].map(([, name, value]) => [name, Number(value)]),
    ),
  });
  let [refused, above] = [0, 0];
  for (const width of [12.3, 21.7, 30, 47.9])
    for (const height of [9.1, 14, 30, 61.3, 120])
      for (const armWidth of [4.1, 11.6, 12.3, 21.6])
        for (const screwDiameter of [1.1, 1.2, 3.3, 4.7])
          for (const screws of [2, 4] as const)
            for (const slope of [true, false]) {
              const asked: Bracket = {
                ...arm,
                ...{ reach: 25.3, armThickness: 2.1, width, height, armWidth, screwDiameter, screws, slope },
              };
              const said = refusal(asked);
              if (!said?.includes("no room for")) continue;
              refused++;
              const [beside, over] = said.split(" Or make room above and below it: ") as [string, string?];
              expect(beside).toMatch(/Make (armWidth|width|height) at (least|most) \d/);
              expect(refusal(followed(asked, beside))).toBeUndefined();
              if (!over) continue;
              above++;
              if (over.includes("reach")) expect(over).toContain("if the user doesn't need it longer");
              expect(refusal(followed(asked, over))).toBeUndefined();
            }
  expect(refused).toBeGreaterThan(50);
  expect(above).toBeGreaterThan(5);
});
