import {
  type ClientContext,
  client,
  methods,
  ndJsonStream,
  type PermissionOptionKind,
  PROTOCOL_VERSION,
  RequestError,
  type RequestPermissionRequest,
  type SessionUpdate,
  type StopReason,
  type ToolCallStatus,
  type ToolCallUpdate,
  type ToolKind,
} from "@agentclientprotocol/sdk";
import { environmentInProject } from "./environment.ts";

/** What the agent says or does, as Patina shows it. */
export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; title?: string; status?: ToolCallStatus }
  | { type: "plan"; steps: string[] }
  /** What the session has cost so far, as the agent reports it. The currency can also be a unit such as "credits". */
  | { type: "cost"; amount: number; currency: string }
  | { type: "stopped"; reason: StopReason }
  /** A turn that failed. The conversation carries on. */
  | { type: "failed"; message: string };

/** A step the agent wants to take, and the answers it offers. */
export type Permission = {
  title: string;
  kind?: ToolKind;
  /** What the step would run or change, as the agent describes it. Missing if it doesn't say. */
  input?: string;
  /** The MCP tool it would call, when the agent names one apart from the title, as Codex does. Missing for a shell command. */
  tool?: { server: string; name: string };
  options: { id: string; name: string; kind: PermissionOptionKind }[];
};

/** The person's side of the conversation. A terminal, a test, or later the desktop app. */
export type Conversation = {
  /** The next message to send, or undefined to finish. */
  next(): Promise<string | undefined>;
  show(event: AgentEvent): void;
  /**
   * The id of the option the person chose, or undefined to refuse. Only the person answers this. The signal aborts
   * when the turn is stopped, and then any answer is ignored.
   */
  choose(permission: Permission, signal: AbortSignal): Promise<string | undefined>;
  /** A signal that aborts when the person stops the current turn, such as with Ctrl-C. */
  turn(): AbortSignal;
};

export type TalkOptions = {
  agent: { name: string; path: string; args: string[]; signIn: string; askFirstMode?: string };
  /** The project folder. The agent starts there, and Patina's tools work on it. */
  project: string;
  /** The command that starts Patina's tools, given to the agent as its MCP server. */
  tools: string[];
  conversation: Conversation;
  /** Ends the whole conversation and stops the agent. */
  signal?: AbortSignal;
};

export type Talked = { ok: true } | { ok: false; message: string };

const AUTH_REQUIRED = -32000;
const STDERR_LINES = 20;
const INPUT_CHARACTERS = 2000;
/** How long a question waits for the agent to say what the step would do. OpenCode says it just after asking. */
const DETAILS_MS = 500;

const isEmpty = (input: unknown) =>
  input === undefined || input === null || input === "" || (typeof input === "object" && !Object.keys(input).length);

/** What the agent has said about each step of the turn, because a question alone may leave it out. */
class Steps {
  readonly #said = new Map<string, Step>();
  readonly #waiting = new Map<string, () => void>();

  note({ toolCallId, rawInput, content }: Pick<ToolCallUpdate, "toolCallId" | "rawInput" | "content">) {
    const step = this.#said.get(toolCallId) ?? {};
    // An empty value never replaces one that says something.
    if (!isEmpty(rawInput)) step.rawInput = rawInput;
    if (!isEmpty(content)) step.content = content;
    this.#said.set(toolCallId, step);
    if (describeInput(step)) this.#waiting.get(toolCallId)?.();
  }

  /** What the step would do, as text. Undefined if the agent hasn't said so in time, or the turn was stopped. */
  async details(id: string, stopped: AbortSignal): Promise<string | undefined> {
    const now = () => describeInput(this.#said.get(id) ?? {});
    if (now() || stopped.aborted) return now();
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.#waiting.delete(id);
        stopped.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, DETAILS_MS);
      this.#waiting.set(id, done);
      stopped.addEventListener("abort", done, { once: true });
    });
    return now();
  }

  /** The MCP tool that the step calls, if the agent said so. */
  tool(id: string): Permission["tool"] {
    return mcpTool(this.#said.get(id)?.rawInput);
  }

  clear() {
    this.#said.clear();
  }
}

type Step = Pick<RequestPermissionRequest["toolCall"], "rawInput" | "content">;

/** The MCP tool in a step from Codex, whose question about it has no title. A shell command has "command" instead. */
function mcpTool(rawInput: unknown): Permission["tool"] {
  if (typeof rawInput !== "object" || rawInput === null || "command" in rawInput) return undefined;
  const { server, tool } = rawInput as { server?: unknown; tool?: unknown };
  return typeof server === "string" && typeof tool === "string" ? { server, name: tool } : undefined;
}

/** What a step would do, as text, from the agent's own description of it. */
function describeInput(toolCall: Step): string | undefined {
  const parts: string[] = [];
  if (!isEmpty(toolCall.rawInput))
    parts.push(typeof toolCall.rawInput === "string" ? toolCall.rawInput : JSON.stringify(toolCall.rawInput, null, 2));
  for (const item of toolCall.content ?? []) {
    if (item.type === "content" && item.content.type === "text") parts.push(item.content.text);
    else if (item.type === "diff") parts.push(`Changes ${item.path}`);
  }
  if (!parts.length) return undefined;
  const text = parts.join("\n");
  return text.length > INPUT_CHARACTERS
    ? `${text.slice(0, INPUT_CHARACTERS)}\n… (${text.length} characters in all)`
    : text;
}

/**
 * Starts an installed agent over ACP, with Patina's tools, and relays a conversation with it. Patina offers the agent
 * no file system or terminal of its own: the agent uses its own tools, and Patina's through MCP. It never signs in for
 * the agent, and passes every permission request to the person.
 */
export async function talk({ agent, project, tools, conversation, signal }: TalkOptions): Promise<Talked> {
  const [command = "", ...args] = tools;
  let running: ReturnType<typeof Bun.spawn<"pipe", "pipe", "pipe">>;
  try {
    running = Bun.spawn([agent.path, ...agent.args], {
      cwd: project,
      env: environmentInProject(),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    return { ok: false, message: `Patina couldn't start ${agent.name} at ${agent.path}. ${message(error)}` };
  }
  const errors: string[] = [];
  const reading = readLines(running.stderr, (line) => {
    errors.push(line);
    if (errors.length > STDERR_LINES) errors.shift();
  });
  const stopped = () =>
    `${agent.name} stopped${running.exitCode === null ? "" : ` with exit code ${running.exitCode}`}.${
      errors.length ? ` Its last words were:\n${errors.join("\n")}` : ""
    }`;
  const input = new WritableStream<Uint8Array>({
    async write(chunk) {
      running.stdin.write(chunk);
      await running.stdin.flush();
    },
    async close() {
      await running.stdin.end();
    },
  });
  // The turn under way, so that stopping it also ends any question it asked.
  const turn: { signal?: AbortSignal } = {};
  const steps = new Steps();
  const app = client({ name: "patina" })
    .onRequest(methods.client.session.requestPermission, async ({ params, signal: asked }) => {
      const options = params.options.map(({ optionId, name, kind }) => ({ id: optionId, name, kind }));
      const { kind } = params.toolCall;
      const stopped = AbortSignal.any([asked, ...(turn.signal ? [turn.signal] : [])]);
      steps.note(params.toolCall);
      const input = await steps.details(params.toolCall.toolCallId, stopped);
      const tool = steps.tool(params.toolCall.toolCallId);
      const permission: Permission = {
        title: params.toolCall.title ?? (tool ? `${tool.server}: ${tool.name}` : "An unnamed step"),
        options,
        ...(tool ? { tool } : {}),
        ...(kind ? { kind } : {}),
        ...(input ? { input } : {}),
      };
      const chosen = stopped.aborted ? undefined : await conversation.choose(permission, stopped);
      // After a stop, ACP says every open question is answered "cancelled", whatever the person typed.
      if (stopped.aborted) return { outcome: { outcome: "cancelled" } };
      if (options.some((it) => it.id === chosen))
        return { outcome: { outcome: "selected", optionId: chosen as string } };
      // Anything else refuses, with the agent's own option for that where it offers one.
      const refuse =
        options.find((it) => it.kind === "reject_once") ?? options.find((it) => it.kind === "reject_always");
      return refuse ? { outcome: { outcome: "selected", optionId: refuse.id } } : { outcome: { outcome: "cancelled" } };
    })
    .onNotification(methods.client.session.update, ({ params }) => {
      const { update } = params;
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") steps.note(update);
      const event = describe(update);
      if (event) conversation.show(event);
    });
  // Ending the conversation doesn't wait for the agent to agree. Below, it gets a moment to exit, and is then forced.
  const { promise: ended, reject: end } = Promise.withResolvers<never>();
  ended.catch(() => {});
  const abort = () => end(new Ended());
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  try {
    const work = app.connectWith(ndJsonStream(input, running.stdout), (agentSide) =>
      converse(agentSide, { agent, project, command, args, conversation, turn, steps }),
    );
    // An agent that exits mid-request would otherwise leave the request waiting.
    const exited = running.exited.then(() => {
      throw new AgentExited();
    });
    return await Promise.race([work, exited, ended]);
  } catch (error) {
    if (signal?.aborted) return { ok: true };
    // A closed connection usually means the agent is exiting, so give it a moment to say why.
    if (!(error instanceof RequestError))
      await Promise.race([running.exited.then(() => reading), Bun.sleep(1000)]).catch(() => {});
    if (error instanceof AgentExited || running.exitCode !== null) return { ok: false, message: stopped() };
    if (error instanceof RequestError && error.code === AUTH_REQUIRED)
      return {
        ok: false,
        message: `${agent.name} needs you to sign in. Patina never signs in for it: ${agent.signIn}, then start it here again.`,
      };
    return { ok: false, message: `${agent.name} gave an error: ${message(error)}` };
  } finally {
    signal?.removeEventListener("abort", abort);
    running.kill();
    await Promise.race([running.exited, Bun.sleep(2000)]);
    if (running.exitCode === null && running.signalCode === null) {
      running.kill("SIGKILL");
      await running.exited;
    }
    await reading.catch(() => {});
  }
}

class AgentExited extends Error {}
class Ended extends Error {}

async function converse(
  agentSide: ClientContext,
  {
    agent,
    project,
    command,
    args,
    conversation,
    turn: current,
    steps,
  }: Pick<TalkOptions, "agent" | "project" | "conversation"> & {
    command: string;
    args: string[];
    turn: { signal?: AbortSignal };
    steps: Steps;
  },
): Promise<Talked> {
  const initialized = await agentSide.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    // No file system or terminal: the agent keeps to its own tools, under its own permissions.
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "patina", title: "Patina", version: "0.0.0" },
  });
  if (initialized.protocolVersion !== PROTOCOL_VERSION)
    return {
      ok: false,
      message: `${agent.name} speaks ACP version ${initialized.protocolVersion}, and Patina speaks version ${PROTOCOL_VERSION}. Update ${agent.name} and try again.`,
    };
  const request = { cwd: project, mcpServers: [{ name: "patina", command, args, env: [] }] };
  return agentSide.buildSession(request).withSession(async (session) => {
    const { askFirstMode: modeId } = agent;
    const { modes } = session.newSessionResponse;
    if (modeId && modes?.currentModeId !== modeId) {
      if (!modes?.availableModes.some((it) => it.id === modeId))
        return {
          ok: false as const,
          message: `This version of ${agent.name} has no "${modeId}" mode, so it could change your files without asking. Nothing was sent to it. Update it and try again.`,
        };
      // If the agent refuses, this throws, and the conversation doesn't start.
      await agentSide.request(methods.agent.session.setMode, { sessionId: session.sessionId, modeId });
    }
    for (let text = await conversation.next(); text !== undefined; text = await conversation.next()) {
      if (!text.trim()) continue;
      const turn = conversation.turn();
      current.signal = turn;
      const cancel = () => {
        agentSide.notify(methods.agent.session.cancel, { sessionId: session.sessionId }).catch(() => {});
      };
      turn.addEventListener("abort", cancel, { once: true });
      try {
        // Its result comes through nextUpdate as a stop, and the SDK rejects nextUpdate when it fails. The race only
        // makes sure that a failed prompt can never leave the turn waiting.
        const prompting = session.prompt(text);
        const failed = prompting.then(() => new Promise<never>(() => {}));
        failed.catch(() => {});
        for (;;) {
          const update = await Promise.race([session.nextUpdate(), failed]);
          if (update.kind === "stop") {
            conversation.show({ type: "stopped", reason: update.stopReason });
            break;
          }
        }
      } catch (error) {
        // One failed turn doesn't end the conversation, unless it needs a sign-in or the connection has gone.
        if (!(error instanceof RequestError) || error.code === AUTH_REQUIRED) throw error;
        conversation.show({ type: "failed", message: `${agent.name} gave an error: ${message(error)}` });
      } finally {
        turn.removeEventListener("abort", cancel);
        current.signal = undefined;
        steps.clear();
      }
    }
    return { ok: true as const };
  });
}

/** What Patina shows of an update. Thoughts and the agent's own bookkeeping are left out. */
export function describe(update: SessionUpdate): AgentEvent | undefined {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      return update.content.type === "text" ? { type: "text", text: update.content.text } : undefined;
    case "tool_call":
      return {
        type: "tool",
        id: update.toolCallId,
        title: update.title,
        ...(update.status ? { status: update.status } : {}),
      };
    case "tool_call_update":
      return {
        type: "tool",
        id: update.toolCallId,
        ...(update.title ? { title: update.title } : {}),
        ...(update.status ? { status: update.status } : {}),
      };
    case "plan":
      return { type: "plan", steps: update.entries.map((it) => it.content) };
    case "usage_update":
      return update.cost ? { type: "cost", amount: update.cost.amount, currency: update.cost.currency } : undefined;
    default:
      return undefined;
  }
}

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void) {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) onLine(line);
  }
  if (rest.trim()) onLine(rest);
}

/** With the details, which some agents, such as Codex, keep apart from a message that says only "Internal error". */
function message(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const data = error instanceof RequestError ? error.data : undefined;
  const details = typeof data === "object" && data !== null && "details" in data ? data.details : data;
  return typeof details === "string" && details.trim() && !error.message.includes(details)
    ? `${error.message}: ${details}`
    : error.message;
}
