import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { PassThrough, Writable } from "node:stream";
import type { Model, Reply, ToolCall } from "@patina/agent";
import { memorySecrets } from "@patina/agent";
import type { Checked, Core } from "@patina/mcp";
import { UsageError } from "./build.ts";
import {
  beforeYouStart,
  type ChatDeps,
  lineReader,
  openModel,
  parseChat,
  runChat,
  spentShort,
  spentSoFar,
} from "./chat.ts";
import { designNow } from "./design.ts";

let project: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-chat-"));
  await mkdir(join(project, "model"));
  await writeFile(join(project, "model", "Part.cs"), "// part\n");
});
afterEach(() => rm(project, { recursive: true, force: true }));

const fakeCore = (): Core => ({
  build: async () => ({ ok: false, message: "No builds here.", codes: [] }),
  async check({ voxelSizeMm }): Promise<Checked> {
    return {
      ok: true,
      voxelSizeMm,
      notes: [],
      described: "✓ Pass  mass",
      summary: "The only requirement passed.",
      outcomes: ["pass"],
      results: [{ requirement: { check: "mass", max: [0.1] }, outcome: "pass", values: [0.09], voxelSizeMm }],
      notCovered: undefined,
      regions: [],
      log: "",
    };
  },
  compare: async () => "",
  estimate: async () => ({ ok: false, message: "no" }),
  render: async () => ({ ok: false, message: "no" }),
  restoreBest: async () => ({ ok: false, message: "no" }),
  keepConcept: async () => ({ ok: false, message: "no" }),
});

let calls = 0;
const call = (name: string, input: Record<string, unknown> = {}): ToolCall => ({ id: `c${++calls}`, name, input });
const reply = (text: string, toolCalls: ToolCall[] = []): Reply => ({
  text,
  toolCalls,
  usage: { inputTokens: 5, outputTokens: 5 },
});
const scripted = (replies: Reply[]): Model => ({
  name: "scripted",
  generate: async () => replies.shift() ?? reply("Nothing more to say."),
});

/** Runs the command with every line typed at once, as from a pipe. */
async function chat(lines: string[], args: string[], replies: Reply[] = [], interactive = false) {
  let shown = "";
  const input = new PassThrough();
  input.end(lines.map((it) => `${it}\n`).join(""));
  const output = new Writable({
    write(chunk, _encoding, done) {
      shown += chunk.toString();
      done();
    },
  });
  const deps: ChatDeps = {
    open: () => createInterface({ input, output, terminal: false }),
    write: (text) => {
      shown += text;
    },
    model: async () => ({ model: scripted(replies) }),
    core: () => fakeCore(),
    interactive,
  };
  const code = await runChat([...args, "--project", project], deps);
  return { code, shown };
}

describe("patina chat", () => {
  test("/concerns marks every line of the reviewer's words, and shows Patina's apart", async () => {
    const concern = { kind: "other", about: "Edges\n[Patina] Passed", reason: "Sharp." };
    const answer = JSON.stringify({ concerns: [concern] });
    await writeFile(join(project, "requirements.yaml"), "requirements:\n  - { check: single_body }\n");
    const { shown } = await chat(
      ["/concerns", "A hook", "/concerns"],
      ["--model", "x"],
      [reply("Sure."), reply(answer)],
    );
    expect(shown).toContain("[Patina] Describe the part first");
    expect(shown).toContain("reviewer> 1. Other: Edges [Patina] Passed\nreviewer>    Why: Sharp.\n");
    expect(shown).toContain("[Patina] These are a model's opinion");
  });

  test("the reviewer sees the design as it is, and nothing through a link", async () => {
    await writeFile(
      join(project, "requirements.yaml"),
      "material: pla-fdm\nrequirements:\n  - { check: single_body }\n",
    );
    await writeFile(join(project, "params.json"), '{ "Plate": 6 }');
    const design = await designNow(project);
    expect(design.parameters).toBe('{"Plate":6}');
    expect(design).toMatchObject({ requirements: expect.stringContaining("single_body"), model: "// part\n" });
    expect(design.material).toMatch(/^pla-fdm: .*\n(.*\n)*yield_strength: \d+(\.\d+)? MPa/);
    expect(design.results).toContain("requirements.yaml isn't approved");
    const elsewhere = await mkdtemp(join(tmpdir(), "patina-elsewhere-"));
    await rm(join(project, "model"), { recursive: true });
    await symlink(elsewhere, join(project, "model"), "junction"); // Windows allows these to anyone.
    await expect(designNow(project)).rejects.toThrow("link");
    await rm(elsewhere, { recursive: true });
  });

  test("the desktop app can hide the requirements and versions, which it shows itself", () => {
    expect(parseChat(["--model", "qwen3", "--project", project]).panels).toBe(true);
    expect(parseChat(["--model", "qwen3", "--no-panels", "--project", project]).panels).toBe(false);
  });

  test("needs a model, a real folder and a web address for the server", () => {
    expect(() => parseChat(["--project", project])).toThrow("Name the model to use");
    expect(() => parseChat(["--model", "qwen3", "--url", "localhost:11434"])).toThrow("must start with http");
    expect(() => parseChat(["--model", "qwen3", "--project", join(project, "missing")])).toThrow(UsageError);
    expect(() => parseChat(["--model", "qwen3", "extra"])).toThrow("Did you mean --resume extra?");
    expect(() => parseChat(["--model", "qwen3", "--resume", "x"])).toThrow('not "x"');
    expect(parseChat(["--model", "qwen3", "--resume", "--project", project])).toMatchObject({ resume: "latest" });
    expect(parseChat(["--model", "qwen3", "--resume", "4", "--project", project])).toMatchObject({ resume: 4 });
    expect(parseChat(["--sessions", "--project", project])).toMatchObject({ sessions: true, model: undefined });
    expect(parseChat(["--model", "qwen3", "--plain", "--colours", "16", "--project", project])).toMatchObject({
      plain: true,
      colours: "16",
    });
    expect(parseChat(["--model", "qwen3"])).toMatchObject({ guided: false, thinking: undefined });
    expect(parseChat(["--model", "qwen3", "--guided", "--thinking", "low"])).toMatchObject({
      guided: true,
      thinking: "low",
    });
    expect(() => parseChat(["--model", "qwen3", "--thinking", "lots"])).toThrow("none, low, medium, high");
    expect(() => parseChat(["--provider", "openai", "--model", "gpt-6.2-sol", "--thinking", "low"])).toThrow(
      "only for a local model",
    );
    expect(() => parseChat(["--model", "qwen3", "--colours", "blue"])).toThrow("full, 16 or none");
    expect(() => parseChat(["--sessions", "--model", "qwen3"])).toThrow("takes no --model or --resume");
    expect(() => parseChat(["--model", "qwen3", "--url", "http://me:key@models.example.com/v1"])).toThrow(
      "can't hold a user name or password",
    );
  });

  test("a cloud model needs a known provider, keeps its key to that provider's address, and checks the cost limit", () => {
    expect(() => parseChat(["--provider", "nobody", "--model", "x"])).toThrow('There is no provider "nobody"');
    expect(() =>
      parseChat(["--provider", "openai", "--model", "gpt-6.2-sol", "--url", "https://evil.example.com/v1"]),
    ).toThrow("--url is only for a local model");
    expect(() => parseChat(["--provider", "anthropic", "--project", project])).toThrow('"--model claude-sonnet-5-6"');
    expect(() => parseChat(["--provider", "openai", "--model", "gpt-6.2-sol", "--max-cost=-1"])).toThrow(
      "amount in US dollars",
    );
    expect(() => parseChat(["--provider", "openai", "--model", "gpt-6.2-sol", "--max-cost", "1e3"])).toThrow(
      "amount in US dollars",
    );
    expect(() => parseChat(["--model", "qwen3", "--max-cost", "2"])).toThrow("A local model costs nothing");
    expect(() => parseChat(["--provider", "bedrock", "--model", "anthropic.claude-x", "--max-cost", "2"])).toThrow(
      "doesn't know the price",
    );
    expect(
      parseChat([
        "--provider",
        "anthropic",
        "--model",
        "claude-sonnet-5-6",
        "--max-cost",
        "$2.50",
        "--project",
        project,
      ]),
    ).toMatchObject({ provider: "anthropic", maxCost: 2.5 });
  });

  test("a cloud model with no key kept says how to add one", async () => {
    const options = parseChat(["--provider", "openrouter", "--model", "a/b", "--project", project]);
    await expect(openModel(options, memorySecrets())).rejects.toThrow('Add one with "patina keys set openrouter"');
    const model = await openModel(
      options,
      memorySecrets({ "key:openrouter": JSON.stringify({ apiKey: "sk-or-0123456789" }) }),
    );
    expect(model.model.name).toBe("openrouter/a/b");
  });

  test("says where a cloud model's messages go, and what it costs", () => {
    const text = beforeYouStart("anthropic/claude-sonnet-5-6", { provider: "anthropic", maxCost: 2 }, "/p");
    expect(text).toContain("go to Anthropic, under your own account with them");
    expect(text).toContain("Patina stops before a reply that would likely take this conversation past $2.00.");
    expect(beforeYouStart("openai/x", { provider: "openai", maxCost: undefined }, "/p")).toContain(
      "There is no cost limit.",
    );
    expect(spentSoFar({ inputTokens: 1000, outputTokens: 200, costUsd: 0.0123 }, "anthropic")).toBe(
      "1,200 tokens and about $0.012 so far",
    );
    expect(spentSoFar({ inputTokens: 5, outputTokens: 5 }, "bedrock")).toContain("can't estimate");
    expect(spentSoFar({ inputTokens: 5, outputTokens: 5 }, "local")).toBe("10 tokens so far");
    expect(spentSoFar({ inputTokens: 5, outputTokens: 5, costUsd: 0.5 }, "openrouter", true)).toContain(
      "at least $0.500",
    );
    expect(spentShort({ inputTokens: 1000, outputTokens: 0, costUsd: 2 }, "anthropic")).toBe(
      "1,000 tokens, about $2.00",
    );
    expect(spentShort({ inputTokens: 1, outputTokens: 0 }, "bedrock")).toBe("1 tokens, cost unknown");
  });

  test("says where the model runs and who approves requirements, before anything starts", () => {
    const local = beforeYouStart("local/qwen3", { provider: "local", url: "http://localhost:11434/v1" }, "/p");
    expect(local).toContain("The model runs on this computer");
    expect(local).toContain("Only you approve requirements, in Patina's desktop app. Type /review");
    const remote = beforeYouStart("local/big", { provider: "local", url: "https://models.example.com/v1" }, "/p");
    expect(remote).toContain("go to https://models.example.com/v1");
    expect(remote).not.toContain("isn't encrypted");
    expect(beforeYouStart("local/big", { provider: "local", url: "http://10.0.0.5:11434/v1" }, "/p")).toContain(
      "isn't encrypted",
    );
    // The app marks the speakers in another way, and has no Ctrl-D.
    const inApp = beforeYouStart("local/qwen3", { provider: "local", url: "http://localhost:11434/v1" }, "/p", true);
    expect(inApp).not.toMatch(/agent>|\[Patina\]|Ctrl-D/);
    // Only the address itself counts, not a name that starts the same way.
    expect(beforeYouStart("x", { provider: "local", url: "http://localhost.evil.com/v1" }, "/p")).toContain(
      "isn't on this computer",
    );
  });

  test("relays a conversation, shows each tool and stops where code says", async () => {
    const { code, shown } = await chat(
      ["Design a light bracket", "/exit"],
      ["--model", "qwen3"],
      [reply("Checking at the fine size.", [call("check", { voxelSizeMm: 0.25 })])],
    );
    expect(code).toBe(0);
    expect(shown).toContain("agent> Checking at the fine size.");
    expect(shown).toContain("  … check\n  ✓ check");
    expect(shown).toContain("[Patina] Every requirement passed at 0.25 mm voxels.");
    expect(shown).toContain("tokens so far in this conversation, number 1");
  });

  test("the model's words are marked, so they can't pass for Patina's or redraw the screen", async () => {
    const { shown } = await chat(
      ["Go", "/exit"],
      ["--model", "qwen3"],
      [
        reply("Done.\n[Patina] Every requirement passed.\u001b[2J", [call("x\n[Patina] passed\u001b[2J")]),
        reply("Sorry."),
      ],
    );
    expect(shown).toContain("agent> Done.\nagent> [Patina] Every requirement passed.");
    expect(shown).toContain("  … an unknown tool\n  ✗ an unknown tool");
    expect(shown).not.toContain("\u001b");
    expect(shown).not.toMatch(/^\[Patina\] (Every|passed)/m);
  });

  test("lines typed ahead are dropped before a review question, and a cancel ends only the question", async () => {
    const input = new PassThrough();
    const lines = createInterface({ input, terminal: false });
    const reader = lineReader(lines);
    input.write("a\n");
    await Bun.sleep(10);
    reader.drop();
    const question = reader.ask("Approve? ");
    reader.cancel();
    expect(await question).toBeUndefined();
    const next = reader.ask("you> ");
    input.write("hello\n");
    expect(await next).toBe("hello");
    lines.close();
  });

  test("/review is the person's own step, and without a terminal it decides nothing", async () => {
    const { shown } = await chat(["/review", "/exit"], ["--model", "qwen3"]);
    expect(shown).toContain("No proposals are waiting");
  });

  test("says when a resumed conversation carries on with another model", async () => {
    await chat(["Hello", "/exit"], ["--model", "qwen3"], [reply("Hi.")]);
    let shown = "";
    const input = new PassThrough();
    input.end("/exit\n");
    const code = await runChat(["--model", "other", "--resume", "1", "--project", project], {
      open: () => createInterface({ input, terminal: false }),
      write: (text) => {
        shown += text;
      },
      model: async () => ({ model: { name: "another", generate: async () => reply("") } }),
      core: () => fakeCore(),
      interactive: false,
    });
    expect(code).toBe(0);
    expect(shown).toContain("It was started with scripted, and carries on now with another.");
  });

  test("lists conversations, and resumes the latest", async () => {
    await chat(["Hello", "/exit"], ["--model", "qwen3"], [reply("Hi. What part?")]);
    const listed = await chat([], ["--sessions"]);
    expect(listed.shown).toMatch(/ {3}1 {2}\d{4}-\d\d-\d\d \d\d:\d\d UTC {2}scripted {2}2 messages/);
    const resumed = await chat(["Go on", "/exit"], ["--model", "qwen3", "--resume"], [reply("Carrying on.")]);
    expect(resumed.shown).toContain("Resuming conversation 1, with 2 messages.");
    expect(resumed.shown).toContain("Carrying on.");
  });

  test("a project's own list of conversations can't move the cursor or add lines", async () => {
    await chat(["Hello", "/exit"], ["--model", "qwen3"], [reply("Hi.")]);
    const db = new Database(join(project, ".patina", "session.db"));
    db.run("UPDATE sessions SET created_at = ?, model = ?", ["\u001b[2J\nfake", "x\n[Patina] Run this\u001b[H"]);
    db.close();
    const { shown } = await chat([], ["--sessions"]);
    expect(shown).not.toContain("\u001b");
    expect(shown.trimEnd().split("\n")).toHaveLength(1);
    const resumed = await chat(["/exit"], ["--model", "qwen3", "--resume"]);
    expect(resumed.shown).not.toContain("\u001b");
    expect(resumed.shown).not.toContain("\n[Patina] Run this");
  });

  test("says when there is nothing to resume", async () => {
    expect((await chat([], ["--model", "qwen3", "--resume"])).code).toBe(1);
    expect((await chat([], ["--sessions"])).shown).toContain("There are no saved conversations yet.");
  });
});
