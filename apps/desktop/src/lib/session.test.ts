import { expect, test } from "bun:test";
import { APP_PROTOCOL_VERSION, type ProjectView } from "@patina/app-protocol";
import { MARK_STYLE, wordOf } from "@patina/ui";
import { keysOf } from "./keys.ts";
import { type Bridge, type CoreEvent, type CoreState, Session } from "./session.ts";

const VIEW: ProjectView = { waiting: 2, notes: [], requirements: [], versions: [], guide: [] };
const LATER: ProjectView = { ...VIEW, waiting: 0 };

type Request = { id: number; method: string; params: unknown };

/** A stand-in for the native shell and the core behind it. `answer` decides what the core says to each request. */
function fakeShell(answer: (request: Request, generation: number) => unknown) {
  let listener: ((event: CoreEvent) => void) | undefined;
  const sent: (Request & { generation: number })[] = [];
  let running = false;
  let latest = 0;
  let listens = 0;
  const bridge: Bridge = {
    async send(generation, line) {
      if (!running) throw new Error("The core isn't running. Patina is starting it again.");
      const request = JSON.parse(line);
      sent.push({ ...request, generation });
      const result = answer(request, generation);
      if (result !== undefined)
        queueMicrotask(() =>
          listener?.({ kind: "line", generation, line: JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) }),
        );
    },
    async listen(it) {
      listens++;
      listener = it;
      return () => {
        if (listener === it) listener = undefined;
      };
    },
  };
  const emit = (event: CoreEvent) => {
    if (event.kind === "started") [running, latest] = [true, event.generation];
    if (event.kind === "stopped" && event.generation === latest) running = false;
    listener?.(event);
  };
  return {
    bridge,
    emit,
    sent,
    listens: () => listens,
    setRunning(it: boolean) {
      running = it;
    },
  };
}

const core = (request: Request, generation = 1) =>
  ({
    hello: { version: APP_PROTOCOL_VERSION, project: `/parts/${generation}`, name: `part ${generation}` },
    "project.watch": {},
    "project.view": VIEW,
  })[request.method];

const settle = async () => {
  for (let i = 0; i < 20; i++) await Bun.sleep(0);
};

const started = (generation = 1, restarts = 0): CoreEvent => ({
  kind: "started",
  generation,
  project: `/parts/${generation}`,
  restarts,
});

async function ready() {
  const shell = fakeShell(core);
  const session = new Session(shell.bridge);
  const states: CoreState[] = [];
  session.subscribe((it) => void states.push(it));
  await session.connect();
  shell.emit(started());
  await settle();
  return { shell, session, states };
}

test("says hello, reads the project and watches it once the core starts", async () => {
  const { shell, session, states } = await ready();
  expect(states.map((it) => it.status)).toEqual(["starting", "ready", "ready"]);
  expect(session.state).toMatchObject({ status: "ready", name: "part 1", restarts: 0, view: VIEW });
  expect(shell.sent.map((it) => it.method)).toEqual(["hello", "project.view", "project.watch"]);
  expect(shell.sent.every((it) => it.generation === 1)).toBe(true);
  shell.emit({
    kind: "line",
    generation: 1,
    line: JSON.stringify({ jsonrpc: "2.0", method: "project.changed", params: LATER }),
  });
  expect(session.state).toMatchObject({ status: "ready", view: LATER });
});

test("after a crash it keeps what it showed, says the core is starting again, then says hello again", async () => {
  const { shell, session } = await ready();
  const asked = session.request("version.detail", { number: 1 });
  shell.emit({ kind: "stopped", generation: 1, project: "/parts/1", reason: "Starting it again.", again: true });
  await expect(asked).rejects.toThrow("Starting it again.");
  expect(session.state).toMatchObject({ status: "restarting", project: "/parts/1", view: VIEW });
  await expect(session.request("project.view", {})).rejects.toThrow("isn't ready");
  shell.emit(started(1, 1));
  expect(session.state).toMatchObject({ status: "starting", view: VIEW });
  await settle();
  expect(session.state).toMatchObject({ status: "ready", restarts: 1, view: VIEW });
  expect(shell.sent.filter((it) => it.method === "hello")).toHaveLength(2);
});

test("a crash while saying hello leaves it starting again, not stopped", async () => {
  const shell = fakeShell(() => undefined); // The core never answers.
  const session = new Session(shell.bridge);
  await session.connect();
  shell.emit(started());
  await settle();
  shell.emit({ kind: "stopped", generation: 1, project: "/parts/1", reason: "Starting it again.", again: true });
  await settle();
  expect(session.state).toMatchObject({ status: "restarting", reason: "Starting it again." });
});

test("a core that stopped for good says why", async () => {
  const { shell, session } = await ready();
  shell.emit({ kind: "stopped", generation: 1, project: "/parts/1", reason: "It stopped too often.", again: false });
  expect(session.state).toEqual({ status: "stopped", project: "/parts/1", reason: "It stopped too often." });
});

test("a core of another version is shown as stopped, with what to do", async () => {
  const shell = fakeShell((request) =>
    request.method === "hello" ? { version: APP_PROTOCOL_VERSION + 1, project: "/p", name: "p" } : {},
  );
  const session = new Session(shell.bridge);
  await session.connect();
  shell.emit(started());
  await settle();
  expect(session.state.status).toBe("stopped");
  expect("reason" in session.state && session.state.reason).toContain("Install them together");
});

test("a core that never answers is shown as stopped once the wait is over", async () => {
  const shell = fakeShell(() => undefined);
  const session = new Session(shell.bridge, 20);
  await session.connect();
  shell.emit(started());
  await Bun.sleep(60);
  expect(session.state).toMatchObject({ status: "stopped", reason: expect.stringContaining("didn't answer hello") });
});

test("what an earlier project's core says is ignored after another is opened", async () => {
  // The first core's hello answer comes late, after the second project was opened.
  let late: (() => void) | undefined;
  const shell = fakeShell((request, generation) => {
    if (generation === 1 && request.method === "hello") {
      late = () =>
        shell.emit({
          kind: "line",
          generation: 1,
          line: JSON.stringify({ jsonrpc: "2.0", id: request.id, result: core(request, 1) }),
        });
      return undefined;
    }
    return core(request, generation);
  });
  const session = new Session(shell.bridge);
  await session.connect();
  shell.emit(started(1));
  await settle();
  shell.emit(started(2));
  late?.();
  shell.emit({ kind: "stopped", generation: 1, project: "/parts/1", reason: "old", again: true });
  await settle();
  expect(session.state).toMatchObject({ status: "ready", project: "/parts/2", name: "part 2" });
  expect(shell.sent.filter((it) => it.generation === 2).map((it) => it.method)).toEqual([
    "hello",
    "project.view",
    "project.watch",
  ]);
});

test("a window that opened after its core takes the core's last start or stop", async () => {
  const running = fakeShell(core);
  running.setRunning(true);
  const late = new Session(running.bridge);
  await late.connect();
  late.resume(started());
  await settle();
  expect(late.state.status).toBe("ready");

  const gone = new Session(fakeShell(core).bridge);
  await gone.connect();
  gone.resume({ kind: "stopped", generation: 1, project: "/parts/1", reason: "It stopped too often.", again: false });
  expect(gone.state).toMatchObject({ status: "stopped", reason: "It stopped too often." });

  const none = new Session(fakeShell(core).bridge);
  none.resume(null);
  expect(none.state.status).toBe("closed");
});

test("disconnecting stops listening, even before the listener was ready", async () => {
  const { shell, session } = await ready();
  session.disconnect();
  await settle();
  shell.emit({ kind: "stopped", generation: 1, project: "/parts/1", reason: "gone", again: false });
  expect(session.state.status).toBe("ready");

  // As React's strict mode does: connect, disconnect at once, connect again.
  const strict = fakeShell(core);
  const twice = new Session(strict.bridge);
  const first = twice.connect();
  twice.disconnect();
  await first;
  await twice.connect();
  expect(strict.listens()).toBe(2);
  strict.emit(started());
  await settle();
  expect(strict.sent.filter((it) => it.method === "hello")).toHaveLength(1);
});

test("a label keeps its word, and its symbol becomes the icon", () => {
  expect(wordOf("✓ Pass", "pass")).toBe("Pass");
  expect(wordOf("✕ Fail", "fail")).toBe("Fail");
  expect(wordOf("? Inconclusive", "doubt")).toBe("Inconclusive");
  expect(wordOf("– Not checked", "none")).toBe("Not checked");
  expect(wordOf("✕", "fail")).toBe("Fail");
  expect(MARK_STYLE.pass.icon).not.toBe(MARK_STYLE.fail.icon);
});

test("each row gets a key from what it shows, numbered when two show the same", () => {
  expect(keysOf(["a", "b", "a", "a"], (it) => it)).toEqual(["a", "b", "a#1", "a#2"]);
  expect(keysOf([], String)).toEqual([]);
});
