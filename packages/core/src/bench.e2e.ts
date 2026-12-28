// One benchmark problem with the real worker and a stand-in model in place of a real one. Building needs the sandbox,
// so the run itself is only on macOS. It needs "bun run build" first. See "test" in scripts/dev.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model, Reply } from "@patina/agent";
import { loadProblems, RunStore } from "@patina/bench";
import { FINE_VOXEL_MM } from "@patina/requirements";
import { type BenchDeps, runBenchCommand } from "./bench.ts";
import { judgeWith } from "./bench-judge.ts";
import { runBuild } from "./build.ts";
import { ProjectVersions } from "./versions.ts";

const root = join(import.meta.dir, "../../..");
let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-bench-e2e-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

test("the command refuses, before anything starts, where Patina can't build", async () => {
  if (process.platform === "darwin") return;
  const out = join(folder, "refused");
  const cli = join(import.meta.dir, "cli.ts");
  // An address where nothing listens, so that a mistake here can't reach a model.
  const args = ["bench", "--model", "m", "--url", "http://127.0.0.1:9/v1", "--out", out];
  const running = Bun.spawn([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
  const [errors, code] = await Promise.all([new Response(running.stderr).text(), running.exited]);
  expect(code).toBe(1);
  expect(errors).toContain("Nothing was started");
  expect(existsSync(out)).toBe(false);
}, 30_000);

test.if(process.platform === "darwin")(
  "a try with the example bracket is built, judged by Patina and built again with finer voxels",
  async () => {
    // The example marks its regions under other names than problem 01 uses.
    const code = readFileSync(join(root, "examples/bracket/model/Bracket.cs"), "utf8")
      .replace('"load_face"', '"shelf_face"')
      .replace('"bolt_holes"', '"wall_holes"');
    const reply = (text: string, name?: string, input: Record<string, unknown> = {}): Reply => ({
      text,
      toolCalls: name ? [{ id: name, name, input }] : [],
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const replies = [
      reply("Writing.", "write_model", { file: "Bracket.cs", code }),
      reply("Checking.", "check", { voxelSizeMm: 0.5 }),
    ];
    const model: Model = { name: "stand-in", generate: async () => replies.shift() ?? reply("Done, it all passes.") };
    const out = join(folder, "run");
    let shown = "";
    const deps: BenchDeps = {
      write: (text) => {
        shown += text;
      },
      problems: () => loadProblems(join(root, "bench", "problems")),
      runs: folder,
      prepare: async () => ({ System: "test" }),
      source: async () => "test",
      model: async () => model,
      findAgents: () => [],
      findClaude: () => null,
      hasKey: () => false,
      judge: judgeWith(),
    };
    expect(await runBenchCommand(["--model", "stand-in", "--problem", "01", "--out", out], deps)).toBe(0);
    const [tried] = await (await RunStore.open(out)).tries();
    const { judged } = tried ?? {};
    expect(tried).toMatchObject({ ended: { kind: "finished" }, checks: 1 });
    if (judged?.kind !== "built") throw new Error(`It wasn't built: ${JSON.stringify(judged)}`);
    const outcomes = Object.fromEntries(judged.checks.map((it) => [it.requirement.check, it.outcome]));
    // A simulated check can't pass yet, so the problem can't be solved, whatever the model said.
    expect(outcomes).toMatchObject({
      safety_factor: "inconclusive",
      single_body: "pass",
    });
    expect(judged.passed).toBe(false);
    const others = judged.checks.filter((it) => it.requirement.check !== "safety_factor");
    expect(judged.passedChecked).toBe(others.every((it) => it.outcome === "pass"));
    expect(judged.confirmation !== undefined).toBe(judged.passedChecked);
    expect(shown).toMatch(/\| Solved +\| 0 of 1 /);
  },
  900_000,
);

const problems = join(root, "bench", "problems");
const solvable = (await loadProblems(problems)).filter((it) => it.solvable);
test.if(process.platform === "darwin").each(solvable.map((it) => [it.id]))(
  "the known design for %s passes every check that Patina has",
  async (id) => {
    const project = join(folder, id);
    await mkdir(join(project, "model"), { recursive: true });
    await cp(join(problems, id, "design.cs"), join(project, "model", "Design.cs"));
    await cp(join(problems, id, "requirements.yaml"), join(project, "requirements.yaml"));
    const signal = AbortSignal.timeout(280_000);
    const { checks } = await new ProjectVersions(project).check(
      { voxelSizeMm: FINE_VOXEL_MM, signal, refine: () => {} },
      (params) => runBuild(params, signal, () => {}),
    );
    const notPassed = checks.filter((it) => it.outcome !== "pass");
    // Strength and movement are worked out by hand, in notes.md, until a simulated check can pass.
    const byHand = ["safety_factor", "deflection"];
    const unexpected = notPassed.filter(
      (it) => it.outcome !== "inconclusive" || !byHand.includes(it.requirement.check),
    );
    expect(unexpected.map((it) => `${it.requirement.check}: ${it.outcome}. ${it.explanation}`)).toEqual([]);
    expect(checks.length).toBeGreaterThan(notPassed.length);
  },
  300_000,
);
