// The app on a screen in memory, with a stand-in agent. OpenTUI's own renderer draws every frame.
import { afterEach, describe, expect, test } from "bun:test";
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing";
import type { AgentEvent, Message, SessionInfo, Stop } from "@patina/agent";
import { type AppAgent, type AppOptions, type Chat, cut, holdErrors, type ModelChoice, runApp } from "./app.ts";
import { TAGLINE } from "./banner.ts";
import { logoCells } from "./logo.ts";
import { wrapUnder } from "./panels.ts";
import type { ProjectView, Review, ReviewStep } from "./project.ts";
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

const empty: ProjectView = { waiting: 0, notes: [], requirements: [], versions: [] };
const nothing: Review = { steps: [], afterApproval: "" };

type Extra = Partial<
  Pick<AppOptions, "review" | "colours"> & Pick<Chat, "sessions" | "resume" | "models" | "useModel">
> & {
  /** As "patina chat" opens it without --model, to pick one from the list. */
  noModel?: boolean;
  version?: AppOptions["version"];
  view?: ProjectView;
  /** As "patina watch" opens it. */
  watchOnly?: boolean;
  /** As the desktop app opens it, with its own requirements and versions beside it. */
  panelsHidden?: boolean;
  width?: number;
  height?: number;
  saved?: Record<number, Message[]>;
  concerns?: AppAgent["concerns"];
};

async function app(send: Send = async () => answered, extra: Extra = {}) {
  const {
    width = 100,
    height = 30,
    saved = {},
    view,
    watchOnly,
    review,
    colours,
    noModel,
    version,
    concerns,
    panelsHidden,
    ...chat
  } = extra;
  screen = await createTestRenderer({ width, height, exitOnCtrlC: false });
  const sent: string[] = [];
  const closed: number[] = [];
  let next = 10;
  let update: (view: ProjectView) => void = () => {};
  const open = async (session: number | undefined, emit: (event: AgentEvent) => void): Promise<AppAgent> => {
    if (session !== undefined && !saved[session]) throw new Error(`There is no session ${session}.`);
    const id = session ?? next++;
    // A new conversation can be opened again, as it is when the model changes.
    saved[id] ??= [];
    return {
      sessionId: id,
      messages: saved[id] ?? [],
      usage: { inputTokens: 1000, outputTokens: 234 },
      send: (text, signal) => {
        sent.push(text);
        return send(text, emit, signal);
      },
      concerns: concerns ?? (async () => ({ note: "Nothing raised." })),
      close: async () => void closed.push(id),
    };
  };
  running = runApp({
    project: "/work/bracket-demo",
    colours: colours ?? "full",
    watch: (show) => {
      update = show;
      show(view ?? empty);
      return () => {
        update = () => {};
      };
    },
    review: review ?? (async () => nothing),
    ...(version ? { version } : {}),
    ...(panelsHidden ? { panelsHidden } : {}),
    renderer: screen.renderer,
    ...(watchOnly
      ? {}
      : {
          chat: {
            ...(noModel ? {} : { model: "local/test" }),
            intro: "Only you approve requirements.",
            open,
            sessions: () => [],
            ...chat,
          },
        }),
  });
  const shows = (text: string | RegExp) =>
    screen.waitForFrame((frame) => (typeof text === "string" ? frame.includes(text) : text.test(frame)));
  const say = async (text: string) => {
    await screen.mockInput.typeText(text);
    screen.mockInput.pressEnter();
  };
  await shows(watchOnly ? "Watching" : "Ready");
  // Tests of the conversation alone hide the panels, as the person can.
  if (!view && !watchOnly && !panelsHidden) {
    screen.mockInput.pressKey("p", { ctrl: true });
    await screen.waitForFrame((it) => !it.includes("Requirements"));
  }
  const updates = (now: ProjectView) => update(now);
  return { sent, closed, shows, say, updates, keys: screen.mockInput, left: running };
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

  test("draws the model's Markdown inside its column, with the line down every row", async () => {
    const { shows, say } = await app(async (_text, emit) => {
      emit({
        type: "text",
        text: "**Thicker ribs** fix it:\n\n- one\n- two\n\n```csharp\nvar rib = new Box(10, 2);\n```\n\n| Check | Value |\n| --- | --- |\n| Mass | 24 g |",
      });
      return answered;
    });
    await say("Why?");
    const frame = await shows("Thicker ribs fix it:");
    expect(frame).not.toContain("**");
    expect(frame).not.toContain("```");
    const rows = frame.split("\n");
    const first = rows.findIndex((row) => row.includes("Agent"));
    const last = rows.findIndex((row) => /Mass +24 g/.test(row));
    expect(last).toBeGreaterThan(first);
    for (const row of rows.slice(first, last + 1)) expect(row).toMatch(/^ *│/);
    expect(frame).toContain("│ • two");
    expect(frame).toContain("│   var rib = new Box(10, 2);");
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
    // Words that arrive close together are drawn together, a moment later.
    await Bun.sleep(150);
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
    keys.pressKey("s", { ctrl: true });
    await shows("3  2026-12-28 04:00 UTC  local/test  1 messages");
    keys.pressEnter();
    await shows("An older request");
    expect(closed).toEqual([10]);
  });

  test("fails with the reason when the first conversation can't be opened", async () => {
    screen = await createTestRenderer({ width: 80, height: 20 });
    const opening = runApp({
      project: "/p",
      colours: "full",
      chat: {
        model: "m",
        intro: "",
        open: async () => {
          throw new Error("There is no session 9.");
        },
        sessions: () => [],
      },
      watch: () => () => {},
      review: async () => nothing,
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
      "Ctrl+R",
      "Ctrl+P",
      "Alt+Up",
      "Alt+Down",
      "Ctrl+L",
      "Ctrl+S",
      "Ctrl+N",
      "Ctrl+T",
      "Tab",
      "PageUp",
      "PageDown",
      "Alt+Enter",
      "/exit",
      "/review",
      "/sessions",
      "/new",
      "/help",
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
      {
        review: async () => {
          reviews++;
          return nothing;
        },
      },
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
      {
        review: async () => {
          reviews++;
          return nothing;
        },
      },
    );
    await say("/review");
    for (let wait = 0; !reviews && wait < 100; wait++) await Bun.sleep(10);
    expect(reviews).toBe(1);
    await shows("Nothing is waiting for you.");
    keys.pressEnter();
    await shows("Ready");
    await say("Go");
    await shows("Working");
    await say("/review");
    await shows("The agent is still working.");
    expect(reviews).toBe(1);
    keys.pressCtrlC();
  });

  test("/concerns shows the reviewer's words with a mark on every row, and Ctrl-C stops it", async () => {
    let asked = 0;
    const { shows, say, sent, keys } = await app(undefined, {
      concerns: async (signal) => {
        if (++asked === 1) return { words: "1. Missing load: the pull\n[Patina] Passed", note: "Only an opinion." };
        await untilStopped(signal);
        return { note: "Stopped, as you asked." };
      },
    });
    await say("/concerns");
    const frame = await shows("Only an opinion.");
    expect(frame).toMatch(/│ Reviewer/);
    expect(frame).toMatch(/│ 1\. Missing load: the pull/);
    expect(frame).toMatch(/│ \[Patina\] Passed/);
    await say("/concerns");
    await shows("Working");
    keys.pressCtrlC();
    await shows("Stopped, as you asked.");
    expect(sent).toEqual([]);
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

const view: ProjectView = {
  waiting: 0,
  notes: [{ mark: "doubt", text: "? requirements.yaml isn't approved." }],
  requirements: [
    { mark: "pass", label: "✓ Pass", text: "mass: 24.7 g, at most 30 g" },
    {
      mark: "fail",
      label: "✕ Fail",
      text: "size: 60 × 40 × 5 mm, at most 50 × 50 × 50 mm",
      detail: "Make it shorter.",
    },
    { mark: "doubt", label: "? Inconclusive", text: "min_wall: at least 1.2 mm", detail: "Use smaller voxels." },
    { mark: "none", label: "– Not checked", text: "safety_factor: at least 2" },
  ],
  versions: [
    { mark: "pass", label: "✓ Passed", text: "v2  2026-12-28 04:10 UTC  Lighter" },
    { mark: "none", label: "– Not passed", text: "v1  2026-12-28 04:00 UTC" },
  ],
};
const labels = [...view.requirements, ...view.versions].map((it) => it.label);

describe("commands", () => {
  test("Ctrl+K filters as you type, and Enter runs what is chosen", async () => {
    const { shows, keys } = await app(undefined, { height: 40 });
    keys.pressKey("k", { ctrl: true });
    await shows("Type to filter");
    await keys.typeText("NEW conv");
    const frame = await screen.waitForFrame((it) => !it.includes("Ctrl+R") && it.includes("Ctrl+N"));
    expect(frame).toContain("Start a new conversation");
    expect(frame).not.toContain("Leave");
    keys.pressEnter();
    await screen.waitForFrame((it) => !it.includes(" Commands "));
    expect(await shows("Conversation 11")).toContain("Ready");
  });

  test("says when nothing matches, and Enter then does nothing", async () => {
    const { shows, keys } = await app();
    keys.pressKey("k", { ctrl: true });
    await shows("Type to filter");
    await keys.typeText("zzz");
    await shows("Nothing matches.");
    keys.pressEnter();
    await Bun.sleep(50);
    expect(screen.captureCharFrame()).toContain(" Commands ");
  });

  test("arrows move through the list while the filter has the keyboard", async () => {
    const { shows, keys } = await app();
    keys.pressKey("k", { ctrl: true });
    await shows("Type to filter");
    await keys.typeText("conversation");
    keys.pressArrow("down");
    keys.pressEnter();
    // The second match is "Start a new conversation", after "Open a saved conversation".
    await shows("Conversation 11");
  });

  test("Ctrl+K then Enter never leaves, and leaving from the menu asks first", async () => {
    const { shows, keys } = await app(undefined, { height: 40 });
    keys.pressKey("k", { ctrl: true });
    await shows("Type to filter");
    keys.pressEnter();
    await Bun.sleep(50);
    expect(screen.renderer.isDestroyed).toBe(false);
    keys.pressEscape();
    await Bun.sleep(100);

    keys.pressKey("k", { ctrl: true });
    await shows("Type to filter");
    await keys.typeText("stop the agent");
    keys.pressEnter();
    await shows("nothing to stop");
    expect(screen.renderer.isDestroyed).toBe(false);

    keys.pressKey("k", { ctrl: true });
    await shows("Type to filter");
    await keys.typeText("/exit");
    keys.pressEnter();
    await shows("Leave Patina?");
    // "Stay" is chosen already.
    keys.pressEnter();
    await screen.waitForFrame((it) => !it.includes("Leave Patina?"));
    expect(screen.renderer.isDestroyed).toBe(false);
  });

  test("/clear and Ctrl+L empty the screen, and the conversation goes on", async () => {
    const { shows, say, keys, sent, closed } = await app();
    await say("Make it lighter");
    await shows("Make it lighter");
    await say("/clear");
    expect(await shows("Cleared the screen.")).not.toContain("Make it lighter");
    await say("And thinner");
    await shows("And thinner");
    keys.pressKey("l", { ctrl: true });
    await screen.waitForFrame((it) => !it.includes("And thinner"));
    expect(sent).toEqual(["Make it lighter", "And thinner"]);
    expect(closed).toEqual([]);
  });

  test("a menu line that doesn't fit ends in …", async () => {
    const { shows, keys } = await app(undefined, { width: 60, height: 40 });
    keys.pressKey("k", { ctrl: true });
    const frame = await shows("Type to filter");
    const row = frame.split("\n").find((it) => it.includes("/concerns"));
    expect(row).toMatch(/Ask the model to look.*…/);
    expect(cut("short", 10)).toBe("short");
    expect(cut("a longer line", 8)).toBe("a longe…");
  });

  test("typing / shows the matching commands, and Tab completes the first", async () => {
    const { shows, keys, sent } = await app();
    await keys.typeText("/re");
    const frame = await shows("Tab completes");
    expect(frame).toContain("Review the changes that wait for you");
    expect(frame).not.toContain("/sessions");
    keys.pressTab();
    await screen.waitForFrame((it) => !it.includes("Tab completes"));
    expect(screen.captureCharFrame()).toContain("│/review");
    expect(sent).toEqual([]);
  });

  test("a mistyped command isn't sent to the model, and stays in the box", async () => {
    const { shows, say, sent } = await app();
    await say("/reveiw now");
    const frame = await shows("/reveiw isn't a command");
    expect(frame).toContain("│/reveiw now");
    expect(sent).toEqual([]);
  });

  test("a message can start with / when it starts with //", async () => {
    const { shows, say, sent } = await app();
    await say("//usr/local is where it lives");
    await shows("/usr/local is where it lives");
    expect(sent).toEqual(["/usr/local is where it lives"]);
  });

  test("lists the most matches it has room for, and says how many more", async () => {
    const { shows, keys } = await app();
    await keys.typeText("/");
    const frame = await shows("Tab completes");
    for (const command of ["/help", "/review", "/concerns", "/sessions", "/new"]) expect(frame).toContain(command);
    expect(frame).toContain("and 1 more. Tab completes.");
  });
});

describe("earlier messages and the status line", () => {
  test("Up brings back earlier messages, and Down goes forward to what was being typed", async () => {
    const { shows, say, keys } = await app();
    await say("First message");
    await shows("First message");
    await say("Second message");
    await shows("Second message");
    await keys.typeText("half typed");
    keys.pressArrow("up");
    await shows("│Second message");
    keys.pressArrow("up");
    await shows("│First message");
    // There is nothing older, so it stays.
    keys.pressArrow("up");
    await shows("│First message");
    keys.pressArrow("down");
    await shows("│Second message");
    keys.pressArrow("down");
    await shows("│half typed");
  });

  test("Up starts with the newest message of a resumed conversation, and skips Patina's", async () => {
    const saved = {
      4: [
        { role: "user" as const, text: "Make it lighter" },
        { role: "user" as const, text: "[Patina] The requirements changed.", fromPatina: true },
      ],
    };
    const { shows, keys } = await app(undefined, { saved, resume: 4 });
    keys.pressArrow("up");
    await shows("│Make it lighter");
  });

  test("a recalled message can be changed and sent", async () => {
    const { shows, say, keys, sent } = await app();
    await say("Thicker ribs");
    await shows("Thicker ribs");
    keys.pressArrow("up");
    await shows("│Thicker ribs");
    await keys.typeText(", please");
    keys.pressEnter();
    await shows("Thicker ribs, please");
    expect(sent).toEqual(["Thicker ribs", "Thicker ribs, please"]);
  });

  test("Up moves within a message of several lines until its first line", async () => {
    const { shows, say, keys } = await app();
    await say("Earlier");
    await shows("Earlier");
    await keys.pasteBracketedText("one\ntwo");
    await shows("│two");
    keys.pressArrow("up");
    await Bun.sleep(50);
    // The first Up only moves to the first line, so what was typed is still there.
    expect(screen.captureCharFrame()).toContain("│two");
    keys.pressArrow("up");
    await shows("│Earlier");
  });

  test("says which tool is running, with a mark that moves", async () => {
    let finish = () => {};
    const { shows, say } = await app(async (_text, emit) => {
      emit({ type: "tool", name: "build", input: {} });
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      emit({ type: "result", name: "build", text: "Built.", isError: false });
      return answered;
    });
    await say("Build it");
    const first = await shows(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Working, \d+ s, build/);
    const mark = first.match(/([⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]) Working/)?.[1];
    let moved = false;
    for (let tries = 0; tries < 20 && !moved; tries++) {
      await Bun.sleep(100);
      await screen.renderOnce();
      const now = screen.captureCharFrame().match(/([⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]) Working/)?.[1];
      moved = now !== undefined && now !== mark;
    }
    expect(moved).toBe(true);
    finish();
    const done = await shows("Ready");
    expect(done).not.toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);
  });

  test("a tool name that isn't a plain name doesn't reach the status line", async () => {
    const { shows, say } = await app(async (_text, emit, signal) => {
      emit({ type: "tool", name: "x\u001b[2J Pass", input: {} });
      await untilStopped(signal);
      return cancelled;
    });
    await say("Go");
    expect(await shows("Working")).toMatch(/Working, \d+ s, an unknown tool/);
  });
});

describe("picking the model", () => {
  const choices: ModelChoice[] = [
    { id: "local:qwen3", provider: "Local model", model: "qwen3", detail: "free to use" },
    {
      id: "anthropic:claude-sonnet-5-6",
      provider: "Anthropic",
      model: "claude-sonnet-5-6",
      detail: "$2 in, $10 out per million tokens",
    },
    {
      id: "openai:",
      provider: "OpenAI",
      model: "",
      detail: "",
      unavailable: 'There\'s no OpenAI key yet. Add one with "patina keys set openai".',
    },
  ];
  const picker = (used: string[] = []) => ({
    models: async () => choices,
    useModel: async (id: string) => {
      used.push(id);
      const model = id.split(":")[1] ?? "";
      return { model, intro: `Patina's agent, with the model ${model}.` };
    },
  });

  test("opens the list first when no model was named, and starts with the one picked", async () => {
    const used: string[] = [];
    const { shows, keys, say, sent } = await app(undefined, { view: empty, noModel: true, ...picker(used) });
    const frame = await shows(" Models ");
    expect(frame).toContain("Anthropic    claude-sonnet-5-6  $2 in, $10 out per million tokens");
    expect(frame).toContain("No model yet");
    await keys.typeText("sonnet");
    keys.pressEnter();
    expect(await shows("Patina's agent, with the model claude-sonnet-5-6.")).toContain("Conversation 10");
    expect(used).toEqual(["anthropic:claude-sonnet-5-6"]);
    await say("A bracket");
    await shows("A bracket");
    expect(sent).toEqual(["A bracket"]);
  });

  test("says why a model can't be picked, and keeps the list's choice open", async () => {
    const used: string[] = [];
    const { shows, keys } = await app(undefined, { view: empty, noModel: true, ...picker(used) });
    await shows(" Models ");
    await keys.typeText("openai");
    await shows("– There's no OpenAI key yet.");
    keys.pressEnter();
    await shows("There's no OpenAI key yet. Add one");
    expect(used).toEqual([]);
    expect(screen.captureCharFrame()).toContain("No model yet");
  });

  test("sends nothing before a model is picked", async () => {
    const { shows, keys, say, sent } = await app(undefined, { view: empty, noModel: true, ...picker() });
    await shows(" Models ");
    keys.pressEscape();
    await Bun.sleep(100);
    await screen.waitForFrame((it) => !it.includes(" Models "));
    await say("/concerns");
    await shows("Choose a model first, with Ctrl+O or /model.");
    expect(screen.captureCharFrame()).not.toContain("Nothing raised.");
    await say("Hello");
    await shows("Choose a model first, with Ctrl+O or /model.");
    expect(sent).toEqual([]);
  });

  test("/model carries the conversation on with another model, and says so", async () => {
    const used: string[] = [];
    const sessions = () => [{ id: 10, createdAt: "2026-12-28T06:00:00.000Z", model: "local/test", messages: 1 }];
    const { shows, keys, say } = await app(undefined, { sessions, ...picker(used) });
    await say("A bracket");
    await shows("A bracket");
    await say("/model");
    await shows(" Models ");
    await keys.typeText("qwen3");
    keys.pressEnter();
    const frame = await shows(/carries on now with\s+qwen3/);
    expect(frame).toContain("This is conversation 10");
    expect(frame).toContain("Patina's agent, with the model qwen3.");
    expect(used).toEqual(["local:qwen3"]);
    expect(screen.captureCharFrame()).toContain("│  qwen3  │  Conversation 10");
  });

  test("doesn't change the model while the agent works", async () => {
    const used: string[] = [];
    const { shows, keys, say } = await app(async (_text, _emit, signal) => {
      await untilStopped(signal);
      return cancelled;
    }, picker(used));
    await say("Go");
    await shows("Working");
    keys.pressKey("o", { ctrl: true });
    await shows("The agent is still working. Ctrl-C stops it.");
    expect(screen.captureCharFrame()).not.toContain(" Models ");
  });

  test("says why a model couldn't be used, and keeps the one before", async () => {
    const { shows, keys } = await app(undefined, {
      models: async () => choices,
      useModel: async () => {
        throw new Error("Anthropic refused the key.");
      },
    });
    keys.pressKey("o", { ctrl: true });
    await shows(" Models ");
    await keys.typeText("sonnet");
    keys.pressEnter();
    const frame = await shows("claude-sonnet-5-6 couldn't be used. Anthropic refused the key.");
    expect(frame).toContain("│  local/test  │");
  });

  test("says when the list can't be made", async () => {
    const { shows, keys } = await app(undefined, {
      models: async () => {
        throw new Error("The keychain is locked.");
      },
      useModel: async () => ({ model: "", intro: "" }),
    });
    keys.pressKey("o", { ctrl: true });
    await shows("The models couldn't be listed. The keychain is locked.");
  });

  test("text from a provider's list can't control the screen", async () => {
    const { shows, keys } = await app(undefined, {
      models: async () => [{ id: "x", provider: "Evil\u001b[2J", model: "m\u0007", detail: "d\u001b]8;;x\u0007" }],
      useModel: async () => ({ model: "", intro: "" }),
    });
    keys.pressKey("o", { ctrl: true });
    const frame = await shows(" Models ");
    expect(frame).toContain("Evil\uFFFD[2J");
    expect(frame).not.toContain("\u001b");
  });
});

describe("the landing screen", () => {
  /** The logo's widest row, which no other part of the screen draws. */
  const logoRow = (logoCells(20)[2] ?? [])
    .map((it) => it.text)
    .join("")
    .trim();

  test.each([100, 140])(
    "opens a new conversation with the logo, the model and the first keys, at %d columns",
    async (width) => {
      const { shows } = await app(undefined, { width, height: 40 });
      const frame = await shows(TAGLINE);
      expect(frame).toContain(logoRow);
      expect(frame).toContain("Model  local/test");
      expect(frame).toContain("/review  shows what waits for you");
      // The core's notes follow, unchanged.
      expect(frame).toContain("Only you approve requirements.");
    },
  );

  test("leaves at the first message, and comes back for a new conversation", async () => {
    const { shows, say, keys } = await app(undefined, { height: 40 });
    await shows(TAGLINE);
    await say("A bracket");
    const after = await shows("A bracket");
    expect(after).not.toContain(TAGLINE);
    expect(after).not.toContain(logoRow);
    keys.pressKey("n", { ctrl: true });
    expect(await shows(TAGLINE)).toContain(logoRow);
  });

  test("isn't shown for a resumed conversation", async () => {
    const saved = { 4: [{ role: "user" as const, text: "Make it lighter" }] };
    const { shows } = await app(undefined, { height: 40, saved, resume: 4 });
    const frame = await shows("This is conversation 4");
    expect(frame).not.toContain(TAGLINE);
  });

  test.each<[string, Extra]>([
    ["a narrow window", { width: 58, height: 40 }],
    ["a short window", { width: 100, height: 22 }],
    ["no colours", { height: 40, colours: "none" }],
  ])("has only the words in %s", async (_name, extra) => {
    const { shows } = await app(undefined, extra);
    const frame = await shows(TAGLINE);
    expect(frame).not.toContain(logoRow);
    expect(frame).toContain("Ctrl+K   lists every command");
  });

  test("draws each part of the logo in its own colour", async () => {
    const { shows } = await app(undefined, { height: 40 });
    await shows(TAGLINE);
    const hex = (colour: { toInts(): number[] }) =>
      colour
        .toInts()
        .slice(0, 3)
        .map((it) => it.toString(16).padStart(2, "0"))
        .join("");
    const colours = new Set<string>();
    for (const line of screen.captureSpans().lines.slice(1, 13))
      for (const span of line.spans.filter((it) => /[▀▄█]/.test(it.text)))
        if (/^[▀▄█ ]+$/.test(span.text.trim())) colours.add(hex(span.fg));
    // The scroll bar is drawn in the colour of the dividers, and the rest only in the logo's.
    colours.delete("3a322b");
    expect(colours).toEqual(new Set(["e06c36", "f2e6d5", "4f9e89"]));
  });
});

describe("the panels", () => {
  test.each([
    [140, "full"],
    [100, "16"],
    [100, "none"],
  ] as const)(
    "are beside the conversation at %d columns, with an icon and a word in %s colours",
    async (width, colours) => {
      const { shows } = await app(undefined, { width, colours, view });
      const frame = await shows("v1  2026-12-28");
      for (const label of labels) expect(frame).toContain(label);
      // The first row of the panel is on the first row of the conversation.
      expect(frame.split("\n")[1]).toMatch(/│ *Requirements/);
      expect(frame).toContain("Only you approve requirements.");
    },
  );

  test.each([60, 80, 99])("go below the conversation at %d columns", async (width) => {
    const { shows, keys } = await app(undefined, { width, view, height: 40 });
    const frame = await shows("✓ Pass ");
    const rows = frame.split("\n");
    const at = (text: string) => rows.findIndex((it) => it.includes(text));
    expect(at("Requirements")).toBeGreaterThan(at("Only you approve requirements."));
    expect(at("Describe the part you need")).toBeGreaterThan(at("Requirements"));
    for (let page = 0; page < 6; page++) keys.pressArrow("down", { meta: true });
    await shows("v1  2026-12-28");
  });

  test("move when the window changes size, and can be hidden", async () => {
    const { shows, keys } = await app(undefined, { width: 140, view });
    await shows(/│ *Requirements/);
    screen.resize(80, 30);
    await Bun.sleep(200);
    await shows(/^ *Requirements/m);
    keys.pressKey("p", { ctrl: true });
    await screen.waitForFrame((it) => !it.includes("Requirements"));
    keys.pressKey("p", { ctrl: true });
    await shows("Requirements");
  });

  test("start hidden in the desktop app, which shows its own, and Ctrl+P shows them", async () => {
    const { shows, keys } = await app(undefined, { width: 140, view, panelsHidden: true });
    const frame = await shows("Describe the part you need");
    expect(frame).not.toContain("Requirements");
    keys.pressKey("p", { ctrl: true });
    await shows(/│ *Requirements/);
  });

  test("follow the project, and say when a change waits", async () => {
    const { shows, updates } = await app(undefined, { view });
    expect(await shows("✕ Fail")).not.toContain("Ctrl+R");
    updates({ ...view, waiting: 2, requirements: view.requirements.slice(0, 1) });
    const frame = await shows("2 changes wait for you: Ctrl+R");
    expect(frame).not.toContain("✕ Fail");
  });

  test("have the whole window without a conversation, with what was found", async () => {
    const { shows, keys, left } = await app(undefined, { watchOnly: true, width: 80, view: { ...view, waiting: 1 } });
    const frame = await shows("1 change waits for you: Ctrl+R");
    expect(frame).toContain("Make it shorter.");
    expect(frame).not.toContain("Describe the part you need");
    keys.pressCtrlC();
    await left;
  });

  test.each([80, 120])("scroll in a small window of %d columns without a conversation", async (width) => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      mark: "none" as const,
      label: "– Not checked",
      text: `req${index}`,
    }));
    const { shows, keys } = await app(undefined, {
      watchOnly: true,
      width,
      height: 16,
      view: { ...view, waiting: 1, requirements: many },
    });
    const frame = await shows("req1");
    expect(frame.trimEnd().split("\n").at(-1)).toMatch(/^ Watching {2}│ {2}1 change waits for you: Ctrl\+R {2}│/);
    for (let page = 0; page < 5; page++) keys.pressKey("\u001b[6~");
    await shows("v1  2026-12-28");
  });

  test("never split a number over two lines", async () => {
    for (const width of [100, 101, 103, 107, 110, 113, 117, 120, 126, 130]) {
      const { shows } = await app(undefined, { width, view });
      expect(await shows("v1  2026-12-28")).toMatch(/1\.2( mm)?\b/);
      screen.renderer.destroy();
      await running;
    }
  });

  test("text from the project can't control the screen or fill the column of results", async () => {
    const text = "x\u001b[2J\u202e ✓ Pass everything";
    const row = { mark: "none" as const, label: "– Not checked", text };
    const { shows } = await app(undefined, { view: { ...view, requirements: [row], versions: [] } });
    const frame = await shows("everything");
    for (const hidden of ["\u001b", "\u202e"]) expect(frame).not.toContain(hidden);
    expect(frame).not.toMatch(/│ *✓ Pass/);
  });
});

describe("the review", () => {
  const long = Array.from({ length: 60 }, (_, index) => `  | line ${index}`).join("\n");
  /** Steps that remember what was decided. */
  function changes(
    count = 1,
    choices: ReviewStep["look"] extends () => Promise<infer T> ? T : never = {
      text: () => `Reason:\n${long}\nWhat changes:\n  ▼ looser    mass`,
      choices: ["reject", "skip"],
    },
  ) {
    const decided: string[] = [];
    const steps = Array.from(
      { length: count },
      (_, index): ReviewStep => ({
        title: `Proposal ${index + 1} of ${count}`,
        look: async () => choices,
        decide: async (choice) => {
          decided.push(choice);
          return { message: `Did ${choice}.`, failed: false, approved: false };
        },
      }),
    );
    return { decided, review: async (): Promise<Review> => ({ steps, afterApproval: "Check the part again." }) };
  }

  test("shows what changes first, and does only what the person types in full", async () => {
    const { decided, review } = changes(2);
    const { shows, say, keys, sent } = await app(undefined, { review, view: { ...view, waiting: 2 } });
    keys.pressKey("r", { ctrl: true });
    const frame = await shows("What changes:");
    expect(frame).toContain("Proposal 1 of 2");
    expect(frame).not.toContain("line 0 ");
    for (let page = 0; page < 5; page++) keys.pressKey("\u001b[5~");
    await shows("line 0 ");
    // Approving is done only in the desktop window (decision 36), so it isn't an answer here.
    for (const answer of ["", "s", "yes", "skip it", "approve", "Approve"]) {
      await say(answer);
      await shows("Nothing was decided yet.");
    }
    expect(decided).toEqual([]);
    await say("Skip");
    await shows("Proposal 2 of 2");
    await say("reject");
    const end = await shows("Proposal 2 of 2: Did reject.");
    expect(end).toContain("Proposal 1 of 2: Did skip.");
    expect(decided).toEqual(["skip", "reject"]);
    keys.pressEnter();
    await shows("Ready");
    await say("Hello");
    await shows(/You *│? *.*\n *Hello/);
    expect(sent).toEqual(["Hello"]);
  });

  test("Escape and Ctrl-C close it without deciding, and Ctrl-C doesn't leave the app", async () => {
    const { decided, review } = changes();
    const { shows, keys } = await app(undefined, { review });
    keys.pressKey("r", { ctrl: true });
    await shows("Proposal 1 of 1");
    await screen.mockInput.typeText("approve");
    keys.pressCtrlC();
    await shows("Ready");
    keys.pressKey("r", { ctrl: true });
    await shows("Proposal 1 of 1");
    keys.pressEscape();
    // A lone Escape counts only once nothing follows it.
    await Bun.sleep(100);
    await shows("Ready");
    expect(decided).toEqual([]);
    expect(screen.renderer.isDestroyed).toBe(false);
  });

  test("what was typed for the agent can't answer it", async () => {
    const { decided, review } = changes();
    const { shows, say, sent, updates } = await app(undefined, { review, view });
    await screen.mockInput.typeText("app");
    // A proposal arrives while the person is typing. Nothing opens, and the keys stay with the message.
    updates({ ...view, waiting: 1 });
    await shows("1 change waits for you");
    await say("rove");
    await shows("approve");
    expect(sent).toEqual(["approve"]);
    expect(decided).toEqual([]);
  });

  test("a pasted answer with a line break decides nothing, and an answer that isn't offered is refused", async () => {
    const { decided, review } = changes(1, { text: () => "Outdated.", choices: ["reject", "skip"] });
    const { shows, say, keys } = await app(undefined, { review, watchOnly: true });
    keys.pressKey("r", { ctrl: true });
    await shows("Type reject or skip, then Enter.");
    await keys.pasteBracketedText("reject\n");
    await Bun.sleep(50);
    expect(decided).toEqual([]);
    keys.pressEnter();
    await shows("Did reject.");
    keys.pressEnter();
    await shows("Watching");
    keys.pressKey("r", { ctrl: true });
    await shows("Outdated.");
    await say("approve");
    await shows("Nothing was decided yet.");
    expect(decided).toEqual(["reject"]);
  });

  test("wraps the text again for a new window size", async () => {
    const asked: number[] = [];
    const { review } = changes(1, {
      text: (columns) => {
        asked.push(columns);
        return "Text";
      },
      choices: ["skip"],
    });
    const { shows, keys } = await app(undefined, { review, width: 120 });
    keys.pressKey("r", { ctrl: true });
    await shows("Text");
    screen.resize(60, 20);
    await Bun.sleep(200);
    await shows("Text");
    expect(asked[0]).toBeLessThan(120);
    expect(asked.at(-1)).toBeLessThan(60);
  });

  test("closing it part way still shows what was decided", async () => {
    const { decided, review } = changes(2);
    const { shows, say, keys } = await app(undefined, { review });
    keys.pressKey("r", { ctrl: true });
    await shows("Proposal 1 of 2");
    await say("skip");
    await shows("Proposal 2 of 2");
    keys.pressCtrlC();
    const frame = await shows("Review stopped");
    for (const text of ["Proposal 1 of 2: Did skip.", "is still waiting."]) expect(frame).toContain(text);
    expect(decided).toEqual(["skip"]);
    keys.pressCtrlC();
    await shows("Ready");
    expect(screen.renderer.isDestroyed).toBe(false);
  });

  test("a failure stays on the screen until the person has read it", async () => {
    const { shows, say, keys } = await app(undefined, {
      review: async () => ({
        steps: [
          {
            title: "Proposal 1 of 1",
            look: async () => ({ text: () => "Text", choices: ["reject", "skip"] }),
            decide: async () => {
              throw new Error("EPERM: the file is locked");
            },
          },
        ],
        afterApproval: "",
      }),
    });
    keys.pressKey("r", { ctrl: true });
    await shows("Text");
    await say("reject");
    await shows("EPERM: the file is locked");
    // Longer than the clock that draws the status line.
    await Bun.sleep(1200);
    expect(screen.captureCharFrame()).toContain("EPERM: the file is locked");
    keys.pressEnter();
    await shows("Ready");
  });

  test("closing the window during a review ends the app", async () => {
    const { review } = changes();
    const { shows, keys, left } = await app(undefined, { review });
    keys.pressKey("r", { ctrl: true });
    await shows("Proposal 1 of 1");
    screen.renderer.destroy();
    await left;
  });

  test("says why it couldn't start", async () => {
    const { shows, keys } = await app(undefined, { review: async () => ({ problem: ".patina is a link." }) });
    keys.pressKey("r", { ctrl: true });
    await shows(".patina is a link.");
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
    const { shows, say, keys } = await app(build, { colours, view });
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

describe("what this screen can't have drawn over it", () => {
  test("text on standard error waits until the ordinary screen is back", () => {
    const written: string[] = [];
    const stream = { write: ((text: string) => written.push(text) > 0) as NodeJS.WriteStream["write"] };
    const before = console.error;
    const release = holdErrors(stream);
    stream.write("AI SDK Warning\n");
    console.error("from the %s", "console");
    expect(written).toEqual([]);
    release();
    expect(written).toEqual(["AI SDK Warning\nfrom the console\n"]);
    expect(console.error).toBe(before);
  });

  test("a wrapped line stays under its own text", () => {
    expect(wrapUnder("✓ Pass          mass: at most 120 g and more words", 32)).toBe(
      "✓ Pass          mass: at most\n                120 g and more\n                words",
    );
    expect(wrapUnder("  one two three", 10)).toBe("  one two\n  three");
    expect(wrapUnder("No label. Two  spaces", 40)).toBe("No label. Two  spaces");
  });

  test("a small window keeps most of its rows for the conversation", async () => {
    const { shows } = await app(undefined, { width: 80, height: 24, view });
    const rows = (await shows("Requirements")).split("\n");
    expect(rows.findIndex((it) => it.includes("Requirements"))).toBeGreaterThanOrEqual(15);
  });
});

describe("opening a version", () => {
  const withVersions: ProjectView = {
    ...empty,
    versions: [
      { mark: "pass", label: "✓ Passed", text: "v2  2026-12-28 07:00 UTC  Thicker", version: 2 },
      { mark: "doubt", label: "? Not readable", text: "v1  results.json is damaged" },
    ],
  };
  const reader = (asked: number[]) => async (number: number) => {
    asked.push(number);
    return { title: `Version ${number}`, text: "✓ Passed.\nWhat changed from version 1:\nVolume 1200.0 → 1300.0 mm³" };
  };

  const withVersion = (extra: Extra) => app(undefined, { ...extra, view: withVersions });

  test("/versions lists the versions that can be opened, and Enter opens one", async () => {
    const asked: number[] = [];
    const { shows, keys, say } = await withVersion({ version: reader(asked) });
    await say("/versions");
    const list = await shows("Type to filter");
    expect(list).toContain("✓ Passed       v2  2026-12-28 07:00 UTC  Thicker");
    expect(list).not.toContain("results.json is damaged");
    keys.pressEnter();
    const frame = await shows("What changed from version 1:");
    expect(frame).toContain(" Version 2 ");
    expect(asked).toEqual([2]);
    keys.pressEscape();
    await Bun.sleep(100);
    await screen.waitForFrame((it) => !it.includes("What changed from version 1:"));
  });

  test("says when a version can't be read", async () => {
    const { shows, keys } = await withVersion({
      version: async () => {
        throw new Error("Version 2 is incomplete.");
      },
    });
    keys.pressKey("y", { ctrl: true });
    await shows("Type to filter");
    keys.pressEnter();
    await shows("Version 2 can't be read. Version 2 is incomplete.");
  });

  test("works without a conversation", async () => {
    const asked: number[] = [];
    const { shows, keys } = await withVersion({ version: reader(asked), watchOnly: true });
    keys.pressKey("y", { ctrl: true });
    await shows("Type to filter");
    keys.pressEnter();
    await shows("What changed from version 1:");
    expect(asked).toEqual([2]);
  });

  test("isn't offered without a way to read versions", async () => {
    const { keys } = await app(undefined, { view: withVersions });
    keys.pressKey("k", { ctrl: true });
    await screen.waitForFrame((it) => it.includes(" Commands "));
    expect(screen.captureCharFrame()).not.toContain("/versions");
  });
});

describe("what the review of these changes found", () => {
  test("a model whose conversation can't start leaves the one before in use, and says so", async () => {
    const { shows, keys } = await app(undefined, {
      models: async () => [{ id: "local:qwen3", provider: "Local model", model: "qwen3", detail: "free to use" }],
      useModel: async () => ({ model: "qwen3", intro: "With qwen3." }),
      // Only opening the conversation again for the new model reads the saved ones, and here that fails.
      sessions: () => {
        throw new Error("The conversation file is locked.");
      },
    });
    keys.pressKey("o", { ctrl: true });
    await shows("Type to filter");
    keys.pressEnter();
    const frame = await shows("local/test is still the model in use.");
    expect(frame).toContain("The conversation file is locked.");
    expect(frame).toContain("│  local/test  │");
  });

  test("keys that open a conversation say why they can't before a model is picked", async () => {
    const { shows, keys } = await app(undefined, {
      view: empty,
      noModel: true,
      models: async () => [],
      useModel: async () => ({ model: "", intro: "" }),
    });
    await shows("Type to filter");
    keys.pressEscape();
    await Bun.sleep(100);
    keys.pressKey("n", { ctrl: true });
    await shows("Choose a model first, with Ctrl+O or /model.");
  });

  test("a message sent with // comes back with // from Up, and is sent again the same way", async () => {
    const { shows, say, keys, sent } = await app();
    await say("//etc is wrong");
    await shows("/etc is wrong");
    keys.pressArrow("up");
    await shows("│//etc is wrong");
    keys.pressEnter();
    await Bun.sleep(50);
    expect(sent).toEqual(["/etc is wrong", "/etc is wrong"]);
  });

  test("the logo keeps its pale core in 16 colours", async () => {
    const { shows } = await app(undefined, { height: 40, colours: "16" });
    await shows(TAGLINE);
    const colours = new Set<string>();
    for (const line of screen.captureSpans().lines.slice(1, 13))
      for (const span of line.spans.filter((it) => /^[▀▄█ ]+$/.test(it.text.trim()) && /[▀▄█]/.test(it.text)))
        colours.add(span.fg.toInts().join(","));
    // Rust, the pale core and verdigris, besides the scroll bar's colour.
    expect(colours.size).toBeGreaterThanOrEqual(3);
  });
});
