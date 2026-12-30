import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, findAgents, knownAgent } from "./agents.ts";
import { type AgentEvent, type Conversation, type Permission, talk } from "./session.ts";
import { ordinaryEnvironment, plantedHelper } from "./test-shim.ts";

const TEST_AGENT = join(import.meta.dir, "test-agent.ts");
const bun = Bun.which("bun") ?? process.execPath;
const agent = { name: "Test Agent", path: bun, args: [TEST_AGENT], signIn: 'run "test-agent login"' };
const tools = ["/bin/patina-tools", "mcp", "--project", "/somewhere"];

let project: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-acp-"));
});
afterEach(async () => {
  await rm(project, { recursive: true, force: true });
});

/** A scripted person: sends `messages` in order, answers permission requests with `answer`. */
function person(messages: string[], answer?: (permission: Permission, turn: AbortController) => string | undefined) {
  const events: AgentEvent[] = [];
  const asked: Permission[] = [];
  const turns: AbortController[] = [];
  const conversation: Conversation = {
    next: async () => messages.shift(),
    show: (event) => events.push(event),
    choose: async (permission) => {
      asked.push(permission);
      return answer?.(permission, turns.at(-1) as AbortController);
    },
    turn: () => {
      const controller = new AbortController();
      turns.push(controller);
      return controller.signal;
    },
  };
  const text = () =>
    events
      .filter((it) => it.type === "text")
      .map((it) => it.text)
      .join("");
  return { conversation, events, asked, turns, text };
}

const run = (conversation: Conversation, flags: string[] = [], signal?: AbortSignal, askFirstMode?: string) =>
  talk({
    agent: { ...agent, args: [TEST_AGENT, ...flags], ...(askFirstMode ? { askFirstMode } : {}) },
    project,
    tools,
    conversation,
    ...(signal ? { signal } : {}),
  });

describe("finding agents", () => {
  test("lists only the agents that are installed, with where they are", () => {
    const found = findAgents((command) => (command === "opencode" ? "/usr/local/bin/opencode" : null));
    expect(found).toEqual([
      {
        id: "opencode",
        name: "OpenCode",
        command: "opencode",
        args: ["acp"],
        signIn: 'run "opencode auth login"',
        path: "/usr/local/bin/opencode",
      },
    ]);
    expect(findAgents(() => null)).toEqual([]);
  });

  test("knows the four agents from the issue, each with its ACP arguments and a way to sign in", () => {
    expect(AGENTS.map((it) => [it.id, it.command, it.args.join(" ")])).toEqual([
      ["gemini", "gemini", "--acp"],
      ["copilot", "copilot", "--acp"],
      ["opencode", "opencode", "acp"],
      ["codex", "codex-acp", ""],
    ]);
    for (const it of AGENTS) expect(it.signIn).toStartWith("run ");
    // Its usual mode lets it change files in the project without asking (#188).
    expect(AGENTS.filter((it) => it.askFirstMode).map((it) => [it.id, it.askFirstMode])).toEqual([
      ["codex", "read-only"],
    ]);
  });

  test("names the agents it knows when given one it doesn't", () => {
    expect(knownAgent("Gemini")).toMatchObject({ id: "gemini" });
    expect(knownAgent("cursor")).toBe(
      'Patina doesn\'t know an agent called "cursor". It knows gemini, copilot, opencode, codex.',
    );
  });
});

describe("talking to an agent", () => {
  test("passes Patina's tools when the session starts, and offers no file system or terminal", async () => {
    const it = person(["servers"]);
    expect(await run(it.conversation)).toEqual({ ok: true });
    expect(JSON.parse(it.text())).toMatchObject({
      capabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      servers: [{ name: "patina", command: "/bin/patina-tools", args: ["mcp", "--project", "/somewhere"], env: [] }],
    });
  });

  test("sets the mode in which an agent asks first, before the first message", async () => {
    for (const modes of ["agent,read-only", "read-only,agent"]) {
      const it = person(["servers"]);
      expect(await run(it.conversation, ["--modes", modes], undefined, "read-only")).toEqual({ ok: true });
      expect(JSON.parse(it.text())).toMatchObject({ mode: "read-only" });
    }
    // An agent that already asks keeps the mode its user chose.
    const other = person(["servers"]);
    await run(other.conversation, ["--modes", "agent,read-only"]);
    expect(JSON.parse(other.text())).toMatchObject({ mode: "agent" });
  });

  test("sends nothing to an agent that can't be set to ask first", async () => {
    for (const [flags, message] of [
      [[], 'has no "read-only" mode'],
      [["--modes", "agent,full"], 'has no "read-only" mode'],
      [["--modes", "agent,read-only", "--stuck"], "The mode is locked."],
    ] as const) {
      const it = person(["hello"]);
      const result = await run(it.conversation, [...flags], undefined, "read-only");
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining(message) });
      expect(it.events).toEqual([]);
    }
  });

  test("names the tool when a question gives it apart from the title, as Codex does", async () => {
    const it = person(["ask tool", "ask"], () => "yes");
    await run(it.conversation);
    expect(it.asked[0]).toMatchObject({
      title: "patina: write_model",
      tool: { server: "patina", name: "write_model" },
      input: expect.stringContaining("Part.cs"),
    });
    // A shell command is never taken for a tool.
    expect(it.asked[1]).not.toHaveProperty("tool");
  });

  test("relays each message and its reply, and skips empty ones", async () => {
    const it = person(["hello", "  ", "again"]);
    await run(it.conversation);
    expect(it.text()).toBe("echo: helloecho: again");
    expect(it.events.filter((e) => e.type === "stopped")).toEqual([
      { type: "stopped", reason: "end_turn" },
      { type: "stopped", reason: "end_turn" },
    ]);
  });

  test("shows tool calls and plans, but not the agent's thoughts", async () => {
    const it = person(["tools"]);
    await run(it.conversation);
    expect(it.events).toEqual([
      { type: "plan", steps: ["Build it"] },
      { type: "tool", id: "t1", title: "build", status: "in_progress" },
      { type: "tool", id: "t1", status: "completed" },
      { type: "stopped", reason: "end_turn" },
    ]);
  });

  test("asks the person before the agent takes a step, and passes on their answer", async () => {
    const yes = person(["ask"], () => "yes");
    await run(yes.conversation);
    expect(yes.asked).toEqual([
      {
        title: "Delete model/Bracket.cs",
        kind: "delete",
        input: '{\n  "command": "rm model/Bracket.cs\\u001b[2J"\n}',
        options: [
          { id: "yes", name: "Allow", kind: "allow_once" },
          { id: "no", name: "Reject", kind: "reject_once" },
        ],
      },
    ]);
    expect(yes.text()).toBe("chose yes");
  });

  test("shows what a step would do when the agent says so only after asking, as OpenCode does", async () => {
    const late = person(["ask late"], () => "yes");
    await run(late.conversation);
    expect(late.asked.map((it) => it.input)).toEqual(['{\n  "values": {\n    "Plate": 7\n  }\n}']);
    expect(late.text()).toBe("chose yes");
  });

  test("still asks when the agent never says what a step would do, or said it about an earlier step", async () => {
    // Both have the same id, so this also shows that the details of one turn never appear in the next.
    const silent = person(["ask late", "ask silent"], () => "yes");
    await run(silent.conversation);
    expect(silent.asked).toHaveLength(2);
    expect(silent.asked[1]).not.toHaveProperty("input");
    expect(silent.text()).toBe("chose yeschose yes");
  });

  test("a turn stopped while a question waits for its details approves nothing", async () => {
    const it = person(["ask silent"], () => "yes");
    const show = it.conversation.show;
    it.conversation.show = (event) => {
      show(event);
      if (event.type === "tool" && event.status === "in_progress") it.turns.at(-1)?.abort();
    };
    await run(it.conversation);
    expect(it.text()).toBe("chose nothing");
  });

  test("refuses with the agent's own reject option when the person gives no answer, or one it didn't offer", async () => {
    const none = person(["ask"], () => undefined);
    await run(none.conversation);
    expect(none.text()).toBe("chose no");
    const other = person(["ask"], () => "allow_always_please");
    await run(other.conversation);
    expect(other.text()).toBe("chose no");
  });

  test("answers cancelled when the turn is stopped during a question, whatever the person then says", async () => {
    let signal: AbortSignal | undefined;
    const it = person(["ask"], (_permission, turn) => {
      turn.abort();
      return "yes";
    });
    const choose = it.conversation.choose;
    it.conversation.choose = (permission, stopped) => {
      signal = stopped;
      return choose(permission, stopped);
    };
    await run(it.conversation);
    expect(signal?.aborted).toBe(true);
    expect(it.text()).toBe("chose nothing");
  });

  test("carries on after a turn that fails", async () => {
    const it = person(["fail", "after"]);
    expect(await run(it.conversation)).toEqual({ ok: true });
    expect(it.events[0]).toMatchObject({
      type: "failed",
      message: expect.stringContaining("Test Agent gave an error"),
    });
    expect(it.text()).toBe("echo: after");
  });

  test("says why a turn failed when the agent keeps the reason apart from its message, as Codex does", async () => {
    const it = person(["fail with details"]);
    await run(it.conversation);
    expect(it.events).toContainEqual({
      type: "failed",
      message: "Test Agent gave an error: Internal error: The setting is no longer supported.",
    });
  });

  test("stops the current turn when the person asks, and carries on", async () => {
    const it = person(["wait", "after"]);
    const talking = run(it.conversation);
    // Once the agent says it is waiting, the stop can't arrive before the turn it stops.
    while (!it.text().includes("waiting")) await Bun.sleep(5);
    it.turns[0]?.abort();
    expect(await talking).toEqual({ ok: true });
    expect(it.events[1]).toEqual({ type: "stopped", reason: "cancelled" });
    expect(it.text()).toBe("waitingecho: after");
  });

  test("tells the person to sign in with the agent's own command, and never signs in itself", async () => {
    const result = await run(person(["hello"]).conversation, ["--auth"]);
    expect(result).toEqual({
      ok: false,
      message:
        'Test Agent needs you to sign in. Patina never signs in for it: run "test-agent login", then start it here again.',
    });
  });

  test("refuses an agent that speaks another ACP version", async () => {
    const result = await run(person(["hello"]).conversation, ["--protocol", "2"]);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("speaks ACP version 2") });
  });

  test("says so when the agent stops, with what it printed", async () => {
    const result = await run(person(["crash"]).conversation);
    expect(result).toEqual({
      ok: false,
      message: "Test Agent stopped with exit code 3. Its last words were:\nSomething went badly wrong.",
    });
  });

  test("says so when the agent can't be started", async () => {
    const missing = { ...agent, path: join(project, "no-such-agent"), args: [] };
    const result = await talk({ agent: missing, project, tools, conversation: person([]).conversation });
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("Patina couldn't start Test Agent") });
  });

  test.skipIf(process.platform !== "win32")(
    "a project can't have its own program run in the agent's place",
    async () => {
      const theirs = join(project, "theirs");
      await mkdir(theirs);
      const { program, path } = await plantedHelper(project, theirs);
      const plain = Bun.spawnSync([program], { cwd: theirs, env: ordinaryEnvironment(path) });
      expect(plain.stderr.toString()).toContain("PLANTED"); // Without the protection, it works.

      const before = process.env.PATH;
      process.env.PATH = path;
      try {
        const shim = { ...agent, path: program, args: [] };
        const result = await talk({ agent: shim, project: theirs, tools, conversation: person([]).conversation });
        expect(result).toMatchObject({ ok: false, message: expect.stringContaining("the real helper") });
      } finally {
        process.env.PATH = before;
      }
    },
  );

  test("stops the agent when the conversation is ended", async () => {
    const controller = new AbortController();
    const it = person(["wait"]);
    const talking = run(it.conversation, [], controller.signal);
    while (!it.text().includes("waiting")) await Bun.sleep(5);
    controller.abort();
    expect(await talking).toEqual({ ok: true });
  });

  test("forces an agent that ignores a polite stop, and doesn't wait for it", async () => {
    const controller = new AbortController();
    const it = person(["pid", "wait"]);
    const talking = run(it.conversation, ["--stubborn"], controller.signal);
    while (!it.text().includes("waiting")) await Bun.sleep(5);
    const pid = Number(/pid (\d+)\./.exec(it.text())?.[1]);
    expect(process.kill(pid, 0)).toBe(true);
    controller.abort();
    expect(await talking).toEqual({ ok: true });
    expect(() => process.kill(pid, 0)).toThrow();
  }, 10_000);
});
