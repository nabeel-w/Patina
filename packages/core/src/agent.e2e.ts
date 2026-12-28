// The built-in agent's loop with the real core and worker, and a stand-in model in place of a real one. Building
// needs the sandbox, so this is skipped where there is none. It needs "bun run build" first. See "test" in scripts/dev.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type Model, type Reply, SessionStore } from "@patina/agent";
import { hashText, RequirementsStore } from "@patina/requirements";
import { projectCore } from "./mcp.ts";
import { hasSandbox } from "./sandbox.ts";

const root = join(import.meta.dir, "../../..");
let folder: string;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-agent-e2e-"));
  await mkdir(join(folder, "model"));
  await copyFile(join(root, "examples/bracket/model/Bracket.cs"), join(folder, "model", "Bracket.cs"));
  // As the user would approve it in the desktop app.
  const requirements = "requirements:\n  - { check: size, max: [70, 50, 70], unit: mm }\nnot_covered: []\n";
  await writeFile(join(folder, "requirements.yaml"), requirements);
  await new RequirementsStore(folder).approveAsIs({ approvedBy: "user", shownTextHash: hashText(requirements) });
});

afterAll(() => rm(folder, { recursive: true, force: true }));

const reply = (text: string, name?: string, input: Record<string, unknown> = {}): Reply => ({
  text,
  toolCalls: name ? [{ id: name, name, input }] : [],
  usage: { inputTokens: 1, outputTokens: 1 },
});

test.if(hasSandbox())(
  "builds and checks the example bracket, and stops because the worker says it passed",
  async () => {
    const replies = [reply("A quick build.", "build"), reply("Confirming.", "check", { voxelSizeMm: 0.25 })];
    const model: Model = { name: "stand-in", generate: async () => replies.shift() ?? reply("Done.") };
    const store = new SessionStore(folder);
    const agent = await Agent.start({ project: folder, core: projectCore(folder), model, store });
    try {
      const stop = await agent.send("Check the bracket", new AbortController().signal);
      expect(stop).toMatchObject({ kind: "passed" });
      const results = agent.messages.filter((it) => it.role === "tool");
      expect(results.map((it) => it.role === "tool" && it.isError)).toEqual([false, false]);
    } finally {
      await agent.close();
      store.close();
    }
  },
  300_000,
);
