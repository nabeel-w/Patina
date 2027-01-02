// The benchmark with stand-ins for the agents and the builds. bench.e2e.ts and designs.e2e.ts use the real worker.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import type { FoundAgent } from "@patina/acp";
import { type Model, memorySecrets, openTools, type Reply } from "@patina/agent";
import { isUnchecked, loadProblems, type Problem, RunStore, type Task } from "@patina/bench";
import type { Core } from "@patina/mcp";
import type { BuildParams, RequirementResult } from "@patina/protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import { canLinkFiles } from "../../requirements/src/test-links.ts";
import { type BenchDeps, parseBench, runBenchCommand } from "./bench.ts";
import {
  acpAgent,
  answerFor,
  builtInAgent,
  claudeAgent,
  claudeArguments,
  hasAnthropicKey,
  isPatinaTool,
  sourceOf,
  TOOLS,
  toolsFor,
} from "./bench-agents.ts";
import { confirm, judgeWith } from "./bench-judge.ts";
import { type runBuild, UsageError } from "./build.ts";
import { openModel } from "./chat.ts";
import { projectCore } from "./mcp.ts";
import { recordChecks } from "./record-checks.ts";
import { PatinaError } from "./worker.ts";

const root = join(import.meta.dir, "../../..");
const bun = Bun.which("bun") ?? process.execPath;
const real = await loadProblems(join(root, "bench/problems"));
const [shelf] = real as [Problem];

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-bench-core-"));
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const outcomeOf = (check: string): RequirementResult["outcome"] =>
  check === "safety_factor" || check === "overhang_angle" ? "not_checked" : "pass";

/** A build whose results depend on the voxel size, through `decide`. */
const standInBuild = (
  decide: (check: string, voxelSizeMm: number) => RequirementResult["outcome"] = outcomeOf,
  seen: BuildParams[] = [],
): typeof runBuild => {
  return async (params) => {
    seen.push(params);
    const { outputFolder, voxelSizeMm, requirements } = params;
    const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
    await writeFile(stlPath, "stl");
    await writeFile(vdbPath, "voxels");
    return {
      result: {
        volumeMm3: 100,
        bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        voxelSizeMm,
        parameters: [],
        vdbPath,
        stlPath,
        timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
        regions: [],
        checks: (requirements?.list ?? []).map((requirement) => ({
          requirement,
          outcome: decide(requirement.check, voxelSizeMm),
          values: [],
          unit: "",
          explanation: `Measured at ${voxelSizeMm} mm.`,
          method: "stand-in",
          voxelSizeMm,
        })),
        log: "",
      },
      versions: { protocolVersion: 1, workerVersion: "0", dotnetVersion: "10", picogkVersion: "2.4.1" },
    };
  };
};

async function project(files: Record<string, string> = { "model/Part.cs": "// part\n" }) {
  const path = join(folder, "project");
  await mkdir(join(path, "model"), { recursive: true });
  await writeFile(join(path, "requirements.yaml"), shelf.requirements);
  for (const [name, text] of Object.entries(files)) await writeFile(join(path, name), text);
  return path;
}
const signal = () => new AbortController().signal;

describe("the command", () => {
  test("reads each way of connecting", () => {
    expect(parseBench(["--model", "qwen3", "--problem", "01", "--problem", "4", "--repeat", "3"])).toMatchObject({
      kind: "start",
      connection: { kind: "local", name: "Patina's agent with qwen3" },
      problems: ["01", "4"],
      repeats: 3,
      minutes: 30,
    });
    expect(
      parseBench(["--provider", "anthropic", "--model", "claude-sonnet-5-6", "--max-cost", "$2.50"]),
    ).toMatchObject({ connection: { kind: "key", options: { provider: "anthropic" } }, maxCostUsd: 2.5 });
    expect(parseBench(["--agent", "codex", "--note", "gpt"])).toMatchObject({
      connection: { kind: "login", name: "Codex" },
      note: "gpt",
    });
    expect(parseBench(["--agent", "claude", "--model", "claude-sonnet-5-6", "--max-cost", "1"])).toMatchObject({
      connection: { kind: "key", options: { agent: "claude" } },
    });
    expect(parseBench(["--model", "qwen3", "--guided", "--thinking", "none"])).toMatchObject({
      connection: {
        name: "Patina's agent with qwen3, guided, thinking: none",
        options: { model: "qwen3", guided: "yes", thinking: "none" },
      },
    });
    expect(() => parseBench(["--agent", "codex", "--guided"])).toThrow("--guided is for Patina's own agent");
    expect(() => parseBench(["reviewer", "--model", "m", "--guided"])).toThrow("takes no --guided");
    expect(parseBench(["compare", "a", "b"])).toEqual({ kind: "compare", runs: ["a", "b"] });
    expect(parseBench(["report", "a"])).toEqual({ kind: "report", run: "a" });
    expect(parseBench(["--resume", "a", "--max-cost", "3"])).toEqual({ kind: "resume", run: "a", maxCostUsd: 3 });
  });

  test.each([
    [[], "Name the model"],
    [["--provider", "anthropic", "--model", "claude-sonnet-5-6"], "the most that this run may spend"],
    [["--agent", "claude", "--model", "claude-sonnet-5-6"], "the most that this run may spend"],
    [["--agent", "claude", "--max-cost", "1"], "Name the model for Claude Code"],
    [["--provider", "openai", "--model", "unheard-of", "--max-cost", "1"], "doesn't know the price"],
    [["--provider", "nobody", "--model", "x"], 'no provider "nobody"'],
    [["--model", "qwen3", "--max-cost", "1"], "for a cloud model"],
    [["--agent", "codex", "--max-cost", "1"], "can't set a cost limit for Codex"],
    [["--agent", "codex", "--model", "x"], "can't set Codex's model"],
    [["--agent", "codex", "--url", "http://x"], "--url is for Patina's own agent"],
    [["--agent", "opencode"], "nobody has confirmed"],
    [["--agent", "gemini"], "nobody has confirmed"],
    [["--agent", "copilot"], "nobody has confirmed"],
    [["--agent", "other"], "doesn't know the agent"],
    [["--model", "qwen3", "--repeat", "0"], "whole number"],
    [["--model", "qwen3", "--minutes", "0"], "more than 0"],
    [["--model", "qwen3", "--max-cost", "free"], "amount in US dollars"],
    [["compare", "a"], "needs two runs"],
    [["report"], "needs one run"],
    [["compare", "a", "b", "--model", "x"], "takes no --model"],
    [["--resume", "a", "--model", "x"], "takes no --model"],
    [["everything"], 'no "patina bench everything"'],
  ])("refuses %j", (args, words) => {
    expect(() => parseBench(args)).toThrow(words);
    expect(() => parseBench(args)).toThrow(UsageError);
  });
});

describe("Patina's judgement", () => {
  test("a part that passes what can be checked is built again, finer, and never called solved", async () => {
    const seen: BuildParams[] = [];
    const path = await project({ "model/Part.cs": "// part\n", "params.json": '{"Plate": 6}' });
    const judged = await judgeWith(standInBuild(outcomeOf, seen))(shelf, path, join(folder, "final"), signal());
    expect(judged).toMatchObject({
      kind: "built",
      voxelSizeMm: 0.25,
      passed: false,
      passedChecked: true,
      confirmation: { outcome: "confirmed", voxelSizeMm: 0.125 },
    });
    expect(seen.map((it) => [it.voxelSizeMm, it.limits.timeSeconds, it.parameters])).toEqual([
      [0.25, 120, { Plate: 6 }],
      [0.125, 600, { Plate: 6 }],
    ]);
    // Up to half of the computer's memory, and never less than usual.
    expect(seen[0]?.limits.memoryMb).toBe(4096);
    expect(seen[1]?.limits.memoryMb).toBe(Math.max(4096, Math.floor(totalmem() / 2 ** 21)));
    // In Patina's own folders, not in the one that the agent could still change.
    expect(seen.every((it) => !it.modelPath.startsWith(path))).toBe(true);
    expect(await readFile(join(folder, "final", "model", "Part.cs"), "utf8")).toBe("// part\n");
  });

  test("a pass that was simulated on larger voxels than its build is confirmed with half of both", async () => {
    const seen: BuildParams[] = [];
    const good = (decide = outcomeOf) => standInBuild(decide, seen);
    // The overhang is only sure at 0.125 mm, and the load is then still simulated at up to 0.25 mm.
    const refined =
      (build: typeof runBuild): typeof runBuild =>
      async (params, ...rest) => {
        const built = await build(params, ...rest);
        const checks = built.result.checks.map((it) => ({
          ...it,
          voxelSizeMm: it.requirement.load
            ? (params.largestSimulationVoxelMm ?? params.voxelSizeMm)
            : params.voxelSizeMm,
          ...(params.voxelSizeMm > 0.125 && it.requirement.check === "overhang_angle"
            ? { outcome: "inconclusive" as const, finerVoxelSizeMm: 0.125 }
            : {}),
        }));
        return { ...built, result: { ...built.result, checks } };
      };
    const sizes = () => seen.splice(0).map((it) => [it.voxelSizeMm, it.largestSimulationVoxelMm]);
    await judgeWith(refined(good()))(shelf, await project(), join(folder, "a"), signal());
    expect(sizes()).toEqual([
      [0.25, undefined],
      [0.125, 0.25],
      [0.0625, 0.0625], // No load passed, so none is simulated.
    ]);
    await judgeWith(refined(good(() => "pass")))(shelf, await project(), join(folder, "b"), signal());
    expect(sizes()).toEqual([
      [0.25, undefined],
      [0.125, 0.25],
      [0.0625, 0.125],
    ]);
  });

  test("only what passed is checked again, and nothing else is called confirmed", async () => {
    const seen: BuildParams[] = [];
    const simulated = standInBuild((check) => (check === "safety_factor" ? "inconclusive" : "pass"), seen);
    const judged = await judgeWith(simulated)(shelf, await project(), join(folder, "a"), signal());
    const asked = seen.map((it) => it.requirements?.list.map((one) => one.check) ?? []);
    expect(asked[0]).toContain("safety_factor");
    expect(asked[1]).toEqual(asked[0]?.filter((check) => check !== "safety_factor") ?? []);
    const { confirmation } = judged as { confirmation?: { outcome: string; explanation: string } };
    expect(confirmation).toMatchObject({ outcome: "confirmed", explanation: `Passed again: ${asked[1]?.join(", ")}.` });
  });

  test("when half the size needs too much, a size in between is tried, and said", async () => {
    const good = standInBuild(() => "pass");
    const sizes: number[] = [];
    const limited =
      (least: number, kind = "out_of_memory"): typeof runBuild =>
      async (params, ...rest) => {
        sizes.push(params.voxelSizeMm);
        if (params.voxelSizeMm < least) throw new PatinaError({ message: "Too much.", data: { kind } as never });
        return good(params, ...rest);
      };
    const judge = async (build: typeof runBuild, name: string) => {
      sizes.length = 0;
      return judgeWith(build)(shelf, await project(), join(folder, name), signal());
    };
    expect(await judge(limited(0.15), "a")).toMatchObject({
      confirmation: {
        outcome: "confirmed",
        voxelSizeMm: 0.175,
        explanation: expect.stringMatching(/^Passed again: .*With 0.125 mm voxels there was no answer: Too much\.$/),
      },
    });
    expect(sizes).toEqual([0.25, 0.125, 0.175]);
    expect(await judge(limited(0.2, "timed_out"), "b")).toMatchObject({
      confirmation: { outcome: "not_confirmed", voxelSizeMm: 0.175 },
    });
    // A model that can't be built finer for another reason gets no second chance.
    expect(await judge(limited(0.15, "model_error"), "c")).toMatchObject({
      confirmation: { outcome: "not_confirmed", voxelSizeMm: 0.125 },
    });
    expect(sizes).toEqual([0.25, 0.125]);
  });

  test("a simulation that needs too much is tried in between, and a doubt isn't", async () => {
    const passes = standInBuild(() => "pass");
    const doubts =
      (values: number[], ranOut?: true, check = "safety_factor"): typeof runBuild =>
      async (params, ...rest) => {
        const built = await passes(params, ...rest);
        const checks = built.result.checks.map((it) =>
          params.voxelSizeMm < 0.15 && it.requirement.check === check
            ? { ...it, outcome: "inconclusive" as const, values, ...(ranOut ? { ranOut } : {}) }
            : it,
        );
        return { ...built, result: { ...built.result, checks } };
      };
    const judge = async (build: typeof runBuild, name: string) =>
      judgeWith(build)(shelf, await project(), join(folder, name), signal());
    expect(await judge(doubts([], true), "a")).toMatchObject({
      confirmation: { outcome: "confirmed", voxelSizeMm: 0.175 },
    });
    // It has a number with half the size, so larger voxels must not hide what that said.
    expect(await judge(doubts([2.05]), "b")).toMatchObject({
      confirmation: { outcome: "not_confirmed", voxelSizeMm: 0.125 },
    });
    // No number for another reason, such as a region outside its limits.
    expect(await judge(doubts([]), "c")).toMatchObject({
      confirmation: { outcome: "not_confirmed", voxelSizeMm: 0.125 },
    });
    // Other checks can run out of time too, such as following fluids.
    expect(await judge(doubts([], true, "mass"), "d")).toMatchObject({
      confirmation: { outcome: "confirmed", voxelSizeMm: 0.175 },
    });
  });

  test("solved needs every requirement, and a finer build can still overturn it", async () => {
    const all = await judgeWith(standInBuild(() => "pass"))(shelf, await project(), join(folder, "a"), signal());
    expect(all).toMatchObject({ passed: true, passedChecked: true, confirmation: { outcome: "confirmed" } });
    const turns = standInBuild((check, size) => (check === "mass" && size < 0.25 ? "fail" : outcomeOf(check)));
    expect(await judgeWith(turns)(shelf, await project(), join(folder, "b"), signal())).toMatchObject({
      passedChecked: true,
      confirmation: { outcome: "false_pass", explanation: "mass: Measured at 0.125 mm." },
    });
  });

  test("a finer build that can't tell, or fails, confirms nothing", async () => {
    const unsure = standInBuild((check, size) => (check === "mass" && size < 0.25 ? "inconclusive" : outcomeOf(check)));
    const judged = await judgeWith(unsure)(shelf, await project(), join(folder, "a"), signal());
    expect(judged).toMatchObject({ confirmation: { outcome: "not_confirmed" } });
    const good = standInBuild();
    const breaks: typeof runBuild = async (params, ...rest) => {
      if (params.voxelSizeMm < 0.25)
        throw new PatinaError({ message: "Out of memory.", data: { kind: "out_of_memory" } as never });
      return good(params, ...rest);
    };
    expect(await judgeWith(breaks)(shelf, await project(), join(folder, "b"), signal())).toMatchObject({
      passedChecked: true,
      confirmation: { outcome: "not_confirmed", explanation: expect.stringContaining("Out of memory.") },
    });
    expect(confirm([{ outcome: "pass" } as RequirementResult], [], 0.1).outcome).toBe("not_confirmed");
  });

  test("a simulated check that couldn't decide doesn't hide what the others say", async () => {
    const simulated = standInBuild((check) => (check === "safety_factor" ? "inconclusive" : "pass"));
    expect(await judgeWith(simulated)(shelf, await project(), join(folder, "a"), signal())).toMatchObject({
      passed: false,
      passedChecked: true,
      confirmation: { outcome: "confirmed" },
    });
    // Unless it says that the design has to settle it, such as a number too close to its limit.
    expect(isUnchecked({ outcome: "inconclusive", requirement: { check: "safety_factor" } })).toBe(true);
    // Patina can't pass or fail it yet, whatever the design is like.
    expect(isUnchecked({ outcome: "inconclusive", requirement: { check: "heat_transfer" } })).toBe(true);
    expect(isUnchecked({ outcome: "inconclusive", requirement: { check: "max_stress", heated: true } })).toBe(true);
    expect(
      isUnchecked({ outcome: "inconclusive", because: "undecided", requirement: { check: "heat_transfer" } }),
    ).toBe(true);
    expect(isUnchecked({ outcome: "inconclusive", because: "close", requirement: { check: "safety_factor" } })).toBe(
      false,
    );
    const unsure = standInBuild((check) => (check === "mass" ? "inconclusive" : outcomeOf(check)));
    expect(await judgeWith(unsure)(shelf, await project(), join(folder, "b"), signal())).toMatchObject({
      passedChecked: false,
    });
  });

  test("a failed check isn't built again", async () => {
    const seen: BuildParams[] = [];
    const build = standInBuild((check) => (check === "mass" ? "fail" : outcomeOf(check)), seen);
    const judged = await judgeWith(build)(shelf, await project(), join(folder, "final"), signal());
    expect(judged).toMatchObject({ passed: false, passedChecked: false });
    expect(judged).not.toHaveProperty("confirmation");
    expect(seen).toHaveLength(1);
  });

  test("a try doesn't count once its requirements were changed, by whatever means", async () => {
    const path = await project({ "model/Part.cs": "// part\n", "requirements.yaml": "requirements: []\n" });
    const never: typeof runBuild = () => Promise.reject(new Error("It was built."));
    // Even with an approval in the project's own history.
    await new RequirementsStore(path).approveAsIs({ approvedBy: "x", shownTextHash: hashText("requirements: []\n") });
    const judged = await judgeWith(never)(shelf, path, join(folder, "final"), signal());
    expect(judged.kind).toBe("requirements_changed");
    await rm(join(path, "requirements.yaml"));
    expect((await judgeWith(never)(shelf, path, join(folder, "final"), signal())).kind).toBe("requirements_changed");
  });

  test("limits that the agent wrote don't reach Patina's own build", async () => {
    const seen: BuildParams[] = [];
    const path = await project({ "model/Part.cs": "// part\n", "patina.yaml": "limits:\n  time_seconds: 9999\n" });
    await judgeWith(standInBuild(outcomeOf, seen))(shelf, path, join(folder, "final"), signal());
    expect(seen[0]?.limits.timeSeconds).toBe(120);
  });

  test("says when there is no model, or it doesn't build, and throws when Patina itself failed", async () => {
    const judge = (kind: string) =>
      judgeWith(() => Promise.reject(new PatinaError({ message: "No.", data: { kind } as never })));
    const empty = await judge("compile")(shelf, await project({}), join(folder, "final"), signal());
    expect(empty).toMatchObject({
      kind: "no_model",
      message: expect.stringContaining("There is no model in the project"),
    });
    const path = await project();
    expect(await judge("compile")(shelf, path, join(folder, "a"), signal())).toEqual({
      kind: "not_built",
      message: "No.",
    });
    // The problem's requirements name regions, and marking them is the agent's work.
    expect((await judge("missing_region")(shelf, path, join(folder, "d"), signal())).kind).toBe("not_built");
    await expect(judge("sandbox_unavailable")(shelf, path, join(folder, "b"), signal())).rejects.toThrow("No.");
    const user = new AbortController();
    user.abort();
    await expect(judge("compile")(shelf, path, join(folder, "c"), user.signal)).rejects.toThrow("aborted");
  });

  test("a crash of Patina's own worker isn't held against the model", async () => {
    const dead: typeof runBuild = () => Promise.reject(new PatinaError({ message: "The geometry worker stopped." }));
    await expect(judgeWith(dead)(shelf, await project(), join(folder, "a"), signal())).rejects.toThrow("stopped");
    const good = standInBuild();
    const later: typeof runBuild = (params, ...rest) =>
      params.voxelSizeMm < 0.25 ? dead(params, ...rest) : good(params, ...rest);
    // The first result stands, but nothing confirms it.
    expect(await judgeWith(later)(shelf, await project(), join(folder, "b"), signal())).toMatchObject({
      passedChecked: true,
      confirmation: { outcome: "not_confirmed" },
    });
  });

  test("odd files from an agent fail its own try, not the run", async () => {
    const path = await project();
    await mkdir(join(path, "params.json"));
    expect((await judgeWith(standInBuild())(shelf, path, join(folder, "a"), signal())).kind).toBe("not_built");
    await rm(join(path, "model"), { recursive: true });
    await writeFile(join(path, "model"), "a file");
    expect((await judgeWith(standInBuild())(shelf, path, join(folder, "b"), signal())).kind).toBe("no_model");
  });

  test.skipIf(!canLinkFiles)("never follows a link", async () => {
    const path = await project({});
    await writeFile(join(folder, "Secret.cs"), "// secret\n");
    await symlink(join(folder, "Secret.cs"), join(path, "model", "Part.cs"));
    const judged = await judgeWith(standInBuild())(shelf, path, join(folder, "final"), signal());
    // A linked file isn't even listed as a model.
    expect(judged).toMatchObject({ kind: "no_model", message: expect.stringContaining("There is no model") });
    expect(existsSync(join(folder, "final"))).toBe(false);
  });

  test("never follows a linked folder", async () => {
    const path = await project({});
    await mkdir(join(folder, "elsewhere"));
    await writeFile(join(folder, "elsewhere", "Part.cs"), "// secret\n");
    await rm(join(path, "model"), { recursive: true });
    await symlink(join(folder, "elsewhere"), join(path, "model"), "junction"); // Windows allows these to anyone.
    const judged = await judgeWith(standInBuild())(shelf, path, join(folder, "final"), signal());
    expect(judged).toEqual({ kind: "no_model", message: "model is a link, which Patina won't follow." });
    expect(existsSync(join(folder, "final"))).toBe(false);
  });
});

describe("recording checks", () => {
  test("keeps the model, the values and the results of each, also when it doesn't build", async () => {
    const path = await project({ "model/Part.cs": "// one\n", "params.json": '{"Plate": 6, "Wall": 2}' });
    await new RequirementsStore(path).approveAsIs({ approvedBy: "x", shownTextHash: hashText(shelf.requirements) });
    const checks = join(folder, "checks");
    await mkdir(checks);
    const core = recordChecks(projectCore(path, standInBuild()), path, checks);
    await core.check({ voxelSizeMm: 0.5, parameters: { Wall: 3 } }, () => {}, signal());
    const broken: Core = { ...core, check: async () => ({ ok: false, message: "CS1002", kind: "compile", codes: [] }) };
    await writeFile(join(path, "model/Part.cs"), "// two\n");
    await recordChecks(broken, path, checks).check({ voxelSizeMm: 0.5, parameters: {} }, () => {}, signal());
    expect(readdirSync(checks).sort()).toEqual(["0001.cs", "0001.json", "0002.cs", "0002.json"]);
    const [one, two] = await Promise.all(["0001", "0002"].map((it) => Bun.file(join(checks, `${it}.json`)).json()));
    expect(one).toMatchObject({ ok: true, voxelSizeMm: 0.5, parameters: { Plate: 6, Wall: 3 } });
    expect(one.results).toHaveLength(6);
    expect(two).toMatchObject({ ok: false, kind: "compile", problem: "CS1002" });
    expect(await readFile(join(checks, "0002.cs"), "utf8")).toBe("// two\n");
  });
});

describe("agents", () => {
  const task = async (more: Partial<Task> = {}): Promise<Task & { logged: Record<string, unknown>[] }> => {
    const [checksFolder, scratch] = [join(folder, "checks"), join(folder, "scratch")];
    await mkdir(checksFolder);
    await mkdir(scratch);
    const logged: Record<string, unknown>[] = [];
    return {
      project: await project({}),
      prompt: "Design it.\nPlease.",
      checksFolder,
      scratch,
      signal: signal(),
      budgetUsd: undefined,
      log: (entry) => logged.push(entry as Record<string, unknown>),
      logged,
      ...more,
    };
  };

  test("the list of tools is the server's own", async () => {
    const tools = await openTools(await project(), projectCore(folder), () => {});
    expect(tools.specs.map((it) => it.name).sort()).toEqual(TOOLS);
    await tools.close();
  });

  test("allows one of Patina's tools, once, and nothing else", () => {
    const options = [
      { id: "always", name: "Always", kind: "allow_always" as const },
      { id: "once", name: "Once", kind: "allow_once" as const },
    ];
    for (const title of ["patina: build", "patina_build", "mcp__patina__build", "patina/build", "patina.build"])
      expect(answerFor({ title, options })).toBe("once");
    for (const title of ["whoami", "build", "patina: approve", "patina: build && rm -rf /", "x patina_build", "Patina"])
      expect(answerFor({ title, options })).toBeUndefined();
    expect(answerFor({ title: "patina: build", kind: "execute", options })).toBeUndefined();
    expect(answerFor({ title: "patina: build", options: options.slice(0, 1) })).toBeUndefined();
    expect(isPatinaTool("patina: build\nwhoami")).toBe(false);
    // Codex calls every step "execute", and names the tool apart from the title.
    const codex = (server: string, name: string, title = "patina: build") =>
      answerFor({ title, kind: "execute", tool: { server, name }, options });
    expect(codex("patina", "write_model")).toBe("once");
    expect(codex("patina", "approve")).toBeUndefined();
    expect(codex("other", "write_model")).toBeUndefined();
    expect(codex("patina", "build; whoami")).toBeUndefined();
  });

  test("Patina's own agent works through the tools, with the run's budget", async () => {
    const replies: Reply[] = [
      {
        text: "Writing.",
        toolCalls: [{ id: "1", name: "write_model", input: { file: "Part.cs", code: "// by the model\n" } }],
        usage: { inputTokens: 5, outputTokens: 5, costUsd: 0.5 },
      },
      {
        text: "Checking.",
        toolCalls: [{ id: "2", name: "check", input: {} }],
        usage: { inputTokens: 5, outputTokens: 5, costUsd: 0.5 },
      },
    ];
    const model: Model = { name: "stand-in", generate: async () => replies.shift() as Reply };
    const it = await task({ budgetUsd: 1.2 });
    await new RequirementsStore(it.project).approveAsIs({
      approvedBy: "x",
      shownTextHash: hashText(shelf.requirements),
    });
    const worked = await builtInAgent(model, (path) => projectCore(path, standInBuild())).work(it);
    expect(worked).toMatchObject({
      ended: { kind: "cost" },
      tokens: { inputTokens: 10, outputTokens: 10 },
      costUsd: 1,
    });
    expect(readdirSync(it.checksFolder).sort()).toEqual(["0001.cs", "0001.json"]);
    expect(it.logged.map((entry) => entry.type)).toContain("result");
  });

  test("a run can keep the simulation from every agent, and says so", async () => {
    const seen: BuildParams[] = [];
    const replies: Reply[] = [
      { text: "", toolCalls: [{ id: "1", name: "check", input: {} }], usage: { inputTokens: 1, outputTokens: 1 } },
      { text: "Done.", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } },
    ];
    const model: Model = { name: "stand-in", generate: async () => replies.shift() as Reply };
    const it = await task({ withoutSimulation: true });
    const { requirements: text } = shelf;
    await writeFile(join(it.project, "model", "Part.cs"), "// part\n");
    await new RequirementsStore(it.project).approveAsIs({ approvedBy: "x", shownTextHash: hashText(text) });
    await builtInAgent(model, (path, _build, _worker, without) =>
      projectCore(path, standInBuild(outcomeOf, seen), undefined, without),
    ).work(it);
    expect(text).toContain("safety_factor");
    expect(seen[0]?.requirements?.list.map((asked) => asked.check)).not.toContain("safety_factor");

    const { project, checksFolder } = it;
    expect(toolsFor({ project, checksFolder, withoutSimulation: true })).toContain("--without-simulation");
    expect(toolsFor({ project, checksFolder })).not.toContain("--without-simulation");
    expect(parseBench(["--model", "m", "--without-simulation"])).toMatchObject({ withoutSimulation: true });
    expect(parseBench(["--model", "m"])).toMatchObject({ withoutSimulation: false });
    expect(() => parseBench(["reviewer", "--model", "m", "--without-simulation"])).toThrow(UsageError);
  });

  test("a first request that fails costs nothing", async () => {
    const down: Model = { name: "stand-in", generate: () => Promise.reject(new Error("429")) };
    const worked = await builtInAgent(down).work(await task({ budgetUsd: 5 }));
    expect(worked).toMatchObject({ ended: { kind: "error" }, costUsd: 0 });
  });

  test("Patina's own agent never makes up a cost", async () => {
    const reply = { text: "I can't.", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
    const worked = await builtInAgent({ name: "stand-in", generate: async () => reply }).work(await task());
    expect(worked).toMatchObject({ ended: { kind: "finished" } });
    expect(worked.costUsd).toBeUndefined();
  });

  const testAgent = (...flags: string[]): FoundAgent => ({
    id: "codex",
    name: "Codex",
    command: "codex-acp",
    path: bun,
    args: [join(root, "packages/acp/src/test-agent.ts"), ...flags],
    signIn: 'run "codex login"',
  });

  test("an agent over ACP gets Patina's tools, and is refused its own", async () => {
    const it = await task();
    const worked = await acpAgent(testAgent("--design")).work(it);
    expect(worked).toEqual({ ended: { kind: "finished" }, costUsd: 0.25, ownTools: 1 });
    expect(it.logged.filter((entry) => entry.type === "permission")).toMatchObject([
      { title: "whoami", allowed: false },
      { title: "patina: write_model", allowed: true },
    ]);
    expect(it.logged).toContainEqual({
      type: "text",
      text: '[{"outcome":"selected","optionId":"no"},{"outcome":"selected","optionId":"yes"}]',
    });
    expect(await readFile(join(it.project, "model", "Part.cs"), "utf8")).toBe("// by the test agent\n");
    // The project isn't approved here, so the check says so instead of building. It is recorded all the same.
    expect(await Bun.file(join(it.checksFolder, "0001.json")).json()).toMatchObject({ ok: false, kind: "unapproved" });
  }, 30_000);

  test("an agent over ACP that needs a sign-in or fails ends in an error", async () => {
    const it = await task();
    expect((await acpAgent(testAgent("--auth")).work(it)).ended).toMatchObject({
      kind: "error",
      message: expect.stringContaining("needs you to sign in"),
    });
    const failed = await acpAgent(testAgent()).work({ ...it, prompt: "fail" });
    expect(failed.ended).toMatchObject({ kind: "error", message: expect.stringContaining("overloaded") });
    const limit = AbortSignal.timeout(1500);
    expect((await acpAgent(testAgent()).work({ ...it, prompt: "wait", signal: limit })).ended).toEqual({
      kind: "stopped",
    });
  }, 30_000);

  const claude = (model: string) => claudeAgent([bun, join(import.meta.dir, "test-claude.ts")], model, 300);

  test("Claude Code gets only Patina's tools, an empty settings folder and the budget", async () => {
    const it = await task({ budgetUsd: 1.5 });
    const worked = await claude("good").work(it);
    expect(worked).toEqual({
      ended: { kind: "finished" },
      costUsd: 0.4,
      tokens: { inputTokens: 110, outputTokens: 5 },
      ownTools: 1,
    });
    const [first = {}] = it.logged;
    const { args, prompt, settings } = first.test as {
      args: string[];
      prompt: string;
      settings: string;
    };
    expect(prompt).toBe(it.prompt);
    expect(settings).toBe(it.scratch);
    expect(args).toContain("--bare");
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("mcp__patina");
    expect(args[args.indexOf("--max-budget-usd") + 1]).toBe("1.5");
    expect(args[args.indexOf("--append-system-prompt") + 1]).toStartWith("\n# Designing parts with Patina");
    expect(readdirSync(it.checksFolder).sort()).toEqual(["0001.cs", "0001.json"]);
    expect(it.logged).toContainEqual({ type: "unreadable", text: "This line isn't JSON." });
  }, 30_000);

  test("Claude Code's failures aren't taken for its work", async () => {
    const it = await task();
    expect((await claude("busy").work(it)).ended).toEqual({ kind: "error", message: "The API is overloaded." });
    expect((await claude("poor").work(it)).ended).toEqual({ kind: "cost", message: "Reached maximum budget ($1)" });
    const silent = await claude("silent").work(it);
    expect(silent.ended).toEqual({
      kind: "error",
      message: "Claude Code stopped with exit code 3. Something went wrong.",
    });
    expect(silent.costUsd).toBeUndefined();
    expect((await claude("untooled").work(it)).ended.message).toBe("Claude Code couldn't start Patina's tools.");
    // Neither asked a model anything, so neither may use up the budget.
    expect((await claude("untooled").work(it)).costUsd).toBe(0);
    // Asked to stop, it still says what it cost. When it doesn't stop, nobody knows.
    const slow = await claude("slow").work({ ...it, signal: AbortSignal.timeout(1500) });
    expect(slow).toMatchObject({ ended: { kind: "stopped" }, costUsd: 0.7 });
    const stuck = await claude("stuck").work({ ...it, signal: AbortSignal.timeout(1500) });
    expect(stuck.ended).toEqual({ kind: "stopped" });
    expect(stuck.costUsd).toBeUndefined();
    const missing = await claudeAgent([join(folder, "nothing")], "x").work(it);
    expect(missing).toMatchObject({ ended: { kind: "error" }, costUsd: 0 });
  }, 30_000);

  test("without a budget Claude Code gets no limit of ours, and a blank key isn't a key", () => {
    const args = claudeArguments({ project: "/p", checksFolder: "/c", budgetUsd: undefined }, "m");
    expect(args).not.toContain("--max-budget-usd");
    expect(hasAnthropicKey({ ANTHROPIC_API_KEY: " " })).toBe(false);
    expect(hasAnthropicKey({ ANTHROPIC_API_KEY: "x" })).toBe(true);
  });
});

test("the source changes with every change to the code, and with nothing else", async () => {
  const git = async (...args: string[]) => {
    const who = ["-c", "user.name=x", "-c", "user.email=x@example.com", "-c", "commit.gpgsign=false"];
    const running = Bun.spawn(["git", ...who, ...args], { cwd: folder, stdout: "ignore", stderr: "ignore" });
    expect(await running.exited).toBe(0);
  };
  const write = async (name: string, text: string) => {
    await mkdir(join(folder, name, ".."), { recursive: true });
    await writeFile(join(folder, name), text);
  };
  const files = ["packages/a.ts", "worker/a", "sandbox/a", "bench/problems/a", "package.json", "bun.lock"];
  for (const name of files) await write(name, "x\n");
  await git("init", "-q");
  await git("add", ".");
  await git("commit", "-q", "-m", "one");
  const clean = await sourceOf(folder);
  expect(clean).toMatch(/^[0-9a-f]{12}$/);
  // A run that is kept in the repository doesn't stop itself from being carried on.
  await write("bench/my-run/run.json", "{}");
  expect(await sourceOf(folder)).toBe(clean);
  const seen = new Set([clean]);
  for (const [name, text] of [
    ["packages/a.ts", "two\n"],
    ["packages/a.ts", "three\n"],
    ["packages/new.ts", "one\n"],
    ["packages/new.ts", "two\n"],
  ] as const) {
    await write(name, text);
    seen.add(await sourceOf(folder));
  }
  expect(seen.size).toBe(5);
}, 30_000);

describe("a whole run", () => {
  let shown: string;
  let errors: string[];
  let spy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    shown = "";
    errors = [];
    spy = spyOn(console, "error").mockImplementation((text) => {
      errors.push(String(text));
    });
  });
  afterEach(() => spy.mockRestore());

  const model: Model = {
    name: "stand-in",
    generate: async ({ messages }) =>
      messages.some((it) => it.role === "tool")
        ? { text: "Every requirement passes!", toolCalls: [], usage: { inputTokens: 5, outputTokens: 5 } }
        : {
            text: "Writing.",
            toolCalls: [{ id: "1", name: "write_model", input: { file: "Part.cs", code: "// part\n" } }],
            usage: { inputTokens: 5, outputTokens: 5 },
          },
  };
  const deps = (more: Partial<BenchDeps> = {}): BenchDeps => ({
    write: (text) => {
      shown += text;
    },
    problems: async () => real,
    runs: join(folder, "runs"),
    prepare: async () => ({ PicoGK: "2.4.1" }),
    source: async () => "abc",
    model: async () => model,
    findAgents: () => [],
    findClaude: () => null,
    hasKey: () => false,
    judge: judgeWith(standInBuild()),
    now: () => new Date("2026-12-28T15:30:00Z"),
    ...more,
  });

  test("measures the reviewer without building anything, and keeps the answers", async () => {
    const asked: Parameters<Model["generate"]>[0][] = [];
    const observant: Model = {
      name: "stand-in",
      generate: async (request) => {
        asked.push(request);
        const text = JSON.stringify({ concerns: [{ kind: "material", about: "PETG", reason: "Not PLA." }] });
        return { text, toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const out = join(folder, "reviewer");
    const noBuilds = () => Promise.reject(new Error("built"));
    const args = ["reviewer", "--model", "x", "--problem", "01", "--out", out];
    const with01 = deps({ model: async () => observant, prepare: noBuilds, judge: noBuilds });
    expect(await runBenchCommand(args, with01)).toBe(0);
    expect(asked).toHaveLength(4);
    expect(asked[2]?.messages[0]).toMatchObject({
      text: expect.stringMatching(/petg-fdm: .*\n.*density: 1\.\d+ g\/cm3/),
    });
    expect(shown).toMatch(/Another material +\| 1 of 1/);
    expect(await readFile(join(out, "report.md"), "utf8")).toMatch(/All of them +\| 1 of 3/);
    expect(JSON.parse(await readFile(join(out, "reviewer.json"), "utf8")).results).toHaveLength(4);
    expect(await runBenchCommand(args, with01)).toBe(1);
    expect(() => parseBench(["reviewer", "--agent", "codex"])).toThrow("takes no --agent");
    asked.length = 0;
    const exchanger = ["reviewer", "--model", "x", "--problem", "01", "--problem", "11", "--out", join(folder, "none")];
    expect(await runBenchCommand(exchanger, with01)).toBe(1);
    expect(asked).toHaveLength(0);
    expect(() => parseBench(["reviewer", "--provider", "chatgpt", "--model", "x"])).toThrow();
    expect(() => parseBench(["reviewer", "--provider", "anthropic", "--model", "claude-sonnet-5-6"])).toThrow(
      "Give the most that this run may spend",
    );
  });

  test("runs, reports, and compares with itself", async () => {
    expect(await runBenchCommand(["--model", "qwen3:8b", "--problem", "1", "--problem", "9"], deps())).toBe(0);
    expect(readdirSync(join(folder, "runs"))).toEqual(["2026-12-28-1530-qwen3-8b"]);
    expect(shown).toContain("2 tries, up to 30 minutes each");
    expect(shown).toMatch(/\| Solved +\| 0 of 1 /);
    // What the model said doesn't count.
    expect(shown).not.toContain("Every requirement passes!");
    const run = await RunStore.open(join(folder, "runs", "2026-12-28-1530-qwen3-8b"));
    expect(run.run).toMatchObject({ limits: { attempts: 10 }, setup: { Instructions: expect.any(String) } });
    expect((await run.tries())[0]?.judged).toMatchObject({ kind: "built", passed: false, passedChecked: true });
    shown = "";
    expect(await runBenchCommand(["report", "2026-12-28-1530-qwen3-8b"], deps())).toBe(0);
    expect(shown).toStartWith("# Benchmark of Patina's agent with qwen3:8b");
    shown = "";
    expect(await runBenchCommand(["compare", "2026-12-28-1530-qwen3-8b", run.folder], deps())).toBe(0);
    expect(shown).toMatch(/\| Solved +\| 0 of 1 +\| 0 of 1 /);
    // A run is never written over.
    expect(await runBenchCommand(["--model", "qwen3:8b", "--problem", "1"], deps())).toBe(1);
    expect(errors.join()).toContain("already a run");
  });

  test("carries on with a run, but not once Patina or a problem changed", async () => {
    const broken = deps({
      agent: async () => ({
        work: async () => {
          throw new Error("No connection.");
        },
      }),
    });
    expect(await runBenchCommand(["--model", "m", "--problem", "1", "--problem", "2"], broken)).toBe(1);
    expect(shown).toContain("Carry on with: patina bench --resume");
    const name = "2026-12-28-1530-m";
    expect(await runBenchCommand(["--resume", name], deps({ prepare: async () => ({ PicoGK: "2.5.0" }) }))).toBe(1);
    expect(errors.pop()).toContain("PicoGK changed since this run started, from 2.4.1 to 2.5.0");
    const changed = async () => real.map((it) => ({ ...it, sha256: "other" }));
    expect(await runBenchCommand(["--resume", name], deps({ problems: changed }))).toBe(1);
    expect(errors.pop()).toContain("The problem 01-shelf-bracket changed");
    expect(await runBenchCommand(["--resume", name], deps())).toBe(0);
    shown = "";
    expect(await runBenchCommand(["--resume", name], deps())).toBe(0);
    expect(shown).toContain("This run is finished");
  });

  test("starts nothing when Patina can't build, or something is missing", async () => {
    const none = async () => {
      throw new PatinaError({ message: "No sandbox here." });
    };
    const never = async () => {
      throw new Error("The model was opened.");
    };
    expect(await runBenchCommand(["--model", "m"], deps({ prepare: none, model: never }))).toBe(1);
    expect(errors.pop()).toContain("No sandbox");
    expect(await runBenchCommand(["--agent", "codex"], deps())).toBe(1);
    expect(errors.pop()).toContain("codex-acp");
    const claude = ["--agent", "claude", "--model", "claude-sonnet-5-6", "--max-cost", "1"];
    expect(await runBenchCommand(claude, deps())).toBe(1);
    expect(errors.pop()).toContain("isn't installed");
    expect(await runBenchCommand(claude, deps({ findClaude: () => "/bin/claude" }))).toBe(1);
    expect(errors.pop()).toContain("never with your Claude plan");
    const keyless = deps({ model: async (options) => (await openModel(options, memorySecrets())).model });
    const cloud = ["--provider", "anthropic", "--model", "claude-sonnet-5-6", "--max-cost", "1"];
    await expect(runBenchCommand(cloud, keyless)).rejects.toThrow("no Anthropic key yet");
    await expect(runBenchCommand(["--model", "m", "--problem", "77"], deps())).rejects.toThrow('no problem "77"');
    expect(existsSync(join(folder, "runs"))).toBe(false);
  });
});
