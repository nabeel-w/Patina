// What the window gets about printing: an estimate (#272) and the differences to a scan (#270).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrintEstimateParams } from "@patina/protocol";
import { compareScan } from "./compare-scan.ts";
import type { Estimate } from "./print-estimate.ts";
import { handlersFor } from "./serve.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-serve-"));
  await mkdir(join(folder, "model"));
  await writeFile(join(folder, "model/Part.cs"), "// a part\n");
  await new ProjectVersions(folder).save({ voxelSizeMm: 0.25, note: "" }, build);
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const build: RunBuild = async ({ outputFolder, voxelSizeMm }) => {
  const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
  const stl = Buffer.alloc(84 + 50);
  stl.writeUInt32LE(1, 80);
  for (const [index, value] of [0, 0, 0, 1, 0, 0, 0, 1, 0].entries()) stl.writeFloatLE(value, 96 + index * 4);
  await writeFile(stlPath, stl);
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

const MEASURED = { volumeMm3: 1000, heightMm: 20, supports: { volumeMm3: 0, areaMm2: 0, places: 0 } };
const start = (estimate?: Estimate) => handlersFor(folder, () => {}, undefined, undefined, undefined, estimate);

test("estimates a version by its number, and says why it can't", async () => {
  let asked: PrintEstimateParams | undefined;
  const { handlers, stop } = start(async (params) => {
    asked = params;
    return MEASURED;
  });
  try {
    const answer = await handlers["print.estimate"]({ number: 1, copies: 4 });
    expect(asked?.copies).toBe(4);
    expect(answer.lines.map((it) => it.name)).toEqual(["Part", "Supports"]);
    expect(answer.notes[0]).toContain("is missing: layer_height");
    expect(answer.sources).toEqual([]);
    await expect(handlers["print.estimate"]({ number: 9, copies: 1 })).rejects.toThrow("9");
    await writeFile(join(folder, "printer.yaml"), "layer_hight: 1\n");
    await expect(handlers["print.estimate"]({ number: 1, copies: 1 })).rejects.toThrow("layer_height");
  } finally {
    await stop();
  }
});

test("only the last estimate that was asked for goes on", async () => {
  const signals: AbortSignal[] = [];
  const { handlers, stop } = start(async (_, signal) => {
    signals.push(signal);
    if (signals.length > 1) return MEASURED;
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    throw new Error("It was stopped.");
  });
  const first = handlers["print.estimate"]({ number: 1, copies: 1 });
  first.catch(() => {});
  while (!signals.length) await Bun.sleep(1);
  await handlers["print.estimate"]({ number: 1, copies: 2 });
  await expect(first).rejects.toThrow("stopped");
  expect(signals.map((it) => it.aborted)).toEqual([true, false]);
  await stop();
  expect(signals.map((it) => it.aborted)).toEqual([true, true]);
});

test("sends the differences to a scan with the version it was compared with", async () => {
  const project = new ProjectVersions(folder);
  const scan = join(folder, "scan.stl");
  await writeFile(scan, "a scan");
  const { handlers, stop } = start();
  try {
    const before = await handlers["part.mesh"]({ version: 1 });
    expect(before).not.toHaveProperty("scan");
    await compareScan(project, await project.read(1), scan, new AbortController().signal, async (params) => {
      const bytes = Buffer.alloc(5);
      bytes.writeFloatLE(-0.3);
      const fieldPath = join(params.outputFolder, "scan.bin");
      await writeFile(fieldPath, bytes);
      return {
        scanTriangles: 1,
        within: [],
        meanMm: 0,
        covered: 1,
        outwards: [],
        inwards: [],
        doubts: [],
        triangles: 1,
        fieldPath,
      };
    });
    const mesh = await handlers["part.mesh"]({ version: 1 });
    if (!("scan" in mesh) || !mesh.scan) throw new Error("There is no scan.");
    expect(mesh.scan).toMatchObject({ scaleMm: 0.5, chunks: 1 });
    const { data } = await handlers["part.chunk"]({ id: mesh.scan.id, index: 0 });
    expect(Buffer.from(data, "base64").readFloatLE(0)).toBeCloseTo(-0.3, 6);
  } finally {
    await stop();
  }
});
