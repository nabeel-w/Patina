import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BuildResult } from "@patina/protocol";
import { describe as describeResult, explain, parseBuild, printable } from "./build.ts";
import { commandName, installationFor, PatinaError, workerEnvironment } from "./worker.ts";

test("reads options and fills in defaults", () => {
  const model = import.meta.path;
  expect(parseBuild([model])).toMatchObject({ modelPath: model, voxelSizeMm: 0.5, parameters: {} });
  expect(parseBuild([model]).out).toEndWith("build.test.stl");
  const options = parseBuild([model, "--voxel", "0.25", "--param", "Plate=6", "--param", "Offset=-1.5"]);
  expect(options).toMatchObject({ voxelSizeMm: 0.25, parameters: { Plate: 6, Offset: -1.5 } });
});

const OPENING = { name: "hot_in", bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 10, z: 10 } } };

test("prints volume, size and time", () => {
  const result: BuildResult = {
    volumeMm3: 43888.7148,
    bounds: { min: { x: -1, y: 0, z: 0 }, max: { x: 59, y: 40, z: 60.04 } },
    voxelSizeMm: 0.5,
    parameters: [],
    vdbPath: "part.vdb",
    stlPath: "part.stl",
    timings: { compileSeconds: 0.48, buildSeconds: 0.2, measureSeconds: 0.258 },
    regions: [
      {
        name: "bolt_holes",
        areaMm2: 135.84,
        bounds: { min: { x: 7.75, y: -2.25, z: 0.5 }, max: { x: 52.25, y: 2.22, z: 5.5 } },
      },
    ],
    fluids: [
      { name: "cold", volumeMm3: 785.44, bounds: OPENING.bounds, openings: [] },
      { name: "hot", volumeMm3: 1200, bounds: OPENING.bounds, openings: [OPENING, { ...OPENING, name: "hot_out" }] },
    ],
    checks: [],
    log: "",
  };
  expect(describeResult(result, "/parts/Bracket.stl", 1.234).split("\n")).toEqual([
    "Wrote   /parts/Bracket.stl",
    "Volume  43888.7 mm³",
    "Size    60.0 × 40.0 × 60.0 mm",
    "Voxels  0.5 mm",
    "Region  bolt_holes: 135.8 mm² around (30.0, 0.0, 3.0)",
    "Fluid   cold: 785.4 mm³, without openings",
    "Fluid   hot: 1200.0 mm³, with the openings hot_in, hot_out",
    "Time    1.23 s (compile 0.48, build 0.20, measure 0.26)",
  ]);
});

// The message is as the worker sends it: the compiler's own text, with the code separate.
test("suggests real PicoGK names for ones that don't exist", () => {
  const error = new PatinaError({
    message: "The model has 2 compile errors.",
    data: {
      kind: "compile",
      diagnostics: [
        {
          line: 9,
          column: 14,
          code: "CS1061",
          message:
            "'Voxels' does not contain a definition for 'Union' and no accessible extension method 'Union' accepting a first argument of type 'Voxels' could be found (are you missing a using directive or an assembly reference?)",
        },
        {
          line: 12,
          column: 9,
          code: "CS7036",
          message:
            "There is no argument given that corresponds to the required parameter 'oBBox' of 'Voxels.CalculateProperties(out float, out BBox3)'",
        },
      ],
    },
  });
  const lines = explain(error, "/m/Bracket.cs").split("\n");
  expect(lines[1]).toStartWith("/m/Bracket.cs:9:14: CS1061: 'Voxels' does not contain a definition for 'Union'");
  expect(lines[2]).toBe("  Did you mean Voxels.BoolAdd, Voxels.voxBoolAdd or Voxels.voxCombine?");
  expect(lines[3]).toStartWith("/m/Bracket.cs:12:9: CS7036: ");
  expect(lines.slice(4)).toEqual([
    "  PicoGK has:",
    "    Voxels: void CalculateProperties(out float fVolumeCubicMM, out BBox3 oBBox)",
  ]);
});

test("words hints that are only a guess as a guess", () => {
  const error = new PatinaError({
    message: "The model has 2 compile errors.",
    data: {
      kind: "compile",
      diagnostics: [
        {
          line: 21,
          column: 14,
          code: "CS0411",
          message:
            "The type arguments for method 'ParallelEnumerable.Union<TSource>(ParallelQuery<TSource>, IEnumerable<TSource>)' cannot be inferred from the usage. Try specifying the type arguments explicitly.",
        },
        { line: 22, column: 5, code: "CS1501", message: "No overload for method 'voxShell' takes 4 arguments" },
      ],
    },
  });
  const lines = explain(error, "/m/Bracket.cs").split("\n");
  expect(lines[2]).toBe("  If you meant a PicoGK method, try Voxels.BoolAdd, Voxels.voxBoolAdd or Voxels.voxCombine.");
  expect(lines[4]).toBe("  If this is a PicoGK call, PicoGK has:");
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
  const environment = workerEnvironment("/dotnet", { ANTHROPIC_API_KEY: "secret", GH_TOKEN: "secret", TMPDIR: "/tmp" });
  expect(Object.keys(environment).sort()).toEqual(["DOTNET_ROOT", "TMPDIR"]);
});

test("says how to run Patina in a terminal", () => {
  const here = realpathSync(import.meta.path);
  expect(commandName(undefined, null)).toBe("patina");
  expect(commandName(here, here)).toBe("patina");
  expect(commandName(here, null)).toBe(process.platform === "win32" ? `& "${here}"` : `'${here}'`);
  if (process.platform !== "win32") expect(commandName("/it's/patina", null)).toBe("'/it'\\''s/patina'");
});

test("the compiled core looks for the worker only in fixed places, never up through folders", () => {
  const exe = process.platform === "win32" ? ".exe" : "";
  const folder = mkdtempSync(join(tmpdir(), "patina-installation-"));
  const touch = (...names: string[]) => {
    mkdirSync(join(folder, ...names.slice(0, -1)), { recursive: true });
    writeFileSync(join(folder, ...names), "");
  };
  try {
    const app = join(folder, "app", "bin");
    const program = join(app, `patina${exe}`);
    // A worker left in a folder above the program is never used.
    touch("worker", `patina-worker${exe}`);
    touch(`patina-sandbox${exe}`);
    mkdirSync(join(folder, "dotnet"));
    touch("worker/src/Patina.Worker/bin/Release/net10.0", `patina-worker${exe}`);
    expect(installationFor(program)).toBeUndefined();

    // A package beside the program needs the worker, .NET and the sandbox launcher.
    touch("app", "bin", "worker", `patina-worker${exe}`);
    mkdirSync(join(app, "dotnet"));
    expect(installationFor(program)).toBeUndefined();
    touch("app", "bin", `patina-sandbox${exe}`);
    expect(installationFor(program)?.program).toBe(join(app, "worker", `patina-worker${exe}`));

    // So does one in the app's Resources, as on macOS.
    const mac = join(folder, "Patina.app", "Contents");
    touch("Patina.app", "Contents", "Resources", "worker", `patina-worker${exe}`);
    touch("Patina.app", "Contents", "Resources", `patina-sandbox${exe}`);
    mkdirSync(join(mac, "Resources", "dotnet"));
    expect(installationFor(join(mac, "MacOS", "patina"))?.sandbox).toBe(
      join(mac, "MacOS", "..", "Resources", `patina-sandbox${exe}`),
    );

    // And where the .deb puts it: the program in /usr/bin, and the rest in /usr/lib/patina-cad.
    touch("usr", "lib", "patina-cad", "worker", `patina-worker${exe}`);
    touch("usr", "lib", "patina-cad", `patina-sandbox${exe}`);
    mkdirSync(join(folder, "usr", "lib", "patina-cad", "dotnet"));
    expect(installationFor(join(folder, "usr", "bin", "patina"))?.dotnet).toBe(
      join(folder, "usr", "lib", "patina-cad", "dotnet"),
    );

    // A development build uses the checkout it was compiled from.
    expect(installationFor(program, folder)).toEqual({
      program: join(folder, "worker/src/Patina.Worker/bin/Release/net10.0", `patina-worker${exe}`),
      sandbox: join(folder, "sandbox/target/release", `patina-sandbox${exe}`),
      dotnet: join(folder, ".tools/dotnet"),
      repair: 'Run "bun run setup", then "bun run build".',
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
