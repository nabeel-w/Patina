import { expect, test } from "bun:test";
import type { BuildResult } from "@patina/protocol";
import { describe as describeResult, explain, parseBuild, printable } from "./build.ts";
import { PatinaError, workerEnvironment } from "./worker.ts";

test("reads options and fills in defaults", () => {
  const model = import.meta.path;
  expect(parseBuild([model])).toMatchObject({ modelPath: model, voxelSizeMm: 0.5, parameters: {} });
  expect(parseBuild([model]).out).toEndWith("build.test.stl");
  const options = parseBuild([model, "--voxel", "0.25", "--param", "Plate=6", "--param", "Offset=-1.5"]);
  expect(options).toMatchObject({ voxelSizeMm: 0.25, parameters: { Plate: 6, Offset: -1.5 } });
});

test("prints volume, size and time", () => {
  const result: BuildResult = {
    volumeMm3: 43888.7148,
    bounds: { min: { x: -1, y: 0, z: 0 }, max: { x: 59, y: 40, z: 60.04 } },
    voxelSizeMm: 0.5,
    parameters: [],
    vdbPath: "part.vdb",
    stlPath: "part.stl",
    timings: { compileSeconds: 0.48, buildSeconds: 0.2, measureSeconds: 0.258 },
    log: "",
  };
  expect(describeResult(result, "/parts/Bracket.stl", 1.234).split("\n")).toEqual([
    "Wrote   /parts/Bracket.stl",
    "Volume  43888.7 mm³",
    "Size    60.0 × 40.0 × 60.0 mm",
    "Voxels  0.5 mm",
    "Time    1.23 s (compile 0.48, build 0.20, measure 0.26)",
  ]);
});

test("prints compile errors with their position", () => {
  const error = new PatinaError({
    message: "The model has 1 compile error.",
    data: { kind: "compile", diagnostics: [{ line: 14, column: 22, code: "CS1061", message: "No BoolUnion" }] },
  });
  expect(explain(error, "/m/Bracket.cs")).toBe(
    "The model has 1 compile error.\n/m/Bracket.cs:14:22: CS1061: No BoolUnion",
  );
});

test("text from a model can't control the terminal", () => {
  expect(printable("one\n\u001b[2Jtwo‮\tthree")).toBe("one\n�[2Jtwo�\tthree");
});

test("the worker gets no keys or tokens", () => {
  const environment = workerEnvironment({ ANTHROPIC_API_KEY: "secret", GH_TOKEN: "secret", TMPDIR: "/tmp" });
  expect(Object.keys(environment).sort()).toEqual(["DOTNET_ROOT", "TMPDIR"]);
});
