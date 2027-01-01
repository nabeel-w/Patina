import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompareScanParams, CompareScanResult } from "@patina/protocol";
import { type Compare, compareScan, describeScan, SCANS, scaleOf } from "./compare-scan.ts";
import { readPart, readScan, simplify } from "./part-mesh.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-test-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const TRIANGLES = 4;
/** A flat strip of four triangles, `heightMm` above the plate. */
function strip(heightMm = 0) {
  const stl = Buffer.alloc(84 + 50 * TRIANGLES);
  stl.writeUInt32LE(TRIANGLES, 80);
  for (let index = 0; index < TRIANGLES; index++)
    for (const [at, value] of [index, 0, heightMm, index + 1, 0, heightMm, index, 1, heightMm].entries())
      stl.writeFloatLE(value, 84 + index * 50 + 12 + at * 4);
  return stl;
}

const buildAt =
  (heightMm: number): RunBuild =>
  async ({ outputFolder, voxelSizeMm }) => {
    const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
    await writeFile(stlPath, strip(heightMm));
    await writeFile(vdbPath, "voxels");
    const corner = { x: 0, y: 0, z: 0 };
    return {
      result: {
        volumeMm3: 1,
        bounds: { min: corner, max: corner },
        voxelSizeMm,
        parameters: [],
        vdbPath,
        stlPath,
        timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
        regions: [],
        checks: [],
        log: "",
      },
      versions: { protocolVersion: 1, workerVersion: "0.0.1", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" },
    };
  };

async function saved(heightMm = 0) {
  const project = new ProjectVersions(folder);
  await mkdir(join(folder, "model"), { recursive: true });
  await writeFile(join(folder, "model/Part.cs"), "// a part\n");
  const { number } = await project.save({ voxelSizeMm: 0.25, note: "" }, buildAt(heightMm));
  return { project, version: await project.read(number) };
}

const FOUND: Omit<CompareScanResult, "fieldPath"> = {
  scanTriangles: 1_234_567,
  within: [
    { limitMm: 0.1, share: 0.8149 },
    { limitMm: 0.2, share: 0.9999 },
    { limitMm: 0.5, share: 1 },
  ],
  meanMm: -0.023,
  covered: 0.75,
  outwards: [{ at: { x: 30, y: 10.04, z: -8 }, differenceMm: 0.5 }],
  inwards: [],
  doubts: ["The scan fits about as well in another position."],
  triangles: TRIANGLES,
};

/** The worker's file: a value for each triangle, then a byte each, 1 where the scan has nothing. */
function field(values: number[]) {
  const bytes = Buffer.alloc(values.length * 5);
  values.forEach((value, index) => {
    bytes.writeFloatLE(value, index * 4);
    bytes[values.length * 4 + index] = Number.isNaN(value) ? 1 : 0;
  });
  return bytes;
}

const answer =
  (values: number[], seen?: (params: CompareScanParams) => unknown): Compare =>
  async (params) => {
    await seen?.(params);
    const fieldPath = join(params.outputFolder, "scan.bin");
    await writeFile(fieldPath, field(values));
    return { ...FOUND, fieldPath };
  };

const signal = new AbortController().signal;
const VALUES = [0.05, -0.3, Number.NaN, 0.1];

async function scanFile() {
  const path = join(folder, "my scan.stl");
  await writeFile(path, strip(0.1));
  return path;
}

test("compares copies, leaves nothing behind, and keeps the differences out of the version", async () => {
  const { project, version } = await saved();
  const scan = await scanFile();
  const before = await readdir(project.pathOf(1));
  let asked: CompareScanParams | undefined;
  const found = await compareScan(
    project,
    version,
    scan,
    signal,
    answer(VALUES, async (params) => {
      asked = params;
      expect(await readFile(params.stlPath)).toEqual(strip());
      expect(await readFile(params.scanPath)).toEqual(strip(0.1));
    }),
  );

  // The sandbox gets a way to a copy only, never to the person's own file.
  expect(asked?.scanPath).not.toBe(scan);
  expect(existsSync(asked?.outputFolder ?? "")).toBe(false);
  expect(await readFile(scan)).toEqual(strip(0.1));
  expect(found.scan).toBe("my scan.stl");
  expect(await readdir(project.pathOf(1))).toEqual(before);
  expect((await readdir(join(folder, SCANS))).sort()).toEqual(["1.bin", "1.json"]);

  const shown = simplify(await readPart(folder, 1));
  const kept = await readScan(folder, 1, shown, TRIANGLES);
  expect(kept?.scaleMm).toBe(0.5);
  expect(Buffer.from(kept?.chunks.join("") ?? "", "base64")).toEqual(field(VALUES));
  // Nothing of the last part built, which was never compared.
  expect(await readScan(folder, undefined, shown, TRIANGLES)).toBeUndefined();
});

test("says what was found, as no result", async () => {
  const text = describeScan({ ...FOUND, fieldPath: "", scan: "my scan.stl" });

  expect(text).toStartWith("A comparison, not a result. Nothing passes or fails by it.");
  expect(text).toContain("my scan.stl, 1,234,567 triangles");
  expect(text).toContain("75% of the part's surface");
  // Rounded down: 99.99% isn't all of it.
  expect(text).toContain("81% within 0.1 mm, 99% within 0.2 mm, 100% within 0.5 mm");
  expect(text).toContain("its surface is 0.02 mm smaller than the part's");
  expect(text).toContain("More      +0.50 mm at (30.0, 10.0, -8.0)");
  expect(text).toContain("Less      nowhere");
  expect(text).toContain("? The scan fits about as well in another position.");
  expect(text).toContain("can't tell a bad scan from a bad print");
  expect(text).not.toMatch(/✓|✕|passed|failed/i);
  const same = describeScan({ ...FOUND, meanMm: 0.001, doubts: [], fieldPath: "", scan: "x" });
  expect(same).toContain("as large as the part");
  expect(same).not.toContain("?");
});

test("a scan is never shown on another part", async () => {
  const { project, version } = await saved();
  await compareScan(project, version, await scanFile(), signal, answer(VALUES));
  const shown = simplify(await readPart(folder, 1));
  // The same number, but another part, as after somebody removed the versions and saved a new one.
  await rm(join(folder, "versions"), { recursive: true });
  await saved(3);
  expect(await readScan(folder, 1, shown, TRIANGLES)).toBeUndefined();
});

test("files in .patina that don't fit are left out", async () => {
  const { project, version } = await saved();
  await compareScan(project, version, await scanFile(), signal, answer(VALUES));
  const shown = simplify(await readPart(folder, 1));
  const record = join(folder, SCANS, "1.json");
  const good = await readFile(record, "utf8");
  for (const bad of ["{", "{}", good.replace('"scaleMm": 0.5', '"scaleMm": 0'), good.replace(": 4", ": 5")]) {
    expect(bad).not.toBe(good);
    await writeFile(record, bad);
    expect(await readScan(folder, 1, shown, TRIANGLES)).toBeUndefined();
  }
  await writeFile(record, good);
  await writeFile(join(folder, SCANS, "1.bin"), "short");
  expect(await readScan(folder, 1, shown, TRIANGLES)).toBeUndefined();
});

test("refuses what it can't compare, and writes through no link", async () => {
  const { project, version } = await saved();
  const nothing: Compare = async () => {
    throw new Error("Nothing may be compared.");
  };
  await expect(compareScan(project, version, join(folder, "none.stl"), signal, nothing)).rejects.toThrow("no file");
  await expect(compareScan(project, version, folder, signal, nothing)).rejects.toThrow("no file");
  const scan = await scanFile();
  await expect(compareScan(project, version, scan, signal, answer([1, 2]))).rejects.toThrow("don't fit the part");

  await mkdir(join(folder, "elsewhere"));
  await mkdir(join(folder, ".patina"), { recursive: true });
  await rm(join(folder, SCANS), { recursive: true, force: true });
  await symlink(join(folder, "elsewhere"), join(folder, SCANS), "junction");
  await expect(compareScan(project, version, scan, signal, answer(VALUES))).rejects.toThrow("is a link");
  expect(await readdir(join(folder, "elsewhere"))).toEqual([]);

  // A surface that isn't the one that was saved stands for nothing.
  await writeFile(join(project.pathOf(1), "part.stl"), strip(9));
  await expect(compareScan(project, version, scan, signal, nothing)).rejects.toThrow("surface");
});

test("the colours reach a round number that one wrong place can't stretch", () => {
  const most = (...values: number[]) => scaleOf(field(values), values.length);
  expect(most(0.02, -0.03)).toBe(0.1);
  expect(most(...Array(99).fill(0.15), -40)).toBe(0.2);
  expect(most(-0.4, 0.1)).toBe(0.5);
  expect(most(70.5)).toBe(71);
  expect(most(Number.NaN)).toBe(0.1);
});

test("a simplified triangle shows the difference furthest from 0, to either side", async () => {
  const { shownStress } = await import("./part-mesh.ts");
  const cells = { ofCorner: Int32Array.from([0, 1, 2, 0, 1, 2]), shown: Int32Array.from([0, 1, 2]), count: 3 };
  const shown = { mesh: { positions: new Float32Array(9), triangles: 1 }, cells };
  expect(shownStress(field([0.1, -0.5]), 2, shown, Math.abs).values[0]).toBe(-0.5);
  expect(shownStress(field([0.5, -0.1]), 2, shown, Math.abs).values[0]).toBe(0.5);
  expect(shownStress(field([0.1, -0.5]), 2, shown).values[0]).toBeCloseTo(0.1, 6);
});
