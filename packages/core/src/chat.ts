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
  BUTTON,
  type CatalogueGroup,
  ChatGptSession,
  canEstimateCost,
  catalogue,
  chatGptModel,
  cloudModel,
  dollars,
  isProvider,
  keychain,
  listChatGptModels,
  loadChatGptAccount,
  loadCredentials,
  localModel,
  MANAGE_USAGE_URL,
  type Model,
  OLLAMA_URL,
  PROVIDER_NAMES,
  PROVIDERS,
  type ProviderName,
  type Secrets,
  SessionStore,
  THINKING,
  type Thinking,
  USING_PLAN,
  type Usage,
  WELCOME,
} from "@patina/agent";
import type { AppOptions, Colours, ModelChoice } from "@patina/tui";
import { printable, UsageError } from "./build.ts";
import { designNow } from "./design.ts";
import { agentCore, type projectCore } from "./mcp.ts";
import { review } from "./review.ts";
import { sandboxProblem } from "./sandbox.ts";
import { appFor, parseColours } from "./watch.ts";

export const CHAT_USAGE = `       patina chat [--model <name>] [--url <server>] [--guided] [--thinking <level>] [--project <folder>] [--resume [<session>]]
                                       Design a part with Patina's own agent, using a local model such as one from Ollama.
                                       Without --model, the full-screen app lists the models to pick from.
                                       With --guided, the model puts building blocks together instead of writing C#,
                                       which suits small models. --thinking is none, low, medium or high, for models
                                       that can change it: less is quicker
       patina chat --provider <provider> --model <name> [--max-cost <dollars>] [--project <folder>] [--resume [<session>]]
                                       The same with a cloud model and your own key, kept with "patina keys set"
                                       At a terminal this fills the screen. Add --plain for lines of text only, or
                                       --colours full, 16 or none if the colours look wrong, and --no-panels to
                                       hide the requirements and versions
       patina chat --sessions [--project <folder>]
                                       List the saved conversations`;

export type ChatOptions = {
  project: string;
  model: string | undefined;
  /** "local" for Ollama or another server at --url, or a cloud provider. */
  provider: "local" | "chatgpt" | ProviderName;
  /** Whether --provider or --url was given, so that the model picked last never overrides either. */
  named?: { provider: boolean; url: boolean };
  url: string;
  /** US dollars for the whole conversation. */
  maxCost: number | undefined;
  /** A session number, "latest", or undefined for a new one. */
  resume: number | "latest" | undefined;
  sessions: boolean;
  /** Lines of text, even at a terminal. */
  plain: boolean;
  /** Undefined to choose by the terminal. */
  colours: Colours | undefined;
  /** Whether the requirements and versions show beside the conversation. The desktop app shows its own. */
  panels?: boolean;
  /** Whether the model puts building blocks together, instead of writing C# (#68). */
  guided?: boolean;
  /** How long a local model may think. Undefined for its own default. */
  thinking?: Thinking | undefined;
};

/** What to say when no model is named and there is no list to pick one from. */
export function missingModel(provider: ChatOptions["provider"]): UsageError {
  return new UsageError(
    provider === "local"
      ? 'Name the model to use, such as "--model qwen3". "ollama list" shows the ones you have.'
      : provider === "chatgpt"
        ? 'Name the model to use. "patina chatgpt status" lists the ones your account may use.'
        : `Name the model to use, such as "--model ${PROVIDERS[provider].example}".`,
  );
}

/** `modelOptional` when the terminal app can offer a list of models instead (#172). */
export function parseChat(args: string[], { modelOptional = false } = {}): ChatOptions {
  let parsed: ReturnType<typeof parse>;
  const parse = () =>
    parseArgs({
      args,
      allowPositionals: true,
      options: {
        project: { type: "string", default: "." },
        model: { type: "string" },
        url: { type: "string" },
        provider: { type: "string" },
        "max-cost": { type: "string" },
        resume: { type: "boolean", default: false },
        sessions: { type: "boolean", default: false },
        plain: { type: "boolean", default: false },
        colours: { type: "string" },
        "no-panels": { type: "boolean", default: false },
        guided: { type: "boolean", default: false },
        thinking: { type: "string" },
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
  const provider = values.provider ?? "local";
  if (provider !== "local" && provider !== "chatgpt" && !isProvider(provider))
    throw new UsageError(
      `There is no provider "${provider}". Use local, chatgpt, or one of ${PROVIDER_NAMES.join(", ")}.`,
    );
  if (!values.sessions && !values.model && !modelOptional) throw missingModel(provider);
  // A key or a sign-in goes only to its provider's own address, never to one typed here.
  if (provider !== "local" && values.url !== undefined)
    throw new UsageError(
      `--url is only for a local model. ${provider === "chatgpt" ? "ChatGPT" : PROVIDERS[provider].label} is always reached at its own address.`,
    );
  const url = values.url ?? OLLAMA_URL;
  if (!/^https?:\/\//.test(url)) throw new UsageError(`--url must start with http:// or https://, not "${url}".`);
  const address = URL.canParse(url) ? new URL(url) : undefined;
  if (address?.username || address?.password)
    throw new UsageError("--url can't hold a user name or password, because Patina shows the address and saves it.");
  const thinking = THINKING.find((it) => it === values.thinking);
  if (values.thinking !== undefined && !thinking)
    throw new UsageError(`--thinking is one of ${THINKING.join(", ")}, not "${values.thinking}".`);
  if (thinking && provider !== "local") throw new UsageError("--thinking is only for a local model.");
  let maxCost: number | undefined;
  const cost = values["max-cost"];
  if (cost !== undefined) {
    maxCost = Number(cost.replace(/^\$/, ""));
    if (!/^\$?\d+(\.\d+)?$/.test(cost) || !(maxCost > 0))
      throw new UsageError(`--max-cost is an amount in US dollars, such as 2.50, not "${cost}".`);
    if (provider === "local")
      throw new UsageError("--max-cost is for a cloud model. A local model costs nothing to use.");
    if (provider === "chatgpt")
      throw new UsageError(
        `--max-cost is for an API key. With ChatGPT, usage counts against your plan, which you manage at ${MANAGE_USAGE_URL}`,
      );
    if (values.model && !canEstimateCost(provider, values.model))
      throw new UsageError(
        `Patina doesn't know the price of ${values.model} on ${PROVIDERS[provider].label}, so it can't keep to a cost limit. Leave out --max-cost, or pick a model whose price it knows. The token limit still applies.`,
      );
  }
  return {
    project,
    model: values.model,
    provider,
    named: { provider: values.provider !== undefined, url: values.url !== undefined },
    url,
    maxCost,
    resume,
    sessions: values.sessions,
    plain: values.plain,
    colours: parseColours(values.colours),
    panels: !values["no-panels"],
    guided: values.guided,
    thinking,
  };
}

/** Where the model runs, for what the user reads before the conversation starts. */
export type Where =
  | { provider: "local"; url: string }
  | { provider: "chatgpt"; email: string }
  | { provider: ProviderName; maxCost: number | undefined };

/** Where the messages go and what they cost, before the first one. Every interface says the same. */
export function goesTo(where: Where, inside: "terminal" | "window" | "agents" = "terminal"): string[] {
  if (where.provider === "local") {
    const { url } = where;
    const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(url);
    return [
      local
        ? "The model runs on this computer, so nothing you write or Patina sends it leaves it."
        : `The model isn't on this computer. Your messages, the model code, results and the requirements go to ${url}.`,
      ...(local || url.startsWith("https://") ? [] : ["That address uses http, so what goes there isn't encrypted."]),
    ];
  }
  if (where.provider === "chatgpt")
    return [
      USING_PLAN,
      "Your messages, the model code, results and the requirements go to OpenAI, under your ChatGPT account.",
    ];
  const { label } = PROVIDERS[where.provider];
  const lines = [
    `Your messages, the model code, results and the requirements go to ${label}, under your own account with them.`,
    `${label} charges your account for each reply. Patina shows the tokens and its estimate of the cost.`,
  ];
  // Several agents have one limit together, which they say themselves (#265).
  if (inside === "agents") return lines;
  return [
    ...lines,
    where.maxCost === undefined
      ? inside === "window"
        ? "There is no cost limit. You can set one where you choose the model."
        : "There is no cost limit. Start again with --max-cost to set one."
      : `Patina stops before a reply that would likely take this conversation past ${dollars(where.maxCost)}.`,
  ];
}

/** What the user reads before the conversation starts. The app marks who is speaking in its own way. */
export function beforeYouStart(model: string, where: Where, project: string, inApp = false): string {
  const opening =
    where.provider === "local"
      ? `Patina's agent, with the model ${model} at ${where.url}, in ${project}.`
      : where.provider === "chatgpt"
        ? `Patina's agent, with the model ${model} on your ChatGPT plan, as ${where.email}, in ${project}.`
        : `Patina's agent, with the model ${model} at ${PROVIDERS[where.provider].label}, using your own key, in ${project}.`;
  const lines = goesTo(where).map((it) => `- ${it}`);
  return [
    opening,
    "",
    "Before you start:",
    ...lines,
    "- The model works only through Patina's tools. Code decides whether a requirement passes and when to stop.",
    inApp
      ? "- The words beside a line, under Agent, are the model's. The ones under Patina are Patina's own."
      : '- Lines starting "agent>" or "reviewer>" are the model\'s words. Lines starting "[Patina]" are Patina\'s own.',
    "- Only you approve requirements, in Patina's desktop app. Type /review to see what the agent proposed.",
    "- Type /concerns to have the model look for gaps in the design. That is only its opinion, and changes nothing.",
    "",
    inApp
      ? "Describe the part you need. Ctrl-C stops the agent's current work, or leaves when there is none. Ctrl+K lists every command."
      : "Describe the part you need. Ctrl-C stops the agent's current work. /exit or Ctrl-D ends the conversation.",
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

/** Text from a project's own files, which can't start a line of its own that looks like Patina's. */
const oneLine = (text: string) => printable(text).replace(/[\n\t]/g, " ");

/** Marks every line, so that the model's words can't pass for Patina's. */
const said = (text: string, who = "agent") =>
  `${printable(text)
    .trimEnd()
    .split("\n")
    .map((line) => `${who}> ${line}`)
    .join("\n")}\n`;

/** Shows the agent's work in words, never by colour alone. */
function show(write: (text: string) => void) {
  return (event: AgentEvent) => {
    // "words" are left out: a pipe or a plain terminal gets each reply whole.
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
export async function openModel(
  options: Pick<ChatOptions, "model" | "provider" | "url" | "thinking">,
  secrets: Secrets,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): Promise<OpenedModel> {
  const model = options.model ?? "";
  if (options.provider === "local")
    return { model: localModel({ model, baseURL: options.url, thinking: options.thinking }) };
  if (options.provider === "chatgpt") {
    const account = await loadChatGptAccount(secrets);
    if (!account) throw new Error(`You aren't signed in to ChatGPT here. ${BUTTON} with "patina chatgpt sign-in".`);
    const session = new ChatGptSession(secrets, account, fetch);
    // Only a model that the account lists, as the flow asks.
    const models = await listChatGptModels(session, fetch);
    if (!models.some((it) => it.slug === model))
      throw new Error(
        `Your ChatGPT account doesn't offer "${model}" to this app.${models.length ? ` It offers ${models.map((it) => it.slug).join(", ")}.` : ""}`,
      );
    const welcome = (await session.welcome()) ? WELCOME : undefined;
    return {
      model: chatGptModel({ session, model, fetch }),
      where: { provider: "chatgpt", email: account.email },
      ...(welcome ? { notice: welcome } : {}),
    };
  }
  const credentials = await loadCredentials(secrets, options.provider);
  if (!credentials)
    throw new Error(
      `There's no ${PROVIDERS[options.provider].label} key yet. Add one with "patina keys set ${options.provider}".`,
    );
  return { model: cloudModel({ provider: options.provider, model, credentials }) };
}

/** The model, and what to tell the user about it before anything else. */
export type OpenedModel = { model: Model; where?: Where; notice?: string };

/** Tokens, and the estimated cost where Patina can tell it, such as "1,200 tokens and about $0.012 so far". */
export function spentSoFar(usage: Usage, provider: string, costUnknown = false): string {
  const tokens = `${(usage.inputTokens + usage.outputTokens).toLocaleString("en-GB")} tokens`;
  if (provider === "local") return `${tokens} so far`;
  if (provider === "chatgpt") return `${tokens} so far, on your ChatGPT plan`;
  if (usage.costUsd === undefined) return `${tokens} so far, at a cost Patina can't estimate for this model`;
  // Some replies had no cost that Patina could tell, so the sum is only part of the whole.
  return costUnknown
    ? `${tokens} and at least ${dollars(usage.costUsd)} so far`
    : `${tokens} and about ${dollars(usage.costUsd)} so far`;
}

/** The same, short enough for the app's status line. */
export function spentShort(usage: Usage, provider: string, costUnknown = false): string {
  const tokens = `${(usage.inputTokens + usage.outputTokens).toLocaleString("en-GB")} tokens`;
  if (provider === "local") return tokens;
  if (provider === "chatgpt") return `${tokens}  │  Using ChatGPT plan`;
  if (usage.costUsd === undefined) return `${tokens}, cost unknown`;
  return `${tokens}, ${costUnknown ? "at least" : "about"} ${dollars(usage.costUsd)}`;
}

export type ChatDeps = {
  open: () => Interface;
  write: (text: string) => void;
  model: (options: ChatOptions) => Promise<OpenedModel>;
  core: typeof projectCore;
  /** Whether a person is at the terminal, which approving requirements needs. */
  interactive: boolean;
  /** Fills the screen with the terminal app. Loaded only when it is used, because it brings a native library. */
  app?: (options: AppOptions) => Promise<void>;
  /** Where keys, the ChatGPT sign-in and the model last picked are kept. The keychain unless a test gives another. */
  secrets?: () => Secrets;
  /** The models to pick from in the app. */
  catalogue?: (secrets: Secrets, localUrl: string) => Promise<CatalogueGroup[]>;
};

const terminal: ChatDeps = {
  open: () => createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY }),
  write: (text) => process.stdout.write(text),
  model: (options) => openModel(options, keychain()),
  core: agentCore,
  interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  app: async (options) => (await import("@patina/tui")).runApp(options),
};

/** Where the model runs, for what the user reads before the conversation starts. */
export function whereOf(
  opened: OpenedModel,
  provider: ChatOptions["provider"],
  options: Pick<ChatOptions, "url" | "maxCost">,
): Where {
  return (
    opened.where ??
    (provider === "local"
      ? { provider: "local", url: options.url }
      : provider === "chatgpt"
        ? { provider: "chatgpt", email: "" }
        : { provider, maxCost: options.maxCost })
  );
}

/**
 * The model picked last on this computer, kept with the keys rather than in the project, because a project can come
 * from someone else and must not choose where messages go. Only the provider and the model's name, never an address.
 */
const LAST_MODEL = "chat:last-model";
export type Picked = { provider: ChatOptions["provider"]; model: string };
const plainModel = (model: unknown): model is string => typeof model === "string" && /^[\w.:/@+-]{1,120}$/.test(model);

/** A provider Patina has, with a plain model name. Anything else is refused, wherever it comes from. */
function knownModel(provider: unknown, model: unknown): Picked | undefined {
  if (!plainModel(model)) return undefined;
  if (provider !== "local" && provider !== "chatgpt" && !(typeof provider === "string" && isProvider(provider)))
    return undefined;
  return { provider, model };
}

/** What an id from the list of models opens, such as "local:qwen3". It can name a provider and a model, never an address. */
export function pickedFrom(id: string): Picked | undefined {
  const at = id.indexOf(":");
  return at < 0 ? undefined : knownModel(id.slice(0, at), id.slice(at + 1));
}

export const rememberPicked = (secrets: Secrets, picked: Picked) => secrets.set(LAST_MODEL, JSON.stringify(picked));

export async function lastPicked(secrets: Secrets): Promise<Picked | undefined> {
  try {
    const saved = JSON.parse((await secrets.get(LAST_MODEL)) ?? "null") as Partial<Picked> | null;
    return knownModel(saved?.provider, saved?.model);
  } catch {
    return undefined;
  }
}

/** A model in the app's list, and what it opens. Nothing when it can't be used. */
export type Listed = { choice: ModelChoice; picked?: Picked };

/** The app's list, in the core's words. A model that can't be used says why, and opens nothing. */
export function modelChoices(groups: CatalogueGroup[], maxCost: number | undefined): Listed[] {
  const listed: Listed[] = [];
  for (const group of groups) {
    const { provider } = group;
    if (group.problem)
      listed.push({
        choice: { id: `${provider}:`, provider: group.label, model: "", detail: "", unavailable: group.problem },
      });
    for (const { model, price } of group.models) {
      let unavailable = group.ready ? undefined : (group.problem ?? "It can't be used yet.");
      if (!unavailable && maxCost !== undefined) {
        if (provider === "local" || provider === "chatgpt")
          unavailable = "--max-cost is for a cloud model with your own key, so this one can't be used with it.";
        else if (!canEstimateCost(provider, model))
          unavailable = `Patina doesn't know the price of ${model}, so it can't keep to --max-cost.`;
      }
      const detail = price
        ? `$${price.input} in, $${price.output} out per million tokens`
        : provider === "local"
          ? "free to use"
          : provider === "chatgpt"
            ? "counts against your ChatGPT plan"
            : "price unknown to Patina";
      listed.push({
        choice: {
          id: `${provider}:${model}`,
          provider: group.label,
          model,
          detail,
          ...(unavailable ? { unavailable } : {}),
        },
        ...(unavailable ? {} : { picked: { provider, model } }),
      });
    }
  }
  return listed;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** "patina chat" in the terminal app, with a model named, the one picked last, or one picked from a list (#172). */
async function runInApp(
  options: ChatOptions,
  sessionId: number | undefined,
  store: SessionStore,
  deps: ChatDeps,
  app: (options: AppOptions) => Promise<void>,
): Promise<number> {
  const secrets = deps.secrets?.() ?? keychain();
  const list = deps.catalogue ?? ((secrets: Secrets, localUrl: string) => catalogue({ secrets, localUrl }));
  type Current = { opened: OpenedModel; provider: ChatOptions["provider"] };
  const open = async (picked: Picked): Promise<Current> => ({
    opened: await deps.model({ ...options, ...picked }),
    provider: picked.provider,
  });
  let current: Current | undefined;
  let notice = "";
  if (options.model) {
    try {
      current = await open({ provider: options.provider, model: options.model });
    } catch (error) {
      console.error(printable(messageOf(error)));
      return 1;
    }
  } else {
    const last = await lastPicked(secrets);
    // A provider or an address named on the command line wins over the model picked last.
    const named = options.named ?? { provider: true, url: true };
    const fits =
      last !== undefined &&
      !named.url &&
      (!named.provider || options.provider === last.provider) &&
      (options.maxCost === undefined ||
        (last.provider !== "local" && last.provider !== "chatgpt" && canEstimateCost(last.provider, last.model)));
    if (last && fits)
      try {
        current = await open(last);
      } catch (error) {
        notice = `Patina couldn't open ${last.model}, the model you picked last. ${messageOf(error)}`;
      }
  }
  const problem = await sandboxProblem();
  const introOf = ({ opened, provider }: Current) =>
    `${problem ? `${problem}\n\n` : ""}${opened.notice ? `${opened.notice}\n\n` : ""}${beforeYouStart(opened.model.name, whereOf(opened, provider, options), options.project, true)}`;
  const limits = options.maxCost === undefined ? {} : { limits: { costUsd: options.maxCost } };
  let shown = new Map<string, Listed>();
  /** A model picked but not yet used. It becomes the current one only once a conversation has started with it. */
  let pending: (Current & { picked: Picked }) | undefined;
  await app({
    ...appFor(options.project),
    colours: options.colours,
    ...(options.panels === false ? { panelsHidden: true } : {}),
    chat: {
      ...(current ? { model: current.opened.model.name } : {}),
      intro: current
        ? introOf(current)
        : `${notice ? `${notice}\n\n` : ""}Choose a model to start, with Ctrl+O or /model. The list has the models Ollama has on this computer, the cloud models for each key added with "patina keys set", and your ChatGPT plan once you're signed in with "patina chatgpt sign-in".`,
      spent: (usage, costUnknown) => spentShort(usage, current?.provider ?? "local", costUnknown),
      ...(sessionId === undefined ? {} : { resume: sessionId }),
      models: async () => {
        const groups = await list(secrets, options.url);
        // A provider named on the command line comes first.
        const first = options.named?.provider ? groups.filter((it) => it.provider === options.provider) : [];
        const listed = modelChoices([...first, ...groups.filter((it) => !first.includes(it))], options.maxCost);
        shown = new Map(listed.map((it) => [it.choice.id, it]));
        return listed.map((it) => it.choice);
      },
      useModel: async (id) => {
        const listed = shown.get(id);
        if (!listed?.picked) throw new Error(listed?.choice.unavailable ?? "That model isn't in the list any more.");
        pending = { ...(await open(listed.picked)), picked: listed.picked };
        return { model: pending.opened.model.name, intro: introOf(pending) };
      },
      open: async (id, onEvent) => {
        const using = pending ?? current;
        const picked = pending?.picked;
        pending = undefined;
        if (!using) throw new Error("Choose a model first, with Ctrl+O or /model.");
        const agent = await Agent.start({
          project: options.project,
          core: deps.core(options.project),
          model: using.opened.model,
          store,
          design: () => designNow(options.project),
          guided: options.guided ?? false,
          onEvent,
          ...limits,
          ...(id === undefined ? {} : { sessionId: id }),
        });
        current = using;
        // Remembering it is only a convenience, so a keychain that can't keep it doesn't stop the conversation.
        // Only a convenience, so nothing waits for it: the system can stop to ask the person about the keychain.
        if (picked) void rememberPicked(secrets, picked).catch(() => {});
        return agent;
      },
      sessions: () => store.list(),
    },
  });
  return 0;
}

/** The real width, so that the review can mark every row of an agent's text, also those that would wrap. */
const columns = () => process.stdout.columns || 80;

export async function runChat(args: string[], deps: ChatDeps = terminal): Promise<number> {
  const options = parseChat(args, { modelOptional: true });
  // A "dumb" terminal can't move its cursor, so nothing could be drawn there.
  const inApp = Boolean(deps.interactive && deps.app && !options.plain && process.env.TERM !== "dumb");
  if (!options.sessions && !options.model && !inApp) throw missingModel(options.provider);
  const store = new SessionStore(options.project);
  try {
    if (options.sessions) {
      const all = store.list();
      if (!all.length)
        deps.write('There are no saved conversations yet. Start one with "patina chat --model <name>".\n');
      for (const it of all)
        deps.write(
          `${oneLine(`${`${it.id}`.padStart(4)}  ${it.createdAt.slice(0, 16).replace("T", " ")} UTC  ${it.model}  ${it.messages} messages`)}\n`,
        );
      return 0;
    }
    const sessionId = options.resume === "latest" ? store.latest() : options.resume;
    if (options.resume === "latest" && sessionId === undefined) {
      console.error('There is no conversation to resume. Start one with "patina chat --model <name>".');
      return 1;
    }
    if (inApp && deps.app) return await runInApp(options, sessionId, store, deps, deps.app);
    let opened: OpenedModel;
    try {
      opened = await deps.model(options);
    } catch (error) {
      console.error(printable(error instanceof Error ? error.message : String(error)));
      return 1;
    }
    const { model } = opened;
    const where = whereOf(opened, options.provider, options);
    const notice = [opened.notice, await sandboxProblem()].flatMap((it) => (it ? [`${it}\n\n`] : [])).join("");
    const limits = options.maxCost === undefined ? {} : { limits: { costUsd: options.maxCost } };
    deps.write(`${notice}${beforeYouStart(model.name, where, options.project)}\n`);
    let agent: Agent;
    try {
      agent = await Agent.start({
        project: options.project,
        core: deps.core(options.project),
        model,
        store,
        design: () => designNow(options.project),
        guided: options.guided ?? false,
        onEvent: show(deps.write),
        ...limits,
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
      deps.write(`It was started with ${oneLine(earlier)}, and carries on now with ${model.name}.\n`);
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
            await review(
              options.project,
              deps.interactive ? ask : undefined,
              (line) => deps.write(`${line}\n`),
              columns(),
            );
          } finally {
            reviewing = false;
          }
          continue;
        }
        running = new AbortController();
        if (text.trim() === "/concerns") {
          deps.write("  … asking the reviewer, which can take minutes with a small model\n");
          const { words, note } = await agent.concerns(running.signal);
          deps.write(`${words ? said(words, "reviewer") : ""}\n[Patina] ${printable(note)}\n`);
        } else {
          const stop = await agent.send(text, running.signal);
          if (stop.kind !== "answered") deps.write(`\n[Patina] ${printable(stop.message)}\n`);
        }
        running = undefined;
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
