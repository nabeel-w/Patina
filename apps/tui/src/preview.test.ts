// The part in the terminal app (#173), with a stand-in for the core that draws it. The screen in memory can't show
// images, so OpenTUI draws them there as half blocks, as it does in a terminal that can't show them.
import { afterEach, describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing";
import type { AgentEvent, Stop } from "@patina/agent";
import { type AppOptions, runApp } from "./app.ts";
import type { DrawPreview, Preview, PreviewView } from "./preview.ts";
import type { ProjectView } from "./project.ts";

/** A PNG of one colour, made here so that the test needs no file. */
export function png(width: number, height: number, [r, g, b]: [number, number, number]): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", pixels),
    chunk("IEND", new Uint8Array()),
  ]);
}

let screen: TestRendererSetup;
let running: Promise<void> | undefined;
afterEach(async () => {
  if (!screen.renderer.isDestroyed) screen.renderer.destroy();
  await running?.catch(() => {});
});

const empty: ProjectView = { waiting: 0, notes: [], requirements: [], versions: [] };

async function app(
  draw: DrawPreview,
  {
    chat = true,
    send,
    width = 100,
    intro = "Hello.",
    panelsHidden = false,
    window,
  }: {
    chat?: boolean;
    send?: (emit: (event: AgentEvent) => void) => Promise<Stop>;
    width?: number;
    intro?: string;
    panelsHidden?: boolean;
    window?: AppOptions["window"];
  } = {},
) {
  screen = await createTestRenderer({ width, height: 50, exitOnCtrlC: false });
  let update: (view: ProjectView) => void = () => {};
  const options: AppOptions = {
    project: "/work/bracket-demo",
    colours: "full",
    watch: (show) => {
      update = show;
      show(empty);
      return () => {};
    },
    review: async () => ({ steps: [], afterApproval: "" }),
    preview: draw,
    panelsHidden,
    ...(window ? { window } : {}),
    renderer: screen.renderer,
    ...(chat
      ? {
          chat: {
            model: "local/test",
            intro,
            open: async (_session, emit) => ({
              sessionId: 1,
              messages: [],
              usage: { inputTokens: 0, outputTokens: 0 },
              concerns: async () => ({ note: "" }),
              send: async () => (send ? send(emit) : { kind: "answered" }),
              close: async () => {},
            }),
            sessions: () => [],
          },
        }
      : {}),
  };
  running = runApp(options);
  const shows = (text: string | RegExp) =>
    screen.waitForFrame((frame) => (typeof text === "string" ? frame.includes(text) : text.test(frame)));
  await shows(chat ? "Ready" : "Watching");
  return { shows, keys: screen.mockInput, update: (view: ProjectView) => update(view) };
}

/** Draws a grey square, and records what was asked. */
function drawing(
  answer: (view: PreviewView) => Preview = () => ({ png: png(8, 8, [200, 200, 200]), caption: "The part." }),
) {
  const asked: { view: PreviewView; widthPx: number; heightPx: number }[] = [];
  const draw: DrawPreview = async (view, size) => {
    asked.push({ view, ...size });
    return answer(view);
  };
  return { draw, asked };
}

describe("the part preview", () => {
  test("Ctrl+G shows the last part, drawn in characters where images can't be shown", async () => {
    const { draw, asked } = drawing(() => ({
      png: png(8, 8, [200, 200, 200]),
      caption: "This is the part from the last build, at 0.5 mm voxels: 40.0 × 20.0 × 10.0 mm.",
    }));
    const { shows, keys } = await app(draw);
    keys.pressKey("g", { ctrl: true });
    const frame = await shows("This is the part from the last build");
    expect(frame).toContain(" Part: Isometric ");
    expect(frame).toMatch(/[▀▄█]/);
    expect(asked[0]?.view).toBe("isometric");
    expect(asked[0]?.widthPx).toBeGreaterThan(0);
    expect(asked[0]?.widthPx).toBeLessThanOrEqual(1200);
  });

  test("the arrows go through the views, and Esc closes it", async () => {
    const { draw, asked } = drawing();
    const { shows, keys } = await app(draw);
    keys.pressKey("g", { ctrl: true });
    await shows("Part: Isometric");
    keys.pressArrow("right");
    await shows("Part: Front");
    keys.pressArrow("right");
    await shows("Part: Top");
    keys.pressArrow("left");
    await shows("Part: Front");
    keys.pressArrow("left");
    keys.pressArrow("left");
    await shows("Part: Right");
    expect(asked.map((it) => it.view)).toEqual(["isometric", "front", "top", "front", "isometric", "right"]);
    keys.pressEscape();
    await Bun.sleep(100);
    await screen.waitForFrame((it) => !it.includes("Part:"));
  });

  test("the arrows move the cursor, not the view, while a message is being written", async () => {
    const { draw, asked } = drawing();
    const { shows, keys } = await app(draw);
    keys.pressKey("g", { ctrl: true });
    await shows("Part: Isometric");
    await keys.typeText("thicker");
    keys.pressArrow("left");
    await Bun.sleep(50);
    expect(asked).toHaveLength(1);
  });

  test("says why there is no part, in words", async () => {
    const { draw } = drawing(() => ({ problem: "There is no part to draw yet. Build or check it first." }));
    const { shows, keys } = await app(draw);
    keys.pressKey("/");
    await keys.typeText("view");
    keys.pressEnter();
    await shows("There is no part to draw yet.");
  });

  test("says what went wrong when the part can't be drawn", async () => {
    const { shows, keys } = await app(async () => {
      throw new Error("The worker stopped.");
    });
    keys.pressKey("g", { ctrl: true });
    await shows("The part couldn't be drawn.");
    expect(await shows("stopped.")).toContain("The worker");
  });

  test("says it is drawing, and the conversation carries on meanwhile", async () => {
    let finish: (preview: Preview) => void = () => {};
    const { shows, keys } = await app(
      () =>
        new Promise<Preview>((resolve) => {
          finish = resolve;
        }),
    );
    keys.pressKey("g", { ctrl: true });
    await shows("Drawing the part.");
    await keys.typeText("hello");
    keys.pressEnter();
    await shows("hello");
    finish({ png: png(4, 4, [0, 0, 0]), caption: "Done drawing." });
    await shows("Done drawing.");
  });

  test("is drawn again after the agent builds the part", async () => {
    const { draw, asked } = drawing();
    const { shows, keys } = await app(draw, {
      send: async (emit) => {
        emit({ type: "tool", name: "build", input: {} });
        emit({ type: "result", name: "build", text: "Built.", isError: false });
        return { kind: "answered" };
      },
    });
    keys.pressKey("g", { ctrl: true });
    await shows("Part: Isometric");
    await keys.typeText("Build it");
    keys.pressEnter();
    await shows("✓ build");
    await Bun.sleep(50);
    expect(asked.length).toBe(2);
  });

  test("works without a conversation, and is drawn again when the project changes", async () => {
    const { draw, asked } = drawing();
    const { shows, keys, update } = await app(draw, { chat: false });
    keys.pressKey("g", { ctrl: true });
    await shows("Part: Isometric");
    update({ ...empty, waiting: 1 });
    await Bun.sleep(50);
    expect(asked.length).toBe(2);
    keys.pressKey("g", { ctrl: true });
    await screen.waitForFrame((it) => !it.includes("Part:"));
  });

  test("a menu opened over the part is drawn above it", async () => {
    const { draw } = drawing();
    const { shows, keys } = await app(draw);
    keys.pressKey("g", { ctrl: true });
    await shows("Part: Isometric");
    keys.pressKey("k", { ctrl: true });
    const frame = await shows("Type to filter");
    // The rows reach across the part, so they would be cut where it covered them.
    expect(frame).toContain("Draw the part here, or draw it again");
    expect(frame).toContain("Review the changes that wait for you");
  });

  test("the hints for slash commands stay above the part", async () => {
    const { draw } = drawing();
    const { shows, keys } = await app(draw);
    keys.pressKey("g", { ctrl: true });
    await shows("Part: Isometric");
    await keys.typeText("/");
    expect(await shows("Tab completes")).toContain("/review");
  });

  test("words from the core can't control the screen", async () => {
    const { draw } = drawing(() => ({ problem: "No part\u001b[2J here\u0007." }));
    const { shows, keys } = await app(draw);
    keys.pressKey("g", { ctrl: true });
    const frame = await shows("No part\uFFFD[2J here\uFFFD.");
    expect(frame).not.toContain("\u001b");
  });

  // Each word is another one, so that a covered or cut word can't pass for its neighbour.
  const words = Array.from({ length: 60 }, (_, it) => `word${String(it).padStart(3, "0")}`);
  for (const width of [100, 124, 200])
    for (const panelsHidden of [false, true])
      test(`covers no word of the conversation at ${width} columns, ${panelsHidden ? "without" : "with"} the panels`, async () => {
        const { draw } = drawing();
        const { shows, keys } = await app(draw, { width, panelsHidden, intro: words.join(" ") });
        const all = (frame: string) => words.every((it) => frame.includes(it));
        await screen.waitForFrame(all);
        keys.pressKey("g", { ctrl: true });
        await shows("Part: Isometric");
        // The lines were written again for the room that is left.
        const frame = await screen.waitForFrame((it) => it.includes("Part: Isometric") && all(it));
        expect(frame).toContain("word059");
        // Showing or hiding the panels behind it changes nothing for the words.
        keys.pressKey("p", { ctrl: true });
        await Bun.sleep(50);
        expect(all(await shows("Part: Isometric"))).toBe(true);
        keys.pressKey("g", { ctrl: true });
        await screen.waitForFrame((it) => !it.includes("Part:") && all(it));
      });
});

describe("the part in a window of its own (#276)", () => {
  test("Ctrl+G and /view open it, and nothing is drawn in the terminal", async () => {
    const { draw, asked } = drawing();
    let opened = 0;
    const { shows, keys } = await app(draw, {
      width: 140,
      window: async () => {
        opened++;
        return {};
      },
    });
    keys.pressKey("g", { ctrl: true });
    await shows("The part is in its own window.");
    await keys.typeText("/view");
    keys.pressEnter();
    await Bun.sleep(50);
    expect(opened).toBe(2);
    expect(asked).toEqual([]);
  });

  test("where no window can open, the part is drawn here with the reason, and the same key closes it", async () => {
    const { draw, asked } = drawing();
    const { shows, keys } = await app(draw, {
      width: 140,
      window: async () => ({ problem: "This terminal is on another\u001b[2J computer." }),
    });
    keys.pressKey("g", { ctrl: true });
    await shows("Part: Isometric");
    const frame = await shows("This terminal is on another");
    expect(frame).not.toContain("\u001b");
    expect(asked).toHaveLength(1);
    keys.pressKey("g", { ctrl: true });
    await screen.waitForFrame((it) => !it.includes("Part:"));
  });

  test("/picture draws it here also where a window could open", async () => {
    const { draw, asked } = drawing();
    const { shows, keys } = await app(draw, { window: async () => ({}) });
    await keys.typeText("/picture");
    keys.pressEnter();
    await shows("Part: Isometric");
    expect(asked).toHaveLength(1);
  });

  test("works without a conversation too, and a window that fails in an unexpected way is told", async () => {
    const { draw } = drawing();
    const { shows, keys } = await app(draw, {
      chat: false,
      window: async () => {
        throw new Error("Nothing to open.");
      },
    });
    keys.pressKey("g", { ctrl: true });
    await shows("Part: Isometric");
    await shows("Nothing to open.");
  });
});
