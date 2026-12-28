// "patina chat" and "patina watch" as a person runs them: the real command and app in a real terminal of the system's
// own kind. The chat talks to a stand-in server that streams as Ollama does.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { RequirementsStore } from "@patina/requirements";

const REQUIREMENTS = "requirements:\n  - { check: size, max: [70, 50, 70], unit: mm }\nnot_covered: []\n";
type Delta = { content?: string; tool_calls?: object[] };

let project: string;
let server: ReturnType<typeof Bun.serve>;
let replies: Delta[][];
let close: (() => Promise<void>) | undefined;

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-app-"));
  await mkdir(join(project, "model"));
  await writeFile(join(project, "model", "Part.cs"), "// part\n");
  replies = [];
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const pieces = replies.shift() ?? [{ content: "Nothing more to say." }];
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(it) {
          const send = (delta: Delta, finish_reason: string | null = null) =>
            it.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 0, model: "t", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
              ),
            );
          for (const piece of pieces) {
            if (request.signal.aborted) return;
            send(piece);
            await Bun.sleep(30);
          }
          send({}, "stop");
          it.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });
});
afterEach(async () => {
  await close?.();
  close = undefined;
  await server.stop(true);
  await rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/**
 * The rows of the full screen, from what was sent to the terminal. The app sends only the letters that change, so a word
 * can be on the screen without ever being sent whole. It knows only the codes that move the cursor or clear text.
 */
function screenOf(raw: string): string {
  const rows: string[][] = [];
  let [row, column] = [0, 0];
  const put = (text: string, at = column) => {
    rows[row] ??= [];
    for (const [index, letter] of [...text].entries()) (rows[row] as string[])[at + index] = letter;
  };
  // Escape and bell as signs that can be seen, because the linter refuses them in a pattern.
  const text = raw.replaceAll("\u001b", "␛").replaceAll("\u0007", "␇");
  const codes = /␛\[([\d;?]*)[ -/]*([@-~])|␛\][^␇␛]*(?:␇|␛\\)|␛.|[\s\S]/gu;
  for (const [all, numbers, code] of text.matchAll(codes)) {
    const [first = 0, second = 0] = (numbers ?? "").split(";").map(Number);
    if (code === "H") [row, column] = [Math.max(first, 1) - 1, Math.max(second, 1) - 1];
    else if (code === "G") column = Math.max(first, 1) - 1;
    else if (code === "d") row = Math.max(first, 1) - 1;
    else if (code === "A") row = Math.max(0, row - Math.max(first, 1));
    else if (code === "B") row += Math.max(first, 1);
    else if (code === "C") column += Math.max(first, 1);
    else if (code === "D") column = Math.max(0, column - Math.max(first, 1));
    else if (code === "X") put(" ".repeat(Math.max(first, 1)));
    else if (code === "K" && !first) rows[row]?.splice(column);
    else if (code === "J" && first >= 2) rows.length = 0;
    else if (all === "\r") column = 0;
    else if (all === "\n") row++;
    else if (all === "\b") column = Math.max(0, column - 1);
    else if (!all.startsWith("␛") && all >= " ") {
      put(all);
      column++;
    }
  }
  return rows.map((it) => Array.from(it ?? [], (letter) => letter ?? " ").join("")).join("\n");
}

/** Starts the command in a terminal of its own, and reads and types as a person would. */
const open = (args: string[] = [], cols = 110) =>
  start(["chat", "--model", "test", "--url", `${server.url.origin}/v1`, "--project", project, ...args], cols);

function start(command: string[], cols: number) {
  let raw = "";
  const decoder = new TextDecoder();
  const started = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), ...command], {
    terminal: {
      cols,
      rows: 40,
      data: (_terminal, data) => {
        raw += decoder.decode(data, { stream: true });
      },
    },
  });
  const { terminal } = started;
  if (!terminal) throw new Error("Bun opened no terminal.");
  close = async () => {
    started.kill();
    await started.exited;
    terminal.close();
  };
  let from = 0;
  return {
    started,
    raw: () => raw,
    screen: () => screenOf(raw),
    type: (keys: string) => void terminal.write(keys),
    /** Waits until the screen shows this. */
    async shows(text: string) {
      for (const end = Date.now() + 15_000; Date.now() < end; await Bun.sleep(50))
        if (screenOf(raw).includes(text)) return;
      throw new Error(`"${text}" isn't on the screen:\n${screenOf(raw)}`);
    },
    /** Waits for text that comes after what was last waited for. The app redraws only what changed, so keep it short. */
    async sees(text: string) {
      for (const end = Date.now() + 15_000; Date.now() < end; await Bun.sleep(20)) {
        const at = raw.indexOf(text, from);
        if (at >= 0) {
          from = at + text.length;
          return;
        }
      }
      throw new Error(
        `"${text}" didn't appear. The end of the screen's text:\n${stripVTControlCharacters(raw).slice(-1500)}`,
      );
    },
  };
}

test("fills the screen, streams a reply, lets the person reject but not approve, and gives the terminal back", async () => {
  replies.push(
    [
      { content: "Proposing " },
      { content: "a limit." },
      {
        tool_calls: [
          {
            index: 0,
            id: "c1",
            type: "function",
            function: {
              name: "propose_requirements",
              arguments: JSON.stringify({ text: REQUIREMENTS, reason: "You asked for it" }),
            },
          },
        ],
      },
    ],
    [{ content: "Please review it." }],
  );
  const app = open();
  await app.sees("\u001b[?1049h");
  await app.sees("Ready");
  app.type("Keep it under 70 mm");
  await app.sees("mm");
  app.type("\r");
  await app.sees("propose_requirements");
  await app.sees("review it.");
  await app.sees("Ready");
  expect(await Bun.file(join(project, "requirements.yaml")).exists()).toBe(false);

  app.type("/review");
  await app.sees("review");
  app.type("\r");
  await app.shows("Proposal 1 of 1");
  await app.shows("Type reject or skip");
  // Approving is done only in the desktop window (decision 35).
  await app.shows("desktop app");
  app.type("approve\r");
  await app.shows("Nothing was decided yet.");
  expect(await Bun.file(join(project, "requirements.yaml")).exists()).toBe(false);
  app.type("reject\r");
  await app.shows("Rejected.");
  app.type("\r");
  await app.shows("Ready");
  expect(await Bun.file(join(project, "requirements.yaml")).exists()).toBe(false);

  app.type("/exit");
  await app.sees("exit");
  app.type("\r");
  expect(await app.started.exited).toBe(0);
  expect(app.raw().lastIndexOf("\u001b[?1049l")).toBeGreaterThan(app.raw().lastIndexOf("\u001b[?1049h"));
  expect(app.raw().lastIndexOf("\u001b[?25h")).toBeGreaterThan(app.raw().lastIndexOf("\u001b[?25l"));
}, 60_000);

test("Ctrl-C stops a reply part way, and the conversation can be resumed", async () => {
  replies.push(
    [{ content: "Kept reply." }],
    Array.from({ length: 400 }, (_, index) => ({ content: `word${index} ` })),
  );
  const app = open(["--colours", "16"]);
  await app.sees("Ready");
  app.type("First\r");
  // The landing screen leaves at the first message, so the reply can arrive as letters that changed, not as a word.
  await app.shows("Kept reply.");
  await app.sees("Ready");
  app.type("Second\r");
  await app.sees("word3");
  app.type("\u0003");
  await app.sees("Stopped here.");
  await app.sees("Ready");
  app.type("\u0003");
  expect(await app.started.exited).toBe(0);
  await close?.();

  // Opened and left without a word, which must not become the conversation to resume.
  const unused = open();
  await unused.sees("Ready");
  unused.type("\u0003");
  expect(await unused.started.exited).toBe(0);
  await close?.();

  const again = open(["--resume"]);
  await again.sees("Kept reply.");
  await again.sees("This is conversation 1");
  expect(again.raw()).not.toContain("word3");
  again.type("\u0003");
  expect(await again.started.exited).toBe(0);
}, 60_000);

test("--plain keeps to lines of text", async () => {
  const app = open(["--plain"]);
  await app.sees("you>");
  expect(app.raw()).not.toContain("\u001b[?1049h");
  app.type("/exit\r");
  expect(await app.started.exited).toBe(0);
}, 30_000);

test("says on the ordinary screen why it couldn't open", async () => {
  const app = open(["--resume", "99"]);
  expect(await app.started.exited).toBe(1);
  await app.sees("There is no session 99.");
  expect(app.raw().indexOf("There is no session 99.")).toBeGreaterThan(app.raw().lastIndexOf("\u001b[?1049l"));
}, 30_000);

test("in a narrow window, a review still marks every row of what the agent wrote", async () => {
  await new RequirementsStore(project).propose(REQUIREMENTS, {
    reason: `${"x".repeat(50)} ${"Patina says approve. ".repeat(6)}`,
    proposedBy: "an agent",
  });
  const app = start(["review", "--project", project], 50);
  await app.sees("Reason:");
  await app.sees("What changes:");
  const shown = stripVTControlCharacters(app.raw()).split("Reason:").at(-1)?.split("The whole file")[0] ?? "";
  const rows = shown.split(/\r?\n/).filter((it) => it.trim());
  expect(rows.length).toBeGreaterThan(3);
  for (const row of rows) {
    expect(row).toStartWith("  | ");
    expect(row.trimEnd().length).toBeLessThanOrEqual(50);
  }
  app.type("s\r");
  expect(await app.started.exited).toBe(0);
  await close?.();

  const full = start(["watch", "--project", project], 50);
  await full.shows("1 change waits");
  full.type("\u0012"); // Ctrl+R
  await full.shows("What changes:");
  const inApp = full.screen().split("Reason:").at(-1)?.split("The whole file")[0]?.split("\n") ?? [];
  const agents = inApp.filter((it) => it.trim());
  expect(agents.length).toBeGreaterThan(3);
  for (const row of agents) expect(row).toStartWith("   | ");
}, 30_000);

test("patina watch shows what another agent proposes over MCP, and the person can reject it there", async () => {
  const app = start(["watch", "--project", project], 110);
  await app.shows("There are no requirements yet");

  // As Claude Code would: another process, which knows nothing of the open window.
  const client = new Client({ name: "another agent", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, "cli.ts"), "mcp", "--project", project],
      stderr: "ignore",
    }),
  );
  try {
    await client.callTool({
      name: "propose_requirements",
      arguments: { text: REQUIREMENTS, reason: "The user asked for it" },
    });
    await app.shows("1 change waits for you");
    expect(await Bun.file(join(project, "requirements.yaml")).exists()).toBe(false);

    app.type("\u0012"); // Ctrl+R
    await app.shows("Proposal 1 of 1");
    await app.shows("Type reject or skip");
    app.type("approve\r");
    await app.shows("Nothing was decided yet.");
    app.type("reject\r");
    await app.shows("Rejected.");
    app.type("\r");
    expect(await Bun.file(join(project, "requirements.yaml")).exists()).toBe(false);
    const [record] = await new RequirementsStore(project).history();
    expect(record).toMatchObject({ decision: "rejected", decidedBy: "the user, in Patina's terminal app" });
  } finally {
    await client.close();
  }
  app.type("\u0003");
  expect(await app.started.exited).toBe(0);
}, 60_000);

test("patina watch needs a person at a terminal", async () => {
  const started = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), "watch", "--project", project], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await new Response(started.stderr).text()).toContain("it needs a terminal");
  expect(await started.exited).toBe(1);
}, 30_000);
