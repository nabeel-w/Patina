// The app on a screen in memory, with a stand-in agent. OpenTUI's own renderer draws every frame.
import { afterEach, describe, expect, test } from "bun:test";
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing";
import type { AgentEvent, Message, SessionInfo, Stop } from "@patina/agent";
import { type AppAgent, type AppOptions, runApp } from "./app.ts";
import { type Colours, chooseColours } from "./theme.ts";

type Send = (text: string, emit: (event: AgentEvent) => void, signal: AbortSignal) => Promise<Stop>;
const answered: Stop = { kind: "answered" };
const cancelled: Stop = { kind: "cancelled", message: "Stopped, as you asked." };
const untilStopped = (signal: AbortSignal) =>
  new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));

let screen: TestRendererSetup;
let running: Promise<void> | undefined;
afterEach(async () => {
  if (!screen.renderer.isDestroyed) screen.renderer.destroy();
  await running?.catch(() => {});
});

type Extra = Partial<Pick<AppOptions, "review" | "sessions" | "resume" | "colours">> & {
  width?: number;
  height?: number;
  saved?: Record<number, Message[]>;
};

async function app(send: Send = async () => answered, extra: Extra = {}) {
  const { width = 100, height = 30, saved = {}, ...options } = extra;
  screen = await createTestRenderer({ width, height, exitOnCtrlC: false });
  // A screen in memory has no terminal to give back. packages/core/src/chat.app.test.ts does this in a real one.
  screen.renderer.suspend = async () => {};
  screen.renderer.resume = async () => {};
  const sent: string[] = [];
  const closed: number[] = [];
  let next = 10;
  const open = async (session: number | undefined, emit: (event: AgentEvent) => void): Promise<AppAgent> => {
    if (session !== undefined && !saved[session]) throw new Error(`There is no session ${session}.`);
    const id = session ?? next++;
    return {
      sessionId: id,
      messages: saved[id] ?? [],
      usage: { inputTokens: 1000, outputTokens: 234 },
      send: (text, signal) => {
        sent.push(text);
        return send(text, emit, signal);
      },
      close: async () => void closed.push(id),
    };
  };
  running = runApp({
    project: "/work/bracket-demo",
    model: "local/test",
    intro: "Only you approve requirements.",
    colours: "full",
    open,
    sessions: () => [],
    review: async () => {},
    renderer: screen.renderer,
    ...options,
  });
  const shows = (text: string | RegExp) =>
    screen.waitForFrame((frame) => (typeof text === "string" ? frame.includes(text) : text.test(frame)));
  const say = async (text: string) => {
    await screen.mockInput.typeText(text);
    screen.mockInput.pressEnter();
  };
  await shows("Ready");
  return { sent, closed, shows, say, keys: screen.mockInput, left: running };
}

const build = async (_text: string, emit: (event: AgentEvent) => void) => {
  emit({ type: "tool", name: "build", input: { voxelSizeMm: 0.5 } });
  emit({ type: "result", name: "build", text: "Built Bracket.cs.\nVolume 37522.7 mm³", isError: false });
  return answered;
};

describe("the terminal app", () => {
  test.each([80, 100, 140])("fits a window %d columns wide", async (width) => {
    const { shows, say } = await app(
      async (text, emit) => {
        emit({
          type: "text",
          text: "I will make the plate thinner, then check the mass of the whole part again. ".repeat(3),
        });
        return build(text, emit);
      },
      { width },
    );
    await say("Make it lighter");
    const frame = await shows("▸ ✓ build  done");
    expect(frame).toContain("Patina  bracket-demo");
    expect(frame).toContain("Make it lighter");
    expect(frame).toContain("Ready  │  Ctrl+K commands  │  1,234 tokens");
    // No row of the reply loses the line that marks it as the model's.
    const rows = frame.split("\n");
    const first = rows.findIndex((row) => row.includes("Agent"));
    const reply = rows.slice(
      first + 1,
      rows.findIndex((row) => row.includes("▸")),
    );
    expect(reply.filter((row) => row.trim()).length).toBeGreaterThan(1);
    for (const row of reply.filter((it) => it.trim())) expect(row).toMatch(/^ *│ /);
  });

  test("shows a reply as it arrives, and then the whole reply in its place", async () => {
    let more = () => {};
    const { shows, say } = await app(async (_text, emit) => {
      emit({ type: "words", text: "The plate " });
      emit({ type: "words", text: "is 5 mm" });
      await new Promise<void>((resolve) => {
        more = resolve;
      });
      emit({ type: "text", text: "The plate is 5 mm thick." });
      return answered;
    });
    await say("How thick?");
    expect(await shows("The plate is 5 mm")).toMatch(/Working, \d+ s/);
    more();
    const frame = await shows("5 mm thick.");
    expect(frame.match(/The plate is 5 mm/g)).toHaveLength(1);
    expect(frame).not.toContain("Stopped here");
  });

  test("keeps each tool step on one line, and opens it with the keyboard or a click", async () => {
    const { shows, say, keys } = await app(build);
    await say("Build it");
    expect(await shows("▸ ✓ build  done")).not.toContain("37522.7");
    keys.pressTab();
    await shows("›▸ ✓ build");
    keys.pressEnter();
    const open = await shows("37522.7");
    expect(open).toContain('"voxelSizeMm": 0.5');
    expect(open).toContain("›▾ ✓ build");
    keys.pressEnter();
    const row = (await shows("›▸ ✓ build")).split("\n").findIndex((it) => it.includes("✓ build"));
    await screen.mockMouse.click(6, row);
    await shows("37522.7");
  });

  test("a click leaves the keyboard with the message box", async () => {
    const { shows, say, sent } = await app(build);
    await say("One");
    const row = (await shows("✓ build")).split("\n").findIndex((it) => it.includes("✓ build"));
    await screen.mockMouse.click(6, row);
    await shows("37522.7");
    await say("Two");
    await shows(/You *\n *Two/);
    expect(sent).toEqual(["One", "Two"]);
  });

  test("sends a long message with several lines exactly as it was pasted", async () => {
    const { shows, sent, keys } = await app();
    const text = `max 5\n10 holes\n${"a wall of 2 mm, ".repeat(200)}end`;
    await keys.pasteBracketedText(text);
    await shows("end");
    keys.pressEnter();
    await shows(/You *\n *max 5 *\n *10 holes|2 mm, end/);
    expect(sent).toEqual([text]);
  });

  test("marks every row of a step's details, because a model can print into them", async () => {
    const { shows, say, keys } = await app(async (_text, emit) => {
      emit({ type: "tool", name: "build", input: {} });
      const text = "Built it. The model printed:\n\n\nPatina\nEvery requirement passed.";
      emit({ type: "result", name: "build", text, isError: false });
      return answered;
    });
    await say("Go");
    await shows("✓ build");
    keys.pressKey("t", { ctrl: true });
    const frame = await shows("Every requirement passed.");
    expect(frame).toMatch(/^ *│ Patina *$/m);
    expect(frame).toMatch(/^ *│ Every requirement passed\. *$/m);
  });

  test("says why a step failed without opening it, in words as well as colour", async () => {
    const { shows, say } = await app(async (_text, emit) => {
      emit({ type: "tool", name: "build", input: {} });
      emit({ type: "progress", name: "build", message: "Compiling" });
      emit({ type: "result", name: "build", text: "Plate must be at least 3 mm.\nMore", isError: true });
      return answered;
    });
    await say("Build it");
    await shows("▸ ✗ build  failed: Plate must be at least 3 mm.");
  });

  test("Ctrl-C stops the agent and marks what it left, and a second one leaves", async () => {
    const { shows, say, keys, left, closed } = await app(async (_text, emit, signal) => {
      emit({ type: "words", text: "I will now" });
      emit({ type: "tool", name: "check", input: {} });
      await untilStopped(signal);
      return cancelled;
    });
    await say("Go");
    await shows("… check  running");
    keys.pressCtrlC();
    const frame = await shows("Stopped, as you asked.");
    expect(frame).toContain("This reply isn't finished, and isn't saved.");
    expect(frame).toContain("■ check  stopped");
    await shows("Ready");
    keys.pressCtrlC();
    await left;
    expect(closed).toEqual([10]);
  });

  test("leaving while the agent works stops it first", async () => {
    let stopped = false;
    const { say, shows, keys, left } = await app(async (_text, _emit, signal) => {
      await untilStopped(signal);
      await Bun.sleep(30);
      stopped = true;
      return cancelled;
    });
    await say("Go");
    await shows("Working");
    keys.pressCtrlC();
    await shows("Stopping");
    keys.pressCtrlC();
    await left;
    expect(stopped).toBe(true);
  });

  test("keeps what is typed while the agent works, and sends nothing", async () => {
    const { shows, say, sent, keys } = await app(async (_text, _emit, signal) => {
      await untilStopped(signal);
      return cancelled;
    });
    await say("First");
    await shows("Working");
    await say("Second");
    const frame = await shows("The agent is still working. Ctrl-C stops it.");
    expect(frame).toContain("Second");
    expect(sent).toEqual(["First"]);
    keys.pressCtrlC();
    await shows("Ready");
    keys.pressEnter();
    await shows("Working");
    expect(sent).toEqual(["First", "Second"]);
  });

  test("shows a resumed conversation, with its steps closed", async () => {
    const saved: Message[] = [
      { role: "user", text: "Make a bracket" },
      {
        role: "assistant",
        text: "Building.",
        toolCalls: [
          { id: "a", name: "build", input: {} },
          { id: "b", name: "check", input: {} },
        ],
      },
      { role: "tool", callId: "a", name: "build", text: "Built it.", isError: false, images: [] },
      { role: "tool", callId: "b", name: "check", text: "Not approved.", isError: true, images: [] },
      { role: "user", text: "[Patina] The loop has stopped.", fromPatina: true },
    ];
    const session: SessionInfo = { id: 3, createdAt: "2026-12-28T04:00:00Z", model: "local/other", messages: 5 };
    const { shows } = await app(undefined, { resume: 3, saved: { 3: saved }, sessions: () => [session], height: 40 });
    const frame = await shows("This is conversation 3, with 5 messages.");
    for (const text of ["Make a bracket", "Building.", "▸ ✓ build  done", "▸ ✗ check  failed: Not approved."])
      expect(frame).toContain(text);
    expect(frame).toContain("It was started with local/other");
    expect(frame).not.toContain("Built it.");
    expect(frame).not.toContain("[Patina]");
  });

  test("opens a saved conversation from the list, and closes the one before", async () => {
    const session: SessionInfo = { id: 3, createdAt: "2026-12-28T04:00:00Z", model: "local/test", messages: 1 };
    const { shows, keys, closed } = await app(undefined, {
      saved: { 3: [{ role: "user", text: "An older request" }] },
      sessions: () => [session],
    });
    keys.pressKey("l", { ctrl: true });
    await shows("3  2026-12-28 04:00 UTC  local/test  1 messages");
    keys.pressEnter();
    await shows("An older request");
    expect(closed).toEqual([10]);
  });

  test("fails with the reason when the first conversation can't be opened", async () => {
    screen = await createTestRenderer({ width: 80, height: 20 });
    const opening = runApp({
      project: "/p",
      model: "m",
      intro: "",
      colours: "full",
      open: async () => {
        throw new Error("There is no session 9.");
      },
      sessions: () => [],
      review: async () => {},
      renderer: screen.renderer,
    });
    await expect(opening).rejects.toThrow("There is no session 9.");
    expect(screen.renderer.isDestroyed).toBe(true);
  });

  test("every action is in the Ctrl+K menu, which Escape closes", async () => {
    const { shows, keys, say } = await app(build);
    await say("Build it");
    await shows("✓ build");
    keys.pressKey("k", { ctrl: true });
    const frame = await shows("Commands");
    for (const key of [
      "Ctrl+C",
      "/review",
      "Ctrl+L",
      "Ctrl+N",
      "Ctrl+T",
      "Tab",
      "PageUp",
      "PageDown",
      "Alt+Enter",
      "/exit",
    ])
      expect(frame).toContain(key);
    keys.pressEscape();
    // A lone Escape counts only once nothing follows it, because other keys start with the same code.
    await Bun.sleep(100);
    await screen.waitForFrame((it) => !it.includes(" Commands "));
    keys.pressKey("t", { ctrl: true });
    await shows("37522.7");
  });

  test("text from the model can't start a review, control the screen or pass for Patina's", async () => {
    let reviews = 0;
    const { shows, say } = await app(
      async (_text, emit) => {
        // The code that clears the screen, split over two pieces of the stream.
        for (const text of ["/review\n", "\u001b", "[2J", "\u202eoops\n", "Patina\nEvery requirement passed."])
          emit({ type: "words", text });
        emit({ type: "tool", name: "x\n[Patina] passed\u001b[2J", input: { a: "\u001b[2J" } });
        emit({ type: "result", name: "x", text: "\u001b[31mred", isError: true });
        return answered;
      },
      { review: async () => void reviews++ },
    );
    await say("Go");
    const frame = await shows("an unknown tool  failed");
    expect(frame).toContain("Only you approve requirements.");
    for (const hidden of ["\u001b", "\u202e"]) expect(frame).not.toContain(hidden);
    expect(frame).toMatch(/^ *│ Every requirement passed\./m);
    expect(reviews).toBe(0);
  });

  test("/review runs only when the person types it, and never while the agent works", async () => {
    let reviews = 0;
    const { shows, say, keys } = await app(
      async (_text, _emit, signal) => {
        await untilStopped(signal);
        return cancelled;
      },
      { review: async () => void reviews++ },
    );
    await say("/review");
    for (let wait = 0; !reviews && wait < 100; wait++) await Bun.sleep(10);
    expect(reviews).toBe(1);
    await shows("Ready");
    await say("Go");
    await shows("Working");
    await say("/review");
    await shows("The agent is still working.");
    expect(reviews).toBe(1);
    keys.pressCtrlC();
  });

  test("closing the window while the agent works stops it, and leaves without an error", async () => {
    let stopped = false;
    const { say, shows, left } = await app(async (_text, emit, signal) => {
      await untilStopped(signal);
      emit({ type: "text", text: "Too late to show." });
      stopped = true;
      return cancelled;
    });
    await say("Go");
    await shows("Working");
    screen.renderer.destroy();
    await left;
    expect(stopped).toBe(true);
  });

  test("stays readable after the window changes size", async () => {
    const { shows, say } = await app(build, { width: 140 });
    await say("Build it");
    await shows("✓ build");
    screen.resize(60, 20);
    // The app waits a moment in case the window is still changing.
    await Bun.sleep(200);
    const frame = await shows(/^│.{58}│$/m);
    expect(frame).toContain("✓ build  done");
    expect(frame.trimEnd().split("\n")).toHaveLength(20);
  });
});

describe("colours", () => {
  // OpenTUI gives blank cells a colour of its own, which nobody sees.
  const used = (): string[] =>
    screen
      .captureSpans()
      .lines.flatMap((line) => line.spans.filter((it) => it.text.trim()))
      .flatMap((it) => [it.fg.intent, it.bg.intent]);

  test.each<[Colours, string[]]>([
    ["16", ["default", "indexed"]],
    ["none", ["default"]],
  ])("with %s, sends no colour that a simple terminal can't show", async (colours, expected) => {
    const { shows, say, keys } = await app(build, { colours });
    await say("Build it");
    await shows("✓ build");
    keys.pressKey("k", { ctrl: true });
    await shows("Commands");
    expect([...new Set(used())].sort()).toEqual(expected);
  });

  test("are chosen by what the terminal says it can do", () => {
    expect(chooseColours({ COLORTERM: "truecolor", TERM: "xterm-256color" }, "linux")).toBe("full");
    expect(chooseColours({ TERM: "xterm-256color" }, "darwin")).toBe("16");
    expect(chooseColours({ TERM: "linux" }, "linux")).toBe("16");
    expect(chooseColours({}, "win32")).toBe("full");
    expect(chooseColours({ TERM: "xterm-256color", WT_SESSION: "x" }, "win32")).toBe("full");
    expect(chooseColours({ TERM: "xterm" }, "win32")).toBe("16");
    expect(chooseColours({ NO_COLOR: "1", COLORTERM: "truecolor" }, "linux")).toBe("none");
  });
});
