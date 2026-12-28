import { expect, test } from "bun:test";
import type { Region } from "@patina/protocol";
import { UsageError } from "./build.ts";
import { compareRegions } from "./regions.ts";
import { describeComparison, parseVersionCommand } from "./version-commands.ts";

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
