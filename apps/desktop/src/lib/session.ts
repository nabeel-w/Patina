// The window's side of the core (#50). It knows nothing of React or Tauri: `Bridge` is how lines reach the core, so that
// tests can stand in for the sidecar. After every start of the core, including one after a crash, it says hello again
// and asks to watch the project, so the window shows what is on disk and nothing is lost.
import {
  CoreClient,
  type Method,
  type Params,
  type ProjectView,
  RequestFailed,
  type Result,
} from "@patina/app-protocol";

/** What the native shell tells the window, as its "core" event. */
export type CoreEvent =
  | { kind: "started"; project: string; restarts: number }
  | { kind: "line"; line: string }
  | { kind: "stopped"; reason: string; again: boolean };

export type Bridge = {
  send(line: string): Promise<void>;
  /** Calls `listener` with each event. Returns a function that stops it. */
  listen(listener: (event: CoreEvent) => void): Promise<() => void>;
};

export type CoreState =
  | { status: "closed" }
  | { status: "starting"; project: string }
  | { status: "ready"; project: string; name: string; view?: ProjectView; restarts: number }
  | { status: "restarting"; project: string; reason: string }
  | { status: "stopped"; project?: string; reason: string };

export class Session {
  #state: CoreState = { status: "closed" };
  #client: CoreClient | undefined;
  readonly #listeners = new Set<(state: CoreState) => void>();
  #unlisten: (() => void) | undefined;
  /** Counts each start, so that an answer to an older core is ignored. */
  #start = 0;

  constructor(private readonly bridge: Bridge) {}

  get state() {
    return this.#state;
  }

  subscribe(listener: (state: CoreState) => void) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async connect() {
    this.#unlisten ??= await this.bridge.listen((event) => this.#receive(event));
  }

  disconnect() {
    this.#unlisten?.();
    this.#unlisten = undefined;
    this.#client?.stopped("The window closed.");
    this.#client = undefined;
  }

  /** Asks the core. Fails with a message for the person if the core isn't ready. */
  request<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    if (!this.#client || this.#state.status !== "ready")
      return Promise.reject(new RequestFailed("Patina's core isn't ready. Wait a moment and try again."));
    return this.#client.request(method, params);
  }

  #set(state: CoreState) {
    this.#state = state;
    for (const listener of this.#listeners) listener(state);
  }

  #receive(event: CoreEvent) {
    if (event.kind === "line") {
      this.#client?.receive(event.line);
      return;
    }
    if (event.kind === "stopped") {
      this.#client?.stopped(event.reason);
      this.#client = undefined;
      const project = "project" in this.#state ? this.#state.project : undefined;
      this.#set(
        event.again && project
          ? { status: "restarting", project, reason: event.reason }
          : { status: "stopped", project, reason: event.reason },
      );
      return;
    }
    void this.#started(event.project, event.restarts);
  }

  /**
   * For a window that opened after its core: the core may already be running, and its start was missed. It is asked
   * as if it had just started.
   */
  resume(project: string) {
    if (this.#state.status === "closed") return this.#started(project, 0, true);
  }

  async #started(project: string, restarts: number, resumed = false) {
    const start = ++this.#start;
    this.#client?.stopped("Patina's core started again.");
    const client = new CoreClient((line) => this.bridge.send(line));
    this.#client = client;
    this.#set({ status: "starting", project });
    try {
      const hello = await client.hello();
      if (start !== this.#start) return;
      client.on("project.changed", (view) => {
        if (start === this.#start && this.#state.status === "ready") this.#set({ ...this.#state, view });
      });
      this.#set({ status: "ready", project: hello.project, name: hello.name, restarts });
      await client.request("project.watch", {});
    } catch (error) {
      if (start !== this.#start) return;
      // Not running yet, as when the window opened before the core: its start says hello again.
      if (resumed && /isn't running/.test(String(error instanceof Error ? error.message : error))) return;
      this.#set({ status: "stopped", project, reason: error instanceof Error ? error.message : String(error) });
    }
  }
}
