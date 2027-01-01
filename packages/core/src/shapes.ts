// The "patina shapes" command (#265): starts one agent for each shape, and shows what each does. See shape-agents.ts.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { type Idea, keychain, MOST_IDEA, MOST_NAME } from "@patina/agent";
import { type AgentAtWork, type AgentsState, MOST_ASKED_SHAPES } from "@patina/app-protocol";
import { interruptible, parseNumber, printable, UsageError } from "./build.ts";
import { lineReader, parseChat } from "./chat.ts";
import { listConcepts } from "./concepts.ts";
import {
  type Asked,
  FEWEST_AGENTS,
  ideasProblem,
  openTeam,
  type ShapeAgentsDeps,
  startAgents,
  suggestIdeas,
} from "./shape-agents.ts";

export const SHAPES_USAGE = `       patina shapes --model <name> [--provider <provider>] [--max-cost <dollars>] [options]
                                       Start several agents at once, one for each shape, to compare with "patina explore".
                                       They use the model that you name, as "patina chat" does, and nobody is asked
                                       anything while they work

         --count <n>       How many, from ${FEWEST_AGENTS} to ${MOST_ASKED_SHAPES}. Default 3
         --wish <text>     What matters to you, such as "printed without supports"
         --idea <text>     What one agent should make, such as "Two ribs: they carry the load to the wall". Repeat it
                           for each agent. Without it, the model suggests the ideas and you can change them
         --url, --thinking For a local model, as in "patina chat"
         --project <folder>`;

export type ShapesOptions = Asked & { wishes: string; ideas: Idea[] };

/** "Name: how it carries the load". Without a name, the first words are the name. */
export function ideaFrom(text: string): Idea {
  const line = text.replace(/\s+/g, " ").trim();
  const at = line.indexOf(":");
  const [name, idea] =
    at > 0 && at <= MOST_NAME
      ? [line.slice(0, at), line.slice(at + 1).trim()]
      : [line.split(" ").slice(0, 4).join(" "), line];
  return { name: name.trim().slice(0, MOST_NAME), idea: (idea || name).slice(0, MOST_IDEA) };
}

const parse = (args: string[]) =>
  parseArgs({
    args,
    options: {
      project: { type: "string", default: "." },
      model: { type: "string" },
      provider: { type: "string" },
      url: { type: "string" },
      thinking: { type: "string" },
      "max-cost": { type: "string" },
      count: { type: "string" },
      wish: { type: "string", default: "" },
      idea: { type: "string", multiple: true, default: [] },
    },
  });

export function parseShapes(args: string[]): ShapesOptions {
  let values: ReturnType<typeof parse>["values"];
  try {
    values = parse(args).values;
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const project = resolve(values.project);
  if (!statSync(project, { throwIfNoEntry: false })?.isDirectory())
    throw new UsageError(`There is no folder at ${project}.`);
  const ideas = values.idea.map(ideaFrom);
  if (ideas.length && values.count !== undefined)
    throw new UsageError("Give --count or --idea, not both. There is one agent for each idea.");
  const count = ideas.length || parseNumber(values.count ?? "3", "--count");
  if (!Number.isInteger(count) || count < FEWEST_AGENTS || count > MOST_ASKED_SHAPES)
    throw new UsageError(`Patina starts from ${FEWEST_AGENTS} to ${MOST_ASKED_SHAPES} agents at once, not ${count}.`);
  // The same rules as "patina chat", for the model, the provider, the address and the limit.
  const chosen = parseChat(
    (["model", "provider", "url", "thinking", "max-cost"] as const).flatMap((name) =>
      values[name] === undefined ? [] : [`--${name}=${values[name]}`],
    ),
  );
  return {
    project,
    provider: chosen.provider,
    model: chosen.model ?? "",
    url: chosen.url,
    thinking: chosen.thinking,
    maxCostUsd: chosen.maxCost,
    count,
    wishes: values.wish,
    ideas,
  };
}

export type ShapesDeps = ShapeAgentsDeps & {
  write: (text: string) => void;
  open: () => Interface;
  /** Whether a person is at the terminal. */
  interactive: boolean;
};

const terminal: ShapesDeps = {
  secrets: keychain,
  write: (text) => process.stdout.write(text),
  open: () => createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY }),
  interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
};

/** Lets the person change the ideas. Undefined if they leave. */
async function settle(
  ideas: Idea[],
  kept: string[],
  { ask, drop }: ReturnType<typeof lineReader>,
  deps: ShapesDeps,
): Promise<Idea[] | undefined> {
  const settled = [...ideas];
  for (;;) {
    deps.write(
      `\n${settled.map((it, index) => printable(`${index + 1}. ${it.name || "(no name)"}: ${it.idea || "(no idea yet)"}`)).join("\n")}\n\n`,
    );
    const problem = ideasProblem(settled, kept);
    if (problem) deps.write(`${printable(problem)}\n`);
    // A "y" that was typed before these ideas were on the screen isn't an answer to them.
    drop();
    const answer = await ask(
      problem
        ? "Type a number to change that one, or n to leave: "
        : `Start these ${settled.length} agents? Type y, a number to change that one, or n to leave: `,
    );
    const said = answer?.trim().toLowerCase();
    if (said === undefined || said === "n" || said === "no") return undefined;
    if ((said === "y" || said === "yes") && !problem) return settled;
    const number = Number(said);
    if (said && Number.isInteger(number) && number >= 1 && number <= settled.length) {
      const text = await ask(`${number}, as "Name: how it carries the load": `);
      if (text === undefined) return undefined;
      if (text.trim()) settled[number - 1] = ideaFrom(text);
    }
  }
}

const STATUS: Record<AgentAtWork["status"], string> = {
  waiting: "… Waiting",
  working: "… Working",
  kept: "+ Kept a shape",
  none: "- No shape",
  stopped: "■ Stopped",
  failed: "✗ Failed",
};

/** Says in a line what is new since the state before, with the shape's name on each. */
function teller(write: (text: string) => void) {
  const before = new Map<number, AgentAtWork>();
  return ({ agents }: AgentsState) => {
    for (const it of agents) {
      const last = before.get(it.id);
      const say = (text: string) =>
        write(
          printable(`${it.name}  ${text}`)
            .replace(/\s*\n\s*/g, " ")
            .concat("\n"),
        );
      const step = it.steps.at(-1);
      const was = last?.steps.at(-1);
      if (it.words !== undefined && it.words !== last?.words) say(`agent> ${it.words}`);
      if (step && (step.title !== was?.title || step.status !== was.status || it.steps.length !== last?.steps.length)) {
        if (step.status === "running") say(`… ${step.title}`);
        else if (step.status === "failed") say(`✗ ${step.title}`);
      }
      if (it.doing && it.doing !== last?.doing) say(`  ${it.doing}`);
      if (last && it.status !== last.status) say(`${STATUS[it.status]}${it.message ? `. ${it.message}` : ""}`);
      before.set(it.id, it);
    }
  };
}

/** Returns the exit code: 0 when a shape was kept, 1 when none was. */
export async function runShapes(args: string[], deps: ShapesDeps = terminal): Promise<number> {
  const { wishes, ideas: given, ...asked } = parseShapes(args);
  const say = (text: string) => deps.write(`${printable(text)}\n`);
  // Only so that an agent with a shell doesn't start others by mistake. Anything that runs as the user can get past it.
  if (!deps.interactive) {
    console.error('"patina shapes" starts agents that use your model, so it needs you at a terminal to say yes.');
    return 1;
  }
  let lines: Interface | undefined;
  try {
    const team = await openTeam(asked, deps);
    say(
      [
        `${asked.count} of Patina's agents, with the model ${asked.model}, in ${asked.project}.`,
        "",
        "Before you start:",
        ...team.before.map((it) => `- ${it}`),
        "- Your design and your requirements stay as they are. Each agent can only add a shape to compare.",
      ].join("\n"),
    );
    // From here on, so that what is typed while the model thinks is known to have come too early.
    lines = deps.open();
    const reader = lineReader(lines);
    let isAsking = false;
    // While the keys are read here, Ctrl-C comes here and not as a signal.
    lines.on("SIGINT", () => (isAsking ? process.emit("SIGINT", "SIGINT") : lines?.close()));
    let ideas = given;
    if (!ideas.length) {
      say("\nAsking the model for an idea for each agent…");
      isAsking = true;
      const suggested = await interruptible((signal) =>
        suggestIdeas(team, wishes, signal).catch((error) => {
          if (signal.aborted) return undefined;
          throw error;
        }),
      );
      isAsking = false;
      if (!suggested) {
        say("Stopped. No agent was started.");
        return 1;
      }
      ideas = suggested;
      if (ideas.length < asked.count)
        say(`The model gave ${ideas.length || "no"} ideas that Patina could read. Write the others yourself.`);
      while (ideas.length < asked.count) ideas.push({ name: "", idea: "" });
      say(`That took ${team.spent()}.`);
    }
    const kept = (await listConcepts(asked.project)).map((it) => it.name);
    const settled = await settle(ideas, kept, reader, deps);
    lines.close();
    if (!settled) {
      say("Nothing was started.");
      return 1;
    }
    say("\nStop them all with Ctrl-C. Shapes that are kept by then stay.\n");
    const last = await interruptible(async (signal) => {
      const running = await startAgents(team, settled, wishes, deps, teller(deps.write));
      const stop = () => running.stop();
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      return running.done;
    });
    const shapes = last.agents.filter((it) => it.shape !== undefined);
    say(
      [
        "",
        ...last.agents.map((it) => `${STATUS[it.status]}: ${it.name}${it.message ? `. ${it.message}` : ""}`),
        "",
        `All agents together used ${last.spent}.`,
        shapes.length
          ? 'None of these is a result. Compare them with "patina explore", or in Patina\'s desktop app under "Shapes".'
          : "No shape was kept.",
      ].join("\n"),
    );
    return shapes.length ? 0 : 1;
  } catch (error) {
    console.error(printable(error instanceof Error ? error.message : String(error)));
    return 1;
  } finally {
    lines?.close();
  }
}
