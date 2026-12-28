// The messages between Patina's interfaces and its core (#50). The desktop app starts the core with "patina serve" and
// talks to it over standard input and output: JSON-RPC 2.0, one message per line, so no network port is opened. This
// file is the only definition. The core checks every request against it, and the app every answer.
import { z } from "zod";

/** Raise it whenever a message changes. The first message carries it, and a mismatch is refused. */
export const APP_PROTOCOL_VERSION = 1;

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

export const Row = z.object({
  mark: Mark,
  label: z.string(),
  text: z.string(),
  detail: z.string().optional(),
  /** Set on a row of the versions, so that the person can open it. */
  version: z.number().int().positive().optional(),
  /** Set on a requirement's row when it has a result. */
  facts: ResultFacts.optional(),
});
export type Row = z.infer<typeof Row>;

/** What the panels show, decided word for word by the core. The same as the terminal app's. */
export const ProjectView = z.object({
  waiting: z.number().int().nonnegative(),
  notes: z.array(z.object({ mark: Mark, text: z.string() })),
  requirements: z.array(Row),
  versions: z.array(Row),
});
export type ProjectView = z.infer<typeof ProjectView>;

/** What the person may decide in the app. Never approval: that stays in "patina review", in a terminal (decision 33). */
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

export const ReviewLook = z.object({ text: z.string(), choices: z.array(Choice) });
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

/** Each request: what it takes and what it gives back. */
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
    result: z.union([z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), problem: z.string() })]),
  },
  /** Starts a review of what waits, and lists it. Each step is then looked at and decided by its id. */
  "review.list": { params: z.object({}), result: ReviewList },
  "review.look": {
    params: z.object({ id: z.number().int().nonnegative(), columns: z.number().int().min(20).max(400) }),
    result: ReviewLook,
  },
  "review.decide": {
    params: z.object({ id: z.number().int().nonnegative(), choice: Choice }),
    result: Decided,
  },
  /** One saved version's results, and what changed from the one before. */
  "version.detail": {
    params: z.object({ number: z.number().int().positive() }),
    result: z.object({ title: z.string(), text: z.string() }),
  },
} as const;

export type Method = keyof typeof REQUESTS;
export type Params<M extends Method> = z.infer<(typeof REQUESTS)[M]["params"]>;
export type Result<M extends Method> = z.infer<(typeof REQUESTS)[M]["result"]>;

/** Messages the core sends by itself. */
export const NOTIFICATIONS = {
  "project.changed": ProjectView,
} as const;
export type Notification = keyof typeof NOTIFICATIONS;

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
