// JSON-RPC 2.0, one message per line, for both ends: the core's server and the app's client. Neither side trusts what
// the other sends: every message is checked against the definitions in messages.ts before it is used.
import { z } from "zod";
import {
  APP_PROTOCOL_VERSION,
  ERRORS,
  isMethod,
  MAX_LINE,
  type Method,
  NOTIFICATIONS,
  type Notification,
  type Params,
  REQUESTS,
  type Result,
  SLOW,
} from "./messages.ts";

const Id = z.union([z.number().int(), z.string().max(100)]);
const Incoming = z.object({ jsonrpc: z.literal("2.0"), id: Id, method: z.string(), params: z.unknown().optional() });
const Answer = z.union([
  z.object({ jsonrpc: z.literal("2.0"), id: Id, result: z.unknown() }),
  z.object({
    jsonrpc: z.literal("2.0"),
    id: Id.nullable(),
    error: z.object({ code: z.number().int(), message: z.string() }),
  }),
]);
const Notice = z.object({ jsonrpc: z.literal("2.0"), method: z.string(), params: z.unknown() });

const line = (message: object) => JSON.stringify(message);
export const errorLine = (id: z.infer<typeof Id> | null, code: number, message: string) =>
  line({ jsonrpc: "2.0", id, error: { code, message } });
export const notificationLine = <N extends Notification>(method: N, params: z.infer<(typeof NOTIFICATIONS)[N]>) =>
  line({ jsonrpc: "2.0", method, params });

/** A request that couldn't be done, with a message for the person. */
export class RequestFailed extends Error {
  constructor(
    message: string,
    readonly code: number = ERRORS.failed,
  ) {
    super(message);
  }
}

export type Handlers = { [M in Method]: (params: Params<M>) => Promise<Result<M>> };

/**
 * The core's side: answers one line. The first request must be "hello" with this version, and nothing else is answered
 * until it has been. Returns undefined for a line it ignores, such as an empty one.
 */
export function server(handlers: Handlers) {
  let greeted = false;
  return async function answer(text: string): Promise<string | undefined> {
    if (!text.trim()) return undefined;
    if (text.length > MAX_LINE) return errorLine(null, ERRORS.invalidRequest, "The message is too long.");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return errorLine(null, ERRORS.parse, "The message isn't JSON.");
    }
    const request = Incoming.safeParse(json);
    if (!request.success) return errorLine(null, ERRORS.invalidRequest, "The message isn't a JSON-RPC 2.0 request.");
    const { id, method } = request.data;
    if (!isMethod(method)) return errorLine(id, ERRORS.methodNotFound, `There is no request called ${method}.`);
    const params = REQUESTS[method].params.safeParse(request.data.params ?? {});
    if (!params.success) return errorLine(id, ERRORS.invalidParams, `The parameters of ${method} are wrong.`);
    if (method === "hello") {
      const { version } = params.data as Params<"hello">;
      if (version !== APP_PROTOCOL_VERSION)
        return errorLine(
          id,
          ERRORS.version,
          `The app speaks version ${version} of Patina's messages and the core speaks ${APP_PROTOCOL_VERSION}. Install them together.`,
        );
      greeted = true;
    } else if (!greeted) return errorLine(id, ERRORS.invalidRequest, 'The first request must be "hello".');
    try {
      const handle = handlers[method] as (params: unknown) => Promise<unknown>;
      const result = REQUESTS[method].result.parse(await handle(params.data));
      const reply = line({ jsonrpc: "2.0", id, result });
      // The app drops a line this long, so its request would never be answered.
      if (reply.length > MAX_LINE) return errorLine(id, ERRORS.failed, `The answer to ${method} is too long to send.`);
      return reply;
    } catch (error) {
      if (error instanceof RequestFailed) return errorLine(id, error.code, error.message);
      return errorLine(id, ERRORS.internal, error instanceof Error ? error.message : String(error));
    }
  };
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  method: Method;
  timer?: ReturnType<typeof setTimeout>;
};

/** Ids are unique across clients, so that an answer from an earlier core can't settle a request to a later one. */
let nextId = 1;

/** How long a request waits for its answer. Every request here is quick, except those in SLOW: none builds or checks a part. */
export const ANSWER_MS = 60_000;
/** The slow ones can wait for the person, whom the system asks before it gives out a key. */
const SLOWER = 10;

/**
 * The app's side. `send` writes one line to the core: if it throws or rejects, the request fails with its message. Feed
 * every line the core writes to `receive`.
 */
export class CoreClient {
  readonly #pending = new Map<number, Pending>();
  readonly #listeners = new Map<Notification, Set<(params: unknown) => void>>();

  constructor(
    private readonly send: (line: string) => void | Promise<void>,
    private readonly answerMs = ANSWER_MS,
  ) {}

  /** Says hello and checks the core's version. Every other request waits for it. */
  async hello(): Promise<Result<"hello">> {
    const answer = await this.request("hello", { version: APP_PROTOCOL_VERSION });
    if (answer.version !== APP_PROTOCOL_VERSION)
      throw new RequestFailed(
        `The core speaks version ${answer.version} of Patina's messages and the app speaks ${APP_PROTOCOL_VERSION}. Install them together.`,
        ERRORS.version,
      );
    return answer;
  }

  request<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    const id = nextId++;
    return new Promise<Result<M>>((resolve, reject) => {
      const waitMs = this.answerMs * (SLOW.has(method) ? SLOWER : 1);
      const timer = setTimeout(() => {
        if (this.#pending.delete(id))
          reject(new RequestFailed(`Patina's core didn't answer ${method} within ${waitMs / 1000} s.`));
      }, waitMs);
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject, method, timer });
      const unsent = (error: unknown) => {
        if (!this.#pending.delete(id)) return;
        clearTimeout(timer);
        reject(error instanceof Error ? error : new RequestFailed(String(error)));
      };
      try {
        Promise.resolve(this.send(line({ jsonrpc: "2.0", id, method, params }))).catch(unsent);
      } catch (error) {
        unsent(error);
      }
    });
  }

  on<N extends Notification>(method: N, listener: (params: z.infer<(typeof NOTIFICATIONS)[N]>) => void) {
    const set = this.#listeners.get(method) ?? new Set();
    set.add(listener as (params: unknown) => void);
    this.#listeners.set(method, set);
    return () => set.delete(listener as (params: unknown) => void);
  }

  /** One line from the core. Anything that isn't a well-formed answer or notification is ignored. */
  receive(text: string) {
    if (!text.trim() || text.length > MAX_LINE) return;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return;
    }
    const notice = Notice.safeParse(json);
    if (notice.success && !("id" in (json as object))) {
      const method = notice.data.method;
      if (!Object.hasOwn(NOTIFICATIONS, method)) return;
      const params = NOTIFICATIONS[method as Notification].safeParse(notice.data.params);
      if (!params.success) return;
      for (const listener of this.#listeners.get(method as Notification) ?? []) listener(params.data);
      return;
    }
    const answer = Answer.safeParse(json);
    if (!answer.success || typeof answer.data.id !== "number") return;
    const pending = this.#pending.get(answer.data.id);
    if (!pending) return;
    this.#pending.delete(answer.data.id);
    clearTimeout(pending.timer);
    if ("error" in answer.data) {
      pending.reject(new RequestFailed(answer.data.error.message, answer.data.error.code));
      return;
    }
    const result = REQUESTS[pending.method].result.safeParse(answer.data.result);
    if (result.success) pending.resolve(result.data);
    else pending.reject(new RequestFailed(`The core's answer to ${pending.method} isn't what the app expects.`));
  }

  /** The core stopped: every request still waiting fails with this. */
  stopped(reason: string) {
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new RequestFailed(reason));
    }
  }

  get waiting() {
    return this.#pending.size;
  }
}
