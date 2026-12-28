import { expect, test } from "bun:test";
import { APP_PROTOCOL_VERSION, type ProjectView } from "@patina/app-protocol";
import { MARK_STYLE, wordOf } from "@patina/ui";
import { keysOf } from "./keys.ts";
import { type Bridge, type CoreEvent, type CoreState, Session } from "./session.ts";

const VIEW: ProjectView = { waiting: 2, notes: [], requirements: [], versions: [] };

/** A stand-in for the native shell and the core behind it. `answer` decides what the core says to each request. */
function fakeShell(answer: (request: { id: number; method: string; params: unknown }) => unknown) {
  let listener: ((event: CoreEvent) => void) | undefined;
  const sent: { method: string }[] = [];
  let running = false;
  const bridge: Bridge = {
    async send(line) {
      if (!running) throw new Error("The core isn't running. Patina is starting it again.");
      const request = JSON.parse(line);
      sent.push(request);
      const result = answer(request);
      if (result !== undefined)
        queueMicrotask(() =>
          listener?.({ kind: "line", line: JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) }),
        );
    },
    async listen(it) {
      listener = it;
      return () => {
        listener = undefined;
      };
    },
  };
  const emit = (event: CoreEvent) => {
    if (event.kind === "started") running = true;
    if (event.kind === "stopped") running = false;
    listener?.(event);
  };
  const setRunning = (it: boolean) => {
    running = it;
  };
  return { bridge, emit, sent, setRunning };
}

const core = (request: { method: string }) =>
  ({
    hello: { version: APP_PROTOCOL_VERSION, project: "/parts/bracket", name: "bracket" },
    "project.watch": {},
    "project.view": VIEW,
  })[request.method];

const settle = async () => {
  for (let i = 0; i < 10; i++) await Bun.sleep(0);
};

async function started() {
  const shell = fakeShell(core);
  const session = new Session(shell.bridge);
  const states: CoreState[] = [];
  session.subscribe((it) => states.push(it));
  await session.connect();
  shell.emit({ kind: "started", project: "/parts/bracket", restarts: 0 });
  await settle();
  return { shell, session, states };
}

test("says hello and watches the project once the core starts", async () => {
  const { shell, session, states } = await started();
  expect(states.map((it) => it.status)).toEqual(["starting", "ready"]);
  expect(session.state).toMatchObject({ status: "ready", name: "bracket", restarts: 0 });
  expect(shell.sent.map((it) => it.method)).toEqual(["hello", "project.watch"]);
  shell.emit({ kind: "line", line: JSON.stringify({ jsonrpc: "2.0", method: "project.changed", params: VIEW }) });
  expect(session.state).toMatchObject({ status: "ready", view: VIEW });
  expect(await session.request("project.view", {})).toEqual(VIEW);
});

test("after a crash it says the core is starting again, then says hello again", async () => {
  const { shell, session } = await started();
  const asked = session.request("version.detail", { number: 1 });
  shell.emit({ kind: "stopped", reason: "Patina's core stopped. Patina is starting it again.", again: true });
  await expect(asked).rejects.toThrow("starting it again");
  expect(session.state).toMatchObject({ status: "restarting", project: "/parts/bracket" });
  await expect(session.request("project.view", {})).rejects.toThrow("isn't ready");
  shell.emit({ kind: "started", project: "/parts/bracket", restarts: 1 });
  await settle();
  expect(session.state).toMatchObject({ status: "ready", restarts: 1 });
  expect(shell.sent.filter((it) => it.method === "hello")).toHaveLength(2);
});

test("a core that stopped for good says why", async () => {
  const { shell, session } = await started();
  shell.emit({ kind: "stopped", reason: "It stopped too often.", again: false });
  expect(session.state).toEqual({ status: "stopped", project: "/parts/bracket", reason: "It stopped too often." });
});

test("a core of another version is shown as stopped, with what to do", async () => {
  const shell = fakeShell((request) =>
    request.method === "hello" ? { version: APP_PROTOCOL_VERSION + 1, project: "/p", name: "p" } : {},
  );
  const session = new Session(shell.bridge);
  await session.connect();
  shell.emit({ kind: "started", project: "/p", restarts: 0 });
  await settle();
  expect(session.state.status).toBe("stopped");
  expect("reason" in session.state && session.state.reason).toContain("Install them together");
});

test("a window that opened after its core picks it up, and waits if it isn't running yet", async () => {
  const shell = fakeShell(core);
  const session = new Session(shell.bridge);
  await session.connect();
  await session.resume("/parts/bracket");
  expect(session.state).toEqual({ status: "starting", project: "/parts/bracket" });
  shell.emit({ kind: "started", project: "/parts/bracket", restarts: 0 });
  await settle();
  expect(session.state.status).toBe("ready");

  const running = fakeShell(core);
  running.setRunning(true);
  const late = new Session(running.bridge);
  await late.connect();
  await late.resume("/parts/bracket");
  await settle();
  expect(late.state.status).toBe("ready");
});

test("an answer meant for the core before a restart is ignored", async () => {
  let slow: (() => void) | undefined;
  const shell = fakeShell((request) => {
    if (request.method !== "hello") return {};
    if (!slow) {
      slow = () => {};
      return undefined; // The first hello never comes back.
    }
    return { version: APP_PROTOCOL_VERSION, project: "/second", name: "second" };
  });
  const session = new Session(shell.bridge);
  await session.connect();
  shell.emit({ kind: "started", project: "/first", restarts: 0 });
  shell.emit({ kind: "started", project: "/second", restarts: 1 });
  await settle();
  expect(session.state).toMatchObject({ status: "ready", name: "second" });
});

test("disconnecting stops listening", async () => {
  const { shell, session } = await started();
  session.disconnect();
  shell.emit({ kind: "stopped", reason: "gone", again: false });
  expect(session.state.status).toBe("ready");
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
