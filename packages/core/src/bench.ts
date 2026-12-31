// The "patina bench" command (#40): runs an agent on the problems in bench/problems with nobody at the keyboard, and
// reports what Patina measured. See bench/README.md.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type FoundAgent, findAgents, findProgram } from "@patina/acp";
import {
  askReviewer,
  canEstimateCost,
  DEFAULT_LIMITS,
  isProvider,
  keychain,
  type Model,
  PROVIDERS,
  type ProviderName,
  REVIEWER_PROMPT,
  THINKING,
  type Thinking,
} from "@patina/agent";
import {
  ABOUT_FLUIDS,
  asksAboutFluids,
  type BenchAgent,
  compareRuns,
  countedTries,
  INSTRUCTIONS,
  isCutShort,
  type Judge,
  loadProblems,
  money,
  type Problem,
  pickProblems,
  plantGaps,
  type ReviewerRun,
  type Run,
  RunStore,
  report,
  reviewerReport,
  runBench,
  runReviewer,
  spentOn,
} from "@patina/bench";
import { hashText } from "@patina/requirements";
import { acpAgent, builtInAgent, claudeAgent, hasAnthropicKey, sourceOf } from "./bench-agents.ts";
import { judgeWith } from "./bench-judge.ts";
import { interruptible, parseNumber, printable, UsageError } from "./build.ts";
import { openModel, parseChat } from "./chat.ts";
import { skillText } from "./connect.ts";
import { materialIn } from "./design.ts";
import { projectCore } from "./mcp.ts";
import { sandboxProblem } from "./sandbox.ts";
import { GeometryWorker, isCompiled, PatinaError } from "./worker.ts";

export const BENCH_USAGE = `       patina bench --model <name> [--url <server>] [--guided] [--thinking <level>] [options]
                                       Run Patina's own agent on the design problems, with a local model.
                                       With --guided, it puts building blocks together instead of writing C#
       patina bench --provider <provider> --model <name> --max-cost <dollars> [options]
                                       The same with a cloud model and your own key, kept with "patina keys set"
       patina bench --agent codex [options]
                                       Run your own Codex, with its login. It uses your plan or your credit
       patina bench --agent claude --model <name> --max-cost <dollars> [options]
                                       Run your own Claude Code, with the key in ANTHROPIC_API_KEY only

         --problem <01>    Only this problem. Repeat for more than one
         --repeat <n>      Go at each problem this many times. Default 1
         --minutes <n>     Time limit for one try. Default 30
         --without-simulation
                           Keep the simulated results from the agent, to compare with a run that shows them
         --note <text>     Kept with the run, such as which model Codex uses
         --out <folder>    Where the run is kept. Default bench/runs/<date and name>

       patina bench --resume <run> [--max-cost <dollars>]
                                       Carry on with a run that stopped
       patina bench report <run>       Show a run again
       patina bench compare <run> <run>
                                       Show two runs side by side
       patina bench reviewer --model <name> [--provider <provider> --max-cost <dollars>] [options]
                                       Measure how many planted gaps the model notices as a reviewer. It builds
                                       nothing, so it runs on every system. Takes --url, --problem, --repeat and --out,
                                       and --minutes for one answer. Default 10`;

const root = resolve(import.meta.dir, "../../..");
const RUNS = join(root, "bench", "runs");

type Start = {
  connection: Run["connection"];
  problems: string[];
  repeats: number;
  minutes: number;
  note: string;
  out: string | undefined;
  maxCostUsd: number | undefined;
  withoutSimulation: boolean;
};
export type BenchCommand =
  | ({ kind: "start" } & Start)
  | { kind: "resume"; run: string; maxCostUsd: number | undefined }
  | { kind: "report"; run: string }
  | { kind: "reviewer"; start: Start }
  | { kind: "compare"; runs: [string, string] };

const parse = (args: string[]) =>
  parseArgs({
    args,
    allowPositionals: true,
    options: {
      model: { type: "string" },
      url: { type: "string" },
      guided: { type: "boolean" },
      thinking: { type: "string" },
      provider: { type: "string" },
      agent: { type: "string" },
      "max-cost": { type: "string" },
      problem: { type: "string", multiple: true, default: [] },
      repeat: { type: "string" },
      minutes: { type: "string" },
      note: { type: "string" },
      out: { type: "string" },
      resume: { type: "string" },
      "without-simulation": { type: "boolean" },
    },
  });
type Values = ReturnType<typeof parse>["values"];

/** Why an agent that Patina can connect isn't run unattended. */
const NOT_UNATTENDED = ["opencode", "gemini", "copilot"];

function amount(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const value = Number(text.replace(/^\$/, ""));
  if (!/^\$?\d+(\.\d+)?$/.test(text) || !(value > 0))
    throw new UsageError(`--max-cost is an amount in US dollars, such as 2.50, not "${text}".`);
  return value;
}

function connectionFrom(values: Values): Run["connection"] {
  const { agent, provider = "local", model } = values;
  const cost = values["max-cost"];
  const { guided, thinking } = values;
  const how: Record<string, string> = { ...(guided ? { guided: "yes" } : {}), ...(thinking ? { thinking } : {}) };
  const mode = `${guided ? ", guided" : ""}${thinking ? `, thinking: ${thinking}` : ""}`;
  if (agent !== undefined) {
    if (values.guided) throw new UsageError("--guided is for Patina's own agent, so it can't go with --agent.");
    const other = (["provider", "url", "thinking"] as const).find((name) => values[name] !== undefined);
    if (other) throw new UsageError(`--${other} is for Patina's own agent, so it can't go with --agent.`);
    if (NOT_UNATTENDED.includes(agent))
      throw new UsageError(
        `The benchmark doesn't run "${agent}", because nobody has confirmed yet that its terms allow use without a person there. Use codex, claude, or Patina's own agent with --model.`,
      );
    if (agent === "codex") {
      if (model !== undefined || cost !== undefined)
        throw new UsageError(
          `Patina can't set ${model !== undefined ? "Codex's model" : "a cost limit for Codex"}. Choose it in Codex's own settings${model !== undefined ? ", and name it here with --note" : ""}.`,
        );
      return { kind: "login", name: "Codex", options: { agent } };
    }
    if (agent !== "claude")
      throw new UsageError(`The benchmark doesn't know the agent "${agent}". Use codex or claude.`);
    if (!model) throw new UsageError('Name the model for Claude Code, such as "--model claude-sonnet-5-6".');
    if (cost === undefined) throw new UsageError(NEEDS_LIMIT);
    return { kind: "key", name: `Claude Code with ${model}`, options: { agent, model } };
  }
  // A ChatGPT plan would run with nobody at the keyboard, which needs OpenAI's terms read first, as bench/README.md says.
  if (provider === "chatgpt")
    throw new UsageError(
      "The benchmark doesn't use ChatGPT plans yet, because it runs with nobody at the keyboard. Use an OpenAI API key with --provider openai.",
    );
  // A model whose price isn't known gets its own message here, because the limit can't be left out.
  if (isProvider(provider)) {
    if (model && !canEstimateCost(provider, model))
      throw new UsageError(
        `Patina doesn't know the price of ${model} on ${PROVIDERS[provider].label}, so it can't keep to a cost limit, which the benchmark needs. Pick a model whose price it knows.`,
      );
    if (model && cost === undefined) throw new UsageError(NEEDS_LIMIT);
  }
  // The same rules as "patina chat", for the model, the provider and the address.
  const chosen = parseChat(
    ["model", "provider", "url", "max-cost", "thinking"].flatMap((name) => {
      const value = values[name as "model"];
      return value === undefined ? [] : [`--${name}=${value}`];
    }),
  );
  if (chosen.provider === "local")
    return {
      kind: "local",
      name: `Patina's agent with ${chosen.model}${mode}`,
      options: { model: model ?? "", url: chosen.url, ...how },
    };
  if (!isProvider(chosen.provider)) throw new UsageError(`The benchmark can't use the provider "${chosen.provider}".`);
  return {
    kind: "key",
    name: `Patina's agent with ${chosen.model} at ${PROVIDERS[chosen.provider].label}${mode}`,
    options: { provider, model: model ?? "", ...how },
  };
}

const NEEDS_LIMIT =
  "Give the most that this run may spend, such as --max-cost 5, because nobody is there to stop it. It is in US dollars and covers the whole run.";

export function parseBench(args: string[]): BenchCommand {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  const given = Object.entries(values)
    .filter(([, value]) => (Array.isArray(value) ? value.length : value !== undefined))
    .map(([name]) => name);
  const [action, ...runs] = positionals;
  if (action === "reviewer" && !runs.length) {
    const other = given.find((name) => ["agent", "note", "resume", "guided", "without-simulation"].includes(name));
    if (other) throw new UsageError(`"patina bench reviewer" takes no --${other}.`);
    return { kind: "reviewer", start: startFrom({ ...values, minutes: values.minutes ?? "10" }) };
  }
  if (action !== undefined) {
    if (given.length) throw new UsageError(`"patina bench ${action}" takes no --${given[0]}.`);
    const [first, second] = runs;
    if (action === "report" && first && runs.length === 1) return { kind: "report", run: first };
    if (action === "compare" && first && second && runs.length === 2) return { kind: "compare", runs: [first, second] };
    if (action === "report" || action === "compare")
      throw new UsageError(`"patina bench ${action}" needs ${action === "report" ? "one run" : "two runs"}.`);
    throw new UsageError(`There is no "patina bench ${positionals.join(" ")}".`);
  }
  if (values.resume !== undefined) {
    const other = given.find((name) => name !== "resume" && name !== "max-cost");
    if (other) throw new UsageError(`A run is carried on with its own settings, so --resume takes no --${other}.`);
    return { kind: "resume", run: values.resume, maxCostUsd: amount(values["max-cost"]) };
  }
  return { kind: "start", ...startFrom(values) };
}

function startFrom(values: Values): Start {
  const repeats = parseNumber(values.repeat ?? "1", "--repeat");
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 50)
    throw new UsageError("--repeat is a whole number from 1 to 50.");
  const minutes = parseNumber(values.minutes ?? "30", "--minutes");
  if (!(minutes > 0 && minutes <= 24 * 60)) throw new UsageError("--minutes must be more than 0, and at most a day.");
  return {
    connection: connectionFrom(values),
    problems: values.problem ?? [],
    repeats,
    minutes,
    note: values.note ?? "",
    out: values.out,
    maxCostUsd: amount(values["max-cost"]),
    withoutSimulation: values["without-simulation"] ?? false,
  };
}

function thinkingOf({ options }: Run["connection"]): { thinking?: Thinking } {
  const thinking = THINKING.find((it) => it === options.thinking);
  return thinking ? { thinking } : {};
}

async function reviewer(command: Start, deps: BenchDeps, signal: AbortSignal): Promise<number> {
  const { connection, repeats, minutes, maxCostUsd } = command;
  const all = await deps.problems();
  // Planted for all of them first, so that a problem gets the same gaps however many are picked.
  const planted = plantGaps(all);
  const wanted = new Set(picked(all, command.problems).map((it) => it.id));
  const without = command.problems.length ? [...wanted].filter((id) => !planted.some((it) => it.problem === id)) : [];
  if (without.length)
    throw new PatinaError({
      message: `The reviewer is measured only on problems with a load, and these have none: ${without.join(", ")}. Choose others with --problem.`,
    });
  const cases = Array.from({ length: repeats }, () => planted.filter((it) => wanted.has(it.problem))).flat();
  const { provider = "local", model: name = "", url = "" } = connection.options;
  const model = await deps.model({
    provider: isProvider(provider) ? provider : "local",
    model: name,
    url,
    ...thinkingOf(connection),
  });
  const now = deps.now?.() ?? new Date();
  const folder = command.out ? resolve(command.out) : join(deps.runs, `reviewer-${runName(connection, now)}`);
  await mkdir(join(folder, ".."), { recursive: true });
  await mkdir(folder).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new PatinaError({ message: `There is already a run at ${folder}. Choose another folder with --out.` });
  });
  const say = (line: string) => deps.write(`${printable(line)}\n`);
  say(
    [
      `${connection.name} reviews ${cases.length} sets of requirements, most with a gap that Patina planted. Nothing is built.`,
      connection.kind === "local"
        ? `The model is at ${url}. The problems go there.`
        : `The problems go to the provider, under your own key. Patina stops when it has cost about ${money(maxCostUsd ?? 0)}, estimated from list prices.`,
      `Stop with Ctrl-C. The results are kept in ${folder}\n`,
    ].join("\n"),
  );
  const run: ReviewerRun = {
    format: 1,
    startedAt: now.toISOString(),
    name: connection.name,
    setup: {
      "Patina commit": await deps.source(),
      Instructions: hashText(REVIEWER_PROMPT).slice(0, 12),
      Problems: hashText(JSON.stringify(cases)).slice(0, 12),
      "Most time for one answer": `${minutes} minutes`,
    },
    cases: cases.length,
    results: [],
  };
  const save = async (results: ReviewerRun["results"]) => {
    run.results = results;
    await writeFile(join(folder, "reviewer.json"), `${JSON.stringify(run, null, 2)}\n`);
    await writeFile(join(folder, "report.md"), reviewerReport(run));
  };
  const { early } = await runReviewer({
    cases,
    ask: ({ request, requirements }, stop) => {
      const design = { requirements, material: materialIn(requirements), results: "", parameters: "", model: "" };
      return askReviewer(model, request, design, stop);
    },
    signal,
    seconds: minutes * 60,
    maxCostUsd,
    say,
    save,
  });
  deps.write(`\n${printable(reviewerReport(run))}`);
  if (early) say(`\n${early}`);
  return early ? 1 : 0;
}

function picked(all: Problem[], names: string[]): Problem[] {
  try {
    return pickProblems(all, names);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

/** What the user reads before anything starts. */
export function beforeTheRun(run: Run, tries: number, maxCostUsd: number | undefined): string {
  const { kind, name, options } = run.connection;
  const limit = `Patina stops when the run has cost about ${money(maxCostUsd ?? 0)}. It is an estimate from list prices, so set a limit with the provider too if you need a firm one.`;
  const lines = {
    local: [`The model is at ${options.url}. The problems and the model code go there.`],
    key: [`The problems, the model code and the results go to the provider, under your own key.`, limit],
    login: [
      `${name} uses your own login, so this uses up your plan or your credit. Patina can't limit that.`,
      `${name}'s own tools, such as its shell, run outside Patina's sandbox and under its own settings. Patina refuses every request for them, but a step that ${name} doesn't ask about still runs.`,
    ],
  }[kind];
  const hours = (tries * run.minutes) / 60;
  return [
    `Benchmark of ${name}: ${tries === 1 ? "1 try" : `${tries} tries`}, up to ${run.minutes} minutes each, so at most about ${hours < 1 ? `${Math.ceil(hours * 60)} minutes` : `${hours.toFixed(1)} hours`} and Patina's own builds.`,
    "",
    ...lines.map((it) => `- ${it}`),
    "- Nobody is asked anything during the run. Starting it approves each problem's own requirements, in a fresh copy.",
    ...(run.withoutSimulation
      ? ["- The agent gets no simulated results. Patina still uses them to judge its final model."]
      : []),
    "- Patina builds and checks each final model itself. What the agent says doesn't count.",
    "- Stop with Ctrl-C. You can carry on later.",
  ].join("\n");
}

/** A run's folder, from its path or its name in bench/runs. */
async function openRun(name: string, runs: string): Promise<RunStore> {
  const isPath = /[/\\]/.test(name) || name.startsWith(".");
  return RunStore.open(isPath ? resolve(name) : join(runs, name));
}

export type BenchDeps = {
  write: (text: string) => void;
  problems: () => Promise<Problem[]>;
  runs: string;
  /** What can change a result apart from the agent. Throws if Patina can't build here. */
  prepare: () => Promise<Record<string, string>>;
  /** The commit, and whether it has changes that aren't in it. */
  source: () => Promise<string>;
  model: (options: {
    provider: "local" | ProviderName;
    model: string;
    url: string;
    thinking?: Thinking;
  }) => Promise<Model>;
  findAgents: () => FoundAgent[];
  findClaude: () => string | null;
  hasKey: () => boolean;
  judge: Judge;
  /** For tests. */
  agent?: (connection: Run["connection"]) => Promise<BenchAgent>;
  now?: () => Date;
};

const real: BenchDeps = {
  write: (text) => process.stdout.write(text),
  problems: () => loadProblems(join(root, "bench", "problems")),
  runs: RUNS,
  async prepare() {
    // Before a model has cost anything.
    const problem = await sandboxProblem();
    if (problem) throw new PatinaError({ message: `${problem}\nNothing was started.` });
    const worker = await GeometryWorker.start();
    const { picogkVersion, workerVersion, dotnetVersion } = worker.versions;
    await worker.close();
    return {
      "Patina commit": await sourceOf(root),
      PicoGK: picogkVersion,
      "Geometry worker": workerVersion,
      ".NET": dotnetVersion,
      System: `${process.platform}-${process.arch}`,
    };
  },
  source: () => sourceOf(root),
  model: async (options) => (await openModel(options, keychain())).model,
  findAgents: () => findAgents(),
  findClaude: () => findProgram("claude"),
  hasKey: () => hasAnthropicKey(),
  judge: judgeWith(),
};

/** The agent to run, or an error that says what is missing, before anything starts. */
async function agentFor(connection: Run["connection"], deps: BenchDeps): Promise<BenchAgent> {
  const { options } = connection;
  if (options.agent === "codex") {
    const codex = deps.findAgents().find((it) => it.id === "codex");
    if (!codex)
      throw new PatinaError({
        message:
          'Patina can\'t find "codex-acp", the adapter it runs Codex with. Install it, run "codex login", then try again.',
      });
    return acpAgent(codex);
  }
  if (options.agent === "claude") {
    const claude = deps.findClaude();
    if (!claude)
      throw new PatinaError({
        message: "Claude Code isn't installed. Install it from https://code.claude.com, then try again.",
      });
    if (!deps.hasKey())
      throw new PatinaError({
        message:
          "The benchmark runs Claude Code only with an API key, never with your Claude plan, because Anthropic hasn't said that a plan may be used for this. Put a key in ANTHROPIC_API_KEY and try again.",
      });
    return claudeAgent([claude], options.model ?? "");
  }
  const provider = options.provider ?? "local";
  if (provider !== "local" && !isProvider(provider))
    throw new PatinaError({ message: `run.json names a provider that Patina doesn't know: ${provider}.` });
  const model = await deps.model({
    provider,
    model: options.model ?? "",
    url: options.url ?? "",
    ...thinkingOf(connection),
  });
  return builtInAgent(model, projectCore, options.guided === "yes");
}

const isBuiltIn = ({ options }: Run["connection"]) => options.agent === undefined;

/** Of what the agent is told, so that a change of instructions shows when runs are compared. */
const instructionsOf = (connection: Run["connection"], problems: Problem[]) =>
  hashText(
    INSTRUCTIONS +
      (problems.some(asksAboutFluids) ? ABOUT_FLUIDS : "") +
      (connection.options.agent === "claude" ? skillText() : ""),
  ).slice(0, 12);

/** A name such as "2026-12-28-1530-qwen3", with only characters that every system allows. */
function runName({ options, name }: Run["connection"], now: Date): string {
  const date = now.toISOString().slice(0, 16).replace("T", "-").replace(":", "");
  const label = [options.agent, options.model].filter(Boolean).join("-") || name;
  return `${date}-${label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60)}`;
}

async function start(command: Start, deps: BenchDeps, signal: AbortSignal): Promise<number> {
  const { connection, repeats, minutes, note, maxCostUsd, withoutSimulation } = command;
  const problems = picked(await deps.problems(), command.problems);
  const setup = { ...(await deps.prepare()), Instructions: instructionsOf(connection, problems) };
  const agent = await (deps.agent ?? ((it) => agentFor(it, deps)))(connection);
  const now = deps.now?.() ?? new Date();
  const run: Run = {
    format: 1,
    startedAt: now.toISOString(),
    connection,
    note,
    problems: problems.map(({ id, sha256, solvable, undecided }) => ({ id, sha256, solvable, undecided })),
    repeats,
    minutes,
    limits: isBuiltIn(connection) ? { ...DEFAULT_LIMITS } : {},
    maxCostUsd: maxCostUsd ?? null,
    withoutSimulation,
    setup,
  };
  const folder = command.out ? resolve(command.out) : join(deps.runs, runName(connection, now));
  const store = await RunStore.create(folder, run).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new PatinaError({ message: `There is already a run at ${folder}. Choose another folder with --out.` });
  });
  return work(store, { problems, agent, maxCostUsd, tries: problems.length * repeats }, deps, signal);
}

async function resume(
  { run: name, maxCostUsd: raised }: Extract<BenchCommand, { kind: "resume" }>,
  deps: BenchDeps,
  signal: AbortSignal,
): Promise<number> {
  const store = await openRun(name, deps.runs);
  const { run } = store;
  if (raised !== undefined && run.maxCostUsd === null)
    throw new UsageError("This run has no cost limit, so --resume takes no --max-cost.");
  const all = await deps.problems();
  const problems = run.problems.map(({ id, sha256 }) => {
    const found = all.find((it) => it.id === id);
    if (found?.sha256 !== sha256)
      throw new PatinaError({ message: `The problem ${id} changed since this run started. Start a new run.` });
    return found;
  });
  const setup: Record<string, string> = {
    ...(await deps.prepare()),
    Instructions: instructionsOf(run.connection, problems),
  };
  // Tries made with another Patina aren't tries of the same thing.
  const changed = [...new Set([...Object.keys(setup), ...Object.keys(run.setup)])].find(
    (it) => setup[it] !== run.setup[it],
  );
  if (changed)
    throw new PatinaError({
      message: `${changed} changed since this run started, from ${run.setup[changed] ?? "none"} to ${setup[changed] ?? "none"}, so its tries couldn't be counted together. Start a new run.`,
    });
  const maxCostUsd = raised ?? run.maxCostUsd ?? undefined;
  const tries = await store.tries();
  const agent = await (deps.agent ?? ((it) => agentFor(it, deps)))(run.connection);
  if (maxCostUsd !== undefined) deps.write(`This run has cost about ${money(spentOn(tries))} so far.\n`);
  const waiting = run.problems.length * run.repeats - countedTries(tries).filter((it) => !isCutShort(it.ended)).length;
  if (waiting === 0) {
    deps.write("This run is finished, so there is nothing to carry on with.\n\n");
    deps.write(printable(report(run, tries)));
    return 0;
  }
  return work(store, { problems, agent, maxCostUsd, tries: waiting }, deps, signal);
}

async function work(
  store: RunStore,
  options: { problems: Problem[]; agent: BenchAgent; maxCostUsd: number | undefined; tries: number },
  deps: BenchDeps,
  signal: AbortSignal,
): Promise<number> {
  const { problems, agent, maxCostUsd, tries } = options;
  const say = (line: string) => deps.write(`${printable(line)}\n`);
  say(`${beforeTheRun(store.run, tries, maxCostUsd)}\n\nThe run is kept in ${store.folder}\n`);
  const early = await runBench({ store, problems, agent, judge: deps.judge, signal, maxCostUsd, say });
  const text = report(store.run, await store.tries());
  await store.writeReport(text);
  deps.write(`\n${printable(text)}`);
  if (!early) return 0;
  const more = early.kind === "cost" ? " --max-cost <a higher limit>" : "";
  say(`\n${early.message}\nCarry on with: patina bench --resume ${JSON.stringify(store.folder)}${more}`);
  return 1;
}

export async function runBenchCommand(args: string[], deps: BenchDeps = real): Promise<number> {
  const command = parseBench(args);
  if (isCompiled()) {
    console.error(
      "The benchmark's problems and results are kept with Patina's source, so run it from there. See bench/README.md.",
    );
    return 1;
  }
  try {
    switch (command.kind) {
      case "report": {
        const store = await openRun(command.run, deps.runs);
        deps.write(printable(report(store.run, await store.tries())));
        return 0;
      }
      case "compare": {
        const [a, b] = await Promise.all(
          command.runs.map(async (name) => {
            const store = await openRun(name, deps.runs);
            return { run: store.run, tries: await store.tries() };
          }),
        );
        if (a && b) deps.write(printable(compareRuns(a, b)));
        return 0;
      }
      case "reviewer":
        return await interruptible((signal) => reviewer(command.start, deps, signal));
      case "start":
        return await interruptible((signal) => start(command, deps, signal));
      case "resume":
        return await interruptible((signal) => resume(command, deps, signal));
    }
  } catch (error) {
    if (!(error instanceof PatinaError)) throw error;
    console.error(printable(error.message));
    return 1;
  }
}
