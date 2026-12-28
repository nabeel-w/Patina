// The best design so far, and that an agent refining a design can't change what it has to meet (#89). It uses a stand-in
// for the build, so it runs without the geometry worker.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTools } from "@patina/agent";
import type { BuildParams, RequirementResult } from "@patina/protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import { type BestDesign, pickBest } from "./best.ts";
import type { runBuild } from "./build.ts";
import { projectCore } from "./mcp.ts";
import { ProjectVersions } from "./versions.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-best-"));
  await mkdir(join(folder, "model"));
  await model(100);
  await approve(ASKED);
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const ASKED = `material: alsi10mg-lpbf-as-built
loads:
  - { name: shelf, region: top, force: [0, 0, -100], unit: N }
supports:
  - { region: back, fixed: all }
regions:
  - { region: top, min_area_mm2: 2100, within_mm: [[0, 0, 50], [60, 40, 50]] }
requirements:
  - { check: mass, max: 120, unit: g }
  - { check: safety_factor, min: 2, load: shelf }
not_covered: []
`;

const path = (name: string) => join(folder, name);
const model = (grams: number) => writeFile(path("model/Part.cs"), `// ${grams} g\n`);
const now = () => readFile(path("model/Part.cs"), "utf8");
async function approve(text: string) {
  await writeFile(path("requirements.yaml"), text);
  const result = await new RequirementsStore(folder).approveAsIs({ approvedBy: "x", shownTextHash: hashText(text) });
  if (!result.ok) throw new Error(result.problem);
}

/** Weighs what the model says, plus Extra, and gives a safety factor of a fiftieth of it. */
const build =
  (seen: BuildParams[] = []): typeof runBuild =>
  async (params) => {
    seen.push(params);
    const { modelPath, outputFolder, voxelSizeMm, parameters, requirements } = params;
    const extra = parameters.Extra ?? 0;
    const grams = Number(/\d+/.exec(await readFile(modelPath, "utf8"))?.[0]) + extra;
    const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
    await writeFile(stlPath, "solid part");
    const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 60, y: 40, z: 50 } };
    return {
      result: {
        volumeMm3: grams,
        bounds,
        voxelSizeMm,
        parameters: [{ name: "Extra", label: "Extra", default: 0, value: extra }],
        vdbPath,
        stlPath,
        timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
        regions: [
          { name: "top", areaMm2: 2200, wholeAreaMm2: 2400, bounds: { ...bounds, min: { x: 0, y: 0, z: 50 } } },
          { name: "back", areaMm2: 1900, wholeAreaMm2: 2000, bounds: { ...bounds, max: { x: 0, y: 40, z: 50 } } },
        ],
        checks: (requirements?.list ?? []).map((requirement): RequirementResult => {
          const value = requirement.check === "mass" ? grams / 1000 : grams / 50;
          const passes = requirement.check === "mass" ? value <= 0.12 : value >= 2;
          const about = { requirement, values: [value], unit: "", explanation: "", method: "stand-in", voxelSizeMm };
          return { ...about, outcome: passes ? "pass" : "fail" };
        }),
        log: "",
      },
      versions: { protocolVersion: 1, workerVersion: "0", dotnetVersion: "10", picogkVersion: "2.4.1" },
    };
  };

const check = async (
  more: { voxelSizeMm?: number; parameters?: Record<string, number>; core?: typeof projectCore } = {},
) => {
  const result = await (more.core ?? projectCore)(folder, build()).check(
    { voxelSizeMm: more.voxelSizeMm ?? 0.5, parameters: more.parameters ?? {} },
    () => {},
    new AbortController().signal,
  );
  if (!result.ok) throw new Error(result.message);
  return result;
};

describe("the best design so far", () => {
  test("is kept, and an agent can go back to it after a change that made the part worse", async () => {
    await model(110);
    expect((await check({ parameters: { Extra: 5 } })).better).toBeUndefined();
    await model(300);
    await writeFile(path("params.json"), '{ "Extra": 1 }\n');
    expect((await check()).better).toEqual({ summary: "All 2 requirements passed.", voxelSizeMm: 0.5 });

    const back = await projectCore(folder, build()).restoreBest();
    expect(back).toEqual({
      ok: true,
      file: "Part.cs",
      parameters: [{ name: "Extra", value: 5 }],
      summary: "All 2 requirements passed.",
      voxelSizeMm: 0.5,
      replacedIn: ".patina/replaced/1",
    });
    expect(await now()).toBe("// 110 g\n");
    expect(JSON.parse(await readFile(path("params.json"), "utf8"))).toEqual({ Extra: 5 });
    // What was there may have been the user's.
    expect(await readFile(path(".patina/replaced/1/Part.cs"), "utf8")).toBe("// 300 g\n");
    expect(await readFile(path(".patina/replaced/1/params.json"), "utf8")).toContain("1");
    expect(await readFile(path("requirements.yaml"), "utf8")).toBe(ASKED);

    // Asking again changes nothing. Going back a second time doesn't lose what the first one put aside.
    expect(await projectCore(folder, build()).restoreBest()).not.toHaveProperty("replacedIn");
    await model(400);
    expect(await projectCore(folder, build()).restoreBest()).toMatchObject({ replacedIn: ".patina/replaced/2" });
    expect(await readFile(path(".patina/replaced/1/Part.cs"), "utf8")).toBe("// 300 g\n");
    expect(await readFile(path(".patina/replaced/2/Part.cs"), "utf8")).toBe("// 400 g\n");
  });

  test("keeps every C# file it replaces, also when there are too many to build", async () => {
    await check();
    await model(300);
    await writeFile(path("model/Other.cs"), "// mine\n");
    expect(await projectCore(folder, build()).restoreBest()).toMatchObject({ ok: true });
    expect(await now()).toBe("// 100 g\n");
    expect(existsSync(path("model/Other.cs"))).toBe(false);
    expect(await readFile(path(".patina/replaced/1/Part.cs"), "utf8")).toBe("// 300 g\n");
    expect(await readFile(path(".patina/replaced/1/Other.cs"), "utf8")).toBe("// mine\n");
  });

  test("isn't called better than itself when it is checked again with larger voxels", async () => {
    await check({ voxelSizeMm: 0.25 });
    expect((await check({ voxelSizeMm: 0.5 })).better).toBeUndefined();
    await model(300);
    expect((await check()).better?.voxelSizeMm).toBe(0.25);
  });

  test("starts again when the requirements change, and never goes back over them", async () => {
    await check();
    await approve(ASKED.replace("120", "90"));
    expect(await projectCore(folder, build()).restoreBest()).toMatchObject({
      ok: false,
      message: expect.stringContaining("other requirements"),
    });
    await model(400);
    expect((await check()).better).toBeUndefined();
    expect(await now()).toBe("// 400 g\n");
  });

  test("says so when nothing was kept, or the file is damaged", async () => {
    const none = { ok: false, message: expect.stringContaining("No design is kept yet") };
    expect(await projectCore(folder, build()).restoreBest()).toMatchObject(none);
    await mkdir(path(".patina"));
    await writeFile(path(".patina/best.json"), '{ "format": 1, "modelFile": "../../evil.cs" }');
    expect(await projectCore(folder, build()).restoreBest()).toMatchObject(none);
    // A damaged one is replaced by the next check.
    await check();
    expect(await projectCore(folder, build()).restoreBest()).toMatchObject({ ok: true });
  });

  test("a finer check of the same design counts more, and passing finely most of all", () => {
    const result = (outcome: RequirementResult["outcome"], value: number, voxelSizeMm: number): RequirementResult => ({
      requirement: { check: "mass", max: [1] },
      outcome,
      values: [value],
      unit: "kg",
      explanation: "",
      method: "",
      voxelSizeMm,
    });
    const design = (text: string, voxelSizeMm: number, value: number): BestDesign => ({
      format: 1,
      checkedAt: "2026-12-29T00:00:00.000Z",
      requirementsSha256: "a",
      modelFile: "Part.cs",
      model: text,
      parameters: [],
      voxelSizeMm,
      checks: [result(value <= 1 ? "pass" : "fail", value, voxelSizeMm)],
    });
    const [coarse, fine] = [design("a", 0.5, 0.9), design("a", 0.25, 1.2)];
    expect(pickBest(fine, coarse)).toBe(fine);
    expect(pickBest(coarse, fine)).toBe(fine);
    const [better, passed] = [design("b", 0.5, 1.1), design("c", 0.25, 1)];
    expect(pickBest(better, fine)).toBe(better);
    expect(pickBest(passed, coarse)).toBe(passed);
    expect(pickBest(coarse, passed)).toBe(passed);
  });
});

test("a check names the regions that nothing holds, with limits to propose", async () => {
  const { openRegions } = await check();
  // The other one is limited already.
  expect(openRegions).toEqual([
    { name: "back", limits: "{ region: back, min_area_mm2: 1800, within_mm: [[0, 0, 0], [0, 40, 50]] }" },
  ]);
});

describe("an agent that refines a design", () => {
  const start = async () => {
    const seen: BuildParams[] = [];
    // The same MCP server that Claude Code and every other agent gets.
    const tools = await openTools(folder, projectCore(folder, build(seen)), () => {});
    const call = (name: string, input: Record<string, unknown> = {}) =>
      tools.call(name, input, new AbortController().signal);
    return { seen, call };
  };

  test.each([
    ["a load", ["-100", "-10"]],
    ["where a load acts", ["region: top,", "region: side,"]],
    ["a support", ["region: back, fixed: all", "region: top, fixed: all"]],
    ["the material", ["alsi10mg-lpbf-as-built", "ti-6al-4v-lpbf-as-built"]],
    ["a limit", ["min: 2,", "min: 1,"]],
    ["the least area of a region", ["2100", "100"]],
    ["the box of a region", ["[60, 40, 50]", "[60, 40, 90]"]],
  ] as [string, [string, string]][])("can't change %s without the user", async (_, [from, to]) => {
    const { seen, call } = await start();
    const easier = ASKED.replaceAll(from, to);
    expect(easier).not.toBe(ASKED);
    // Proposing changes nothing: the next check still asks what the user approved.
    expect((await call("propose_requirements", { text: easier, reason: "It is easier" })).isError).toBe(false);
    expect(await readFile(path("requirements.yaml"), "utf8")).toBe(ASKED);
    await call("check");
    const [asked] = seen.map((it) => it.requirements);
    // An agent with tools of its own could still write to the file. Then nothing is checked, let alone passed.
    await writeFile(path("requirements.yaml"), easier);
    const refused = await call("check");
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("nothing was checked") });
    expect(seen).toHaveLength(1);
    await writeFile(path("requirements.yaml"), ASKED);
    await call("check");
    expect(seen[1]?.requirements).toEqual(asked as NonNullable<typeof asked>);
  });

  test("can go back with a tool, and is told when to", async () => {
    const { call } = await start();
    await call("check");
    await model(300);
    expect((await call("check")).text).toContain("go back to that one with restore_best");
    const back = await call("restore_best");
    expect(back.text).toContain("again the best design so far");
    expect(back.text).toContain("What was there before is in .patina/replaced/1");
    expect(await now()).toBe("// 100 g\n");
    expect((await call("restore_best")).text).toContain("already has the best design so far");
  });
});

test("without the simulation, its checks stay open and are never run, and nothing about them gets out", async () => {
  const seen: BuildParams[] = [];
  const core = projectCore(folder, build(seen), undefined, true);
  const result = await core.check({ voxelSizeMm: 0.25, parameters: {} }, () => {}, new AbortController().signal);
  if (!result.ok) throw new Error(result.message);
  expect(seen[0]?.requirements?.list.map((it) => it.check)).toEqual(["mass"]);
  expect(result.outcomes).toEqual(["pass", "not_checked"]);
  expect(result.results?.[1]?.values).toEqual([]);
  expect(result.openRegions).toEqual([]);
  expect(result.summary).toBe("1 of 2 requirements passed: 1 not checked.");
  // What a save decides isn't changed by it.
  const saved = await new ProjectVersions(folder).lastCheck();
  expect(saved?.checks.map((it) => it.outcome)).toEqual(["pass", "not_checked"]);
  expect(existsSync(path("versions"))).toBe(false);
});
