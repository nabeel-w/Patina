// "patina agent" (#36). Starts an agent the user has installed, over the Agent Client Protocol, with Patina's tools.
// The agent handles its own login, and Patina passes every permission request to the user.
import { statSync } from "node:fs";
import { constants } from "node:os";
import { resolve } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  AGENTS,
  type AgentEvent,
  type Conversation,
  type FoundAgent,
  findAgents,
  knownAgent,
  type Permission,
  type Talked,
  talk,
} from "@patina/acp";
import { printable, UsageError } from "./build.ts";
import { serverCommand } from "./connect.ts";

export const AGENT_USAGE = `       patina agent [--project <folder>]
                                       List the agents Patina can start: ${AGENTS.map((it) => it.id).join(", ")}
       patina agent <name> [--project <folder>]
                                       Talk to that agent, with Patina's tools`;

export function parseAgent(args: string[]): { name: string | undefined; project: string } {
  let parsed: { values: { project: string }; positionals: string[] };
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { project: { type: "string", default: "." } } });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (positionals.length > 1) throw new UsageError(`Name one agent, such as "patina agent ${AGENTS[0]?.id}".`);
  const project = resolve(values.project);
  if (!statSync(project, { throwIfNoEntry: false })?.isDirectory())
    throw new UsageError(`There is no folder at ${project}.`);
  return { name: positionals[0], project };
}

/** Which known agents are installed, and how to start one. */
export function listAgents(found: FoundAgent[]): string {
  const installed = new Set(found.map((it) => it.id));
  const lines = AGENTS.map(
    (it) =>
      `  ${installed.has(it.id) ? "✓ installed  " : "✗ not found  "}${it.id.padEnd(9)} ${it.name} (${it.command})`,
  );
  const next = found.length
    ? `Start one with "patina agent ${found[0]?.id}".`
    : "None of them is installed, or your terminal can't find them. Install one, sign in with its own command, then try again.";
  return ["Agents that Patina can start over ACP:", ...lines, "", next].join("\n");
}

/** What the user reads before the agent starts. */
export function beforeYouStart(agent: FoundAgent, project: string): string {
  return [
    `Starting ${agent.name} (${agent.path}) in ${project}, with Patina's tools.`,
    ...(process.platform === "darwin"
      ? []
      : ["Patina can't build models on this system yet, because it has no sandbox for it. It works on macOS."]),
    "",
    "Before you start:",
    "- Patina runs the models the agent writes in a sandbox, with no network and no access to your files.",
    `- ${agent.name}'s own tools, such as its shell and file editing, are NOT in that sandbox. They follow`,
    `  ${agent.name}'s own permissions. When it asks Patina, you choose, so read what it wants to run first.`,
    ...(agent.askFirstMode
      ? [`- Patina sets ${agent.name} to its "${agent.askFirstMode}" mode, so that it asks before it changes a file.`]
      : []),
    `- ${agent.name} handles your login and your plan's usage. Patina never sees either.`,
    "",
    "Describe the part you need. Ctrl-C stops the agent's current turn, and Ctrl-D or /exit ends the conversation.",
  ].join("\n");
}

/**
 * The terminal side of a conversation: lines from `lines`, the agent's words and steps to `write`. Lines are queued as
 * they arrive, so that piped input isn't lost. `end` stops the agent, on a second Ctrl-C during a turn.
 */
export function terminalConversation(lines: Interface, write: (text: string) => void, end: () => void): Conversation {
  let turn: AbortController | undefined;
  let midLine = false;
  // True after a prompt with no typed line after it, as when piped input has run out.
  let afterPrompt = false;
  const say = (text: string) => {
    if (midLine || afterPrompt) write("\n");
    midLine = false;
    afterPrompt = false;
    write(`${text}\n`);
  };
  lines.on("SIGINT", () => {
    if (turn && !turn.signal.aborted) {
      say("Stopping this turn. Press Ctrl-C again to end the conversation.");
      turn.abort();
    } else if (turn) {
      say("Ending the conversation.");
      end();
    } else lines.close();
  });
  const queued: string[] = [];
  let closed = false;
  let waiting: ((line: string | undefined) => void) | undefined;
  lines.on("line", (line) => {
    afterPrompt = false;
    if (waiting) waiting(line);
    else queued.push(line);
  });
  lines.once("close", () => {
    closed = true;
    // A turn under way finishes, so that piped input that has all been read still gets its answers.
    waiting?.(undefined);
  });
  /**
   * A typed line, or undefined once the input has ended, by Ctrl-D or the end of a pipe. With `fresh`, in a terminal,
   * only a line typed after the prompt counts, and earlier ones wait for the next message: an answer typed before the
   * person saw the question would approve a step they never read. Piped input has no such timing, so it is all used.
   */
  const ask = (prompt: string, signal?: AbortSignal, fresh = false) =>
    new Promise<string | undefined>((resolve) => {
      if (!closed) {
        lines.setPrompt(prompt);
        lines.prompt();
        afterPrompt = true;
      }
      const line = fresh && lines.terminal ? undefined : queued.shift();
      if (line !== undefined || closed || signal?.aborted) return resolve(line);
      const done = (value: string | undefined) => {
        waiting = undefined;
        signal?.removeEventListener("abort", abort);
        resolve(value);
      };
      const abort = () => {
        say("  (the question was withdrawn)");
        done(undefined);
      };
      signal?.addEventListener("abort", abort, { once: true });
      waiting = done;
    });
  const titles = new Map<string, string>();
  const question = async (permission: Permission, signal: AbortSignal) => {
    if (signal.aborted) return undefined;
    const options = permission.options.map(
      (it, index) => `  ${index + 1}. ${printable(it.name)} (${KINDS[it.kind] ?? printable(it.kind)})`,
    );
    const input = permission.input
      ? printable(permission.input)
          .split("\n")
          .map((line) => `    ${line}`)
      : ["    The agent gave no details. Go by the name above, or refuse it."];
    say(
      [
        `The agent asks to: ${printable(permission.title)}${permission.kind ? ` (${permission.kind})` : ""}`,
        ...input,
        ...options,
        "  Anything else refuses.",
      ].join("\n"),
    );
    const answer = await ask("choose> ", signal, true);
    return answer === undefined ? undefined : permission.options[Number(answer.trim()) - 1]?.id;
  };
  // An agent that runs steps side by side can ask several questions at once, and there is one line to answer on.
  let earlier: Promise<unknown> = Promise.resolve();
  return {
    async next() {
      turn = undefined;
      const text = await ask("\nyou> ");
      return text?.trim() === "/exit" ? undefined : text;
    },
    show(event: AgentEvent) {
      if (event.type === "cost") return; // For the benchmark. Here the agent's own account shows it.
      if (event.type === "text") {
        if (afterPrompt) write("\n");
        afterPrompt = false;
        write(printable(event.text));
        midLine = !event.text.endsWith("\n");
      } else if (event.type === "tool") {
        if (event.title) titles.set(event.id, printable(event.title));
        const title = titles.get(event.id) ?? "a step";
        if (event.status === "completed") say(`  ✓ done: ${title}`);
        else if (event.status === "failed") say(`  ✗ failed: ${title}`);
        else if (event.title) say(`  … ${title}`);
      } else if (event.type === "plan") {
        say(["  Plan:", ...event.steps.map((step, index) => `  ${index + 1}. ${printable(step)}`)].join("\n"));
      } else if (event.type === "failed") {
        say(`  ✗ ${printable(event.message)}`);
      } else if (event.type === "stopped" && event.reason !== "end_turn") {
        say(`  (${STOPPED[event.reason]})`);
      } else if (midLine) say("");
    },
    choose(permission: Permission, signal: AbortSignal) {
      const answer = earlier.then(() => question(permission, signal));
      earlier = answer.catch(() => {});
      return answer;
    },
    turn() {
      turn = new AbortController();
      return turn.signal;
    },
  };
}

/** What each kind of answer does, in words, because an option's name alone can mislead. */
const KINDS: Record<string, string> = {
  allow_once: "allows it this time",
  allow_always: "allows it from now on",
  reject_once: "refuses it this time",
  reject_always: "refuses it from now on",
};

const STOPPED = {
  end_turn: "finished",
  max_tokens: "stopped: it reached its output limit",
  max_turn_requests: "stopped: it reached its limit of steps for one turn",
  refusal: "stopped: it refused",
  cancelled: "stopped",
} as const;

/** What ends Patina from outside. In a terminal, Ctrl-C doesn't come this way. */
const SIGNALS = ["SIGTERM", "SIGHUP", "SIGINT"] as const;

export type AgentDeps = {
  find: () => FoundAgent[];
  talk: typeof talk;
  open: () => Interface;
  write: (text: string) => void;
};

const terminal: AgentDeps = {
  find: () => findAgents(),
  talk,
  open: () => createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY }),
  write: (text) => process.stdout.write(text),
};

export async function runAgentCommand(args: string[], deps: AgentDeps = terminal): Promise<number> {
  const { name, project } = parseAgent(args);
  const found = deps.find();
  if (name === undefined) {
    deps.write(`${listAgents(found)}\n`);
    return 0;
  }
  const known = knownAgent(name);
  if (typeof known === "string") throw new UsageError(known);
  const agent = found.find((it) => it.id === known.id);
  if (!agent) {
    console.error(
      `${known.name} isn't installed, or your terminal can't find "${known.command}". Install it, sign in ` +
        `(${known.signIn}), then try again.`,
    );
    return 1;
  }
  deps.write(`${beforeYouStart(agent, project)}\n`);
  const lines = deps.open();
  const ending = new AbortController();
  // Ended from outside, or its window was closed. The agent is another process, so without this it could carry on alone.
  let endedBy: (typeof SIGNALS)[number] | undefined;
  const endFrom = (signal: (typeof SIGNALS)[number]) => {
    endedBy ??= signal;
    ending.abort();
  };
  for (const signal of SIGNALS) process.on(signal, endFrom);
  // A closed window can't be written to, and that mustn't stop the wait for the agent to exit.
  const ignore = () => {};
  process.stdout.on("error", ignore);
  let result: Talked;
  try {
    result = await deps.talk({
      agent,
      project,
      tools: serverCommand(project),
      conversation: terminalConversation(lines, deps.write, () => ending.abort()),
      signal: ending.signal,
    });
  } finally {
    lines.close();
    for (const signal of SIGNALS) process.off(signal, endFrom);
    process.stdout.off("error", ignore);
  }
  // As a shell reports a program that a signal ended.
  if (endedBy) return 128 + constants.signals[endedBy];
  if (result.ok) return 0;
  console.error(printable(result.message));
  return 1;
}
