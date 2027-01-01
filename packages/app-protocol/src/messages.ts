// The messages between Patina's interfaces and its core (#50). The desktop app starts the core with "patina serve" and
// talks to it over standard input and output: JSON-RPC 2.0, one message per line, so no network port is opened. This
// file is the only definition. The core checks every request against it, and the app every answer.
import { z } from "zod";

/** Raise it whenever a message changes. The first message carries it, and a mismatch is refused. */
export const APP_PROTOCOL_VERSION = 9;

/** Which colour a label gets. The label itself always says the same in words, with an icon. */
export const Mark = z.enum(["pass", "fail", "doubt", "none"]);
export type Mark = z.infer<typeof Mark>;

/** How a result was found, for the requirements panel (#54). */
export const ResultFacts = z.object({
  method: z.string(),
  voxelSizeMm: z.number(),
  /** Where the requirement's limit came from, as requirements.yaml says. */
  source: z.string().optional(),
});
export type ResultFacts = z.infer<typeof ResultFacts>;

/** A place on the part that a result is about, in mm. Only for showing it. */
export const ResultPlace = z.object({
  atMm: z.tuple([z.number(), z.number(), z.number()]),
  radiusMm: z.number().nonnegative(),
});
export type ResultPlace = z.infer<typeof ResultPlace>;

export const Row = z.object({
  mark: Mark,
  label: z.string(),
  text: z.string(),
  detail: z.string().optional(),
  /** Set on a row of the versions, so that the person can open it. */
  version: z.number().int().positive().optional(),
  /** Set on a requirement's row when it has a result. */
  facts: ResultFacts.optional(),
  /** Where its problem or doubt is, the worst first, when the check knows. */
  places: z.array(ResultPlace).max(5).optional(),
  /** The same in parts, for the window (#235). `text` has every digit, and `value` is rounded. */
  short: z
    .object({
      /** In plain words, such as "Thinnest wall". */
      name: z.string(),
      value: z.string().optional(),
      limit: z.string().optional(),
      /** What the check asks, and what a pass doesn't tell. */
      asks: z.string().optional(),
      misses: z.string().optional(),
    })
    .optional(),
  /** When a version was saved, and its note. */
  at: z.iso.datetime().optional(),
  note: z.string().optional(),
});
export type Row = z.infer<typeof Row>;

/** The four steps from an idea to a saved version (#235). At most one is "now", which is what to do next. */
export const GuideStep = z.object({
  step: z.enum(["describe", "approve", "check", "save"]),
  state: z.enum(["done", "now", "later"]),
  /** What to do, or what was done, in the core's words. */
  text: z.string(),
});
export type GuideStep = z.infer<typeof GuideStep>;

/** Which part the window shows when nobody chose another: the last one built, or a version saved after it. */
export const ShownPart = z.object({
  /** Changes when the part does, so that the window fetches it again. */
  key: z.string(),
  /** Set when it is a saved version's. */
  version: z.number().int().positive().optional(),
  /** Such as "Latest check" or "Version 3". */
  label: z.string(),
  voxelSizeMm: z.number(),
  at: z.iso.datetime().optional(),
  /** Why it may not be the part that the results or the project's files are about. */
  doubt: z.string().optional(),
});
export type ShownPart = z.infer<typeof ShownPart>;

/** What the panels show, decided word for word by the core. The same as the terminal app's. */
export const ProjectView = z.object({
  waiting: z.number().int().nonnegative(),
  notes: z.array(
    z.object({
      mark: Mark,
      text: z.string(),
      /** Says when and how the part was checked, which `standing` says too, so the window needs only one of them. */
      standing: z.literal(true).optional(),
    }),
  ),
  requirements: z.array(Row),
  versions: z.array(Row),
  guide: z.array(GuideStep).max(4),
  /** How the requirements stand, such as "3 of 4 passed". Missing without a check that still counts. */
  standing: z.object({ mark: Mark, text: z.string(), at: z.iso.datetime(), voxelSizeMm: z.number() }).optional(),
  part: ShownPart.optional(),
  /** Whether requirements.yaml is the file the person approved. */
  approved: z.literal(true).optional(),
  /** Set when there is no model to build, so that nothing offers to check it. */
  noModel: z.literal(true).optional(),
  /** What an agent is building or checking now. Only for showing: any program could have written it. */
  agent: z.string().optional(),
});
export type ProjectView = z.infer<typeof ProjectView>;

/**
 * What the person may decide through the core. Never approval (decision 36): anything with a shell can start
 * "patina serve" and write to it, so the window writes an approval itself, from a plan that the shell asks for.
 */
export const Choice = z.enum(["reject", "skip"]);
export type Choice = z.infer<typeof Choice>;

export const ReviewList = z.union([
  z.object({
    steps: z.array(z.object({ id: z.number().int().nonnegative(), title: z.string() })),
    afterApproval: z.string(),
  }),
  z.object({ problem: z.string() }),
]);
export type ReviewList = z.infer<typeof ReviewList>;

/** One thing that a proposal changes, as the review marks it. */
export const ReviewChange = z.object({
  /** Whether a part would find the new requirements easier or harder to pass, or that nobody can tell. */
  direction: z.enum(["looser", "stricter", "unclear"]).optional(),
  description: z.string(),
});
export type ReviewChange = z.infer<typeof ReviewChange>;

export const ReviewLook = z.object({
  text: z.string(),
  choices: z.array(Choice),
  /** The same in parts, for the window (#235). Missing for a proposal that can't be read. */
  parts: z
    .object({
      /** Who suggests it, why, and when. Missing for a file changed outside Patina. */
      by: z.string().optional(),
      reason: z.string().optional(),
      at: z.string().optional(),
      /** What to know before anything else, such as that the file changed outside Patina. */
      about: z.array(z.string()).max(10),
      /** Undefined when Patina can't tell what changed. Empty when only comments or layout did. */
      changes: z.array(ReviewChange).max(1_000).optional(),
      /** The whole file as it would be. */
      file: z.string(),
    })
    .optional(),
  /** What the window's own Approve needs: which change, and the hash of the text shown. Nothing here approves it. */
  approve: z.object({ target: z.string().max(100), textHash: z.string().regex(/^[0-9a-f]{64}$/) }).optional(),
});
export type ReviewLook = z.infer<typeof ReviewLook>;

export const Decided = z.object({ message: z.string(), failed: z.boolean(), approved: z.boolean() });
export type Decided = z.infer<typeof Decided>;

/** The part's requirements file as it stands, and whether it is the one last approved. */
export const RequirementsFile = z.object({
  text: z.string(),
  exists: z.boolean(),
  approved: z.boolean(),
});
export type RequirementsFile = z.infer<typeof RequirementsFile>;

const Answered = z.union([z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), problem: z.string() })]);

/** One limit as a number in a form. `about` says which load or region it is for. */
export const LimitForm = z.object({
  index: z.number().int().nonnegative(),
  name: z.string(),
  asks: z.string(),
  about: z.string().optional(),
  unit: z.string(),
  fields: z
    .array(
      z.object({
        field: z.enum(["min", "max", "count"]),
        axis: z.number().int().min(0).max(2).optional(),
        /** Such as "at most", or "x". */
        label: z.string(),
        value: z.number(),
      }),
    )
    .max(9),
});
export type LimitForm = z.infer<typeof LimitForm>;

/** Where a conversation's messages go. The core writes every word. */
export const ChatModel = z.object({
  id: z.string().max(200),
  provider: z.string(),
  /** Empty for a note about the provider, such as that it has no key yet. */
  model: z.string(),
  detail: z.string(),
  /** Why it can't be picked. */
  unavailable: z.string().optional(),
  /** Whether its replies cost money that a limit can hold. */
  priced: z.boolean(),
});
export type ChatModel = z.infer<typeof ChatModel>;

/** One thing in a conversation. Only "you" is the person's, and only "patina" is Patina's own words. */
export const ChatItem = z.union([
  z.object({ kind: z.enum(["you", "agent", "reviewer", "patina"]), text: z.string() }),
  z.object({
    kind: z.literal("step"),
    /** In plain words, such as "Write the model". */
    title: z.string(),
    status: z.enum(["running", "done", "failed", "stopped"]),
    /** What the tool was asked, and what it answered. */
    asked: z.string().optional(),
    result: z.string().optional(),
  }),
]);
export type ChatItem = z.infer<typeof ChatItem>;

export const ChatOpened = z.union([
  z.object({
    session: z.number().int().positive(),
    model: z.string(),
    /** Whether the model runs on this computer, and where the messages go, to be read before the first one. */
    local: z.boolean(),
    goes: z.array(z.string()).max(20),
    items: z.array(ChatItem),
    spent: z.string(),
  }),
  z.object({ problem: z.string() }),
]);
export type ChatOpened = z.infer<typeof ChatOpened>;

/** What happens in the conversation, as it happens. `session` says in which, so that a late one can't land in another. */
export const ChatEvent = z.object({
  session: z.number().int().positive(),
  event: z.union([
    /** Part of a reply. The whole of it follows as an "item", unless the model fails or is stopped. */
    z.object({ type: z.literal("words"), text: z.string() }),
    z.object({ type: z.literal("item"), item: ChatItem }),
    /** What the running step is doing now. */
    z.object({ type: z.literal("progress"), text: z.string() }),
    z.object({
      type: z.literal("stepped"),
      status: z.enum(["done", "failed", "stopped"]),
      result: z.string(),
    }),
    /** The turn has ended. `message` is Patina's own words, when there is something to say about why. */
    z.object({ type: z.literal("ended"), message: z.string().optional(), spent: z.string() }),
  ]),
});
export type ChatEvent = z.infer<typeof ChatEvent>;

/** The part's triangles, sent in pieces. A large part is simplified first, which `cellMm` says. */
export const PartMesh = z.union([
  z.object({
    id: z.string().max(100),
    triangles: z.number().int().nonnegative(),
    /** How many pieces "part.chunk" gives, each little-endian 32-bit floats, nine for each triangle, in base64. */
    chunks: z.number().int().nonnegative(),
    min: z.tuple([z.number(), z.number(), z.number()]),
    max: z.tuple([z.number(), z.number(), z.number()]),
    /** Set when the part was simplified for showing: the size of the cubes its corners were merged in, in mm. */
    cellMm: z.number().positive().optional(),
    /** The triangles in the part's own file, before it was simplified. */
    fullTriangles: z.number().int().nonnegative(),
    /**
     * Each simulated load's stress on the triangles shown (#57), fetched like the mesh: for each triangle a little-endian
     * 32-bit float in MPa, NaN where it couldn't be read, then for each a byte, 1 where it can't be trusted. Only a picture.
     */
    stress: z
      .array(
        z.object({
          load: z.string(),
          highestMpa: z.number(),
          id: z.string().max(100),
          chunks: z.number().int().nonnegative(),
        }),
      )
      .max(100),
    /**
     * The temperature on the triangles shown, from the heat in requirements.yaml (#57), fetched and laid out like the stress,
     * in °C. Missing if the heat wasn't simulated. Only a picture.
     */
    temperature: z
      .object({
        lowestCelsius: z.number(),
        highestCelsius: z.number(),
        id: z.string().max(100),
        chunks: z.number().int().nonnegative(),
      })
      .optional(),
    /**
     * How far a scan of the printed part lies outwards (positive) or inwards on the triangles shown, in mm (#270), laid out
     * like the stress. The byte is 1 where the scan has nothing. Never a result.
     */
    scan: z
      .object({
        /** How far the colours go to each side. */
        scaleMm: z.number().positive(),
        id: z.string().max(100),
        chunks: z.number().int().nonnegative(),
      })
      .optional(),
  }),
  z.object({ problem: z.string() }),
]);
export type PartMesh = z.infer<typeof PartMesh>;

/** A field marked [Param], as a slider (#55): its value in the part on screen, and the one in params.json. */
export const Slider = z.object({
  name: z.string().max(200),
  label: z.string().max(500),
  unit: z.string().max(50).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  default: z.number(),
  value: z.number(),
  saved: z.number(),
  /** The value that the latest check tried, when it isn't saved. */
  trying: z.number().optional(),
});
export type Slider = z.infer<typeof Slider>;

/** Slow work the window can start: a rough build while a slider moves, a check, saving a version, or looking for lighter sizes. */
export const WorkKind = z.enum(["preview", "check", "save", "optimise", "explore", "show", "use"]);
export type WorkKind = z.infer<typeof WorkKind>;

/** What a search for lighter sizes may try (#259). The sizes that it doesn't name stay as they are. */
export const SearchAsked = z.object({
  limits: z.record(z.string().max(200), z.object({ min: z.number().finite(), max: z.number().finite() })),
  trials: z.number().int().min(2).max(10_000),
  minutes: z.number().positive().max(10_080),
});
export type SearchAsked = z.infer<typeof SearchAsked>;

/** One design that a search tried. "Good" says only that it is worth building again with fine voxels, never that it passed. */
export const Trial = z.object({
  number: z.number().int().positive(),
  sizes: z.array(z.object({ name: z.string(), value: z.number() })).max(500),
  /** Missing if the design couldn't be built. */
  volumeMm3: z.number().optional(),
  good: z.boolean(),
  /** In words, with what it misses. */
  text: z.string(),
});
export type Trial = z.infer<typeof Trial>;

/** A shape that can be compared (#79). 0 is the project's own design, and the others were kept by an agent. */
export const Shape = z.object({
  id: z.number().int().nonnegative(),
  name: z.string(),
  idea: z.string().optional(),
});
export type Shape = z.infer<typeof Shape>;

/** How many shapes the person can ask an agent for at once. */
export const MOST_ASKED_SHAPES = 5;

/** What the person asks an agent, in Patina's chat or their own. They read it before it is sent. */
export function askForShapes(count: number, wishes: string): string {
  const more = wishes.trim();
  return [
    `Make ${count} shapes for this part, so that I can compare them. Each has to carry the load in a really different way, not be the same shape with other sizes.`,
    "If there is a design already, build it and keep it first, as one of them.",
    "Check each shape, then keep it with Patina's keep_concept tool under a short name of its own. Give its size parameters wide limits, because Patina tries other sizes by itself afterwards.",
    ...(more ? [`What matters to me: ${more}`] : []),
  ].join(" ");
}

/** What one of several agents should make (#265). The model suggests it, and the person settles it. */
export const ShapeIdea = z.object({ name: z.string().max(60), idea: z.string().max(300) });
export type ShapeIdea = z.infer<typeof ShapeIdea>;

/** One of the agents that Patina started, each for a shape of its own (#265). */
export const AgentAtWork = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  idea: z.string(),
  /** "kept" says only that there is a shape to compare, never that it passed. "none" ended without one. */
  status: z.enum(["waiting", "working", "kept", "none", "stopped", "failed"]),
  /** The last ones only. */
  steps: z.array(z.object({ title: z.string(), status: z.enum(["running", "done", "failed", "stopped"]) })).max(100),
  /** What the running step does now. */
  doing: z.string().optional(),
  /** What the agent wrote last. Its words, never Patina's. */
  words: z.string().optional(),
  /** Why it ended without a shape, in Patina's words. */
  message: z.string().optional(),
  /** The shape that it kept. */
  shape: z.number().int().positive().optional(),
});
export type AgentAtWork = z.infer<typeof AgentAtWork>;

export const AgentsState = z.object({
  running: z.boolean(),
  agents: z.array(AgentAtWork).max(MOST_ASKED_SHAPES),
  /** By all of them together, with the request for ideas. */
  spent: z.string(),
});
export type AgentsState = z.infer<typeof AgentsState>;

/** The number that mass is compared with, one of the approved requirements. */
export const Goal = z.object({
  index: z.number().int().nonnegative(),
  check: z.string(),
  name: z.string(),
  unit: z.string(),
  isMore: z.boolean(),
});
export type Goal = z.infer<typeof Goal>;

/** Which shapes to compare, by what, and how long. */
export const ExploreAsked = z.object({
  shapes: z.array(z.number().int().nonnegative()).min(1).max(9),
  trials: z.number().int().min(2).max(10_000),
  minutes: z.number().positive().max(10_080),
  goal: z.object({ check: z.string().max(100), index: z.number().int().nonnegative() }).optional(),
});
export type ExploreAsked = z.infer<typeof ExploreAsked>;

/** One design on the plot. An estimate, never a result (row 60 in docs/decisions.md). */
export const Point = z.object({
  number: z.number().int().positive(),
  shape: z.number().int().nonnegative(),
  sizes: z
    .array(z.object({ name: z.string(), label: z.string().optional(), unit: z.string().optional(), value: z.number() }))
    .max(500),
  /** Missing if it couldn't be built. */
  volumeMm3: z.number().optional(),
  goal: z.number().optional(),
  good: z.boolean(),
  text: z.string(),
});
export type Point = z.infer<typeof Point>;

/** What the plot is of, once the shapes were built for the first time. */
export const Plot = z.object({
  goal: Goal,
  goals: z.array(Goal).max(500),
  /** To make a mass of a volume. Missing if the material's density isn't known. */
  gramsPerMm3: z.number().positive().optional(),
  voxelSizeMm: z.number().positive(),
});
export type Plot = z.infer<typeof Plot>;

/** What came of a comparison: the designs that no other one beats, the lightest first. */
export const ExploredShapes = z.object({
  best: z.array(z.number().int().positive()).max(10_000),
  shapes: z
    .array(
      z.object({
        id: z.number().int().nonnegative(),
        name: z.string(),
        tried: z.number().int().nonnegative(),
        beaten: z.boolean(),
        problem: z.string().optional(),
      }),
    )
    .max(9),
  /** What it is about, as "shapes.read" gives it. With any other, its points say nothing any more. */
  about: z.string(),
});
export type ExploredShapes = z.infer<typeof ExploredShapes>;

/** The sizes that a search proposes. It is never a result: only saving a version gives one (row 56 in docs/decisions.md). */
export const Proposal = z.object({
  /** Whether every requirement passed in its last build. Otherwise some can't pass for any part yet, and `open` names them. */
  confirmed: z.boolean(),
  open: z.array(z.string()).max(500),
  /** Those that change. */
  sizes: z.array(z.object({ name: z.string(), was: z.number(), value: z.number() })).max(500),
  volumeMm3: z.object({ was: z.number().positive(), value: z.number().positive() }),
  /** False if the present design isn't good enough itself, so that this one may be heavier. Missing if it couldn't be judged. */
  presentHolds: z.boolean().optional(),
  voxelSizeMm: z.number().positive(),
  /** The state of the project that it is for, as "parameters.read" gives it. With any other, it says nothing any more. */
  about: z.string(),
});
export type Proposal = z.infer<typeof Proposal>;

/** What slow work is doing now, and the design that a search has just tried. */
export const WorkStage = z.object({
  id: z.number().int().positive(),
  kind: WorkKind,
  text: z.string(),
  trial: Trial.optional(),
  plot: Plot.optional(),
  point: Point.optional(),
});
export type WorkStage = z.infer<typeof WorkStage>;

/** How slow work ended: what it came to, or why it didn't finish, and whether smaller voxels could help with that. */
export const WorkDone = z.union([
  z.object({
    id: z.number().int().positive(),
    kind: WorkKind,
    ok: z.literal(true),
    text: z.string(),
    proposal: Proposal.optional(),
    explored: ExploredShapes.optional(),
    /** For "use": the design is in the project now, whatever its check came to. */
    used: z.literal(true).optional(),
  }),
  z.object({
    id: z.number().int().positive(),
    kind: WorkKind,
    ok: z.literal(false),
    problem: z.string(),
    finerHelps: z.literal(true).optional(),
    used: z.literal(true).optional(),
  }),
]);
export type WorkDone = z.infer<typeof WorkDone>;

/** A line of a model, as it changed between two versions, or how many unchanged lines were left out. */
export const DiffLine = z.union([
  z.object({ kind: z.enum(["same", "added", "removed"]), text: z.string().max(10_000) }),
  z.object({ kind: z.literal("skipped"), count: z.number().int().positive() }),
]);
export type DiffLine = z.infer<typeof DiffLine>;

/** Two saved versions side by side (#56), in the core's words. Each version passes only when every requirement does. */
export const VersionComparison = z.union([
  z.object({
    versions: z.tuple([Row, Row]),
    /** Each requirement with its result in each version, or none where that version didn't have it. */
    results: z.array(z.object({ requirement: z.string(), from: Row.optional(), to: Row.optional() })).max(500),
    parameters: z
      .array(z.object({ name: z.string(), from: z.number().optional(), to: z.number().optional() }))
      .max(500),
    /** The model's lines, or none when it is the same, or too large to compare line by line. */
    code: z.object({ changed: z.boolean(), lines: z.array(DiffLine).max(5_000).optional() }),
    /** What else changed, and why some numbers can't be compared fairly. */
    notes: z.array(z.string()).max(100),
  }),
  z.object({ problem: z.string() }),
]);
export type VersionComparison = z.infer<typeof VersionComparison>;

/** The person's defaults for new projects (#58). Any left out use Patina's own. */
export const Defaults = z.object({
  material: z.string().min(1).max(100).optional(),
  voxelMm: z.number().min(0.05).max(5).optional(),
  timeSeconds: z
    .number()
    .positive()
    .max(7 * 24 * 60 * 60)
    .optional(),
  memoryMb: z.number().min(256).max(1_048_576).optional(),
});
export type Defaults = z.infer<typeof Defaults>;

/** What the settings show: whether each way to a model is ready, and the defaults. Never a key or a token. */
export const SettingsView = z.object({
  claude: z.object({ installed: z.boolean(), connected: z.boolean() }),
  chatgpt: z.object({ signedIn: z.boolean() }),
  keys: z.array(z.object({ provider: z.string().max(50), label: z.string().max(100), kept: z.boolean() })).max(20),
  local: z.object({ reachable: z.boolean(), models: z.array(z.string().max(100)).max(100), url: z.string().max(200) }),
  defaults: Defaults,
  /** Patina's own, for any default the person hasn't set. */
  builtIn: z.object({ voxelMm: z.number(), timeSeconds: z.number(), memoryMb: z.number() }),
  materials: z.array(z.string().max(100)).max(500),
  /** False when this computer's keychain couldn't be read, so keys, sign-ins and defaults can't be kept. */
  keychain: z.boolean(),
});
export type SettingsView = z.infer<typeof SettingsView>;

/** Each request: what it takes and what it gives back. */
const Session = z.number().int().positive();

export const REQUESTS = {
  /** The first message. The core answers with its own version and the project it opened. */
  hello: {
    params: z.object({ version: z.number().int() }),
    result: z.object({ version: z.number().int(), project: z.string(), name: z.string() }),
  },
  /** The project as it is now. */
  "project.view": { params: z.object({}), result: ProjectView },
  /** Sends "project.changed" now and after every change, until "project.unwatch". */
  "project.watch": { params: z.object({}), result: z.object({}) },
  "project.unwatch": { params: z.object({}), result: z.object({}) },
  "requirements.read": { params: z.object({}), result: RequirementsFile },
  /**
   * The person's own edit, from the requirements panel. It becomes a proposal, which waits in the review like any other,
   * so that nothing here changes a requirement without the review.
   */
  "requirements.propose": {
    params: z.object({ text: z.string().max(200_000), reason: z.string().max(2_000) }),
    result: Answered,
  },
  /** Starts a review of what waits, and lists it. Each step is then looked at and decided by its id. */
  /** The approved limits as numbers in a form, or why only the whole file can be edited. */
  "limits.read": {
    params: z.object({}),
    result: z.union([
      z.object({ limits: z.array(LimitForm).max(500), textHash: z.string() }),
      z.object({ problem: z.string() }),
    ]),
  },
  /** The person's own limits. They become a proposal, as an edit of the whole file does. */
  "limits.propose": {
    params: z.object({
      /** Of the file that the form was made from, so that a number can't land in another file. */
      textHash: z.string().max(100),
      edits: z
        .array(
          z.object({
            index: z.number().int().nonnegative(),
            field: z.enum(["min", "max", "count"]),
            axis: z.number().int().min(0).max(2).optional(),
            value: z.number().finite(),
          }),
        )
        .min(1)
        .max(500),
      reason: z.string().max(2_000),
    }),
    result: Answered,
  },
  "review.list": { params: z.object({}), result: ReviewList },
  "review.look": {
    params: z.object({ id: z.number().int().nonnegative(), columns: z.number().int().min(20).max(400) }),
    result: ReviewLook,
  },
  "review.decide": {
    params: z.object({ id: z.number().int().nonnegative(), choice: Choice }),
    result: Decided,
  },
  /** The last part built, or a saved version's, ready to be fetched in pieces. Nothing in it is a result. */
  "part.mesh": {
    params: z.object({
      version: z.number().int().positive().optional(),
      /** The design that "show" built last instead, which isn't in the project. */
      shown: z.literal(true).optional(),
    }),
    result: PartMesh,
  },
  /** One piece of a mesh that "part.mesh" made ready. Only the latest few are kept. */
  "part.chunk": {
    params: z.object({ id: z.string().max(100), index: z.number().int().nonnegative() }),
    result: z.object({ data: z.string() }),
  },
  /** Asks for small pictures of these versions. Each follows as "version.picture" when it is ready. */
  "version.pictures": {
    params: z.object({ numbers: z.array(z.number().int().positive()).max(50) }),
    result: z.object({}),
  },
  /** The models to talk to, and which one was used last. */
  "chat.models": {
    params: z.object({}),
    result: z.object({ models: z.array(ChatModel).max(2_000), last: z.string().optional() }),
  },
  /** Opens a conversation with a model from the list: a saved one, or a new one. It replaces the one before. */
  "chat.open": {
    params: z.object({
      model: z.string().max(200),
      session: z.number().int().positive().optional(),
      /** The model puts building blocks together instead of writing C#, which suits small models. */
      guided: z.boolean().optional(),
      maxCostUsd: z.number().positive().max(100_000).optional(),
    }),
    result: ChatOpened,
  },
  /**
   * Sends a message, or asks for a second look at the design. It answers at once, and "chat.event" says the rest. Each
   * names the conversation the person sees, so that nothing goes to a model that another one was opened with.
   */
  "chat.send": {
    params: z.object({
      session: Session,
      text: z.string().min(1).max(100_000),
      /** How many shapes the person asked for. The agent then goes on after one passes. */
      shapes: z.number().int().min(2).max(MOST_ASKED_SHAPES).optional(),
    }),
    result: Answered,
  },
  "chat.concerns": { params: z.object({ session: Session }), result: Answered },
  "chat.stop": { params: z.object({ session: Session }), result: z.object({}) },
  /**
   * Asks a model from the list for one idea for each agent (#265). Nothing starts yet. "team" names the model and the limit
   * that were asked for, which the agents then share.
   */
  "agents.suggest": {
    params: z.object({
      model: z.string().max(200),
      count: z.number().int().min(2).max(MOST_ASKED_SHAPES),
      wishes: z.string().max(2_000),
      maxCostUsd: z.number().positive().max(100_000).optional(),
    }),
    result: z.union([
      z.object({
        team: z.number().int().positive(),
        ideas: z.array(ShapeIdea).max(MOST_ASKED_SHAPES),
        /** Where everything goes and the limits, to read before the start. */
        before: z.array(z.string()),
        spent: z.string(),
      }),
      z.object({ problem: z.string() }),
    ]),
  },
  /** Starts one agent for each idea. It answers once they have begun, and "agents.changed" says the rest. */
  "agents.start": {
    params: z.object({
      team: z.number().int().positive(),
      ideas: z.array(ShapeIdea).min(1).max(MOST_ASKED_SHAPES),
      wishes: z.string().max(2_000),
    }),
    result: Answered,
  },
  /** Stops one agent, or without a number all of them and a request for ideas. Shapes that are kept stay. */
  "agents.stop": { params: z.object({ agent: z.number().int().positive().optional() }), result: z.object({}) },
  /** The saved conversations of this project, newest first. */
  "chat.sessions": {
    params: z.object({}),
    result: z.object({
      sessions: z
        .array(
          z.object({
            id: z.number().int().positive(),
            at: z.string(),
            model: z.string(),
            title: z.string(),
            messages: z.number().int().nonnegative(),
          }),
        )
        .max(200),
    }),
  },
  /** The settings, read afresh. */
  "settings.read": { params: z.object({}), result: SettingsView },
  /** Keeps the person's defaults for new projects. */
  "settings.defaults": {
    params: z.object({ defaults: Defaults }),
    result: Answered,
  },
  /** Two saved versions side by side. */
  "version.compare": {
    params: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }),
    result: VersionComparison,
  },
  /** The sliders, from the last build. */
  "parameters.read": {
    params: z.object({}),
    result: z.union([
      z.object({
        sliders: z.array(Slider).max(500),
        /** Changes with the model, the requirements and params.json. */
        about: z.string(),
        /** The last build's voxel size. */
        voxelSizeMm: z.number(),
        /** The voxel size that checks and saves start from, from the project's patina.yaml or Patina's own. */
        startVoxelMm: z.number().optional(),
        /** The largest voxels with which a version can pass. */
        fineVoxelMm: z.number().optional(),
      }),
      z.object({
        problem: z.string(),
        startVoxelMm: z.number().optional(),
        fineVoxelMm: z.number().optional(),
      }),
    ]),
  },
  /**
   * Starts slow work with these values, after stopping any that runs, and answers at once. "work.stage" and then
   * "work.done" follow with the same id. A check or save here decides nothing that the same command wouldn't.
   */
  "work.start": {
    params: z.object({
      kind: WorkKind,
      parameters: z.record(z.string().max(200), z.number().finite()),
      note: z.string().max(2_000).optional(),
      /** Starts a check or a save with voxels small enough for a version to pass, as "--voxel 0.25" would, or smaller. */
      fine: z.boolean().optional(),
      /** For "optimise", which needs it. */
      search: SearchAsked.optional(),
      /** For "explore", which needs it. */
      explore: ExploreAsked.optional(),
      /** For "show" and "use", which need it: a design of the last "explore", by its number. */
      point: z.number().int().positive().optional(),
    }),
    result: z.object({ id: z.number().int().positive() }),
  },
  /** The shapes that can be compared. */
  "shapes.read": {
    params: z.object({}),
    result: z.object({
      shapes: z.array(Shape).max(9),
      /** Changes with the requirements and the shapes that were kept. */
      about: z.string(),
      /** Why the present design isn't among them. */
      problem: z.string().optional(),
    }),
  },
  /** Takes away a shape that was kept. */
  "shapes.remove": { params: z.object({ id: z.number().int().positive() }), result: z.object({}) },
  /** Stops the work that runs, if any. */
  "work.stop": { params: z.object({}), result: z.object({}) },
  /** One saved version's results, and what changed from the one before. */
  "version.detail": {
    params: z.object({ number: z.number().int().positive() }),
    result: z.object({
      title: z.string(),
      /** The whole of it in words, as the terminal app shows it. */
      text: z.string(),
      /** The same as data, for the window. */
      version: Row,
      /** The verdict's own reason. */
      reason: z.string(),
      voxelSizeMm: z.number(),
      results: z.array(Row).max(500),
      /** Each size, with what it was in the version before when that differs. */
      sizes: z.array(z.object({ name: z.string(), value: z.number(), was: z.number().optional() })).max(500),
      /** The version before it, if there is one that can be read. */
      before: z.number().int().positive().optional(),
      /** What else changed since then, in plain words. */
      since: z.string(),
    }),
  },
  /** What printing a saved version would take (#272). The page names only the version and how many. Never a result. */
  "print.estimate": {
    params: z.object({ number: z.number().int().positive(), copies: z.number().int().min(1).max(9999) }),
    result: z.object({
      lines: z.array(z.object({ name: z.string(), text: z.string(), more: z.string().optional() })).max(10),
      /** What is missing, and what the estimate leaves out. */
      notes: z.array(z.string()).max(20),
      /** Where each of the person's own numbers is from. */
      sources: z.array(z.object({ name: z.string(), source: z.string() })).max(50),
    }),
  },
} as const;

export type Method = keyof typeof REQUESTS;
export type Params<M extends Method> = z.infer<(typeof REQUESTS)[M]["params"]>;
export type Result<M extends Method> = z.infer<(typeof REQUESTS)[M]["result"]>;

/** Messages the core sends by itself. */
export const NOTIFICATIONS = {
  "project.changed": ProjectView,
  "work.stage": WorkStage,
  "work.done": WorkDone,
  "chat.event": ChatEvent,
  /** All of the agents that Patina started, as they are now. */
  "agents.changed": AgentsState,
  /** A version's picture, a PNG in base64. It shows the shape only, never a result. */
  "version.picture": z.object({ number: z.number().int().positive(), png: z.string().max(3_000_000) }),
} as const;
export type Notification = keyof typeof NOTIFICATIONS;
/** What a notification carries. */
export type Said<N extends Notification> = z.infer<(typeof NOTIFICATIONS)[N]>;

/**
 * Requests that take a while: they ask something outside this computer's own files, such as a provider's list of models,
 * or the worker has to measure something. The core answers
 * them when they are ready, so that a slow one doesn't hold up the requests after it.
 */
export const SLOW: ReadonlySet<Method> = new Set([
  "chat.models",
  "chat.open",
  "agents.suggest",
  "settings.read",
  "print.estimate",
]);

export const isMethod = (name: unknown): name is Method => typeof name === "string" && Object.hasOwn(REQUESTS, name);

/** JSON-RPC's own codes, and Patina's for a refused version. */
export const ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  /** The other side speaks another version of these messages. */
  version: -32001,
  /** The request was understood but couldn't be done, with a message that says why. */
  failed: -32002,
} as const;

/** The longest line either side accepts, so that a broken peer can't fill the memory. */
export const MAX_LINE = 4 * 1024 * 1024;
