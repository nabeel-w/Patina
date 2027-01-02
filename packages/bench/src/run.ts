// Runs an agent on each problem with nobody at the keyboard, and has Patina judge what it leaves behind (#40).
import { copyFile, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvedFile, checks, hashText, RequirementsStore } from "@patina/requirements";
import type { Problem } from "./problems.ts";
import {
  countedTries,
  type Ended,
  isCutShort,
  type Judged,
  logTo,
  type RunStore,
  spentOn,
  type Try,
} from "./record.ts";
import { report } from "./report.ts";
import { describeTry } from "./score.ts";

/** What an agent gets for one try. */
export type Task = {
  /** A fresh project with the problem's requirements, already approved. */
  project: string;
  prompt: string;
  /** Where the tools record each check. */
  checksFolder: string;
  /** For the agent's own settings or files, outside the project. */
  scratch: string;
  /** Aborts at the time limit, or when the user stops the run. */
  signal: AbortSignal;
  budgetUsd: number | undefined;
  /** The tools leave out every simulated result. */
  withoutSimulation?: boolean;
  log(entry: unknown): void;
};

export type Worked = {
  ended: Ended;
  tokens?: Try["tokens"];
  /** Undefined when it isn't known. */
  costUsd?: number | undefined;
  ownTools?: number;
};

export type BenchAgent = { work(task: Task): Promise<Worked> };

/** Builds and checks what is in `project`, keeps the model it judged in `keep`, and never believes the agent. */
export type Judge = (problem: Problem, project: string, keep: string, signal: AbortSignal) => Promise<Judged>;

const ABOUT_SIMULATION =
  '- Patina simulates safety_factor, max_stress, deflection and stiffness. They pass only with 10% to spare, and a stress that is highest beside a sharp inside corner or at the edge of a support stays "Inconclusive". Try to move it away from there, with a fillet or more material, but don\'t keep changing a model only for that.';
const NO_SIMULATION =
  '- Patina gives you no simulated results in this run, so safety_factor, max_stress, deflection and stiffness stay "Not checked". It still simulates them when it judges, and they pass only with 10% to spare. Size the part with estimate and your own judgement.';

export const INSTRUCTIONS = `You are designing a part with Patina, in the project that its tools show you. Nobody is at the keyboard, so don't ask questions: make sensible choices and say what you assumed.

- requirements.yaml already holds the requirements of this request, and they are approved. Don't propose changes, because nobody will answer.
- Use only Patina's tools. Any other tool may be refused.
- Write the model, build it, check it and improve it from the numbers. Before you finish, check it at 0.25 mm voxels, with the values you want saved in params.json.
- Go on while a check fails and your last change brought it closer. There is time for many checks. Stop when three changes in a row don't help, or when only a stress that can't be trusted is left.
${ABOUT_SIMULATION}
- Patina judges the model that is in the project when you finish, not what you say about it.
- If the requirements can't be met, say so and explain why.

The request:

`;

/** Only for a problem that asks for one of these, so that the others keep the prompt they were measured with. */
export const ABOUT_FLUIDS =
  '- pressure_drop and heat_transfer come from formulas, or for the pressure drop of a lattice from a simulated flow, and stay "Inconclusive" for now whatever the part is like. Keep changing the model while a number misses its limit. Once it is clearly within, being inconclusive is no reason to change anything.\n';

/** Whether the agent is told {@link ABOUT_FLUIDS} for this problem. */
export const asksAboutFluids = ({ undecided }: Problem) => undecided.some((it) => checks[it]?.flow !== undefined);

export const promptFor = (problem: Problem, withoutSimulation = false) => {
  const base = withoutSimulation ? INSTRUCTIONS.replace(ABOUT_SIMULATION, () => NO_SIMULATION) : INSTRUCTIONS;
  const instructions = asksAboutFluids(problem)
    ? base.replace("- Patina judges the model", () => `${ABOUT_FLUIDS}- Patina judges the model`)
    : base;
  return `${instructions}${problem.request.trim()}\n`;
};

/** Why a run ended before its last try. */
export type EndedEarly = { kind: "stopped" | "cost" | "errors"; message: string };

/** After this many in a row, the next would very likely fail in the same way. */
const ERRORS_IN_A_ROW = 2;

/** A project with only the problem's requirements. This is the one place where the benchmark approves anything. */
async function newProject(folder: string, problem: Problem) {
  await mkdir(folder);
  await writeFile(join(folder, approvedFile), problem.requirements, { flag: "wx" });
  const approved = await new RequirementsStore(folder).approveAsIs({
    approvedBy: "patina bench",
    shownTextHash: hashText(problem.requirements),
  });
  if (!approved.ok) throw new Error(`The requirements of ${problem.id} couldn't be approved. ${approved.problem}`);
}

/** Copies the recorded checks. The agent could have put anything in that folder, so only ordinary files with the right names count. */
async function keepChecks(from: string, to: string): Promise<number> {
  let checks = 0;
  for (const name of (await readdir(from).catch(() => [] as string[])).sort()) {
    if (!/^\d{4}\.(json|cs)$/.test(name) || !(await lstat(join(from, name))).isFile()) continue;
    await mkdir(to, { recursive: true });
    await copyFile(join(from, name), join(to, name));
    if (name.endsWith(".json")) checks++;
  }
  return checks;
}

export async function runBench(options: {
  store: RunStore;
  /** The run's problems, as they are in this copy of Patina. */
  problems: Problem[];
  agent: BenchAgent;
  judge: Judge;
  signal: AbortSignal;
  maxCostUsd: number | undefined;
  say(line: string): void;
  /** For tests. */
  minuteMs?: number;
}): Promise<EndedEarly | undefined> {
  const { store, problems, agent, judge, signal, maxCostUsd, say, minuteMs = 60_000 } = options;
  const { repeats, minutes } = store.run;
  const done = countedTries(await store.tries()).filter((it) => !isCutShort(it.ended));
  const isDone = (problem: string, repeat: number) => done.some((it) => it.problem === problem && it.repeat === repeat);
  // Every problem once before any twice, so that a run that stops early still says something about each.
  const waiting = Array.from({ length: repeats }, (_, index) => index + 1).flatMap((repeat) =>
    problems.filter((it) => !isDone(it.id, repeat)).map((problem) => ({ problem, repeat })),
  );
  let errors = 0;
  for (const [index, { problem, repeat }] of waiting.entries()) {
    if (signal.aborted) return { kind: "stopped", message: "Stopped, as you asked." };
    const left = maxCostUsd === undefined ? undefined : maxCostUsd - spentOn(await store.tries());
    if (left !== undefined && left <= 0)
      return {
        kind: "cost",
        message:
          "The run reached its cost limit. A try that never said what it cost counts as all that it was allowed to spend.",
      };
    say(`${index + 1} of ${waiting.length}: ${problem.id}${repeats > 1 ? `, go ${repeat} of ${repeats}` : ""}`);
    const record = await store.begin(problem.id, repeat, left ?? null);
    const workspace = await mkdtemp(join(tmpdir(), "patina-bench-"));
    try {
      const [project, checksFolder, scratch] = ["project", "checks", "agent"].map((name) => join(workspace, name)) as [
        string,
        string,
        string,
      ];
      await newProject(project, problem);
      await mkdir(checksFolder);
      await mkdir(scratch);
      const limit = new AbortController();
      const timer = setTimeout(() => limit.abort(), minutes * minuteMs);
      const started = performance.now();
      let worked: Worked;
      try {
        worked = await agent.work({
          project,
          prompt: promptFor(problem, store.run.withoutSimulation),
          checksFolder,
          scratch,
          signal: AbortSignal.any([signal, limit.signal]),
          budgetUsd: left,
          withoutSimulation: store.run.withoutSimulation,
          log: logTo(record.folder),
        });
      } catch (error) {
        worked = { ended: { kind: "error", message: error instanceof Error ? error.message : String(error) } };
      } finally {
        clearTimeout(timer);
      }
      record.seconds = (performance.now() - started) / 1000;
      // A stopped agent reports the stop in its own way, often as an error.
      const cutOff = worked.ended.kind === "stopped" || worked.ended.kind === "error";
      if (signal.aborted) record.ended = { kind: "stopped" };
      else if (limit.signal.aborted && cutOff)
        record.ended = { kind: "time", message: `It used its ${minutes} minutes.` };
      else record.ended = worked.ended;
      record.tokens = worked.tokens ?? null;
      record.costUsd = worked.costUsd ?? null;
      record.ownTools = worked.ownTools ?? null;
      record.checks = await keepChecks(checksFolder, join(record.folder, "checks"));
      // Saved before judging too, so that stopping during a long build doesn't lose what the try cost.
      await store.save({ ...record, ended: { kind: "stopped", message: "Stopped before Patina judged the part." } });
      if (!isCutShort(record.ended)) {
        say("  Patina is building and checking the final model…");
        try {
          record.judged = await judge(problem, project, join(record.folder, "final"), signal);
        } catch (error) {
          if (signal.aborted) throw error;
          // This says nothing about the agent's part, so the try is done again when the run is carried on.
          const why = error instanceof Error ? error.message : String(error);
          record.ended = { kind: "error", message: `Patina couldn't judge the part. ${why}` };
        }
      }
      await store.save(record);
    } catch (error) {
      if (signal.aborted) return { kind: "stopped", message: "Stopped, as you asked." };
      throw error;
    } finally {
      await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() =>
        say(`  The temporary folder ${workspace} couldn't be deleted. You can delete it yourself.`),
      );
      await store.writeReport(report(store.run, await store.tries()));
    }
    say(`  ${describeTry(record)}`);
    if (record.ended.kind === "cost") return { kind: "cost", message: "The run reached its cost limit during a try." };
    errors = record.ended.kind === "error" ? errors + 1 : 0;
    if (errors === ERRORS_IN_A_ROW)
      return { kind: "errors", message: `${errors} tries in a row ended in an error, so the rest weren't started.` };
  }
  return signal.aborted ? { kind: "stopped", message: "Stopped, as you asked." } : undefined;
}
