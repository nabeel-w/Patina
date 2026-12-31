// The conversation in the desktop window (decision 45, #235): the same agent, tools, limits and saved conversations as
// "patina chat", sent to the window as it happens. The model has only Patina's tools, so it can't approve a requirement,
// decide a result or save a version. A key never comes through here: the page names a model, and the core reads the key.
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  Agent,
  type AgentEvent,
  type CatalogueGroup,
  canEstimateCost,
  catalogue,
  type Message,
  OLLAMA_URL,
  SESSION_FILE,
  type Secrets,
  SessionStore,
  type Stop,
} from "@patina/agent";
import type { ChatEvent, ChatItem, ChatModel, ChatOpened } from "@patina/app-protocol";
import { printable } from "./build.ts";
import {
  goesTo,
  lastPicked,
  modelChoices,
  type OpenedModel,
  openModel,
  pickedFrom,
  rememberPicked,
  spentShort,
  whereOf,
} from "./chat.ts";
import { designNow } from "./design.ts";
import { agentCore, type projectCore } from "./mcp.ts";
import { sandboxProblem } from "./sandbox.ts";

export type ChatDeps = {
  secrets: () => Secrets;
  model?: typeof openModel;
  core?: typeof projectCore;
  catalogue?: (secrets: Secrets) => Promise<CatalogueGroup[]>;
  /** Where the local models are. The page can't name another address. */
  localUrl?: string;
};

/** The most text of one tool's answer that the window gets. The model still sees all of it. */
const MOST_RESULT = 20_000;
/** The most text of a saved conversation that is shown when it is opened again, so that it fits in one message. */
const MOST_HISTORY = 1_500_000;
/** Words arrive in many small pieces. They are sent at most this often. */
const WORDS_MS = 60;

const TITLES: Record<string, string> = {
  read_project: "Read the project",
  read_docs: "Look something up",
  requirements_format: "Look up how requirements are written",
  propose_requirements: "Suggest requirements",
  write_model: "Write the model",
  build: "Build the part",
  check: "Check the part",
  set_params: "Change sizes",
  restore_best: "Go back to the best design so far",
  keep_concept: "Keep this shape to compare",
  compare: "Compare two versions",
  estimate: "Work it out with a formula",
  render: "Look at the part",
  remove_piece: "Take a piece away",
};

/** A step in plain words. The name comes from the model, so an unknown one is only shown if it is a plain name. */
export function stepTitle(name: string): string {
  if (Object.hasOwn(TITLES, name)) return TITLES[name] as string;
  const block = /^put_([a-z_]{1,40})$/.exec(name)?.[1];
  if (block) return `Put a ${block.replaceAll("_", " ")}`;
  return /^[A-Za-z0-9_.-]{1,64}$/.test(name) ? name : "An unknown tool";
}

/** What Patina's own messages say to type in a terminal, and what to press for it in the window. */
const IN_THE_WINDOW: [RegExp, string][] = [
  [/Type \/concerns to try again/g, "Ask for a second look again"],
  [
    /End the conversation with \/exit, then carry on with a higher limit: patina chat --resume .*?--provider and --model\./g,
    "To carry on, choose the model again with a higher limit, then open this conversation from the earlier ones.",
  ],
  [/Compare them with "patina explore"\./g, "Compare them under Shapes."],
  [/save it with "patina save --voxel [\d.]+"/g, "save a version"],
  [/Start Ollama, or give the address with --url\./g, "Start Ollama, then open this list again."],
  [/Continue with ChatGPT with "patina chatgpt sign-in"/g, "Sign in from the settings"],
  [/Sign in again with "patina chatgpt sign-in"/g, "Sign in again in the settings"],
  [/(Add one|Add it again|add it again) with "patina keys set [a-z-]+"/g, "$1 in the settings"],
  [
    /You can connect Codex, .*? with "patina agent codex"\. Or use .*? "patina chat --provider openai"\./g,
    "You can set up another AI model in the settings, or use your own Claude Code in its tab.",
  ],
  [/"patina chatgpt status" lists the ones it does\./g, "Choose another one from the list."],
  [/ ?Start "patina chat" with --provider \S+ --model <name> instead\./g, ""],
];
export const forWindow = (text: string) => IN_THE_WINDOW.reduce((it, [from, to]) => it.replace(from, to), text);
const ownWords = (text: string) => printable(forWindow(text));

const cutTo = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most)}\n… (${text.length.toLocaleString("en-GB")} characters in all)` : text;
const shown = (text: string) => cutTo(printable(text), MOST_RESULT);
const askedOf = (input: Record<string, unknown>) =>
  Object.keys(input).length ? { asked: shown(JSON.stringify(input, null, 2)) } : {};
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A saved conversation as the window shows it: the same items as when it happened. */
export function itemsOf(messages: readonly Message[]): ChatItem[] {
  const items: ChatItem[] = [];
  const steps = new Map<string, Extract<ChatItem, { kind: "step" }>>();
  for (const message of messages) {
    if (message.role === "user")
      items.push({
        kind: message.fromPatina ? "patina" : "you",
        text: shown(message.fromPatina ? forWindow(message.text.replace(/^\[Patina\] /, "")) : message.text),
      });
    else if (message.role === "assistant") {
      if (message.text.trim()) items.push({ kind: "agent", text: printable(message.text) });
      for (const call of message.toolCalls) {
        const step = {
          kind: "step" as const,
          title: stepTitle(call.name),
          status: "stopped" as const,
          ...askedOf(call.input),
        };
        steps.set(call.id, step);
        items.push(step);
      }
    } else {
      const step = steps.get(message.callId);
      if (step) Object.assign(step, { status: message.isError ? "failed" : "done", result: shown(message.text) });
    }
  }
  // The newest are kept. A long conversation is still whole for the model, and in the terminal app.
  let room = MOST_HISTORY;
  let from = items.length;
  while (from > 0) {
    room -= JSON.stringify(items[from - 1]).length;
    if (room < 0) break;
    from--;
  }
  return from
    ? [
        { kind: "patina", text: "The start of this conversation is too long to show here. The model still knows it." },
        ...items.slice(from),
      ]
    : items;
}

type Provider = Parameters<typeof spentShort>[1];
type Open = { agent: Agent; provider: Provider; running?: AbortController };

export function chatFor(project: string, send: (event: ChatEvent) => void, deps: ChatDeps) {
  const list = deps.catalogue ?? ((secrets: Secrets) => catalogue({ secrets, localUrl: deps.localUrl ?? OLLAMA_URL }));
  const open_ = deps.model ?? openModel;
  let store: SessionStore | undefined;
  let current: Open | undefined;
  /** Counts what was opened, so that a slow model that is no longer wanted doesn't take the place of a later one. */
  let turn = 0;
  let closed = false;

  const spent = ({ agent, provider }: Open) =>
    spentShort(agent.usage, provider, agent.costUnknown).replace(/\s+│\s+/g, ", ");

  /** Sends the agent's events, with the words of a reply gathered up so that the window isn't drawn for each of them. */
  const teller = (session: () => number) => {
    let words = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const say = (event: ChatEvent["event"]) => {
      if (!closed) send({ session: session(), event });
    };
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (words) say({ type: "words", text: printable(words) });
      words = "";
    };
    const on = (event: AgentEvent) => {
      if (event.type === "words") {
        words += event.text;
        timer ??= setTimeout(flush, WORDS_MS);
        return;
      }
      if (event.type === "usage") return;
      flush();
      if (event.type === "text") say({ type: "item", item: { kind: "agent", text: printable(event.text) } });
      else if (event.type === "tool")
        say({
          type: "item",
          item: { kind: "step", title: stepTitle(event.name), status: "running", ...askedOf(event.input) },
        });
      else if (event.type === "progress") {
        if (event.message) say({ type: "progress", text: printable(event.message).replace(/\s+/g, " ") });
      } else if (event.type === "result")
        say({ type: "stepped", status: event.isError ? "failed" : "done", result: shown(event.text) });
      else say({ type: "item", item: { kind: "patina", text: ownWords(event.message) } });
    };
    return { say, on, flush };
  };
  let tell: ReturnType<typeof teller> | undefined;

  const closeCurrent = async () => {
    const last = current;
    current = undefined;
    last?.running?.abort();
    await last?.agent.close().catch(() => {});
  };

  /** Runs one turn, and says how it ended whatever happens. */
  const work = (session: number, run: (it: Open, signal: AbortSignal) => Promise<string | undefined>) => {
    const it = current;
    const told = tell;
    if (!it || !told) return { ok: false as const, problem: "Choose a model first." };
    // Another conversation can have opened after the window stopped waiting for it, perhaps with a paid model.
    if (it.agent.sessionId !== session)
      return {
        ok: false as const,
        problem: "Another conversation is open now, so nothing was sent. Choose a model again.",
      };
    if (it.running) return { ok: false as const, problem: "The agent is still working. Stop it, or wait for it." };
    const controller = new AbortController();
    it.running = controller;
    void (async () => {
      let message: string | undefined;
      try {
        message = await run(it, controller.signal);
      } catch (error) {
        message = messageOf(error);
      }
      it.running = undefined;
      told.flush();
      told.say({ type: "ended", ...(message ? { message: ownWords(message) } : {}), spent: spent(it) });
    })();
    return { ok: true as const };
  };

  return {
    async models(): Promise<{ models: ChatModel[]; last?: string }> {
      const secrets = deps.secrets();
      const [groups, last] = await Promise.all([list(secrets), lastPicked(secrets)]);
      const models = modelChoices(groups, undefined)
        .slice(0, 2_000)
        .map(({ choice, picked }): ChatModel => {
          const provider = picked?.provider;
          const priced =
            provider !== undefined &&
            provider !== "local" &&
            provider !== "chatgpt" &&
            canEstimateCost(provider, picked?.model ?? "");
          return {
            ...choice,
            ...(choice.unavailable === undefined ? {} : { unavailable: forWindow(choice.unavailable) }),
            priced,
          };
        });
      return { models, ...(last ? { last: `${last.provider}:${last.model}` } : {}) };
    },

    async open(asked: {
      model: string;
      session?: number | undefined;
      guided?: boolean | undefined;
      maxCostUsd?: number | undefined;
    }): Promise<ChatOpened> {
      const mine = ++turn;
      const picked = pickedFrom(asked.model);
      if (!picked) return { problem: "That isn't a model Patina can open. Choose one from the list." };
      const { provider, model } = picked;
      const { maxCostUsd } = asked;
      if (
        maxCostUsd !== undefined &&
        (provider === "local" || provider === "chatgpt" || !canEstimateCost(provider, model))
      )
        return {
          problem: `Patina can't tell what ${model} costs, so it can't keep to a cost limit. Leave the limit out.`,
        };
      const secrets = deps.secrets();
      const url = deps.localUrl ?? OLLAMA_URL;
      let agent: Agent | undefined;
      let opened: OpenedModel;
      try {
        opened = await open_({ provider, model, url, thinking: undefined }, secrets);
        store ??= new SessionStore(project);
        let session = 0;
        const told = teller(() => session);
        agent = await Agent.start({
          project,
          core: (deps.core ?? agentCore)(project),
          model: opened.model,
          store,
          design: () => designNow(project),
          guided: asked.guided ?? false,
          onEvent: told.on,
          ...(maxCostUsd === undefined ? {} : { limits: { costUsd: maxCostUsd } }),
          ...(asked.session === undefined ? {} : { sessionId: asked.session }),
        });
        session = agent.sessionId;
        if (mine !== turn || closed) {
          await agent.close();
          return { problem: "Another conversation was opened meanwhile." };
        }
        await closeCurrent();
        current = { agent, provider };
        tell = told;
      } catch (error) {
        return { problem: ownWords(messageOf(error)) };
      }
      // Only a convenience, so the conversation never waits for it: the system can stop to ask the person about it.
      void rememberPicked(secrets, picked).catch(() => {});
      const noSandbox = await sandboxProblem().catch(() => undefined);
      const goes = goesTo(whereOf(opened, provider, { url, maxCost: maxCostUsd }), "window");
      return {
        session: agent.sessionId,
        model: printable(opened.model.name),
        local: provider === "local",
        goes: [...(noSandbox ? [noSandbox] : []), ...(opened.notice ? [opened.notice] : []), ...goes],
        items: itemsOf(agent.messages),
        spent: spent({ agent, provider }),
      };
    },

    send(session: number, text: string, shapes?: number) {
      if (!text.trim()) return { ok: false as const, problem: "Type a message first." };
      const it = work(session, async ({ agent }, signal) => {
        const stop: Stop = await agent.send(text, signal, shapes === undefined ? {} : { shapes });
        return stop.kind === "answered" ? undefined : stop.message;
      });
      return it;
    },

    /** A second look at the design by the same model. Only its opinion, and it says so. */
    concerns(session: number) {
      const told = tell;
      return work(session, async ({ agent }, signal) => {
        const { words, note } = await agent.concerns(signal);
        if (words) told?.say({ type: "item", item: { kind: "reviewer", text: printable(words) } });
        return note;
      });
    },

    stop(session: number) {
      if (current?.agent.sessionId === session) current.running?.abort();
    },

    /** The saved conversations, newest first, each named by how it began. An empty one isn't listed. */
    sessions() {
      if (!store && !existsSync(join(project, SESSION_FILE))) return [];
      store ??= new SessionStore(project);
      const began = store.beginnings();
      return store
        .list()
        .filter((it) => it.messages > 0)
        .reverse()
        .slice(0, 200)
        .map(({ id, createdAt, model, messages }) => ({
          id,
          at: createdAt,
          model: printable(model),
          title:
            printable(began.get(id) ?? "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 120) || `Conversation ${id}`,
          messages,
        }));
    },

    async close() {
      closed = true;
      await closeCurrent();
      store?.close();
      store = undefined;
    },
  };
}
