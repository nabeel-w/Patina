import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrintEstimateParams, PrintEstimateResult } from "@patina/protocol";
import { describeDuration, describeEstimate, type Estimate, estimatePrint, parsePrinter } from "./print-estimate.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";

let folder: string;
let project: ProjectVersions;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-test-"));
  project = new ProjectVersions(folder);
  await mkdir(join(folder, "model"));
  await writeFile(join(folder, "model/Part.cs"), "// a part\n");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const PRINTER = `name: Our EOS M 290
currency: EUR
layer_height: { value: 40, unit: µm, source: parameter sheet }
time_between_layers: { value: 12, unit: s, source: timed by us }
scan_rate: { value: 27, unit: cm3/h, source: parameter sheet }
fixed_time: { value: 0.5, unit: h, source: our log }
support_density: { value: 30, unit: "%", source: our slicer }
price_per_hour: { value: 60, source: finance }
powder_price: { value: 80, unit: per kg, source: quote }
powder_lost: { value: 10, unit: "%", source: our log }
fixed_cost: { value: 25, source: finance }
`;
const REQUIREMENTS = `material: alsi10mg-lpbf-as-built
build_direction: [2, 0, 0]
requirements:
  - { check: overhang_angle, min: 50, unit: deg, strip_mm: 0.4, bridge_mm: 1 }
`;
const PLAIN = "requirements:\n  - { check: single_body }\n";

const build: RunBuild = async ({ outputFolder, voxelSizeMm, requirements }) => {
  const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
  await writeFile(stlPath, "surface");
  await writeFile(vdbPath, "voxels");
  const corner = { x: 0, y: 0, z: 0 };
  return {
    result: {
      volumeMm3: 1000,
      bounds: { min: corner, max: corner },
      voxelSizeMm,
      parameters: [],
      vdbPath,
      stlPath,
      timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
      regions: [],
      checks: (requirements?.list ?? []).map((requirement) => ({
        requirement,
        outcome: "pass",
        values: [],
        unit: "",
        explanation: "",
        method: "",
        voxelSizeMm,
      })),
      log: "",
    },
    versions: { protocolVersion: 1, workerVersion: "0.0.1", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" },
  };
};

const MEASURED: PrintEstimateResult = {
  volumeMm3: 1000,
  heightMm: 20,
  supports: { volumeMm3: 500, areaMm2: 50, places: 2 },
  densityKgPerMm3: 2.67e-6,
};
const TIME = {
  layers: 500,
  fixedSeconds: 1800,
  betweenLayersSeconds: 6000,
  partsSeconds: 400,
  supportsSeconds: 60,
  totalSeconds: 8260,
};

/** Saves a version, and runs the estimate with a worker that answers this. */
async function run(requirements: string, printer: string | undefined, answer = MEASURED, copies = 1) {
  await writeFile(join(folder, "requirements.yaml"), requirements);
  if (printer !== undefined) await writeFile(join(folder, "printer.yaml"), printer);
  const { number } = await project.save({ voxelSizeMm: 0.25, note: "" }, build);
  let asked: PrintEstimateParams | undefined;
  const estimate: Estimate = async (params) => {
    expect(existsSync(params.vdbPath)).toBe(true);
    asked = params;
    return answer;
  };
  const version = await project.read(number);
  const result = await estimatePrint(project, version, copies, new AbortController().signal, estimate);
  if (!asked) throw new Error("Nothing was asked.");
  expect(existsSync(asked.outputFolder)).toBe(false);
  return { result, asked, text: describeEstimate(result) };
}

test("sends the version's direction and limits, and the user's numbers in Patina's units", async () => {
  const { asked } = await run(REQUIREMENTS, PRINTER, MEASURED, 3);

  expect(asked).toMatchObject({
    voxelSizeMm: 0.25,
    buildDirection: { x: 1, y: 0, z: 0 },
    overhangDegrees: 50,
    stripMm: 0.4,
    bridgeMm: 1,
    copies: 3,
    material: "alsi10mg-lpbf-as-built",
    supportDensity: 0.3,
    prices: { perHour: 60, powderPerKg: 80, powderLost: 0.1, fixed: 25 },
  });
  expect(asked.speed?.layerMm).toBeCloseTo(0.04, 12);
  expect(asked.speed?.scanRateMm3PerS).toBeCloseTo(7.5, 12);
  expect([asked.speed?.secondsPerLayer, asked.speed?.fixedSeconds]).toEqual([12, 1800]);
});

test("shows what the job takes, where the numbers are from, and that it is no result", async () => {
  const cost = { machine: 137.67, powder: 0.9, fixed: 25, total: 163.57 };
  const { text } = await run(REQUIREMENTS, PRINTER, { ...MEASURED, time: TIME, meltedKg: 0.01, cost }, 2);

  expect(text).toStartWith("An estimate, not a result. Nothing passes or fails by it.");
  expect(text).toContain("1,000 mm³, 20.0 mm tall with x up");
  expect(text).toContain("up to 500 mm³ of space below 2 undersides, 50 mm² seen from below");
  expect(text).toContain("flatter than 50°, wider than 0.4 mm and bridges longer than 1 mm, as the requirements say");
  expect(text).toContain("about 2 h 18 min, or 1 h 9 min for each of 2");
  expect(text).toContain(
    "7 min melting the parts, 1 min melting supports, 1 h 40 min between 500 layers, 30 min fixed.",
  );
  expect(text).toContain("163.57 EUR, or 81.79 EUR for each of 2");
  expect(text).toContain("Your numbers for Our EOS M 290 are from:");
  expect(text).toContain("  scan_rate: parameter sheet");
  expect(text).toContain("2% to 27% too low");
  // It must not look like a result.
  expect(text).not.toMatch(/✓|✕|passed|failed/i);
  // And nothing about it is kept.
  expect((await readdir(join(folder, "versions/0001"))).filter((it) => /print|estimate/.test(it))).toEqual([]);
});

test("names a slanted direction as the user wrote it", async () => {
  const { text, asked } = await run(REQUIREMENTS.replace("[2, 0, 0]", "[1, 1, 0]"), PRINTER);
  expect(text).toContain("mm tall with [1, 1, 0] up");
  expect(asked.buildDirection?.x).toBeCloseTo(Math.SQRT1_2, 6);
});

test("names what is missing instead of guessing it", async () => {
  const none = await run(PLAIN, undefined, { ...MEASURED, densityKgPerMm3: undefined });
  expect(none.asked).toMatchObject({ overhangDegrees: 45, stripMm: 0.5, bridgeMm: 2 });
  expect(none.asked).not.toHaveProperty("speed");
  expect(none.text).toContain("Patina's defaults");
  expect(none.text).toContain(
    "Without a time or a cost, because this is missing: layer_height, time_between_layers, scan_rate, fixed_time, support_density.",
  );

  const withoutDensity = PRINTER.replace(/support_density.*\n/, "");
  expect((await run(REQUIREMENTS, withoutDensity)).result.missing.time).toEqual(["support_density"]);
  // A part that needs no supports doesn't need it.
  const supports = { volumeMm3: 0, areaMm2: 0, places: 0 };
  const bare = await run(REQUIREMENTS, withoutDensity, { ...MEASURED, supports, time: TIME });
  expect(bare.result.missing.time).toEqual([]);
  expect(bare.text).toContain("none needed");

  const unpriced = PRINTER.replace(/powder_price.*\n/, "");
  const partly = await run(PLAIN, unpriced, { ...MEASURED, densityKgPerMm3: undefined, time: TIME });
  expect(partly.asked).not.toHaveProperty("prices");
  expect(partly.text).toContain(
    "Without a cost, because this is missing: powder_price, the material in requirements.yaml.",
  );
});

test("is only for metal, and refuses voxels that changed since the version was saved", async () => {
  await expect(run("material: pla-fdm\nrequirements:\n  - { check: single_body }\n", PRINTER)).rejects.toThrow(
    "only for metal powder bed printers",
  );
  await writeFile(join(folder, "versions/0001/part.vdb"), "other voxels");
  await writeFile(join(folder, "requirements.yaml"), PLAIN);
  const estimate: Estimate = async () => {
    throw new Error("Nothing may be measured.");
  };
  const { requirements: _, ...version } = await project.read(1);
  await expect(
    estimatePrint(
      project,
      version as Awaited<ReturnType<typeof project.read>>,
      1,
      new AbortController().signal,
      estimate,
    ),
  ).rejects.toThrow("voxels");
});

test.each([
  ["layer_hight: { value: 40, unit: µm, source: a }", 'Did you mean "layer_height"'],
  ["layer_height: 0.04", "layer_height: write it as"],
  ["layer_height: { value: 0.04, source: a }", "the unit must be mm or um"],
  ["layer_height: { value: 0.04, unit: inch, source: a }", "the unit must be mm or um"],
  ["layer_height: { value: 0, unit: mm, source: a }", "more than 0"],
  ["scan_rate: { value: -1, unit: mm3/s, source: a }", "more than 0"],
  ["scan_rate: { value: .nan, unit: mm3/s, source: a }", "scan_rate"],
  ["layer_height: { value: 0.04, unit: mm }", "needs a source"],
  ["layer_height: { value: 0.04, unit: mm, sorce: a }", "write it as"],
  ['support_density: { value: 130, unit: "%", source: a }', "100 at most"],
  ["price_per_hour: { value: 60, unit: EUR, source: a }", "leave out the unit"],
  ["currency: [EUR]", "currency: write a short text"],
  ["- a list", "has a mistake"],
  ["layer_height: {", "not valid YAML"],
])("refuses the printer file %p", (text, problem) => {
  expect(() => parsePrinter(text)).toThrow(problem);
});

test("an empty printer file says nothing, and a duration reads easily", () => {
  expect(parsePrinter("# nothing yet\n")).toEqual({ values: {} });
  expect([20, 90, 3600, 3599, 100 * 3600 + 65].map(describeDuration)).toEqual([
    "under 1 min",
    "2 min",
    "1 h 0 min",
    "1 h 0 min",
    "100 h 1 min",
  ]);
});
