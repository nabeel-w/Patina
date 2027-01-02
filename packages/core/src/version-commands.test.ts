import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Region } from "@patina/protocol";
import { UsageError } from "./build.ts";
import { LAST_BUILD, readLastBuild } from "./last-build.ts";
import { compareRegions } from "./regions.ts";
import { checkAndKeep, describeComparison, parseVersionCommand } from "./version-commands.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";

test("reads version numbers and options", () => {
  expect(parseVersionCommand("compare", ["1", "0002"]).versions).toEqual([1, 2]);
  expect(parseVersionCommand("restore", ["3", "--discard"])).toMatchObject({ versions: [3], discardChanges: true });
  expect(parseVersionCommand("save", ["--param", "Plate=6", "--voxel", "0.25", "--note", "thicker"])).toMatchObject({
    parameters: { Plate: 6 },
    voxelSizeMm: 0.25,
    note: "thicker",
  });
});

test("only a voxel size that the user chose is used exactly", () => {
  expect(parseVersionCommand("check", [])).toMatchObject({ voxelSizeMm: 0.5, exactVoxelSize: false });
  expect(parseVersionCommand("check", ["--voxel", "0.5"])).toMatchObject({ voxelSizeMm: 0.5, exactVoxelSize: true });
  const finer = ["--voxel", "0.25", "--finer"];
  expect(parseVersionCommand("save", finer)).toMatchObject({ voxelSizeMm: 0.25, exactVoxelSize: false });
});

test.each([
  ["compare", ["1"], "two version numbers"],
  ["restore", [], "one version number"],
  ["versions", ["1"], "no version numbers"],
  ["restore", ["../1"], "such as 3"],
  ["restore", ["0"], "such as 3"],
  ["restore", ["1", "--voxel", "1"], "has no option --voxel"],
  ["save", ["--voxel", "0"], "more than 0"],
  ["save", ["--wrong"], "--wrong"],
  ["check", ["1"], "no version numbers"],
  ["check", ["--note", "x"], "has no option --note"],
  ["export", [], "one version number"],
  ["export", ["1", "--format", "step"], "3mf, vdb, stl"],
  ["rebuild", ["1", "--out", "x.stl"], "has no option --out"],
  ["report", ["1", "--format", "3mf"], "md, pdf"],
  ["export", ["1", "--format", "pdf"], "3mf, vdb, stl"],
  ["print-estimate", [], "one version number"],
  ["print-estimate", ["1", "--copies", "0"], "from 1 to 9999"],
  ["print-estimate", ["1", "--copies", "2.5"], "from 1 to 9999"],
  ["export", ["1", "--copies", "2"], "has no option --copies"],
  ["slice", ["1", "--with", "/tmp/evil"], "prusaslicer, orcaslicer, bambustudio"],
  ["slice", ["1", "--out", "x.3mf"], "has no option --out"],
  ["compare-scan", ["1"], "takes one version number and a scan as an STL file"],
  ["compare-scan", ["1", "a.stl", "b.stl"], "takes one version number and a scan as an STL file"],
  ["compare-scan", ["a.stl", "1"], "A version is a number"],
  ["versions", ["--project", "/no/such/folder"], "There is no folder"],
] as const)("refuses patina %s %p", (command, args, reason) => {
  expect(() => parseVersionCommand(command, [...args])).toThrow(UsageError);
  expect(() => parseVersionCommand(command, [...args])).toThrow(reason);
});

test("shows a comparison, with a warning when settings differ", () => {
  const text = describeComparison({
    modelChanged: true,
    requirementsChanged: false,
    parameters: [{ name: "Plate\u001b[2J", from: 5, to: undefined }],
    volumeMm3: { from: 500, to: 600 },
    sizeMm: { from: [60, 40, 5], to: [60, 40, 6] },
    regions: undefined,
    notComparable: ["Voxel size in mm: 0.5 and 0.25", "PicoGK: 2.4.1 and \u001b[2J"],
  });

  expect(text).toContain("Model         changed");
  expect(text).toContain("5 → none");
  expect(text).toContain("500.0 → 600.0 mm³ (+20.0%)");
  expect(text).toContain("60.0 × 40.0 × 5.0 mm → 60.0 × 40.0 × 6.0 mm");
  expect(text).toContain("Voxel size in mm: 0.5 and 0.25");
  expect(text).not.toContain("\u001b");
});

test("shows how each region changed", () => {
  const region = (name: string, areaMm2: number, x = 0) => ({
    name,
    areaMm2,
    bounds: { min: { x, y: 0, z: 5 }, max: { x: x + 10, y: 10, z: 5 } },
  });
  const show = (from: Region[] | undefined, to: Region[] | undefined) =>
    describeComparison({
      modelChanged: true,
      requirementsChanged: false,
      parameters: [],
      volumeMm3: { from: 1, to: 1 },
      sizeMm: { from: [1, 1, 1], to: [1, 1, 1] },
      regions: compareRegions(from, to),
      notComparable: [],
    })
      .split("\n")
      .filter((line) => line.startsWith("Region"));

  expect(
    show(
      [region("load_face", 1200), region("bolt_holes", 70), region("rim", 5), region("gone", 9)],
      [region("load_face", 900), region("bolt_holes", 70, 2), region("rim", 5), region("new", 3)],
    ),
  ).toEqual([
    "Region        load_face: 1200.0 mm² → 900.0 mm² (-25.0%)",
    "Region        bolt_holes: moved from (5.0, 5.0, 5.0) to (7.0, 5.0, 5.0)",
    "Region        rim: 5.0 mm², same",
    "Region        gone: 9.0 mm² → not marked",
    "Region        new: not marked → 3.0 mm²",
  ]);
  expect(show([], [])).toEqual([]);
  const apart = { ...region("bolt_holes", 70), bounds: { min: { x: -5, y: 0, z: 5 }, max: { x: 15, y: 10, z: 5 } } };
  expect(show([region("bolt_holes", 70)], [apart])).toEqual([
    "Region        bolt_holes: now spreads over 20.0 × 10.0 × 0.0 mm instead of 10.0 × 10.0 × 0.0 mm",
  ]);
  // Saved before Patina measured regions.
  expect(show(undefined, [region("rim", 5)])).toEqual([
    "Regions       not known, because one of these was saved before Patina measured them",
  ]);
});

test("patina check keeps the part that it checked, so that the apps show that one", async () => {
  const folder = await mkdtemp(join(tmpdir(), "patina-check-"));
  try {
    await mkdir(join(folder, "model"));
    await writeFile(join(folder, "model", "Plate.cs"), "// a plate\n");
    await writeFile(join(folder, "requirements.yaml"), "requirements:\n  - { check: single_body }\nnot_covered: []\n");
    const build: RunBuild = async (params) => {
      const [stlPath, vdbPath] = ["part.stl", "part.vdb"].map((it) => join(params.outputFolder, it)) as [
        string,
        string,
      ];
      await writeFile(stlPath, "the part that was checked");
      await writeFile(vdbPath, "voxels");
      return {
        result: {
          volumeMm3: 1,
          bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 60, y: 40, z: 5 } },
          voxelSizeMm: params.voxelSizeMm,
          parameters: [],
          vdbPath,
          stlPath,
          timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
          regions: [],
          checks: (params.requirements?.list ?? []).map((requirement) => ({
            requirement,
            outcome: "pass" as const,
            values: [1],
            unit: "",
            explanation: "One body.",
            method: "Counted",
            voxelSizeMm: params.voxelSizeMm,
          })),
          log: "",
        },
        versions: { protocolVersion: 1, workerVersion: "0", dotnetVersion: "10", picogkVersion: "2" },
      };
    };
    await checkAndKeep(new ProjectVersions(folder), { voxelSizeMm: 0.5 }, build);
    expect(await readFile(join(folder, LAST_BUILD), "utf8")).toBe("the part that was checked");
    expect(await readLastBuild(folder)).toMatchObject({ from: "check", voxelSizeMm: 0.5, sizeMm: [60, 40, 5] });
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
