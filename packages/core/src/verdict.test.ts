// Whether a version passed as a whole (#31). Uses a stand-in for the build, as versions.test.ts does.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Outcome, RequirementResult } from "@patina/protocol";
import { FINE_VOXEL_MM, hashText, RequirementsStore } from "@patina/requirements";
import { verdictOf } from "./requirements.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";

let folder: string;
let project: ProjectVersions;
const at = (...names: string[]) => join(folder, ...names);
const requirements = "material: pla-fdm\nrequirements:\n  - { check: mass, max: 1, unit: kg }\n";

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-verdict-"));
  project = new ProjectVersions(folder);
  await mkdir(at("model"));
  await writeFile(at("model", "Part.cs"), "// part\n");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

async function approve(text: string) {
  await writeFile(at("requirements.yaml"), text);
  const result = await new RequirementsStore(folder).approveAsIs({ approvedBy: "user", shownTextHash: hashText(text) });
  if (!result.ok) throw new Error(result.problem);
}

const result = (outcome: Outcome, voxelSizeMm = 0.25): RequirementResult => ({
  requirement: { check: "mass", max: [1] },
  outcome,
  values: [0.5],
  unit: "kg",
  explanation: "",
  method: "",
  voxelSizeMm,
});

/** A build whose every requirement comes out as `outcome`. */
const building =
  (outcome: Outcome): RunBuild =>
  async ({ outputFolder, voxelSizeMm, requirements: asked }) => {
    const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
    await writeFile(stlPath, "part");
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
        checks: (asked?.list ?? []).map((requirement) => ({ ...result(outcome, voxelSizeMm), requirement })),
        log: "",
      },
      versions: { protocolVersion: 1, workerVersion: "0.0.0", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" },
    };
  };

const save = (voxelSizeMm: number, outcome: Outcome = "pass") =>
  project.save({ voxelSizeMm }, building(outcome)).then((it) => it.results.verdict);

describe("the verdict", () => {
  test("passes only when every approved requirement passed at the fine voxel size or finer", () => {
    expect(FINE_VOXEL_MM).toBe(0.25);
    expect(verdictOf([result("pass")], 0.25, true)).toEqual({
      passed: true,
      reason: "Every requirement passed at 0.25 mm voxels.",
    });
    expect(verdictOf([result("pass")], 0.1, true).passed).toBe(true);
  });

  test("never passes anything less", () => {
    const cases: [RequirementResult[], number, boolean, string][] = [
      [[result("pass")], 0.5, true, "only a check at 0.25 mm or finer can pass a version"],
      [[result("pass")], 0.2500001, true, "only a check at 0.25 mm or finer"],
      [[result("pass")], Number.NaN, true, "only a check at 0.25 mm or finer"],
      [[result("pass")], 0.25, false, "wasn't approved in Patina"],
      [[result("pass"), result("inconclusive")], 0.25, true, "It didn't pass."],
      [[result("pass"), result("not_checked")], 0.25, true, "It didn't pass."],
      [[result("fail")], 0.25, true, "It didn't pass."],
      [[], 0.25, true, "There are no requirements"],
      // A result from a coarser build doesn't count, whatever the save asked for.
      [[result("pass", 0.5)], 0.25, true, "only a check at 0.25 mm or finer"],
    ];
    for (const [results, voxel, approved, reason] of cases) {
      const verdict = verdictOf(results, voxel, approved);
      expect(verdict.passed).toBe(false);
      expect(verdict.reason).toContain(reason);
    }
  });
});

describe("saving a version", () => {
  test("marks it passed at 0.25 mm, and not at 0.5 mm", async () => {
    await approve(requirements);
    expect(await save(0.5)).toMatchObject({ passed: false, reason: expect.stringContaining("Save it again") });
    expect(await save(0.25)).toEqual({ passed: true, reason: "Every requirement passed at 0.25 mm voxels." });
    expect((await project.read(2)).results.verdict?.passed).toBe(true);
  });

  test("doesn't pass a version against requirements changed outside Patina", async () => {
    await approve(requirements);
    await writeFile(at("requirements.yaml"), requirements.replace("max: 1", "max: 100"));
    expect(await save(0.25)).toMatchObject({ passed: false, reason: expect.stringContaining("patina review") });
  });

  test("doesn't pass a version with an inconclusive or failed requirement", async () => {
    await approve(requirements);
    expect((await save(0.25, "inconclusive"))?.passed).toBe(false);
    expect((await save(0.25, "fail"))?.passed).toBe(false);
  });

  test("doesn't pass a version with no requirements", async () => {
    expect((await save(0.25))?.passed).toBe(false);
  });
});

describe("a pass written by hand", () => {
  /** Rewrites results.json with a new hash, as something that knows how Patina hashes it could. */
  async function forge(number: number, change: (results: Record<string, unknown>) => void) {
    const path = join(project.pathOf(number), "results.json");
    const results = JSON.parse(readFileSync(path, "utf8"));
    change(results);
    const { resultsHash: _, ...rest } = results;
    results.resultsHash = hashText(JSON.stringify(rest));
    await writeFile(path, `${JSON.stringify(results, null, 2)}\n`);
  }

  test("is refused when only the verdict was edited", async () => {
    await approve(requirements);
    await save(0.5);
    await writeFile(
      join(project.pathOf(1), "results.json"),
      readFileSync(join(project.pathOf(1), "results.json"), "utf8").replace('"passed": false', '"passed": true'),
    );
    await expect(project.read(1)).rejects.toThrow("changed after it was saved");
  });

  test("is refused even with a new hash, when the results don't support it", async () => {
    await approve(requirements);
    await save(0.5);
    await forge(1, (results) => {
      results.verdict = { passed: true, reason: "Trust me." };
    });
    await expect(project.read(1)).rejects.toThrow("changed after it was saved");
  });

  test("isn't noticed when the results are forged too, a limit that docs/architecture.md states", async () => {
    await approve(requirements);
    await save(0.25, "fail");
    await forge(1, (results) => {
      for (const check of results.checks as { outcome: string }[]) check.outcome = "pass";
      results.verdict = { passed: true, reason: "Trust me." };
    });
    // Anything that can edit the files and knows how Patina hashes them can do this. This test pins the limit.
    expect((await project.read(1)).results.verdict?.passed).toBe(true);
  });

  test("a version saved before verdicts existed reads as not passed", async () => {
    await approve(requirements);
    await save(0.25);
    await forge(1, (results) => {
      delete results.verdict;
    });
    expect((await project.read(1)).results.verdict).toBeUndefined();
  });
});
