// Patina's tools over MCP (#30). The rules live here, not in a prompt, because an external agent writes its own
// prompts: no tool can approve a requirement or mark a design as passed.
import { randomUUID } from "node:crypto";
import { type CallToolResult, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { VERSION } from "@patina/protocol";
import { examplesFor, format, reference, search } from "@patina/reference";
import {
  comparedUndecided,
  describeDirection,
  FINE_VOXEL_MM,
  formatErrors,
  hashText,
  isNeverDecided,
  isSimulated,
  parseRequirements,
  RequirementsStore,
  SIMULATION_SPARE,
  shortNumber,
  voxelOptions,
} from "@patina/requirements";
import { z } from "zod";
import exampleBracket from "../../../examples/bracket/model/Bracket.cs" with { type: "text" };
import materialList from "../../../worker/src/Patina.Checks/Materials/materials.yaml";
import { BLOCKS_GUIDE } from "./blocks-guide.ts";
import {
  BLOCKS,
  type Block,
  BRACKET,
  type Bracket,
  describePieces,
  GUIDED_INSTRUCTIONS,
  type Piece,
  putBracket,
  putPiece,
  readPieces,
  removePiece,
  steeperSlope,
} from "./guided.ts";
import {
  type ParameterValues,
  readModel,
  readParameters,
  revisionOf,
  setParameters,
  ToolError,
  writeModel,
} from "./project.ts";
import { requirementsGuide } from "./requirements-guide.ts";

export type Stage = "compile" | "build" | "measure";

export type BuildRequest = { voxelSizeMm: number; parameters: ParameterValues };

export type Built = {
  ok: true;
  file: string;
  volumeMm3: number;
  sizeMm: [number, number, number];
  voxelSizeMm: number;
  seconds: number;
  /** Where the part was written. */
  stlPath: string;
  /** Every parameter value the model used. */
  parameters: { name: string; value: number }[];
  /** Each region that the model marks, with its measured area and position. */
  regions: string[];
  /** Each fluid that the model marks, with the measured volume of its space, and its openings. */
  fluids?: string[];
  /** What the model printed, if anything. */
  log: string;
};

/**
 * `message` already says what went wrong, with any compile errors and their hints. `kind` is the worker's reason, such
 * as "compile" or "invalid_parameter", and `codes` the compile error codes, such as "CS1061" or "PATINA006".
 */
export type BuildFailed = {
  ok: false;
  message: string;
  /** "requirements": there are none, or they have a mistake. "unapproved": they changed outside Patina's review. */
  kind?: FailureKind | "requirements" | "unapproved";
  codes: string[];
};

/** Why the worker refused a build. The same names as FailureKind in packages/protocol. */
export type FailureKind =
  | "version_mismatch"
  | "not_initialized"
  | "model_not_found"
  | "compile"
  | "invalid_parameter"
  | "model_error"
  | "crashed"
  | "invalid_output"
  | "missing_region"
  | "invalid_fluids"
  | "sandbox_unavailable"
  | "too_large"
  | "timed_out"
  | "out_of_memory"
  | "cancelled";

export type KeptConcept = {
  ok: true;
  id: number;
  name: string;
  /** Whether it took the place of one with the same name. */
  replaced: boolean;
  /** The names of all that are kept, with this one. */
  names: string[];
};

/** What the tools need from the core. Passed in, so that this package doesn't start workers or read versions itself. */
export interface Core {
  /** What the user types in a terminal to run Patina. "patina" unless it says otherwise. */
  command?: string;
  /**
   * Builds the project's current model. Throws only for a mistake in Patina itself. `onWait` is called now and then while it
   * waits for its turn, when several agents share one computer (#265).
   */
  build(
    request: BuildRequest,
    onStage: (stage: Stage) => void,
    signal: AbortSignal,
    onWait?: () => void,
  ): Promise<Built | BuildFailed>;
  /** Text describing what changed between two saved versions. Throws an error that says what to do if it can't. */
  compare(from: number, to: number): Promise<string>;
  /**
   * Builds the project's current model and checks it against the approved requirements.yaml. The worker decides
   * every outcome. It may build again with smaller voxels, which starts the stages again. Throws only for a mistake in Patina itself.
   */
  check(
    request: BuildRequest,
    onStage: (stage: Stage, voxelSizeMm: number) => void,
    signal: AbortSignal,
    onWait?: () => void,
  ): Promise<Checked | BuildFailed>;
  /** Makes the best design so far current again: its model and its parameters. It never touches the requirements. */
  restoreBest(): Promise<RestoredBest | Refused>;
  /** Keeps the current model as one of the shapes that the user compares. It changes nothing else, and says nothing about a result. */
  keepConcept(shape: { name: string; idea: string }): Promise<KeptConcept | Refused>;
  /** Runs a formula, or lists them all when `formula` is undefined. */
  estimate(formula: string | undefined, inputs: Record<string, number>): Promise<Estimated | Refused>;
  /** Draws the part from the latest build. */
  render(request: RenderRequest, signal: AbortSignal): Promise<Rendered | Refused>;
}

/** One requirement's result, as much of the worker's RequirementResult as code that tracks progress needs. */
export type CheckResult = {
  requirement: {
    check: string;
    /** Its load counts the stress from the temperatures. */
    heated?: boolean;
    count?: number;
    min?: number[];
    max?: number[];
    region?: string;
    from?: string;
    along?: "x" | "y" | "z";
  };
  outcome: "pass" | "fail" | "inconclusive" | "not_checked";
  values: number[];
  voxelSizeMm: number;
  /** Set if smaller voxels could settle it. */
  finerVoxelSizeMm?: number | undefined;
  /**
   * Why a result with a number that can be trusted is open. "undecided" means that Patina can't pass or fail this check for any part
   * yet. Missing if there is a doubt about the number.
   */
  because?: "close" | "bends" | "undecided" | undefined;
  /** What to make wider, because an estimate of the pressure lost there takes a fluid over its limit. */
  widen?: string[] | undefined;
};

/** Why Patina didn't build with a smaller voxel size that a check asked for. */
export type Stopped = {
  /** "rebuilds" means that it had already built as often as it does by itself, and nothing went wrong. */
  why: "rebuilds" | "time" | "memory" | "failed";
  voxelSizeMm: number;
};

/** What the worker found, already written out. Only "pass" in `outcomes` means a requirement is met. */
export type Checked = {
  ok: true;
  /** Of the part these results are about, which can be smaller than what was asked for. */
  voxelSizeMm: number;
  /** What Patina says about building again with smaller voxels. Empty if it built once. */
  notes: string[];
  stopped?: Stopped | undefined;
  /** One entry per requirement, with its outcome, values and what to do. */
  described: string;
  summary: string;
  outcomes: ("pass" | "fail" | "inconclusive" | "not_checked")[];
  /** Of the inconclusive ones, those that Patina can't confirm yet whatever the part is like, because they are simulated. */
  unconfirmed?: string[];
  /** Each requirement's result as the worker gave it, for code that tracks progress, such as the built-in agent. */
  results?: CheckResult[];
  /** Of the requirements.yaml text that was checked, so a change of requirements can be told from progress. */
  requirementsSha256?: string;
  /** What the approved requirements say the part needs that no check looks at. It never changes an outcome. Undefined when they don't say. */
  notCovered: string[] | undefined;
  /** Each region that the model marks, with its measured area and position. */
  regions: string[];
  /** Each fluid that the model marks, with the measured volume of its space, and its openings. */
  fluids?: string[];
  /** Those that carry a load, a support or heat, and that the requirements let a model shrink or move, with a line that would hold each. */
  openRegions?: { name: string; limits: string | undefined }[];
  /** An earlier design that came closer to the same requirements. Missing when this one is the best so far. */
  better?: { summary: string; voxelSizeMm: number };
  /** What each load did to the whole part, one line each, or why it has no answer. */
  simulations?: string[];
  /** How the measured numbers changed since the version saved last. */
  progress?: { since: number | undefined; lines: string[] };
  log: string;
};

export type FormulaSummary = {
  id: string;
  name: string;
  expression: string;
  unit: string;
  validRange: string;
  assumptions: string;
  source: string;
  inputs: string[];
};

/** Never a pass. `value` is missing when the formula can't give a trustworthy answer, and the reason says why. */
export type Estimated = {
  ok: true;
  formulas: FormulaSummary[];
  formula?: FormulaSummary;
  value?: number;
  inconclusiveReason?: string;
  /** What the formula gives although it doesn't apply. Only to show beside the reason. */
  outsideRange?: number;
};

/** The design that is current again. What it replaced is in `replacedIn`, or nothing was replaced. */
export type RestoredBest = {
  ok: true;
  file: string;
  parameters: { name: string; value: number }[];
  /** What its check found. */
  summary: string;
  voxelSizeMm: number;
  replacedIn?: string;
};

/** `message` says what was wrong and what to do. */
export type Refused = { ok: false; message: string };

export type RenderView = { azimuthDeg: number; elevationDeg: number };
export type RenderRequest = {
  views: RenderView[];
  section?: { axis: "x" | "y" | "z"; positionMm: number };
  widthPx: number;
  heightPx: number;
};
/** The part that was drawn: which build or check made it, and what has changed since. */
export type DrawnPart = {
  from: "build" | "check";
  voxelSizeMm: number;
  sizeMm: number[];
  parameters: { name: string; value: number }[];
  /** What no longer matches the part, such as "the model" or "params.json". Empty when it is up to date. */
  changedFrom: string[];
};
export type Rendered = {
  ok: true;
  images: { png: Uint8Array; view: RenderView; mmPerPixel: number }[];
  /** Missing when Patina has no record of which build made the part. */
  part?: DrawnPart;
};

/** The largest side an image model takes without shrinking it, which also keeps six images to a sensible size. */
export const MAX_IMAGE_PX = 1568;

/** Named views, as in Patina.Preview. Z is up, and azimuth 0 looks from the front. */
export const VIEWS: Record<string, RenderView> = {
  front: { azimuthDeg: 0, elevationDeg: 0 },
  right: { azimuthDeg: 90, elevationDeg: 0 },
  back: { azimuthDeg: 180, elevationDeg: 0 },
  left: { azimuthDeg: 270, elevationDeg: 0 },
  top: { azimuthDeg: 0, elevationDeg: 90 },
  bottom: { azimuthDeg: 0, elevationDeg: -90 },
  isometric: { azimuthDeg: 45, elevationDeg: 35.264 },
};

export type ServerOptions = {
  /** The project folder. The tools never read or write outside it, apart from Patina's own reference files. */
  project: string;
  core: Core;
  /** For small models: tools that put building blocks together, instead of the ones for writing C# (#68). */
  guided?: boolean;
  /** For an agent that works with nobody there to approve a change (#265): no tool can even propose one. */
  fixedRequirements?: boolean;
};

const STAGES: Record<Stage, string> = { compile: "Compiling", build: "Building", measure: "Measuring" };
export const DEFAULT_VOXEL_MM = 0.5;
/** What a model needs, which PicoGK's reference doesn't cover. Matches Patina.Sdk and "What a model can use" in docs/agent.md. */
export const MODEL_GUIDE = [
  "How to write a Patina model:",
  "- One C# file in model/, with exactly one class that implements Patina.Sdk.IDesign: Voxels Build(Library lib).",
  "  The class can't be nested or generic, and needs a public constructor that takes nothing. All lengths are in mm.",
  "- Put [MaxSize(x, y, z)] on the class: the largest box the part can fill, in mm, whatever its parameters are.",
  '- Each parameter is a public float, double or int field marked [Param("Label", Unit = "mm", Min = 1, Max = 10)].',
  "  Unit, Min and Max are optional. It can't be static, readonly or const, and it starts with a plain number, such",
  '  as "= 5f", within its Min and Max.',
  "- Make shapes that should be joined overlap, by 1 mm for example. Shapes that only touch stay separate pieces.",
  "- Use Patina's building blocks for plates, holes, bosses, ribs, fillets and lattices, and mark every region that",
  '  requirements.yaml names. read_docs "blocks" lists them with their valid sizes, and shows how to mark fluids.',
  "- A model may use these namespaces and no others, not even ones inside them: PicoGK, PicoGK.Shapes, System (such",
  "  as MathF, Array, Random and Console.WriteLine), System.Numerics, System.Linq, System.Text, System.Globalization,",
  "  the collections and Patina.Sdk. So System.Text.Json and System.Text.RegularExpressions are refused.",
  "- Refused with the error PATINA006: files, the network, other programs, threads, reflection, raw memory, system",
  "  libraries, Environment, reading from Console, the date and time, PicoGK's viewer and a second Library.",
  "- Never set an element of a vector by its index, as in v[axis] = value: it is refused with the error PATINA009,",
  "  because .NET can set X instead. Write v.Z = value, or a new Vector3 with all three. Reading v[axis] is fine.",
].join("\n");

const NOT_CHECKED =
  "Nothing has been checked against requirements.yaml, so this is not a pass. Only Patina's checks can decide that.";

/** Removes control characters, so that text from a model can't hide lines or move the cursor in a terminal. */
const printable = (text: string) => text.replace(/[^\P{C}\n\t]/gu, "\uFFFD");

const reply = (lines: string[], isError = false): CallToolResult => ({
  content: [{ type: "text", text: printable(lines.join("\n")) }],
  ...(isError ? { isError } : {}),
});

/** Turns a mistake the agent can correct into a reply instead of a protocol error, so the agent sees the advice. */
async function answer(work: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ToolError) return reply([error.message], true);
    throw error;
  }
}

/** The example bracket, which Patina's own tests build, as a model that is known to work. */
function exampleModel(): string {
  return exampleBracket.replaceAll("\r\n", "\n").trimEnd();
}

/** A query about writing a model rather than about PicoGK, such as "IDesign" or "Param". */
const ABOUT_MODELS = /\b(idesign|params?|paramattribute|maxsize(attribute)?|sdk|patina|templates?|models?)\b/i;
/** Words that also fit PicoGK, so they get only a pointer when PicoGK has answers. */
const MAYBE_ABOUT_MODELS = /\b(designs?|parameters?)\b/i;

/** A query about the building blocks and regions of Patina.Sdk. Their names, apart from words PicoGK uses too. */
const ABOUT_BLOCKS =
  /\b(building blocks?|blocks?|regions?|fluids?|plates?|bolt ?holes?|teardrops?|boss(es)?|ribs?|fillets?|gyroid ?(infills?|blocks?)|beamlattices?)\b/i;
/** Words that also fit PicoGK, so they get only a pointer when PicoGK has answers. */
const MAYBE_ABOUT_BLOCKS = /\b(lattices?|gyroids?|holes?|box(es)?|cubes?|cylinders?|corners?)\b/i;

/** A query about requirements.yaml. Names with an underscore, such as "min_wall", are ours and never PicoGK's. */
const ABOUT_REQUIREMENTS =
  /\b(requirements?|not_covered|[a-z]+_(body|wall|gap|angle|powder|factor|stress|frequency))\b/i;
/** Words that also fit PicoGK, so they get only a pointer when PicoGK has answers. */
const MAYBE_ABOUT_REQUIREMENTS =
  /\b(checks?|limits?|materials?|loads?|supports?|mass|safety|stress|deflection|stiffness|buckling|fatigue|vibrations?|frequency|frequencies|carries|walls?|gaps?|overhangs?|powder|single body)\b/i;

type Material = { id?: unknown; name?: string; properties?: Record<string, { value: number; unit: string }> };
// Imported, not read from disk, so that the core compiled for the desktop app (#50) carries the list with it.
const materials = () => ((materialList as { materials?: Material[] } | null)?.materials ?? []) as Material[];

/** The material ids in Patina's material list, so that requirements can't name one that doesn't exist. */
export function materialIds(): string[] {
  const ids = materials()
    .map((material) => material.id)
    .filter((id) => typeof id === "string");
  if (ids.length === 0) throw new Error("worker/src/Patina.Checks/Materials/materials.yaml lists no materials.");
  return ids as string[];
}

/** One material's values with their units, for an agent to read. Empty for a material that isn't in the list. */
export function materialValues(id: string): string {
  const found = materials().find((it) => it.id === id);
  if (!found) return "";
  const values = Object.entries(found.properties ?? {}).map(([name, it]) => `${name}: ${it.value} ${it.unit}`);
  return [`${id}: ${found.name}`, ...values].join("\n");
}

const valuesText = (values: ParameterValues) => {
  const entries = Object.entries(values);
  return entries.length ? entries.map(([name, value]) => `${name}=${value}`).join(" ") : "the model's defaults";
};

/** Text from a file, without the marks at line ends that `printable` would show as damage. */
const readable = (text: string) =>
  text
    .replace(/^\uFEFF/, "")
    .replaceAll("\r\n", "\n")
    .trimEnd();

/** Short enough that agents' own limits on a tool's reply don't cut it. Some cut out the middle without saying so. */
const MOST_CHARACTERS = 20_000;

/** Whole lines from `fromLine`, counting from 1. At least one, however long. Undefined when there is no such line. */
function partOf(text: string, fromLine: number): { text: string; last: number; total: number } | undefined {
  const lines = text.split("\n");
  if (fromLine > lines.length) return undefined;
  let last = fromLine;
  let length = (lines[fromLine - 1] ?? "").length;
  while (last < lines.length && length + 1 + (lines[last] ?? "").length <= MOST_CHARACTERS) {
    length += 1 + (lines[last] ?? "").length;
    last++;
  }
  return { text: lines.slice(fromLine - 1, last).join("\n"), last, total: lines.length };
}

/** requirements.yaml, and whether the user approved it as it is. Only the user can approve it, in the desktop app. */
async function describeRequirements(store: RequirementsStore, mark: string, command: string): Promise<string[]> {
  const link = await store.linkProblem();
  if (link) return [`The requirements can't be read. ${link.problem} ${link.fix}`];
  const text = await store.readApproved();
  const state = await store.approvalState().catch(() => undefined); // A damaged history counts as not approved.
  if (state?.state === "none") return ["There are no approved requirements yet."];
  if (!text.trim())
    return [
      `requirements.yaml is empty or gone, and the user didn't approve that. Ask them to look at it in Patina's desktop app, with ${command} review to see it.`,
    ];
  const heading =
    state?.state === "approved" && state.hash === hashText(text)
      ? "requirements.yaml, approved by the user:"
      : "requirements.yaml, which the user has NOT approved as it is now. Ask them to approve or undo it in Patina's desktop app, and don't rely on it:";
  return [heading, `<<< ${mark}`, readable(text), `>>> ${mark}`];
}

export function createServer({ project, core, guided = false, fixedRequirements = false }: ServerOptions): McpServer {
  const command = core.command ?? "patina";
  const server = new McpServer(
    { name: "patina", version: VERSION },
    {
      instructions: guided
        ? GUIDED_INSTRUCTIONS
        : "Patina designs parts as C# models that use PicoGK. Start with read_project, which shows the model and the " +
          "requirements the project already has. Before writing a new model, call read_docs with " +
          `"template"${fixedRequirements ? "" : ', and with "requirements" before proposing any'}. Then: write_model, build, read the numbers, change the model or set_params, and build again. Then check, and go on while a check fails and the last change brought it closer. ` +
          (fixedRequirements
            ? "The user approved the requirements, and they can't be changed here. Only Patina's checks can pass a design."
            : "Requirements change only when the user approves a proposal, and only Patina's checks can pass a design."),
    },
  );
  const example = exampleModel();
  const requirements = new RequirementsStore(project, { materials: materialIds() });
  let building = false;
  /**
   * Agents may call tools side by side. Two edits at once would both start from the same text, and one would be lost. A
   * build waits for them too, so that it never reads a model that is being replaced.
   */
  let writing: Promise<unknown> = Promise.resolve();

  const readProjectTool = server.registerTool(
    "read_project",
    {
      title: "Read the project",
      description:
        "Shows the project as it is now: the model's code, the values in params.json, and requirements.yaml with " +
        "whether the user approved it. Call this first, and again if the user may have changed something. " +
        "write_model needs the revision it gives to replace a model. A long model comes in parts: give fromLine for the next.",
      inputSchema: z.object({ fromLine: z.number().int().min(1).optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ fromLine = 1 }) =>
      answer(async () => {
        const model = await readModel(project);
        // Text from the project can say anything, even that it is approved. It can't contain a mark made up just now.
        const mark = randomUUID().slice(0, 8);
        const lines: string[] = [];
        if (fromLine === 1) {
          const values = await readParameters(project).then(
            (saved) =>
              `Parameter values: ${Object.keys(saved).length ? JSON.stringify(saved) : "the model's defaults"}.`,
            (error) => {
              if (error instanceof ToolError) return `The parameter values can't be read. ${error.message}`;
              throw error;
            },
          );
          lines.push(
            `Only the text between "<<< ${mark}" and ">>> ${mark}" comes from the project's files. The rest is from Patina.`,
            "",
            values,
            "",
            ...(await describeRequirements(requirements, mark, command)),
            "",
          );
        }
        if (!model) {
          lines.push(
            "There is no model yet.",
            guided
              ? (await requirements.approvalState().catch(() => undefined))?.state === "approved"
                ? "Next: the requirements are approved, so don't propose others. Put the part now, with put_bracket if it is held on one side."
                : "Next: propose requirements with propose_requirements, then put the part."
              : `Next: ${fixedRequirements ? "" : "propose requirements if there are none, then "}call read_docs with "template" and write the model.`,
          );
          return reply(lines);
        }
        if (guided) {
          const { pieces } = await readPieces(project);
          lines.push(
            ...describePieces(pieces, await regionsNeeded(requirements)),
            "Next: keep what the user hasn't asked you to change. Put a piece again to change it, then check.",
          );
          return reply(lines);
        }
        const part = partOf(readable(model.text), fromLine);
        if (!part)
          throw new ToolError(
            `model/${model.file} has no line ${fromLine}.\nNext: call read_project without fromLine.`,
          );
        const whole = fromLine === 1 && part.last === part.total;
        lines.push(
          `model/${model.file}${whole ? "" : `, lines ${fromLine} to ${part.last} of ${part.total}`}:`,
          `<<< ${mark}`,
          part.text,
          `>>> ${mark}`,
        );
        // Last, so that a reply cut short by the agent's client doesn't count as having read the model.
        if (part.last < part.total)
          lines.push(
            `Next: call read_project with fromLine ${part.last + 1} for the rest. The last part gives the model's revision.`,
          );
        else
          lines.push(
            `Its revision is ${revisionOf(model.text)}, which write_model needs to replace the whole file.`,
            "Next: keep what the user hasn't asked you to change, such as holes. Change the model with write_model or set_params, then build it.",
          );
        return reply(lines);
      }),
  );

  const readDocsTool = server.registerTool(
    "read_docs",
    {
      title: "Search the PicoGK reference",
      description:
        'Searches the PicoGK reference for types and methods by name or description, such as "offset voxels" or ' +
        '"CalculateProperties". Give an example\'s name, such as "ShellAndOffset", to read its code. Use this ' +
        'before calling a PicoGK method you aren\'t sure exists. Ask for "template" to learn how a Patina model is ' +
        'written, with a working example, for "blocks" to see Patina\'s own building blocks and regions, and for "requirements" to learn how requirements.yaml is written.',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, limit }) => {
      const named = reference.examples.find((it) => it.name.toLowerCase() === query.toLowerCase());
      if (named) return reply([`${named.name}: ${named.title}`, "", named.code.trimEnd()]);
      const fullGuide = [MODEL_GUIDE, "", "A working model:", "", example, ""];
      const hits = search(query, limit ?? 8);
      const isBlocks = /^(building )?blocks?$/i.test(query);
      const aboutBlocks = ABOUT_BLOCKS.test(query) || (hits.length === 0 && MAYBE_ABOUT_BLOCKS.test(query));
      if (isBlocks || (aboutBlocks && !ABOUT_REQUIREMENTS.test(query) && !ABOUT_MODELS.test(query)))
        return reply([
          BLOCKS_GUIDE,
          "",
          ...(hits.length && !isBlocks ? ["In the PicoGK reference:", "", ...hits.map(format), ""] : []),
          "Next: use these in your model with write_model, then build it.",
        ]);
      if (ABOUT_REQUIREMENTS.test(query) || (hits.length === 0 && MAYBE_ABOUT_REQUIREMENTS.test(query)))
        return reply([
          // "Model requirements" could mean either.
          ...(ABOUT_MODELS.test(query) ? fullGuide : []),
          requirementsGuide(materialIds()),
          "",
          fixedRequirements
            ? "Next: keep to the requirements as they are. Nobody can change them now."
            : "Next: propose the requirements that the user's request needs, with propose_requirements.",
        ]);
      const aboutModels = ABOUT_MODELS.test(query) || (MAYBE_ABOUT_MODELS.test(query) && hits.length === 0);
      if (aboutModels && hits.length === 0)
        return reply([...fullGuide, "Next: write your model with write_model, then build it."]);
      const guide = aboutModels
        ? fullGuide
        : MAYBE_ABOUT_MODELS.test(query)
          ? ['To learn how a Patina model is written, ask for "template".', ""]
          : [];
      if (hits.length === 0)
        return reply([
          `Nothing in the PicoGK reference matches "${query}".`,
          "Next: try fewer or other words, such as a PicoGK type like Voxels, Lattice or Mesh.",
        ]);
      const examples = [...new Set(hits.flatMap((hit) => examplesFor(hit.name).map((it) => it.name)))];
      const next = examples.length
        ? `Next: read an example's code by giving its name, such as "${examples[0]}".`
        : "Next: write the model with these exact names, then build it.";
      const pointer = 'To learn how requirements.yaml is written, and what Patina checks, ask for "requirements".';
      return reply([
        ...guide,
        ...(MAYBE_ABOUT_BLOCKS.test(query)
          ? ['Patina has its own plates, holes and lattices, which are easier to get right: ask for "blocks".', ""]
          : []),
        ...(MAYBE_ABOUT_REQUIREMENTS.test(query) ? [pointer, ""] : []),
        `${reference.package} ${reference.version}, ${hits.length} found:`,
        "",
        ...hits.map(format),
        "",
        next,
      ]);
    },
  );

  const proposeTool = server.registerTool(
    "propose_requirements",
    {
      title: "Propose a change to the requirements",
      description:
        "Proposes a new requirements.yaml. Give the whole file and say why. Nothing changes until the user approves " +
        "it in Patina: no tool can approve it, and requirements.yaml is left as it is. Call read_docs with " +
        '"requirements" first for the format. The file must have "not_covered": what the user needs that no check ' +
        "looks at, such as where the holes are, or [] if there is nothing.",
      inputSchema: z.object({
        text: z.string().max(200_000),
        reason: z.string().trim().min(1).max(2_000),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ text, reason }) =>
      answer(async () => {
        const parsed = parseRequirements(text, requirements.options);
        if (parsed.ok && !parsed.value.notCovered)
          throw new ToolError(
            'The file doesn\'t say what no check covers, so nothing was proposed. A part can pass every check with its holes in the wrong place.\nNext: add "not_covered:" with a list of what the user needs that no check looks at, or "not_covered: []" if there is nothing. Then propose it again.',
          );
        const result = await requirements.propose(text, { proposedBy: "agent over MCP", reason });
        if (!result.ok) {
          const lines = [result.problem];
          if (result.errors?.length)
            lines.push(
              formatErrors(result.errors),
              `${guided ? "requirements_format" : 'read_docs "requirements"'} shows the format, with an example.`,
            );
          return reply([...lines, `Next: ${result.fix}`], true);
        }
        const { id, changes } = result.proposal;
        // Approving this would otherwise also approve an edit that nobody was shown, so the store refuses until then.
        const state = await requirements.approvalState().catch(() => undefined);
        const blocked =
          state?.state === "unapproved"
            ? [
                "requirements.yaml itself was changed outside Patina and isn't approved, so the user has to approve or undo that first.",
              ]
            : [];
        const described = changes.map((change) => {
          const direction = change.direction ? ` (${change.direction})` : "";
          return `- ${change.description}${direction}`;
        });
        return reply([
          `Proposal ${id} is waiting for the user's approval. requirements.yaml has not changed.`,
          ...(described.length ? ["Changes:", ...described] : ["It changes nothing the checks use."]),
          ...blocked,
          `Next: tell the user what you proposed and why, and ask them to approve or reject it in Patina's desktop app, with this project open: ${project}. "${command} review --project" shows it in a terminal, where it can only be rejected. Until then, keep designing against the current requirements.`,
        ]);
      }),
  );

  const writeModelTool = server.registerTool(
    "write_model",
    {
      title: "Write the model",
      description:
        'Creates or changes the project\'s one C# model file in model/. Give the whole file as "code", or ' +
        '"edits" that each replace text appearing exactly once. To replace a whole model, give the revision from ' +
        'read_project as "replaces", so that nothing is lost unread. Edits don\'t need "replaces". Give "file", such as "Bracket.cs", only for a new project. For a new model, read_docs "template" first. Then call build.',
      inputSchema: z.object({
        file: z.string().max(200).optional(),
        code: z.string().optional(),
        replaces: z.string().max(100).optional(),
        edits: z
          .array(z.object({ find: z.string(), replace: z.string() }))
          .max(50)
          .optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (change) =>
      answer(async () => {
        const work = writing.then(() => writeModel(project, change));
        writing = work.catch(() => {});
        const { file, text, created, isKnown } = await work;
        const lines = text.split("\n").length;
        // Not after edits alone: an agent that never read the rest must not be able to replace it.
        const next = isKnown ? `Its revision is ${revisionOf(text)}.` : 'More edits need no "replaces".';
        return reply([`${created ? "Created" : "Wrote"} model/${file} (${lines} lines). ${next}`, "Next: build it."]);
      }),
  );

  const buildTool = server.registerTool(
    "build",
    {
      title: "Build the model",
      description:
        "Compiles the model and turns it into voxels, then returns compile errors or the measured volume and size. " +
        'Reports progress, and stops if the request is cancelled. Uses params.json, with "parameters" overriding ' +
        "it for this build only. Start coarse, and go finer only to confirm: at 0.5 mm, or at a third of the thinnest wall " +
        "or gap if that is less, such as 0.33 mm for a wall of 1 mm.",
      inputSchema: z.object({
        voxelSizeMm: z.number().positive().max(100).optional(),
        parameters: z.record(z.string(), z.number()).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ voxelSizeMm, parameters }, context) =>
      answer(async () => {
        if (building)
          return reply(["Another build is still running. Wait for it to finish, or cancel it, and try again."], true);
        building = true;
        try {
          await writing;
          const saved = await readParameters(project);
          const request = { voxelSizeMm: voxelSizeMm ?? DEFAULT_VOXEL_MM, parameters: { ...saved, ...parameters } };
          const { onStage, onWait } = progress(context);
          const result = await core.build(request, onStage, context.mcpReq.signal, onWait);
          return describeBuild(result, saved, parameters ?? {}, fixedRequirements);
        } finally {
          building = false;
        }
      }),
  );

  const checkTool = server.registerTool(
    "check",
    {
      title: "Check against the requirements",
      description:
        "Builds the model and checks the part against the approved requirements.yaml: each requirement passes, fails, " +
        "is inconclusive, or isn't checked yet because Patina has no check for it. Patina's code decides every " +
        "outcome. voxelSizeMm, 0.5 by default, is where it starts: if a result needs smaller voxels, it builds again by " +
        "itself, at most twice, and the reply says which size the results are for. " +
        'Uses params.json, with "parameters" overriding it for this check only. Reports progress, and stops ' +
        "if cancelled. It doesn't save or mark a version.",
      inputSchema: z.object({
        voxelSizeMm: z.number().positive().max(100).optional(),
        parameters: z.record(z.string(), z.number()).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ voxelSizeMm, parameters }, context) =>
      answer(async () => {
        if (building)
          return reply(["Another build is still running. Wait for it to finish, or cancel it, and try again."], true);
        building = true;
        try {
          await writing;
          const saved = await readParameters(project);
          const request = { voxelSizeMm: voxelSizeMm ?? DEFAULT_VOXEL_MM, parameters: parameters ?? {} };
          // Now, because they can change during the check. A model that was edited by hand has no pieces to give advice about.
          const pieces = guided ? ((await readPieces(project).catch(() => undefined))?.pieces ?? []) : undefined;
          const { onStage, onWait } = progress(context);
          const result = await core.check(request, onStage, context.mcpReq.signal, onWait);
          if (!result.ok && guided) return reply([result.message, ...nextForPieces(result)], true);
          if (!result.ok) return describeBuild(result, saved, parameters ?? {}, fixedRequirements);
          const up = pieces ? await printedUp(requirements) : undefined;
          return describeCheck(result, request.voxelSizeMm, command, pieces, up, fixedRequirements);
        } finally {
          building = false;
        }
      }),
  );

  const setParamsTool = server.registerTool(
    "set_params",
    {
      title: "Set parameters",
      description:
        "Changes parameter values in params.json without editing the code. Give a number, or null to go back to " +
        "the model's default. The next build checks the names and ranges against the model.",
      inputSchema: z.object({ values: z.record(z.string(), z.number().nullable()) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ values }) =>
      answer(async () => {
        const work = writing.then(() => setParameters(project, values));
        writing = work.catch(() => {});
        const { before, after } = await work;
        return reply([
          `params.json was ${valuesText(before)}, and is now ${valuesText(after)}.`,
          "Next: build to see the effect.",
        ]);
      }),
  );

  server.registerTool(
    "restore_best",
    {
      title: "Go back to the best design",
      description:
        "Puts back the model and parameters of the design that came closest to the approved requirements so far. " +
        "Patina keeps it after each check. Use it when a change made the part worse, and then try something else.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    () =>
      answer(async () => {
        if (building)
          return reply(["Another build is still running. Wait for it to finish, or cancel it, and try again."], true);
        const work = writing.then(() => core.restoreBest());
        writing = work.catch(() => {});
        const result = await work;
        if (!result.ok) return reply([result.message, "Next: check the part as it is now."], true);
        const { file, parameters, summary, voxelSizeMm, replacedIn } = result;
        const found = `Its check at ${voxelSizeMm} mm voxels: ${summary}`;
        if (!replacedIn)
          return reply([`The project already has the best design so far. ${found}`, "Next: try another change."]);
        const values = valuesText(Object.fromEntries(parameters.map((it) => [it.name, it.value])));
        return reply([
          `model/${file} and params.json are again the best design so far, with ${values}. ${found}`,
          `What was there before is in ${replacedIn}, in case the user had changed it.`,
          "Next: call read_project to see the model, then try another change than the one that didn't help.",
        ]);
      }),
  );

  const keepConceptTool = server.registerTool(
    "keep_concept",
    {
      title: "Keep a shape to compare",
      description:
        "Keeps the current model and its sizes as one of the shapes that the user will compare, by mass and stiffness for " +
        "example. Use it only when the user asked for several shapes. Build or check first, because it keeps only what was " +
        "just built. Then write the next shape. Give its size parameters a wide range, because Patina tries other sizes itself.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .describe('Short, such as "Two ribs". The same name replaces that shape.'),
        idea: z
          .string()
          .trim()
          .min(1)
          .max(300)
          .describe("One sentence: how it carries the load, and why it may be better."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (shape) =>
      answer(async () => {
        if (building)
          return reply(["Another build is still running. Wait for it to finish, or cancel it, and try again."], true);
        const work = writing.then(() => core.keepConcept(shape));
        writing = work.catch(() => {});
        const result = await work;
        if (!result.ok) return reply([result.message, "Next: do what it says, then keep the shape."], true);
        const { name, replaced, names } = result;
        return reply([
          `"${name}" is kept${replaced ? ", in place of the one with that name" : ""}. The shapes so far: ${names.join(", ")}.`,
          "Next: write another shape that works in a different way, if the user asked for more. If not, tell the user to " +
            `start the comparison in Patina's desktop app, under "Shapes", or with "${command} explore". Only they can.`,
        ]);
      }),
  );

  const compareTool = server.registerTool(
    "compare",
    {
      title: "Compare two versions",
      description:
        "Reports what changed between two saved versions: model, requirements, parameters, volume and size, and any " +
        "setting that makes the numbers unfair to compare.",
      inputSchema: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ from, to }) => {
      try {
        const text = await core.compare(from, to);
        return reply([
          `Version ${from} → ${to}:`,
          text,
          "Next: keep the change that moved you towards the requirements.",
        ]);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return reply([message, `Next: the user can list saved versions with "${command} versions".`], true);
      }
    },
  );

  const estimateTool = server.registerTool(
    "estimate",
    {
      title: "Estimate with a formula",
      description:
        "Runs a formula from Patina's verification library, such as AxialStress, CantileverDeflection, PressureDropRound or " +
        'EffectivenessCounterflow, to size a part before building it. Leave out "formula" to list every formula and its inputs. Each input\'s ' +
        "name ends with its unit if it has one, such as forceN or lengthMm. The answer is an estimate, never a pass, and it is " +
        "inconclusive outside the formula's valid range.",
      inputSchema: z.object({
        formula: z.string().trim().min(1).max(100).optional(),
        inputs: z.record(z.string(), z.number()).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ formula, inputs }) => {
      const result = await core.estimate(formula, inputs ?? {});
      if (!result.ok)
        return reply([result.message, "Next: call estimate with no formula to see each one and its inputs."], true);
      if (!result.formula) {
        const lines = result.formulas.map(
          (it) =>
            `- ${it.id}: ${it.name}, ${it.expression}${it.unit && `, in ${it.unit}`}. Inputs: ${it.inputs.join(", ")}`,
        );
        return reply([
          `${result.formulas.length} formulas:`,
          ...lines,
          'Next: call estimate with "formula" and every input it lists.',
        ]);
      }
      const it = result.formula;
      const given = Object.entries(inputs ?? {})
        .map(([name, value]) => `${name}=${value}`)
        .join(" ");
      const answer =
        result.value === undefined
          ? [
              `${it.name}: no value. ${result.inconclusiveReason ?? "The formula can't answer this."}`,
              ...(result.outsideRange === undefined
                ? []
                : [
                    `Outside its range the formula would give ${withUnit(result.outsideRange, it.unit)}. Don't rely on that, or tell the user that it is the answer.`,
                  ]),
            ]
          : [`${it.name}: ${it.expression} = ${withUnit(result.value, it.unit)}`];
      return reply([
        ...answer,
        `Inputs      ${given}`,
        `Valid when  ${it.validRange}`,
        `Assumes     ${it.assumptions}`,
        `Source      ${it.source}`,
        "This is an estimate from a formula, never a pass. Only Patina's checks can pass a design.",
        result.value === undefined
          ? "Next: change the inputs as the reason says, or build the part and check it instead."
          : "Next: use it to size the model, then build it.",
      ]);
    },
  );

  const renderTool = server.registerTool(
    "render",
    {
      title: "Draw the part",
      description:
        "Draws the part from the latest build as PNG images, for models that accept images. Give named views " +
        "(front, right, back, left, top, bottom, isometric) or angles, and optionally a section cut across x, y or z " +
        "at a position in mm, which removes the side nearer the viewer. Up to 6 images. Build first.",
      inputSchema: z.object({
        views: z
          .array(
            z.union([
              z.enum(Object.keys(VIEWS) as [string, ...string[]]),
              z.object({ azimuthDeg: z.number(), elevationDeg: z.number().min(-90).max(90) }),
            ]),
          )
          .min(1)
          .max(6)
          .optional(),
        section: z.object({ axis: z.enum(["x", "y", "z"]), positionMm: z.number() }).optional(),
        widthPx: z.number().int().min(64).max(MAX_IMAGE_PX).optional(),
        heightPx: z.number().int().min(64).max(MAX_IMAGE_PX).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ views, section, widthPx, heightPx }, context) => {
      const chosen = (views ?? ["isometric"]).map((view) =>
        typeof view === "string" ? (VIEWS[view] as RenderView) : view,
      );
      const request = {
        views: chosen,
        ...(section ? { section } : {}),
        widthPx: widthPx ?? 800,
        heightPx: heightPx ?? 600,
      };
      const result = await core.render(request, context.mcpReq.signal);
      if (!result.ok)
        return reply([result.message, "Next: build the part, or choose other views, then draw it again."], true);
      const cut = section ? `, cut across ${section.axis} at ${section.positionMm} mm` : "";
      const content: CallToolResult["content"] = [{ type: "text", text: printable(describePart(result.part)) }];
      for (const image of result.images) {
        const { azimuthDeg, elevationDeg } = image.view;
        content.push({
          type: "text",
          text: `Azimuth ${azimuthDeg}°, elevation ${elevationDeg}°${cut}. ${formatNumber(image.mmPerPixel)} mm per pixel.`,
        });
        content.push({ type: "image", data: Buffer.from(image.png).toString("base64"), mimeType: "image/png" });
      }
      content.push({
        type: "text",
        text: "These show the shape only. Next: change the model if something looks wrong, and build again.",
      });
      return { content };
    },
  );

  if (guided) {
    // The same server, so that every rule above still holds. It goes without the tools that need C#, and without some
    // that only help: a small model has little room for their descriptions, and chooses better from fewer.
    for (const tool of [
      readDocsTool,
      writeModelTool,
      buildTool,
      setParamsTool,
      keepConceptTool,
      compareTool,
      estimateTool,
      renderTool,
    ])
      tool.remove();
    readProjectTool.update({
      description:
        "Shows the part's pieces, and requirements.yaml with whether the user approved it. Call this first, and again if the user may have changed something.",
      paramsSchema: z.object({}),
    });
    proposeTool.update({
      description:
        "Proposes a new requirements.yaml. Give the whole file as text, and say why as reason. Call requirements_format first. Nothing changes until the user approves it in Patina: no tool can approve it.",
    });
    // Without the parameters, which only a model in C# has.
    checkTool.update({
      description:
        "Builds the part and checks it against the approved requirements. Patina's code decides every result. Leave voxelSizeMm out at first. At the end, check with 0.25. It saves nothing.",
      paramsSchema: z.object({ voxelSizeMm: z.number().positive().max(100).optional() }),
    });
    registerGuided(server, project, requirements, (work) => {
      const mine = writing.then(work);
      writing = mine.catch(() => {});
      return mine;
    });
  }
  if (fixedRequirements) {
    proposeTool.remove();
    // There are no saved versions there either. The guided mode has no such tool anyway.
    if (!guided) compareTool.remove();
  }

  return server;
}

/** Says which part the images show, so that an agent can't mistake an old part for the one it just checked. */
export function describePart(part: DrawnPart | undefined): string {
  if (!part)
    return "Patina has no record of which build made this part, so it may be out of date. Build or check again to be sure.";
  const size = part.sizeMm.map((length) => length.toFixed(1)).join(" × ");
  const values = part.parameters.map((it) => `${it.name}=${it.value}`).join(" ");
  const lines = [
    `This is the part from the last ${part.from}, at ${part.voxelSizeMm} mm voxels: ${size} mm${values ? `, ${values}` : ""}.`,
  ];
  if (part.changedFrom.length)
    lines.push(
      `It may not be the current part: ${part.changedFrom.join(" and ")} no longer ${part.changedFrom.length > 1 ? "match" : "matches"} it. Build or check again to draw the current part.`,
    );
  return lines.join(" ");
}

/** Four significant figures, without a trail of zeros. */
const formatNumber = (value: number) => String(Number(value.toPrecision(4)));
const withUnit = (value: number, unit: string) => `${formatNumber(value)}${unit && ` ${unit}`}`;

/** Sends a progress notification for each stage, when the client asked for them, and while it waits for its turn. */
function progress(context: ServerContext) {
  const token = context.mcpReq._meta?.progressToken;
  const order: Stage[] = ["compile", "build", "measure"];
  // MCP allows progress only to go up, so the stages of a second build count on from the first, and all of them from the waits.
  let before = 0;
  let last = -1;
  let waits = 0;
  const send = (index: number, message: string) => {
    if (token === undefined) return;
    const done = waits + before;
    const notification = {
      method: "notifications/progress" as const,
      params: { progressToken: token, progress: done + index, total: done + order.length, message },
    };
    // Progress is a courtesy. A failed notification mustn't stop the build.
    context.mcpReq.notify(notification).catch(() => {});
  };
  return {
    onStage(stage: Stage, voxelSizeMm?: number) {
      const index = order.indexOf(stage);
      if (index <= last) before += order.length;
      last = index;
      const again = before > 0 && voxelSizeMm !== undefined ? ` again with ${voxelSizeMm} mm voxels` : "";
      send(index, `${STAGES[stage]}${again}…`);
    },
    onWait() {
      send(0, "Waiting for another agent's build…");
      waits++;
    },
  };
}

/**
 * Saved values that the worker named as the problem: in params.json, not overridden for this build, and named in the
 * message, as in 'no parameter called "Plate"' or 'Plate is 50 mm, but…'.
 */
function blamedSavedValues(message: string, saved: ParameterValues, overrides: ParameterValues): ParameterValues {
  const lines = message.split("\n");
  const named = (name: string) =>
    message.includes(`"${name}"`) || lines.some((line) => line.trimStart().startsWith(`${name} is `));
  return Object.fromEntries(Object.entries(saved).filter(([name]) => !Object.hasOwn(overrides, name) && named(name)));
}

/**
 * Each explanation says what would settle its result. This adds what to do about smaller voxels, which Patina has
 * already tried, and offers a finer check only once, so that the agent isn't sent round with ever smaller ones.
 */
/** What an agent could otherwise try for ever: a real screw hole is always held somewhere. */
const SIMULATED =
  "For a simulated one, use smaller voxels only if its explanation names a size. If its highest stress stays at the edge of a support or beside a corner after one change, stop there and tell the user that Patina can't confirm it.";

function nextWhenInconclusive(
  stopped: Stopped | undefined,
  askedMm: number,
  simulated: "none" | "some" | "all",
): string {
  const start = `Next: do what the explanation of each inconclusive result says.${simulated === "none" ? "" : ` ${SIMULATED}`}`;
  if (!stopped && simulated === "all") return `${start} Don't check again until something has changed.`;
  if (!stopped && simulated === "some")
    return `${start} Smaller voxels wouldn't settle the others, so don't check again until something has changed.`;
  if (!stopped) return `${start} Smaller voxels wouldn't settle it, so don't check again until something has changed.`;
  const size = `voxelSizeMm ${stopped.voxelSizeMm}`;
  const close = "If something is close to its limit, change the model so that it clearly meets it.";
  const ask = "ask the user whether to raise the limit in patina.yaml";
  const canTryOnce = askedMm >= FINE_VOXEL_MM;
  const exact = "Don't go on to smaller voxels: a part exactly at its limit can stay inconclusive at any size.";
  switch (stopped.why) {
    case "rebuilds":
      return `${start} ${close} ${canTryOnce ? `Otherwise, check once more with ${size}, which is slower.` : exact}`;
    case "time":
      return canTryOnce
        ? `${start} ${close} Otherwise, check once with ${size}, which then has the whole time limit to itself. If that runs out too, ${ask}.`
        : `${start} ${close} Otherwise, ${ask}. ${size} doesn't fit in it.`;
    case "memory":
      return `${start} ${close} Otherwise, ${ask}. Don't check again with ${size} before that, because it would fail the same way.`;
    case "failed":
      return `${start} ${close} Otherwise, correct what went wrong with ${size}, as described above. Ask the user before you change a limit in patina.yaml.`;
  }
}

/** How many of the inconclusive results that can be settled come from a simulation. */
function simulatedAmong({ results = [] }: Checked): "none" | "some" | "all" {
  const unsure = results
    .filter((it) => it.outcome === "inconclusive" && !isNeverDecided(it.requirement))
    .map((it) => isSimulated(it.requirement.check));
  return !unsure.includes(true) ? "none" : unsure.includes(false) ? "some" : "all";
}

/** How far off a wall or a gap can be read, in voxels. WidthErrorVoxels in PartChecks.cs, which a test compares. */
export const WIDTH_ERROR_VOXELS = 0.75;

/**
 * A width that the check can be sure of, for a limit in mm. At exactly the limit it never can, whatever the voxel size.
 * There is room for the error at the largest voxels that can pass a version, up to the next tenth of a millimetre.
 */
function clearOf(limitMm: number, voxelSizeMm: number): number {
  const room = WIDTH_ERROR_VOXELS * Math.max(voxelSizeMm, FINE_VOXEL_MM);
  return Math.ceil(Number(((limitMm + room) * 10).toFixed(6))) / 10;
}

/** With fewer voxels across the limit, thin places can be missed. LeastVoxelsAcross in PartChecks.cs, which a test compares. */
export const LEAST_VOXELS_ACROSS = 3;

/**
 * Whether a wall or a gap is so close to its limit that it has to change. Only with fine voxels, because larger ones can
 * read a good wall as too thin. With enough voxels across the limit, the worker asks for finer ones only for a real
 * wall or gap, never for a sharp edge, which more thickness doesn't settle.
 */
function isTooCloseToLimit({ requirement, outcome, values, voxelSizeMm, finerVoxelSizeMm }: CheckResult): boolean {
  if (requirement.check !== "min_wall" && requirement.check !== "min_gap") return false;
  const [width, least] = [values[0], requirement.min?.[0]];
  return (
    outcome === "inconclusive" &&
    width !== undefined &&
    least !== undefined &&
    finerVoxelSizeMm !== undefined &&
    voxelSizeMm <= FINE_VOXEL_MM &&
    least >= LEAST_VOXELS_ACROSS * voxelSizeMm &&
    width >= least - WIDTH_ERROR_VOXELS * voxelSizeMm
  );
}

/** Whether changing the model does help, although the result stays inconclusive. Advice only (decision 54). */
const missesUndecided = (result: CheckResult): boolean => comparedUndecided(result) === "misses";

/** Sizes for a bracket whose slope is what an overhang check is about. Undefined if the slope isn't too flat. */
function slopeFor({ requirement, outcome }: CheckResult, results: CheckResult[], pieces: Piece[]): string | undefined {
  const degrees = requirement.min?.[0];
  if (requirement.check !== "overhang_angle" || degrees === undefined) return undefined;
  if (outcome !== "fail" && outcome !== "inconclusive") return undefined;
  const walls = results.flatMap(({ requirement: { check, min }, voxelSizeMm }) =>
    check === "min_wall" && min?.[0] !== undefined ? [clearOf(min[0], voxelSizeMm)] : [],
  );
  return steeperSlope(pieces, degrees, Math.max(1, ...walls));
}

/** How to put a place where it has to be. The bracket marks all of its arm's top, whose middle is only halfway out. */
function distanceAdvice({ requirement, values }: CheckResult, pieces: Piece[]): string {
  const { region, from, along, min } = requirement;
  const short = (values[0] ?? 0) < (min?.[0] ?? 0);
  // Only outwards, because the middle of the arm is where it has to be the other two ways.
  const isWholeArm =
    along === "x" &&
    pieces.some((it) => it.name === "arm" && it.block === "plate" && (it.region === region || it.region === from));
  const move = `move the piece with ${region} ${short ? "away from" : "towards"} the one with ${from}, along ${along}.`;
  return `distance: ${move}${
    short && isWholeArm
      ? " The bracket marks the whole top of its arm, so the middle of that place is only halfway out. Put the bracket again without loadRegion and with armTop 1 mm lower than now. Then put a small plate with the region on the arm where the load really is, 1 mm into the arm and up to where the top was."
      : ""
  } If it doesn't fit, tell the user. Never mark another place instead.`;
}

/**
 * Which size to change, in the guided mode: for each failure, and for a wall or a gap that is too close to its limit to
 * be sure about. Advice only: the results above say what is true.
 *
 * @param pieces What the part is made of, so that sizes for a slope can be worked out.
 * @param up Which way is up when the part is printed. The sizes for a slope are only right for z.
 */
function whatToChange(results: CheckResult[], pieces: Piece[], up = "z"): string[] {
  const advice = results.flatMap((result) => {
    const { requirement, outcome, values, voxelSizeMm } = result;
    const { check, max } = requirement;
    if (check === "min_wall" || check === "min_gap") {
      const least = requirement.min?.[0];
      const close = isTooCloseToLimit(result);
      if (least === undefined || (outcome !== "fail" && !close)) return [];
      const enough = clearOf(least, voxelSizeMm);
      const why = close ? `a size of exactly ${least} mm can't be confirmed, even with smaller voxels. ` : "";
      return check === "min_wall"
        ? [
            `min_wall: ${why}Make wallThickness, armThickness and every other thickness at least ${enough} mm. If the thin place is beside a hole, move the hole or make it smaller, so that ${enough} mm is left.`,
          ]
        : [`min_gap: ${why}Make that gap or hole at least ${enough} mm wide.`];
    }
    const slope = up === "z" ? slopeFor(result, results, pieces) : undefined;
    if (slope) return [`overhang_angle: ${slope}`];
    if (outcome !== "fail") return [];
    const [value, limit] = [values[0], max?.[0]];
    if (check === "mass" && value && limit !== undefined && value > limit) {
      const less = Math.round((1 - limit / value) * 100) + 5;
      return [`mass: about ${less}% less material. Make armWidth ${less}% smaller, or the pieces thinner.`];
    }
    if (["safety_factor", "max_stress", "deflection", "stiffness"].includes(check))
      return [`${check}: make armThickness and armWidth larger, and wallThickness too.`];
    if (check === "min_frequency")
      return [
        "min_frequency: make reach shorter if the user's sizes allow it, or armThickness and wallThickness larger.",
      ];
    if (check === "buckling_factor")
      return ["buckling_factor: make the thinnest piece that the load presses on thicker, or shorter."];
    if (check === "size") return ["size: make reach, width or height fit the limit exactly."];
    if (check === "distance") return [distanceAdvice(result, pieces)];
    if (check === "overhang_angle" && up !== "z")
      return [
        `overhang_angle: the results above say where the flat place is. The part is printed with ${up} up, so put a slope under it that rises that way and is as wide as it.`,
      ];
    if (check === "overhang_angle")
      return [
        "overhang_angle: the results above say where the flat place is. If it is a slope, make it steeper, with a longer upright side or a shorter level one. If not, put a slope under it that is as wide as it.",
      ];
    if (check === "single_body") return ["single_body: move the loose piece so that it overlaps another by 1 mm."];
    return [];
  });
  return advice.length ? ["What would help:", ...new Set(advice.map((it) => `- ${it}`))] : [];
}

/** Checks that more material usually helps, and whose number says how far off it is. */
const STRENGTH = [
  "safety_factor",
  "max_stress",
  "deflection",
  "stiffness",
  "min_frequency",
  "buckling_factor",
  "fatigue_factor",
];
/** How many times its limit a safety factor has to read before it is worth a word. The number is often one that can't be trusted. */
const STRENGTH_TO_SPARE = 2;
/** How much of the allowed mass a part may use and still have room for more. */
const MASS_WITH_ROOM = 0.8;

/**
 * How far off each number is, and where there is room to change, so that an agent doesn't stop with a failure that it could
 * still fix (#288). Advice only: the results above say what is true, and the next check decides.
 */
function howFarOff(results: CheckResult[]): string[] {
  const numbers = results
    .filter(({ requirement: { check } }) => check === "mass" || STRENGTH.includes(check))
    .map((result) => {
      const { check, min, max } = result.requirement;
      // A simulated number at exactly its limit doesn't pass, so what to aim for is further.
      const spare = isSimulated(check) ? SIMULATION_SPARE : 1;
      const [least, most] = [min?.[0], max?.[0]];
      return {
        ...result,
        check,
        value: result.values?.[0],
        least,
        most,
        atLeast: least === undefined ? undefined : least * spare,
        atMost: most === undefined ? undefined : most / spare,
        why: spare > 1 ? ", because a pass needs 10% to spare" : "",
      };
    });
  type Numbered = (typeof numbers)[number];
  const isMass = ({ check }: Numbered) => check === "mass";
  const shown = (it: Numbered, value: number, limits: (number | undefined)[] = []) => {
    const scale = isMass(it) ? 1000 : 1;
    const beside = limits.flatMap((limit) => (limit === undefined ? [] : [limit * scale]));
    return `${shortNumber(value * scale, beside)}${isMass(it) ? " g" : ""}`;
  };
  /** A limit or what to aim for, which rounding must not make easier. */
  const exact = (it: Numbered, value: number) =>
    `${Number((value * (isMass(it) ? 1000 : 1)).toPrecision(6))}${isMass(it) ? " g" : ""}`;
  const percent = (share: number) => `${shortNumber(share * 100)}%`;

  const failed = numbers.filter((it) => it.outcome === "fail");
  const lines = failed.flatMap((it) => {
    const { check, value, least, most, atLeast, atMost, why } = it;
    if (!value || value < 0) return [];
    const now = `${check}: ${shown(it, value, [least, most])}`;
    if (atMost !== undefined && value > atMost)
      return [`${now} has to come down by ${percent(1 - atMost / value)}, to ${exact(it, atMost)}${why}.`];
    if (atLeast !== undefined && value < atLeast)
      return [`${now} has to go up by ${percent(atLeast / value - 1)}, to ${exact(it, atLeast)}${why}.`];
    return [];
  });

  const strengths = numbers.filter((it) => !isMass(it));
  const factors = strengths.filter((it) => it.check === "safety_factor");
  // One without a number, or with one that misses its limit, could only get worse with less material. One that Patina can't decide
  // yet, as with the stress from heat, counts only without a doubt about its number (decision 54).
  const holds = (it: Numbered) =>
    it.value !== undefined &&
    it.value >= (it.atLeast ?? -Infinity) &&
    it.value <= (it.atMost ?? Infinity) &&
    comparedUndecided(it) !== "doubted";
  const isStrong = ({ value = 0, least }: Numbered) => least !== undefined && value >= STRENGTH_TO_SPARE * least;
  const isTooHeavy = failed.some((it) => isMass(it) && (it.value ?? 0) > (it.most ?? Infinity));
  if (isTooHeavy && factors.length && factors.every(isStrong) && strengths.every(holds)) {
    const read = factors.map((it) => `${shown(it, it.value ?? 0)} where ${shown(it, it.least ?? 0)} is asked for`);
    lines.push(
      `There may be room to use less material: safety_factor reads ${read.join(", and ")}. That is a hint and not a result, so take material away where the stress is low, and check again.`,
    );
  }
  const mass = numbers.find((it) => isMass(it) && it.most !== undefined);
  const { value: heavy = 0, most: allowed = 0 } = mass ?? {};
  if (mass?.outcome === "pass" && heavy <= MASS_WITH_ROOM * allowed && failed.some((it) => !isMass(it)))
    lines.push(
      `There is room for more material: the part is ${shown(mass, heavy)}, and ${exact(mass, allowed)} is allowed.`,
    );
  return lines.length ? ["How far off it is:", ...lines.map((it) => `- ${it}`)] : [];
}

/** What another agent needs to hear, because it decides by itself when it is done. */
const GO_ON =
  "Go on like this while a check fails and the last change brought it closer. If three changes in a row don't help, stop and tell the user what is in the way.";
const NOT_FOR_STRESS =
  "But don't go on only for a simulated result that stays inconclusive at the edge of a support or beside a corner.";

function describeCheck(
  result: Checked,
  askedMm: number,
  command: string,
  pieces?: Piece[],
  up?: string,
  /** Nothing about the requirements can be proposed, so nothing asks for it. */
  isFixed = false,
): CallToolResult {
  const guided = pieces !== undefined;
  const lines = [result.described, "", result.summary, ...result.notes];
  if (result.regions.length)
    lines.push("Regions that the model marks, as Patina measured them:", ...result.regions.map((it) => `- ${it}`));
  if (result.fluids?.length)
    lines.push("Fluids that the model marks, as Patina measured their space:", ...result.fluids.map((it) => `- ${it}`));
  if (result.simulations?.length)
    lines.push(
      "What the simulation found on the whole part, to show where to change it. These aren't results:",
      ...result.simulations.map((it) => `- ${it}`),
    );
  if (result.progress?.lines.length)
    lines.push(`Since version ${result.progress.since}, saved last:`, ...result.progress.lines.map((it) => `- ${it}`));
  if (result.better)
    lines.push(
      `An earlier design did better, with a check at ${result.better.voxelSizeMm} mm voxels: ${result.better.summary} If this change didn't help, go back to that one with restore_best, and try something else.`,
    );
  // A small model takes the next two as its task, and forgets the part. The user sees both in Patina anyway.
  if (result.openRegions?.length && !guided && !isFixed) {
    lines.push(
      'The requirements let a model shrink or move these regions, although they carry a load, a support or heat. The results count, but never change one to get a better result. If they are where the user wants them, propose these lines under "regions" with propose_requirements, and tell the user why:',
      ...result.openRegions.map(({ name, limits }) => `- ${limits ?? `${name}, whose area couldn't be measured yet`}`),
    );
  }
  lines.push(`This is about the part built with ${result.voxelSizeMm} mm voxels, and no other.`);
  if (!result.notCovered && !guided && !isFixed)
    lines.push(
      'The approved requirements don\'t say what no check covers, such as where the holes are. Tell the user, and propose adding "not_covered" with propose_requirements.',
    );
  else if (result.notCovered?.length)
    lines.push(
      "",
      guided
        ? "No check covers these, whatever the results above say. Make sure that the pieces meet each one, and tell the user to look at them:"
        : "No check covers these, whatever the results above say. Look for each one with render, and tell the user if any is missing or has changed:",
      ...result.notCovered.map((need) => `- ${need}`),
      "",
    );
  if (result.log.trim()) lines.push("The model printed:", result.log.trimEnd());
  const has = (outcome: Checked["outcomes"][number]) => result.outcomes.includes(outcome);
  // Worked out here from the worker's outcomes, so that nothing passes unless every requirement did.
  const passed = result.outcomes.length > 0 && result.outcomes.every((outcome) => outcome === "pass");
  const unconfirmed = [...new Set(result.unconfirmed)].join(", ");
  const missed = [...new Set((result.results ?? []).filter(missesUndecided).map((it) => it.requirement.check))].join(
    ", ",
  );
  const widen = [...new Set((result.results ?? []).flatMap((it) => it.widen ?? []))].join(", ");
  const also = [
    ...(has("not_checked") ? ["Also tell the user which requirements Patina can't check yet."] : []),
    ...(unconfirmed
      ? [`Patina can't confirm ${unconfirmed} yet, whatever the part is like, so tell the user that too.`]
      : []),
    ...(missed ? [`But the number for ${missed} misses its limit, so change the model to bring it closer.`] : []),
    ...(widen
      ? [`But a pressure drop goes over its limit by an estimate of what ports lose, so make these wider: ${widen}.`]
      : []),
  ];
  const unchecked = also.map((it) => ` ${it}`).join("");
  const unsure = result.outcomes.filter((it) => it === "inconclusive").length > (result.unconfirmed?.length ?? 0);
  // Patina's own rule, decided by code when a version is saved: only a check this fine can pass one.
  const fine = result.voxelSizeMm <= FINE_VOXEL_MM;
  const results = result.results ?? [];
  const advice = pieces ? whatToChange(results, pieces, up) : [];
  const othersOpen = results.some(
    (it) =>
      it.outcome === "inconclusive" &&
      !isNeverDecided(it.requirement) &&
      !isTooCloseToLimit(it) &&
      !slopeFor(it, results, pieces ?? []),
  );
  if (passed && !fine)
    lines.push(
      `This can't pass a version: only a check at ${FINE_VOXEL_MM} mm voxels or finer can.`,
      `Next: check again with voxelSizeMm ${FINE_VOXEL_MM} to confirm. This saves nothing.`,
    );
  else if (passed)
    lines.push(
      `Next: this saves nothing. Ask the user to choose "Save a version" in Patina's window, ${
        result.voxelSizeMm < FINE_VOXEL_MM
          ? `which starts with ${FINE_VOXEL_MM} mm voxels and goes finer only as far as a result asks`
          : 'with "Check it finely" ticked'
      }, or to save this version with "${command} save ${voxelOptions(askedMm, result.voxelSizeMm)}" in a terminal${
        askedMm > result.voxelSizeMm || result.voxelSizeMm < FINE_VOXEL_MM ? ", which does the same as this check" : ""
      }. Patina decides then whether the version passed.`,
    );
  else if (has("fail"))
    lines.push(
      ...(guided ? advice : howFarOff(results)),
      guided
        ? `Next: put the pieces that must change again, with new sizes, to fix what failed, using the numbers above, then check again.${unchecked}`
        : `Next: change the model or parameters to fix what failed, using the numbers above, then check again. ${GO_ON}${simulatedAmong(result) === "none" ? "" : ` ${NOT_FOR_STRESS}`}${unchecked}`,
    );
  else if (advice.length)
    lines.push(
      ...advice,
      `Next: put those pieces again with these sizes, then check again.${othersOpen ? ` For the other inconclusive results, do what their explanations say.${simulatedAmong(result) === "none" ? "" : ` ${SIMULATED}`}` : ""}${unchecked}`,
    );
  else if (unsure) lines.push(`${nextWhenInconclusive(result.stopped, askedMm, simulatedAmong(result))}${unchecked}`);
  else if (widen)
    lines.push(
      `Next: a pressure drop goes over its limit by an estimate of what ports and headers lose. Make these wider, then check again: ${widen}.${missed ? ` The number for ${missed} misses its limit too, so bring it closer.` : ""} It stays inconclusive even then, because Patina can't confirm ${unconfirmed || "it"} yet, so tell the user that and what the estimate says.${has("not_checked") ? " Also tell the user which requirements Patina can't check yet." : ""}`,
    );
  else if (missed)
    lines.push(
      `Next: the number for ${missed} misses its limit, so ${guided ? "put pieces again with other sizes" : "change the model"} to bring it closer, then check again. It stays inconclusive even within its limit, because Patina can't confirm ${unconfirmed || missed} yet, so tell the user that. If changes no longer bring it closer, stop and tell the user what the results above say.${has("not_checked") ? " Also tell the user which requirements Patina can't check yet." : ""}`,
    );
  else if (unconfirmed)
    lines.push(
      `Next: tell the user that Patina can't confirm ${unconfirmed} yet, whatever the part is like, and what the results above say. They need another way to confirm it. Don't change the model or the voxel size only to settle this: nothing can yet.${has("not_checked") ? " Also tell the user which requirements Patina can't check yet." : ""}`,
    );
  else if (has("not_checked"))
    lines.push("Next: tell the user which requirements Patina can't check yet. They need another way to confirm them.");
  else lines.push("Next: there was nothing to check. Ask the user what the part has to meet.");
  return reply(lines);
}

/** The next step in the guided mode, where the model never sees the code. */
function nextForPieces(result: BuildFailed): string[] {
  if (result.kind === "unapproved" || result.kind === "requirements") return nextAfterFailure(result, {}, {});
  if (result.kind === "invalid_fluids")
    return [
      "Next: tell the user that you can't make a part with fluids in it from these pieces, and that requirements.yaml names some.",
    ];
  if (result.kind === "missing_region")
    return ['Next: put the piece that has this surface again, with "region" set to that name. Then check again.'];
  return ["Next: put the piece that this is about again, with sizes that fit. Then check again."];
}

/** The next step for a failed build, which depends on why it failed. */
function nextAfterFailure(
  result: BuildFailed,
  saved: ParameterValues,
  overrides: ParameterValues,
  isFixed = false,
): string[] {
  /** For a part that can't have what the requirements name. */
  const otherwise = (what: string) =>
    isFixed
      ? `The part has to have every ${what} that requirements.yaml names, because nobody can change that now.`
      : `If the part can't have ${what === "region" ? "a region" : "a fluid or an opening"} that requirements.yaml names, propose a change to the requirements.`;
  if (result.kind === "unapproved")
    return [
      "Next: tell the user, and ask them to approve or undo that change in Patina's desktop app. Don't edit requirements.yaml yourself: only the user can change it.",
    ];
  if (result.kind === "requirements")
    return [
      "Next: suggest requirements with propose_requirements and ask the user to approve them. Don't edit requirements.yaml yourself: only the user can change it.",
    ];
  if (result.kind === "compile") {
    if (result.codes.includes("PATINA006"))
      return ['Next: use only what a model may use, which read_docs "template" lists. Then build again.'];
    if (result.codes.length && result.codes.every((code) => code === "PATINA009"))
      return ["Next: write these lines as the message says, with write_model. Then build again."];
    if (result.codes.length && result.codes.every((code) => code.startsWith("PATINA")))
      return [
        'Next: follow the rules for IDesign, [MaxSize], [Param], Regions and Fluids in read_docs "template", then build again.',
      ];
    return ["Next: fix these lines with write_model, using read_docs to find the real PicoGK names, then build again."];
  }
  if (result.kind === "missing_region")
    return [
      `Next: correct the marks in Build as the message says, using the faces that building blocks give, as read_docs "blocks" shows, then build again. ${otherwise("region")} Don't mark some other place to get past this.`,
    ];
  if (result.kind === "invalid_fluids")
    return [
      `Next: correct the channels or the marks in Build as the message says, as read_docs "blocks" shows, then build again. ${otherwise("fluid and opening")} Don't shrink a fluid's space or mark another place to get past this.`,
    ];
  if (result.kind === "invalid_parameter") {
    const blamed = blamedSavedValues(result.message, saved, overrides);
    if (Object.keys(blamed).length)
      return [
        `This value comes from params.json: ${valuesText(blamed)}.`,
        "Next: change it with set_params, or set it to null to use the model's default, then build again.",
      ];
  }
  const voxels = result.message.includes("use voxels of") ? " voxelSizeMm sets the size of the voxels." : "";
  return [`Next: change the model or its parameters as the message says, then build again.${voxels}`];
}

function describeBuild(
  result: Built | BuildFailed,
  saved: ParameterValues,
  overrides: ParameterValues,
  isFixed: boolean,
): CallToolResult {
  if (!result.ok) return reply([result.message, ...nextAfterFailure(result, saved, overrides, isFixed)], true);
  const size = result.sizeMm.map((length) => length.toFixed(1)).join(" × ");
  const values = result.parameters.map((it) => `${it.name}=${it.value}`);
  const lines = [
    `Built ${result.file} at ${result.voxelSizeMm} mm voxels in ${result.seconds.toFixed(1)} s.`,
    `Volume      ${result.volumeMm3.toFixed(1)} mm³`,
    `Size        ${size} mm`,
    ...(values.length ? [`Parameters  ${values.join(" ")}`] : []),
    ...result.regions.map((region) => `Region      ${region}`),
    ...(result.fluids ?? []).map((fluid) => `Fluid       ${fluid}`),
    `Part        ${result.stlPath}`,
  ];
  if (result.log.trim()) lines.push("The model printed:", result.log.trimEnd());
  lines.push(
    NOT_CHECKED,
    "Next: check it against the requirements with check, or change the model or parameters and build again.",
  );
  return reply(lines);
}

/** Which way is up when the part is printed, in words, as the approved requirements say. "z" if they don't. */
async function printedUp(store: RequirementsStore): Promise<string> {
  const parsed = parseRequirements(await store.readApproved().catch(() => ""), store.options);
  return describeDirection((parsed.ok && parsed.value.buildDirection) || [0, 0, 1]);
}

/** The regions that the approved requirements name, so that a missing one is noticed before a build. */
async function regionsNeeded(store: RequirementsStore): Promise<string[]> {
  const text = await store.readApproved().catch(() => "");
  const parsed = parseRequirements(text, store.options);
  if (!parsed.ok) return [];
  const { loads, supports, carries, heat, requirements } = parsed.value;
  const named = [...loads, ...supports, ...(carries ?? []), ...(heat ?? []), ...requirements].flatMap(
    (it) => it.region ?? [],
  );
  return [...new Set([...named, ...requirements.flatMap((it) => it.from ?? [])])];
}

function registerGuided(
  server: McpServer,
  project: string,
  requirements: RequirementsStore,
  oneAtATime: <T>(work: () => Promise<T>) => Promise<T>,
) {
  const described = async (what: string, pieces: Piece[]) => {
    const lines = describePieces(pieces, await regionsNeeded(requirements));
    const next = lines.some((it) => it.startsWith("To correct first"))
      ? "Next: correct that, then check."
      : "Next: put the other pieces that the part needs, or check it if it is complete.";
    return reply([what, ...lines, "Nothing is checked yet, so this is not a pass.", next]);
  };
  server.registerTool(
    "put_bracket",
    {
      title: "Put a bracket",
      description: BRACKET.about,
      inputSchema: BRACKET.input,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (given: Bracket) =>
      answer(async () => {
        const { pieces, notes } = await oneAtATime(() => putBracket(project, given));
        return described(["Put the bracket.", ...notes].join("\n"), pieces);
      }),
  );
  for (const block of Object.keys(BLOCKS) as Block[]) {
    const { about, input } = BLOCKS[block];
    server.registerTool(
      `put_${block}`,
      {
        title: `Put a ${block}`,
        description: about,
        inputSchema: input as z.ZodObject,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      (given: Record<string, unknown>) =>
        answer(async () => {
          const piece = { block, ...given } as Piece;
          return described(`Put ${piece.name}.`, await oneAtATime(() => putPiece(project, piece)));
        }),
    );
  }
  server.registerTool(
    "remove_piece",
    {
      title: "Remove a piece",
      description: "Takes one piece out of the part, by its name.",
      inputSchema: z.object({ name: z.string().max(100) }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ name }) => answer(async () => described(`Removed ${name}.`, await oneAtATime(() => removePiece(project, name)))),
  );
  server.registerTool(
    "requirements_format",
    {
      title: "How requirements are written",
      description:
        "Shows how requirements.yaml is written, with an example and every check. Call it before propose_requirements.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () =>
      reply([
        requirementsGuide(materialIds()),
        "",
        "Next: propose the requirements that the user's request needs, with propose_requirements.",
      ]),
  );
}
