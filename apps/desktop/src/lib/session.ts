// The window's side of the core (#50). It knows nothing of React or Tauri: `Bridge` is how lines reach the core, so that
// tests can stand in for the sidecar. After every start of the core, including one after a crash, it says hello again
// and reads the project afresh, so the window shows what is on disk and nothing is lost.
import {
  CoreClient,
  type Method,
  type Notification,
  type Params,
  type ProjectView,
  RequestFailed,
  type Result,
  type Said,
  type WorkDone,
  type WorkStage,
} from "@patina/app-protocol";

/** What the core says by itself, besides the project's changes, which are the session's own state. */
type Notice = Exclude<Notification, "project.changed">;
const NOTICES: Notice[] = ["work.stage", "work.done", "chat.event", "agents.changed", "version.picture"];

/** A stage of slow work, or its end, as the core said it. */
export type WorkNotice = ({ method: "work.stage" } & WorkStage) | ({ method: "work.done" } & WorkDone);

/**
 * What the native shell tells the window, as its "core" event. `generation` counts the projects opened: anything from
 * an earlier one is dropped.
 */
export type CoreEvent =
  | { kind: "started"; generation: number; project: string; restarts: number }
  | { kind: "line"; generation: number; line: string }
  | { kind: "stopped"; generation: number; project: string; reason: string; again: boolean };

export type Bridge = {
  send(generation: number, line: string): Promise<void>;
  /** Calls `listener` with each event. Resolves with a function that stops it. */
  listen(listener: (event: CoreEvent) => void): Promise<() => void>;
};

/** `view` is kept through a restart, so the panels, and what the person was typing in them, stay. */
export type CoreState =
  | { status: "closed" }
  | { status: "starting"; project: string; view?: ProjectView }
  | { status: "ready"; project: string; name: string; view?: ProjectView; restarts: number }
  | { status: "restarting"; project: string; reason: string; view?: ProjectView }
  | { status: "stopped"; project?: string; reason: string };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Session {
  #state: CoreState = { status: "closed" };
  #client: CoreClient | undefined;
  #generation = -1;
  readonly #listeners = new Set<(state: CoreState) => void>();
  readonly #noticeListeners = new Map<Notice, Set<(params: never) => void>>();
  #listening: Promise<() => void> | undefined;
  #disconnected = false;

  constructor(
    private readonly bridge: Bridge,
    private readonly answerMs?: number,
  ) {}

  get state() {
    return this.#state;
  }

  subscribe = (listener: (state: CoreState) => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** Hears one kind of notice from whichever core is running, until the returned function is called. */
  on = <N extends Notice>(method: N, listener: (params: Said<N>) => void) => {
    const listeners = this.#noticeListeners.get(method) ?? new Set();
    this.#noticeListeners.set(method, listeners.add(listener as (params: never) => void));
    return () => void listeners.delete(listener as (params: never) => void);
  };

  /** What the core says about slow work the window started. */
  onWork = (listener: (notice: WorkNotice) => void) => {
    const stops = [
      this.on("work.stage", (it) => listener({ method: "work.stage", ...it })),
      this.on("work.done", (it) => listener({ method: "work.done", ...it } as WorkNotice)),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  };

  /** Starts listening. If it was disconnected before the listener was ready, the listener is removed at once. */
  async connect() {
    this.#disconnected = false;
    this.#listening ??= this.bridge.listen((event) => this.#receive(event));
    const listening = this.#listening;
    const unlisten = await listening;
    if (this.#disconnected || this.#listening !== listening) unlisten();
  }

  disconnect() {
    this.#disconnected = true;
    void this.#listening?.then((unlisten) => unlisten());
    this.#listening = undefined;
    this.#client?.stopped("The window closed.");
    this.#client = undefined;
  }

  /** Asks the core. Fails with a message for the person if the core isn't ready. */
  request<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    if (!this.#client || this.#state.status !== "ready")
      return Promise.reject(new RequestFailed("Patina's core isn't ready. Wait a moment and try again."));
    return this.#client.request(method, params);
  }

  /**
   * For a window that opened after its core, and so missed its last start or stop: the shell keeps that event, and
   * the window takes it as if it had just arrived.
   */
  resume(last: CoreEvent | null) {
    if (last && last.kind !== "line" && this.#state.status === "closed") this.#receive(last);
  }

  #set(state: CoreState) {
    this.#state = state;
    for (const listener of this.#listeners) listener(state);
  }

  #view() {
    return "view" in this.#state ? this.#state.view : undefined;
  }

  #receive(event: CoreEvent) {
    // A later project replaces everything before it.
    if (event.generation < this.#generation) return;
    if (event.kind === "line") {
      if (event.generation === this.#generation) this.#client?.receive(event.line);
      return;
    }
    if (event.kind === "stopped") {
      const sameProject = event.generation === this.#generation;
      this.#generation = event.generation;
      this.#client?.stopped(event.reason);
      this.#client = undefined;
      const view = sameProject ? this.#view() : undefined;
      this.#set(
        event.again
          ? { status: "restarting", project: event.project, reason: event.reason, view }
          : { status: "stopped", project: event.project, reason: event.reason },
      );
      return;
    }
    void this.#started(event);
  }

  async #started({ generation, project, restarts }: Extract<CoreEvent, { kind: "started" }>) {
    const sameProject = generation === this.#generation;
    this.#generation = generation;
    this.#client?.stopped("Patina's core started again.");
    const client = new CoreClient((line) => this.bridge.send(generation, line), this.answerMs);
    this.#client = client;
    const current = () => this.#client === client;
    this.#set({ status: "starting", project, view: sameProject ? this.#view() : undefined });
    try {
      const hello = await client.hello();
      if (!current()) return;
      client.on("project.changed", (view) => {
        if (current() && this.#state.status === "ready") this.#set({ ...this.#state, view });
      });
      for (const method of NOTICES)
        client.on(method, (params) => {
          if (!current()) return;
          for (const listener of this.#noticeListeners.get(method) ?? []) listener(params as never);
        });
      this.#set({ status: "ready", project: hello.project, name: hello.name, restarts, view: this.#view() });
      const view = await client.request("project.view", {});
      if (current() && this.#state.status === "ready") this.#set({ ...this.#state, view });
      await client.request("project.watch", {});
    } catch (error) {
      // A stop or a later start has already said what happened.
      if (!current()) return;
      this.#set({ status: "stopped", project, reason: messageOf(error) });
    }
  }
}
