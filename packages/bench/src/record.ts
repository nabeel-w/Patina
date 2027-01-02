// What a benchmark run saves, and where:
//
//   run.json                          what was run, on what and with which limits
//   tries/<problem>/<number>/
//     result.json                     how it ended and what Patina measured. Written last
//     transcript.jsonl                what the agent said and did
//     checks/0001.json, 0001.cs       each check the agent asked for, with the model it checked
//     final/                          the model and parameters that Patina judged
//   report.md                         written again after each try
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { RequirementResult } from "@patina/protocol";
import { z } from "zod";

/** How the agent's work ended. */
export const Ended = z.object({
  kind: z.enum([
    "finished", // The agent said it was done.
    "passed",
    "attempts",
    "tokens",
    "steps",
    "no_improvement",
    "time",
    "cost", // The run's cost limit. The rest cut a try short for reasons that say nothing about the agent.
    "stopped",
    "error",
  ]),
  message: z.string().optional(),
});
export type Ended = z.infer<typeof Ended>;

/** Cut short by something other than the agent's own work, so the run does it again when it is carried on. */
export const isCutShort = ({ kind }: Ended) => kind === "cost" || kind === "stopped" || kind === "error";

/** What a second build, with smaller voxels, says about a pass: half the size, or 0.7 times if that needs too much. */
export const Confirmation = z.object({
  outcome: z.enum(["confirmed", "false_pass", "not_confirmed"]),
  voxelSizeMm: z.number(),
  explanation: z.string(),
});
export type Confirmation = z.infer<typeof Confirmation>;

/** What Patina found when it built the agent's final model itself. Nothing the agent said is in here. */
export const Judged = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["no_model", "not_built", "requirements_changed"]), message: z.string() }),
  z.object({
    kind: z.literal("built"),
    voxelSizeMm: z.number(),
    checks: z.array(RequirementResult),
    /** Every requirement passed, by the rule that passes a saved version. */
    passed: z.boolean(),
    /** Every requirement that Patina has a check for passed, by the same rule. */
    passedChecked: z.boolean(),
    /** Only for a part that passed one of the two. */
    confirmation: Confirmation.optional(),
  }),
]);
export type Judged = z.infer<typeof Judged>;

const Tokens = z.object({ inputTokens: z.number(), outputTokens: z.number() });

/** One go at one problem. A value that isn't known is null, never 0. */
export const Try = z.object({
  format: z.literal(1),
  problem: z.string(),
  /** 1 for the first go at the problem, 2 for the second when the run repeats each one. */
  repeat: z.number().int().positive(),
  startedAt: z.iso.datetime(),
  ended: Ended,
  /** The agent's time, with its builds. Patina's own judging isn't in it. */
  seconds: z.number().nullable(),
  /** How often the agent asked Patina to check the part. */
  checks: z.number().nullable(),
  tokens: Tokens.nullable(),
  costUsd: z.number().nullable(),
  /** What the agent was allowed to spend, if the run has a cost limit. */
  budgetUsd: z.number().nullable(),
  /** Steps with the agent's own tools instead of Patina's. */
  ownTools: z.number().nullable(),
  judged: Judged.nullable(),
});
export type Try = z.infer<typeof Try>;

export const Run = z.object({
  format: z.literal(1),
  startedAt: z.iso.datetime(),
  connection: z.object({
    /** "local" costs nothing, "key" is an API key and "login" the agent's own account. */
    kind: z.enum(["local", "key", "login"]),
    /** For people, such as "Codex" or "ollama/qwen3". */
    name: z.string(),
    /** What starts it again: the command's own options. */
    options: z.record(z.string(), z.string()),
  }),
  note: z.string(),
  problems: z.array(
    z.object({
      id: z.string(),
      sha256: z.string(),
      solvable: z.boolean(),
      /** What Patina couldn't pass for any design when the run started. */
      undecided: z.array(z.string()).optional(),
    }),
  ),
  repeats: z.number().int().positive(),
  minutes: z.number().positive(),
  /** The built-in agent's own limits, or empty for another agent. */
  limits: z.record(z.string(), z.number()),
  maxCostUsd: z.number().positive().nullable(),
  /** The agent got no simulated results, to measure what they are worth. Patina judged with them all the same. */
  withoutSimulation: z.boolean().default(false),
  /** Of everything that isn't the agent: Patina, PicoGK, the instructions and the system. */
  setup: z.record(z.string(), z.string()),
});
export type Run = z.infer<typeof Run>;

export type SavedTry = Try & { folder: string };

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

async function readRecord<T>(schema: z.ZodType<T>, path: string): Promise<T | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    throw new Error(`${path} is damaged, so this run can't be read. Restore the file, or start a new run.`);
  }
  const parsed = schema.safeParse(content);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw new Error(`${path} has a mistake at ${issue?.path.join(".") || "the top"}: ${issue?.message}`);
}

/** Written beside the file and renamed, so that a crash never leaves half a file. */
async function replace(path: string, text: string) {
  const fresh = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(fresh, text);
    for (let attempt = 1; ; attempt++) {
      try {
        return await rename(fresh, path);
      } catch (error) {
        // Windows refuses for a moment while a virus scanner reads the file.
        const { code = "" } = error as NodeJS.ErrnoException;
        if (attempt === 10 || !["EPERM", "EACCES", "EBUSY"].includes(code)) throw error;
        await Bun.sleep(50);
      }
    }
  } finally {
    await rm(fresh, { force: true });
  }
}

export class RunStore {
  private constructor(
    readonly folder: string,
    readonly run: Run,
  ) {}

  /** Starts a run in a new folder. */
  static async create(folder: string, run: Run): Promise<RunStore> {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "run.json"), json(run), { flag: "wx" });
    return new RunStore(folder, run);
  }

  static async open(folder: string): Promise<RunStore> {
    const run = await readRecord(Run, join(folder, "run.json"));
    if (!run) throw new Error(`There is no benchmark run at ${folder}.`);
    return new RunStore(folder, run);
  }

  /** Every try, oldest first, with those that were cut short. */
  async tries(): Promise<SavedTry[]> {
    const found: SavedTry[] = [];
    for (const { id } of this.run.problems)
      for (const number of await this.#numbers(id)) {
        const folder = join(this.folder, "tries", id, String(number));
        const record = await readRecord(Try, join(folder, "result.json"));
        if (record) found.push({ ...record, folder });
      }
    return found.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  async #numbers(problem: string): Promise<number[]> {
    const names = await readdir(join(this.folder, "tries", problem)).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    return names
      .filter((name) => /^[1-9]\d*$/.test(name))
      .map(Number)
      .sort((a, b) => a - b);
  }

  /**
   * Makes the folder for a try. It starts with a record of a try that was cut short, with what it may spend, so that a
   * crash can't hide money that was spent.
   */
  async begin(problem: string, repeat: number, budgetUsd: number | null): Promise<SavedTry> {
    const number = ((await this.#numbers(problem)).at(-1) ?? 0) + 1;
    const folder = join(this.folder, "tries", problem, String(number));
    await mkdir(folder, { recursive: true });
    const started: SavedTry = {
      format: 1,
      problem,
      repeat,
      startedAt: new Date().toISOString(),
      ended: { kind: "error", message: "Patina stopped before this try was finished." },
      seconds: null,
      checks: null,
      tokens: null,
      costUsd: null,
      budgetUsd,
      ownTools: null,
      judged: null,
      folder,
    };
    await this.save(started);
    return started;
  }

  async save({ folder, ...record }: SavedTry): Promise<void> {
    await replace(join(folder, "result.json"), json(Try.parse(record)));
  }

  async writeReport(text: string): Promise<string> {
    const path = join(this.folder, "report.md");
    await replace(path, text);
    return path;
  }
}

/** Adds a line to a try's transcript. */
export const logTo = (folder: string) => (entry: unknown) =>
  appendFileSync(join(folder, "transcript.jsonl"), `${JSON.stringify(entry)}\n`);

/**
 * What a run has cost so far, for its limit. A try that never said what it cost counts as all it was allowed, because
 * it may have spent it.
 */
export const spentOn = (tries: Try[]) => tries.reduce((sum, it) => sum + (it.costUsd ?? it.budgetUsd ?? 0), 0);

/** The try that counts for each go at each problem: the one that ran to its end, or the latest that was cut short. */
export function countedTries<T extends Try>(tries: T[]): T[] {
  const counted = new Map<string, T>();
  for (const it of tries) {
    const key = `${it.problem} ${it.repeat}`;
    const last = counted.get(key);
    if (!last || isCutShort(last.ended)) counted.set(key, it);
  }
  return [...counted.values()];
}
