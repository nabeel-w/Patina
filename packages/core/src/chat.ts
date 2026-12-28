// "patina chat" (#33, #35): the built-in agent in the terminal, with a local model or a cloud model and the user's own
// key. The model works through Patina's own tools, code decides when the loop stops, and only the person at the
// terminal approves requirements.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  Agent,
  type AgentEvent,
  canEstimateCost,
  cloudModel,
  dollars,
  isProvider,
  keychain,
  loadCredentials,
  localModel,
  type Model,
  OLLAMA_URL,
  PROVIDER_NAMES,
  PROVIDERS,
  type ProviderName,
  type Secrets,
  SessionStore,
} from "@patina/agent";
import { printable, UsageError } from "./build.ts";
import { projectCore } from "./mcp.ts";
import { review } from "./review.ts";

export const CHAT_USAGE = `       patina chat --model <name> [--url <server>] [--project <folder>] [--resume [<session>]]
                                       Design a part with Patina's own agent, using a local model such as one from Ollama
       patina chat --provider <provider> --model <name> [--max-cost <dollars>] [--project <folder>] [--resume [<session>]]
                                       The same with a cloud model and your own key, kept with "patina keys set"
       patina chat --sessions [--project <folder>]
                                       List the saved conversations`;

export type ChatOptions = {
  project: string;
  model: string | undefined;
  /** "local" for Ollama or another server at --url, or a cloud provider. */
  provider: "local" | ProviderName;
  url: string;
  /** US dollars for the whole conversation. */
  maxCost: number | undefined;
  /** A session number, "latest", or undefined for a new one. */
  resume: number | "latest" | undefined;
  sessions: boolean;
};

export function parseChat(args: string[]): ChatOptions {
  let parsed: ReturnType<typeof parse>;
  const parse = () =>
    parseArgs({
      args,
      allowPositionals: true,
      options: {
        project: { type: "string", default: "." },
        model: { type: "string" },
        url: { type: "string" },
        provider: { type: "string", default: "local" },
        "max-cost": { type: "string" },
        resume: { type: "boolean", default: false },
        sessions: { type: "boolean", default: false },
      },
    });
  try {
    parsed = parse();
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  // "--resume 3" arrives as --resume and a positional, because parseArgs has no optional values.
  if (positionals.length > 1 || (positionals.length && !values.resume))
    throw new UsageError(`"patina chat" takes no "${positionals.join(" ")}". Did you mean --resume ${positionals[0]}?`);
  let resume: ChatOptions["resume"];
  if (values.resume) {
    const [number] = positionals;
    if (number !== undefined && !/^[1-9]\d{0,8}$/.test(number))
      throw new UsageError(`A session is a number such as 3, not "${number}".`);
    resume = number === undefined ? "latest" : Number(number);
  }
  const project = resolve(values.project);
  if (!statSync(project, { throwIfNoEntry: false })?.isDirectory())
    throw new UsageError(`There is no folder at ${project}.`);
  if (values.sessions && (values.model || values.resume))
    throw new UsageError('"--sessions" only lists conversations, so it takes no --model or --resume.');
  const provider = values.provider;
  if (provider !== "local" && !isProvider(provider))
    throw new UsageError(`There is no provider "${provider}". Use local, or one of ${PROVIDER_NAMES.join(", ")}.`);
  if (!values.sessions && !values.model)
    throw new UsageError(
      provider === "local"
        ? 'Name the model to use, such as "--model qwen3". "ollama list" shows the ones you have.'
        : `Name the model to use, such as "--model ${PROVIDERS[provider].example}".`,
    );
  // A key goes only to its provider's own address, never to one typed here.
  if (provider !== "local" && values.url !== undefined)
    throw new UsageError(
      `--url is only for a local model. ${PROVIDERS[provider].label} is always reached at its own address.`,
    );
  const url = values.url ?? OLLAMA_URL;
  if (!/^https?:\/\//.test(url)) throw new UsageError(`--url must start with http:// or https://, not "${url}".`);
  const address = URL.canParse(url) ? new URL(url) : undefined;
  if (address?.username || address?.password)
    throw new UsageError("--url can't hold a user name or password, because Patina shows the address and saves it.");
  let maxCost: number | undefined;
  const cost = values["max-cost"];
  if (cost !== undefined) {
    maxCost = Number(cost.replace(/^\$/, ""));
    if (!/^\$?\d+(\.\d+)?$/.test(cost) || !(maxCost > 0))
      throw new UsageError(`--max-cost is an amount in US dollars, such as 2.50, not "${cost}".`);
    if (provider === "local")
      throw new UsageError("--max-cost is for a cloud model. A local model costs nothing to use.");
    if (values.model && !canEstimateCost(provider, values.model))
      throw new UsageError(
        `Patina doesn't know the price of ${values.model} on ${PROVIDERS[provider].label}, so it can't keep to a cost limit. Leave out --max-cost, or pick a model whose price it knows. The token limit still applies.`,
      );
  }
  return { project, model: values.model, provider, url, maxCost, resume, sessions: values.sessions };
}

/** Where the model runs, for what the user reads before the conversation starts. */
export type Where = { provider: "local"; url: string } | { provider: ProviderName; maxCost: number | undefined };

/** What the user reads before the conversation starts. */
export function beforeYouStart(model: string, where: Where, project: string): string {
  if (where.provider !== "local") {
    const { label } = PROVIDERS[where.provider];
    return [
      `Patina's agent, with the model ${model} at ${label}, using your own key, in ${project}.`,
      ...(process.platform === "darwin"
        ? []
        : ["Patina can't build models on this system yet, because it has no sandbox for it. It works on macOS."]),
      "",
      "Before you start:",
      `- Your messages, the model code, results and the requirements go to ${label}, under your own account with them.`,
      `- ${label} charges your account for each reply. Patina shows the tokens and its estimate of the cost after each one.`,
      where.maxCost === undefined
        ? "- There is no cost limit. Start again with --max-cost to set one."
        : `- Patina stops before a reply that would likely take this conversation past ${dollars(where.maxCost)}.`,
      "- The model works only through Patina's tools. Code decides whether a requirement passes and when to stop.",
      '- Lines starting "agent>" are the model\'s words. Lines starting "[Patina]" are Patina\'s own.',
      "- Only you approve requirements. Type /review to see what the agent proposed.",
      "",
      "Describe the part you need. Ctrl-C stops the agent's current work. /exit or Ctrl-D ends the conversation.",
    ].join("\n");
  }
  const { url } = where;
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(url);
  return [
    `Patina's agent, with the model ${model} at ${url}, in ${project}.`,
    ...(process.platform === "darwin"
      ? []
      : ["Patina can't build models on this system yet, because it has no sandbox for it. It works on macOS."]),
    "",
    "Before you start:",
    local
      ? "- The model runs on this computer, so nothing you write or Patina sends it leaves it."
      : `- The model isn't on this computer. Your messages, the model code, results and the requirements go to ${url}.`,
    ...(local || url.startsWith("https://") ? [] : ["- That address uses http, so what goes there isn't encrypted."]),
    "- The model works only through Patina's tools. Code decides whether a requirement passes and when to stop.",
    '- Lines starting "agent>" are the model\'s words. Lines starting "[Patina]" are Patina\'s own.',
    "- Only you approve requirements. Type /review to see what the agent proposed.",
    "",
    "Describe the part you need. Ctrl-C stops the agent's current work. /exit or Ctrl-D ends the conversation.",
  ].join("\n");
}

/** Lines typed at the terminal, queued as they arrive so that piped input isn't lost. */
export function lineReader(lines: Interface) {
  const queued: string[] = [];
  let closed = false;
  let waiting: ((line: string | undefined) => void) | undefined;
  lines.on("line", (line) => {
    if (waiting) waiting(line);
    else queued.push(line);
  });
  lines.once("close", () => {
    closed = true;
    waiting?.(undefined);
  });
  const ask = (prompt: string) =>
    new Promise<string | undefined>((done) => {
      if (!closed) {
        lines.setPrompt(prompt);
        lines.prompt();
      }
      const line = queued.shift();
      if (line !== undefined || closed) return done(line);
      waiting = (value) => {
        waiting = undefined;
        done(value);
      };
    });
  return {
    ask,
    /** Forgets lines typed ahead, so that one typed while the agent worked can't answer a question not yet shown. */
    drop: () => queued.splice(0),
    /** Ends the question being asked, as if the input had ended, without ending the input. */
    cancel: () => waiting?.(undefined),
  };
}

/** Tool names come from the model, so only plain names are shown. */
const toolName = (name: string) => (/^[A-Za-z0-9_.-]{1,64}$/.test(name) ? name : "an unknown tool");

/** Marks every line, so that the model's words can't pass for Patina's. */
const said = (text: string) =>
  `${printable(text)
    .trimEnd()
    .split("\n")
    .map((line) => `agent> ${line}`)
    .join("\n")}\n`;

/** Shows the agent's work in words, never by colour alone. */
function show(write: (text: string) => void) {
  return (event: AgentEvent) => {
    if (event.type === "text") write(said(event.text));
    else if (event.type === "tool") write(`  … ${toolName(event.name)}\n`);
    else if (event.type === "result" && event.isError)
      write(`  ✗ ${toolName(event.name)}: ${printable(event.text.split("\n")[0] ?? "")}\n`);
    else if (event.type === "result") write(`  ✓ ${toolName(event.name)}\n`);
    else if (event.type === "progress" && event.message)
      write(`    ${printable(event.message).replace(/\s+/g, " ")}\n`);
    else if (event.type === "notice") write(`[Patina] ${event.message}\n`);
  };
}

/** The model to talk to. A cloud model's key comes from the keychain, and stays in this process. */
export async function openModel(options: ChatOptions, secrets: Secrets): Promise<Model> {
  const model = options.model ?? "";
  if (options.provider === "local") return localModel({ model, baseURL: options.url });
  const credentials = await loadCredentials(secrets, options.provider);
  if (!credentials)
    throw new Error(
      `There's no ${PROVIDERS[options.provider].label} key yet. Add one with "patina keys set ${options.provider}".`,
    );
  return cloudModel({ provider: options.provider, model, credentials });
}

/** Tokens, and the estimated cost where Patina can tell it, such as "1,200 tokens and about $0.012 so far". */
export function spentSoFar(
  usage: { inputTokens: number; outputTokens: number; costUsd?: number },
  provider: string,
  costUnknown = false,
) {
  const tokens = `${(usage.inputTokens + usage.outputTokens).toLocaleString("en-GB")} tokens`;
  if (provider === "local") return `${tokens} so far`;
  if (usage.costUsd === undefined) return `${tokens} so far, at a cost Patina can't estimate for this model`;
  // Some replies had no cost that Patina could tell, so the sum is only part of the whole.
  return costUnknown
    ? `${tokens} and at least ${dollars(usage.costUsd)} so far`
    : `${tokens} and about ${dollars(usage.costUsd)} so far`;
}

export type ChatDeps = {
  open: () => Interface;
  write: (text: string) => void;
  model: (options: ChatOptions) => Promise<Model>;
  core: typeof projectCore;
  /** Whether a person is at the terminal, which approving requirements needs. */
  interactive: boolean;
};

const terminal: ChatDeps = {
  open: () => createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY }),
  write: (text) => process.stdout.write(text),
  model: (options) => openModel(options, keychain()),
  core: projectCore,
  interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
};

export async function runChat(args: string[], deps: ChatDeps = terminal): Promise<number> {
  const options = parseChat(args);
  const store = new SessionStore(options.project);
  try {
    if (options.sessions) {
      const all = store.list();
      if (!all.length)
        deps.write('There are no saved conversations yet. Start one with "patina chat --model <name>".\n');
      for (const it of all)
        deps.write(
          `${`${it.id}`.padStart(4)}  ${it.createdAt.slice(0, 16).replace("T", " ")} UTC  ${it.model}  ${it.messages} messages\n`,
        );
      return 0;
    }
    const sessionId = options.resume === "latest" ? store.latest() : options.resume;
    if (options.resume === "latest" && sessionId === undefined) {
      console.error('There is no conversation to resume. Start one with "patina chat --model <name>".');
      return 1;
    }
    let model: Model;
    try {
      model = await deps.model(options);
    } catch (error) {
      console.error(printable(error instanceof Error ? error.message : String(error)));
      return 1;
    }
    const where: Where =
      options.provider === "local"
        ? { provider: "local", url: options.url }
        : { provider: options.provider, maxCost: options.maxCost };
    deps.write(`${beforeYouStart(model.name, where, options.project)}\n`);
    let agent: Agent;
    try {
      agent = await Agent.start({
        project: options.project,
        core: deps.core(options.project),
        model,
        store,
        onEvent: show(deps.write),
        ...(options.maxCost === undefined ? {} : { limits: { costUsd: options.maxCost } }),
        ...(sessionId === undefined ? {} : { sessionId }),
      });
    } catch (error) {
      console.error(printable(error instanceof Error ? error.message : String(error)));
      return 1;
    }
    if (sessionId !== undefined)
      deps.write(`Resuming conversation ${sessionId}, with ${agent.messages.length} messages.\n`);
    const earlier = sessionId === undefined ? undefined : store.list().find((it) => it.id === sessionId)?.model;
    if (earlier && earlier !== model.name)
      deps.write(`It was started with ${earlier}, and carries on now with ${model.name}.\n`);
    const lines = deps.open();
    const reader = lineReader(lines);
    let running: AbortController | undefined;
    let reviewing = false;
    const interrupt = () => {
      if (running && !running.signal.aborted) {
        deps.write("\nStopping.\n");
        running.abort();
      } else if (reviewing) reader.cancel();
      else lines.close();
    };
    // readline only sees Ctrl-C at a terminal. With piped input, the process gets the signal instead.
    lines.on("SIGINT", interrupt);
    const piped = process.stdin.isTTY ? undefined : interrupt;
    if (piped) process.on("SIGINT", piped);
    try {
      for (;;) {
        const text = await reader.ask("\nyou> ");
        if (text === undefined || text.trim() === "/exit") break;
        if (!text.trim()) continue;
        if (text.trim() === "/review") {
          // Typed by the person at the terminal. Nothing the model says can lead here.
          reviewing = true;
          try {
            const ask = (question: string) => {
              reader.drop();
              return reader.ask(question);
            };
            await review(options.project, deps.interactive ? ask : undefined, (line) => deps.write(`${line}\n`));
          } finally {
            reviewing = false;
          }
          continue;
        }
        running = new AbortController();
        const stop = await agent.send(text, running.signal);
        running = undefined;
        if (stop.kind !== "answered") deps.write(`\n[Patina] ${printable(stop.message)}\n`);
        deps.write(
          `  (${spentSoFar(agent.usage, options.provider, agent.costUnknown)} in this conversation, number ${agent.sessionId})\n`,
        );
      }
    } finally {
      if (piped) process.off("SIGINT", piped);
      lines.close();
      await agent.close();
    }
    return 0;
  } finally {
    store.close();
  }
}
