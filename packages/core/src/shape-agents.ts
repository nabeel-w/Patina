// Several agents that Patina starts itself, one for each shape (#265, row 67 in docs/decisions.md). Each works in a folder
// of its own with a copy of the project, so they can't influence each other or change the person's design. All that comes
// back is a kept shape. It is Patina's own agent, with the tools and the sandbox of "patina chat", but without the tool
// that proposes requirements. None of this approves anything or decides a result.
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Agent,
  type AgentEvent,
  askForIdeas,
  canEstimateCost,
  costAt,
  DEFAULT_LIMITS,
  dollars,
  type Idea,
  MOST_IDEA,
  MOST_NAME,
  priceOf,
  type Secrets,
  SessionStore,
  SharedBudget,
  type Stop,
  type Usage,
} from "@patina/agent";
import { type AgentAtWork, type AgentsState, MOST_ASKED_SHAPES } from "@patina/app-protocol";
import type { Core } from "@patina/mcp";
import { approvedFile, historyFile } from "@patina/requirements";
import { showingWork } from "./agent-work.ts";
import { stepTitle } from "./app-chat.ts";
import { printable } from "./build.ts";
import { type ChatOptions, goesTo, type OpenedModel, openModel, spentShort, whereOf } from "./chat.ts";
import { keepConcept, listConcepts, MOST_CONCEPTS } from "./concepts.ts";
import { designNow } from "./design.ts";
import { refuseLink } from "./last-build.ts";
import { projectCore, requirementsProblem } from "./mcp.ts";
import { readLimits, readStartVoxel } from "./project.ts";
import { sandboxProblem } from "./sandbox.ts";
import { approvalOf, ProjectVersions } from "./versions.ts";
import { PatinaError } from "./worker.ts";

export const FEWEST_AGENTS = 2;
/** The limit of one conversation for each agent, in one pool, so that one can use what another leaves. */
export const TOKENS_EACH = DEFAULT_LIMITS.tokens;
/** An agent that waits for its turn says so this often, or its tool call would seem to hang. */
const WAIT_MS = 60_000;
/** The steps of each agent that are shown. Its whole conversation is gone once it ends. */
const MOST_STEPS = 30;
const MOST_WORDS = 600;

const refuse = (message: string) => new PatinaError({ message });
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const oneLine = (text: string, most: number) => printable(text).replace(/\s+/g, " ").trim().slice(0, most).trim();

export type Asked = Pick<ChatOptions, "provider" | "url" | "thinking"> & {
  project: string;
  model: string;
  count: number;
  /** US dollars for all agents together, with the request for ideas. */
  maxCostUsd?: number | undefined;
};

export type ShapeAgentsDeps = {
  secrets: () => Secrets;
  model?: typeof openModel;
  core?: typeof projectCore;
  sandbox?: typeof sandboxProblem;
};

/** A model that is open, with the one limit for everything that is asked of it. */
export type Team = {
  asked: Asked;
  opened: OpenedModel;
  budget: SharedBudget;
  /** What the person reads before the agents start: where everything goes, and the limits. */
  before: string[];
  spent: () => string;
};

// Everything that can be refused is refused before a model costs anything.
/** `earlier` is what was spent on ideas that weren't used. It counts towards the same limit. */
export async function openTeam(asked: Asked, deps: ShapeAgentsDeps, earlier?: SharedBudget): Promise<Team> {
  const { project, provider, model, count, maxCostUsd, url } = asked;
  if (!Number.isInteger(count) || count < FEWEST_AGENTS || count > MOST_ASKED_SHAPES)
    throw refuse(`Patina starts from ${FEWEST_AGENTS} to ${MOST_ASKED_SHAPES} agents at once, not ${count}.`);
  if (maxCostUsd !== undefined && (provider === "local" || provider === "chatgpt" || !canEstimateCost(provider, model)))
    throw refuse(`Patina can't tell what ${model} costs, so it can't keep to a cost limit. Leave the limit out.`);
  const problem = await requirementsProblem(project);
  if (problem) throw refuse(typeof problem === "string" ? problem : problem.message);
  await roomFor(project, count);
  const noSandbox = await (deps.sandbox ?? sandboxProblem)();
  if (noSandbox) throw refuse(noSandbox);
  const opened = await (deps.model ?? openModel)({ provider, model, url, thinking: asked.thinking }, deps.secrets());
  const tokens = TOKENS_EACH * count;
  const price = priceOf(provider, model);
  const costOf = price && ((usage: Usage) => costAt(price, usage));
  const budget = new SharedBudget({ tokens, costUsd: maxCostUsd }, { costOf, earlier });
  const isCloud = provider !== "local" && provider !== "chatgpt";
  return {
    asked,
    opened,
    budget,
    before: [
      ...(opened.notice ? [opened.notice] : []),
      ...goesTo(whereOf(opened, provider, { url, maxCost: undefined }), "agents"),
      `All agents together may use ${tokens.toLocaleString("en-GB")} tokens.${
        maxCostUsd !== undefined
          ? ` Patina also stops before a reply that would likely take them past ${dollars(maxCostUsd)}.`
          : isCloud
            ? " There is no limit in dollars."
            : ""
      }`,
      ...(provider === "chatgpt" ? ["Patina can't tell how much of your plan that is."] : []),
      provider === "local"
        ? "They work one after another, because the model runs on a computer of your own."
        : "They think at the same time, and build one after another.",
      "Nobody is asked anything while they work. You can stop one or all of them.",
    ],
    spent: () => spentShort(budget.usage, provider, budget.costUnknown).replace(/\s+│\s+/g, ", "),
  };
}

async function roomFor(project: string, count: number): Promise<string[]> {
  const kept = (await listConcepts(project)).map((it) => it.name);
  const room = MOST_CONCEPTS - kept.length;
  if (count > room)
    throw refuse(
      `Patina compares at most ${MOST_CONCEPTS} shapes, and there are ${kept.length} already, so there is room for ${room} more. Take one away in the desktop app, under Shapes, or ask for fewer.`,
    );
  return kept;
}

/** One idea for each agent, from one request. The person can change them before anything starts. */
export async function suggestIdeas(
  { asked, opened, budget }: Team,
  wishes: string,
  signal: AbortSignal,
): Promise<Idea[]> {
  const { project, count } = asked;
  const kept = await roomFor(project, count);
  const { ideas } = await askForIdeas(
    budget.share(opened.model),
    { count, design: await designNow(project), wishes, kept },
    signal,
  );
  return ideas.map(({ name, idea }) => ({ name: oneLine(name, MOST_NAME), idea: oneLine(idea, MOST_IDEA) }));
}

/** What is wrong with the list that the person settled on, or undefined. */
export function ideasProblem(ideas: readonly Idea[], kept: readonly string[]): string | undefined {
  if (!ideas.length || ideas.length > MOST_ASKED_SHAPES) return `Give from 1 to ${MOST_ASKED_SHAPES} ideas.`;
  const names = new Set(kept.map((it) => it.toLowerCase()));
  for (const { name, idea } of ideas) {
    if (!oneLine(name, MOST_NAME) || !oneLine(idea, MOST_IDEA)) return "Each shape needs a name and an idea.";
    const same = oneLine(name, MOST_NAME).toLowerCase();
    if (names.has(same))
      return `Two shapes can't both be called "${oneLine(name, MOST_NAME)}". Change one of the names.`;
    names.add(same);
  }
  return undefined;
}

/**
 * A copy of the project for one agent, outside the project. The approval is copied with the requirements, byte for byte,
 * and still has to fit them, so nothing is approved here.
 */
async function copyFor(project: string): Promise<string> {
  const versions = new ProjectVersions(project);
  const folder = await mkdtemp(join(tmpdir(), `${COPY}${process.pid}-`));
  try {
    for (const name of [approvedFile, historyFile]) {
      await refuseLink(join(project, name));
      await copyFile(join(project, name), join(folder, name));
    }
    if ((await approvalOf(folder)).state !== "approved")
      throw refuse("The requirements changed just now and aren't approved. Approve them in Patina, then start again.");
    const { timeSeconds, memoryMb } = readLimits(join(project, "model", "Model.cs"));
    await writeFile(
      join(folder, "patina.yaml"),
      `limits:\n  time_seconds: ${timeSeconds}\n  memory_mb: ${memoryMb}\nvoxel_mm: ${readStartVoxel(project)}\n`,
    );
    await refuseLink(join(project, "model"));
    if (await versions.hasModel()) {
      const { file, text } = await versions.currentModel();
      const parameters = await versions.currentParameters();
      await mkdir(join(folder, "model"));
      await writeFile(join(folder, "model", file), text);
      if (Object.keys(parameters).length)
        await writeFile(join(folder, "params.json"), `${JSON.stringify(parameters, null, 2)}\n`);
    }
    return folder;
  } catch (error) {
    await remove(folder);
    throw error;
  }
}

// Windows can hold a file for a moment after a build ends.
const remove = (folder: string) =>
  rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});

const COPY = "patina-shape-";

/** Whether the program with that number still runs. One of another user's does, and its folder isn't ours to remove. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Removes the copies of a Patina that was ended before it could, as when its window closes while agents work. */
export async function removeLeftCopies(): Promise<void> {
  for (const name of await readdir(tmpdir()).catch(() => [])) {
    const pid = Number(name.startsWith(COPY) ? /^([1-9]\d*)-/.exec(name.slice(COPY.length))?.[1] : undefined);
    if (pid && !isAlive(pid)) await remove(join(tmpdir(), name));
  }
}

/** Lets one piece of work run at a time. One that is stopped while it waits never starts. */
export function oneByOne(waitMs = WAIT_MS) {
  let tail: Promise<unknown> = Promise.resolve();
  let inLine = 0;
  return async function turn<T>(signal: AbortSignal, onWait: () => void, work: () => Promise<T>): Promise<T> {
    const before = tail;
    let end = () => {};
    const mine = new Promise<void>((done) => {
      end = done;
    });
    tail = before.then(() => mine);
    if (inLine++) onWait();
    const beat = setInterval(onWait, waitMs);
    try {
      await new Promise<void>((done) => {
        const go = () => {
          signal.removeEventListener("abort", go);
          done();
        };
        signal.addEventListener("abort", go, { once: true });
        if (signal.aborted) go();
        void before.then(go);
      });
      clearInterval(beat);
      signal.throwIfAborted();
      return await work();
    } finally {
      clearInterval(beat);
      inLine--;
      end();
    }
  };
}

const CANCELLED = { ok: false as const, message: "It was cancelled.", kind: "cancelled" as const, codes: [] };

/** The tools' core for one agent: its own folder, its turn to build, and the one shape that it may keep. */
function coreFor(
  team: Team,
  folder: string,
  name: string,
  turn: ReturnType<typeof oneByOne>,
  keepTurn: ReturnType<typeof oneByOne>,
  onKept: (id: number) => void,
  make: typeof projectCore,
): Core {
  const { project } = team.asked;
  const inFolder = make(folder);
  // The window says that an agent is building, in the person's project and not in the copy.
  const core = showingWork(inFolder, project);
  let mine: number | undefined;
  const inTurn = async <T>(signal: AbortSignal, onWait = () => {}, work: () => Promise<T>) => {
    try {
      return await turn(signal, onWait, work);
    } catch (error) {
      if (signal.aborted) return CANCELLED;
      throw error;
    }
  };
  return {
    ...core,
    build: (request, onStage, signal, onWait) => inTurn(signal, onWait, () => core.build(request, onStage, signal)),
    check: (request, onStage, signal, onWait) => inTurn(signal, onWait, () => core.check(request, onStage, signal)),
    async keepConcept({ idea }) {
      try {
        // Under the name that the person saw, whatever the agent calls it.
        const { concept, replaced } = await keepTurn(
          new AbortController().signal,
          () => {},
          () => keepConcept(project, { name, idea }, { folder, mine }),
        );
        mine = concept.id;
        onKept(concept.id);
        return { ok: true, id: concept.id, name: concept.name, replaced, names: [concept.name] };
      } catch (error) {
        if (!(error instanceof PatinaError)) throw error;
        return { ok: false, message: error.message };
      }
    },
  };
}

function wordsFor(ideas: readonly Idea[], index: number, wishes: string): string {
  const { name, idea } = ideas[index] as Idea;
  const others = ideas.filter((_, at) => at !== index).map((it) => `- ${it.name}: ${it.idea}`);
  return [
    `Make one shape for this part, and keep it under the name "${name}".`,
    `The idea: ${idea}`,
    ...(wishes.trim() ? [`What matters to me: ${wishes.trim()}`] : []),
    ...(others.length ? ["Others make these, so don't make one of them:", ...others] : []),
  ].join("\n");
}

const ENDED: Partial<Record<Stop["kind"], AgentAtWork["status"]>> = { cancelled: "stopped", failed: "failed" };

export type Running = {
  /** Ends when every agent has, and never fails. */
  done: Promise<AgentsState>;
  /** Stops one agent by its number, or all of them. Shapes that are kept stay. */
  stop: (agent?: number) => void;
};

/** Starts one agent for each idea. `onChange` gets the whole state each time that something in it changes. */
export async function startAgents(
  team: Team,
  given: readonly Idea[],
  wishes: string,
  deps: ShapeAgentsDeps,
  onChange: (state: AgentsState) => void = () => {},
): Promise<Running> {
  const { project, provider } = team.asked;
  await removeLeftCopies();
  const problem = ideasProblem(given, await roomFor(project, given.length));
  if (problem) throw refuse(problem);
  // They may have changed since the ideas were suggested.
  const unapproved = await requirementsProblem(project);
  if (unapproved) throw refuse(typeof unapproved === "string" ? unapproved : unapproved.message);
  const ideas = given.map(({ name, idea }) => ({ name: oneLine(name, MOST_NAME), idea: oneLine(idea, MOST_IDEA) }));

  const agents: AgentAtWork[] = ideas.map((it, index) => ({ id: index + 1, ...it, status: "waiting", steps: [] }));
  const stops = agents.map(() => new AbortController());
  let isRunning = true;
  const state = (): AgentsState => ({ running: isRunning, agents: structuredClone(agents), spent: team.spent() });
  const change = (index: number, to: Partial<AgentAtWork>) => {
    Object.assign(agents[index] as AgentAtWork, to);
    onChange(state());
  };
  const turn = oneByOne();
  const keepTurn = oneByOne();

  const work = async (index: number) => {
    const signal = (stops[index] as AbortController).signal;
    const it = agents[index] as AgentAtWork;
    if (signal.aborted) return change(index, { status: "stopped", message: "Stopped before it began." });
    change(index, { status: "working" });
    let folder: string | undefined;
    let store: SessionStore | undefined;
    let agent: Agent | undefined;
    const hear = (event: AgentEvent) => {
      const { steps } = it;
      if (event.type === "tool") {
        const next = [...steps, { title: stepTitle(event.name), status: "running" as const }].slice(-MOST_STEPS);
        change(index, { steps: next, doing: undefined });
      } else if (event.type === "progress") {
        if (event.message) change(index, { doing: oneLine(event.message, 200) });
      } else if (event.type === "result") {
        const status = event.isError ? ("failed" as const) : ("done" as const);
        change(index, {
          steps: steps.map((one, at) => (at === steps.length - 1 ? { ...one, status } : one)),
          doing: undefined,
        });
      } else if (event.type === "text") change(index, { words: oneLine(event.text, MOST_WORDS) });
      else if (event.type === "usage") change(index, {});
    };
    let ended: Stop;
    try {
      folder = await copyFor(project);
      store = new SessionStore(folder);
      const core = coreFor(
        team,
        folder,
        it.name,
        turn,
        keepTurn,
        (shape) => change(index, { shape }),
        deps.core ?? projectCore,
      );
      agent = await Agent.start({
        project: folder,
        core,
        model: team.budget.share(team.opened.model),
        store,
        alone: { agents: agents.length },
        // The pool's limit holds instead.
        limits: { tokens: Number.POSITIVE_INFINITY },
        onEvent: hear,
      });
      ended = await agent.send(wordsFor(ideas, index, wishes), signal);
    } catch (error) {
      ended = { kind: "failed", message: messageOf(error) };
    } finally {
      await agent?.close().catch(() => {});
      store?.close();
      if (folder && existsSync(folder)) await remove(folder);
    }
    const message = ended.kind === "answered" ? "It ended without keeping a shape." : oneLine(ended.message, 2_000);
    const steps = it.steps.map((one) => (one.status === "running" ? { ...one, status: "stopped" as const } : one));
    // A shape that was kept stays, however the agent ended.
    change(index, {
      steps,
      doing: undefined,
      status: it.shape === undefined ? (ENDED[ended.kind] ?? "none") : "kept",
      ...(it.shape === undefined ? { message } : {}),
    });
  };

  const all = async () => {
    // One computer hardly runs two local models at once, and each would wait for the other anyway.
    if (provider === "local") for (const index of agents.keys()) await work(index);
    else await Promise.all(agents.map((_, index) => work(index)));
    isRunning = false;
    const last = state();
    onChange(last);
    return last;
  };
  onChange(state());
  return {
    done: all(),
    stop: (agent) => {
      for (const [index, it] of stops.entries()) if (agent === undefined || agent === index + 1) it.abort();
    },
  };
}
