import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHUNK_BYTES,
  chunksOf,
  PartMeshError,
  readPart,
  readStress,
  readTemperature,
  shownStress,
  simplify,
} from "./part-mesh.ts";
import { boundsOf, type Mesh } from "./stl.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-mesh-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

/** A binary STL of these triangles. */
function stl(mesh: Mesh) {
  const bytes = new Uint8Array(84 + mesh.triangles * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, mesh.triangles, true);
  mesh.positions.forEach((value, index) => {
    const [triangle, corner] = [Math.floor(index / 9), index % 9];
    view.setFloat32(84 + triangle * 50 + 12 + corner * 4, value, true);
  });
  return bytes;
}

/** A sphere of this radius, cut into bands and slices: a closed surface with 2 × bands × slices triangles. */
function sphere(radius: number, bands: number, slices: number): Mesh {
  const at = (band: number, slice: number) => {
    const [polar, around] = [(Math.PI * band) / bands, (2 * Math.PI * slice) / slices];
    return [
      radius * Math.sin(polar) * Math.cos(around),
      radius * Math.sin(polar) * Math.sin(around),
      radius * Math.cos(polar),
    ];
  };
  const values: number[] = [];
  for (let band = 0; band < bands; band++)
    for (let slice = 0; slice < slices; slice++) {
      const [a, b, c, d] = [at(band, slice), at(band + 1, slice), at(band + 1, slice + 1), at(band, slice + 1)];
      values.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  return { positions: Float32Array.from(values), triangles: values.length / 9 };
}

test("a small part is sent as it is", () => {
  const mesh = sphere(10, 8, 8);
  expect(simplify(mesh, 1000)).toEqual({ mesh });
});

test("a large part is simplified under the limit, and keeps its size", () => {
  const mesh = sphere(10, 400, 400);
  const { mesh: simple, cellMm } = simplify(mesh, 20_000);
  expect(simple.triangles).toBeGreaterThan(1000);
  expect(simple.triangles).toBeLessThanOrEqual(20_000);
  expect(cellMm).toBeGreaterThan(0);
  const [before, after] = [boundsOf(mesh), boundsOf(simple)];
  for (let axis = 0; axis < 3; axis++) {
    expect(Math.abs((after.min[axis] as number) - (before.min[axis] as number))).toBeLessThan(cellMm as number);
    expect(Math.abs((after.max[axis] as number) - (before.max[axis] as number))).toBeLessThan(cellMm as number);
  }
  // Every corner stays near the sphere.
  for (let index = 0; index < simple.positions.length; index += 3) {
    const [x, y, z] = [simple.positions[index], simple.positions[index + 1], simple.positions[index + 2]] as number[];
    expect(Math.abs(Math.hypot(x as number, y as number, z as number) - 10)).toBeLessThan(cellMm as number);
  }
});

test("a part with no size has nothing to show, and a limit must make sense", () => {
  const flat = { positions: new Float32Array(9 * 5), triangles: 5 };
  expect(simplify(flat, 2).mesh.triangles).toBe(0);
  expect(() => simplify(sphere(1, 10, 10), 0)).toThrow(RangeError);
});

test("the pieces hold whole triangles, fit in a message, and join back into the part", () => {
  const mesh = sphere(5, 200, 200);
  const chunks = chunksOf(mesh);
  expect(chunks.length).toBeGreaterThan(1);
  const joined = Buffer.concat(chunks.map((it) => Buffer.from(it, "base64")));
  for (const chunk of chunks) expect(Buffer.from(chunk, "base64").length % 36).toBe(0);
  expect(Math.max(...chunks.map((it) => it.length))).toBeLessThanOrEqual(Math.ceil(CHUNK_BYTES / 3) * 4);
  expect([...new Float32Array(joined.buffer, joined.byteOffset, joined.length / 4)]).toEqual([...mesh.positions]);
  expect(chunksOf({ positions: new Float32Array(), triangles: 0 })).toEqual([]);
});

test("reads the last part built, or a saved version's", async () => {
  await mkdir(join(folder, ".patina"));
  await writeFile(join(folder, ".patina", "last-build.stl"), stl(sphere(3, 4, 4)));
  expect((await readPart(folder)).triangles).toBe(32);
  await mkdir(join(folder, "versions", "0002"), { recursive: true });
  await writeFile(join(folder, "versions", "0002", "part.stl"), stl(sphere(3, 2, 4)));
  expect((await readPart(folder, 2)).triangles).toBe(16);
});

test("says what to do when there is no part, and never follows a link", async () => {
  await expect(readPart(folder)).rejects.toThrow("No part has been built yet.");
  await expect(readPart(folder, 3)).rejects.toThrow("There is no version 3.");
  await mkdir(join(folder, "versions", "0003"), { recursive: true });
  await expect(readPart(folder, 3)).rejects.toThrow("Version 3 has no surface to show.");
  const elsewhere = join(folder, "elsewhere.stl");
  await writeFile(elsewhere, stl(sphere(3, 4, 4)));
  await mkdir(join(folder, ".patina"));
  await symlink(elsewhere, join(folder, ".patina", "last-build.stl")).catch(() => undefined);
  if (await Bun.file(join(folder, ".patina", "last-build.stl")).exists())
    await expect(readPart(folder)).rejects.toThrow("isn't a plain file");
});

test("never reads a part, or its stress, through a linked folder", async () => {
  const elsewhere = join(folder, "elsewhere");
  await mkdir(elsewhere);
  await writeFile(join(elsewhere, "part.stl"), stl(sphere(3, 4, 4)));
  await writeFile(join(elsewhere, "stress-1.bin"), stressFile([1, 2], [0, 0]));
  await writeFile(
    join(elsewhere, "stress.json"),
    JSON.stringify([{ load: "a", file: "stress-1.bin", triangles: 2, highestMpa: 2 }]),
  );
  await mkdir(join(folder, "versions"));
  const linked = await symlink(elsewhere, join(folder, "versions", "0001"), "dir").then(
    () => true,
    () => false,
  );
  // Windows lets only some accounts make links.
  if (!linked) return;
  await expect(readPart(folder, 1)).rejects.toThrow("is a link");
  expect(await readStress(folder, 1, { mesh: { positions: new Float32Array(18), triangles: 2 } }, 2)).toEqual([]);

  await symlink(elsewhere, join(folder, ".patina"), "dir");
  await expect(readPart(folder)).rejects.toThrow("is a link");
});

test("a part file that isn't an STL is refused with what to do", async () => {
  await mkdir(join(folder, ".patina"));
  await writeFile(join(folder, ".patina", "last-build.stl"), "not a part");
  const error = await readPart(folder).catch((it) => it);
  expect(error).toBeInstanceOf(PartMeshError);
  expect(error.message).toContain("Build the part again");
});

/** A stress file: a float for each triangle, then a byte each, 1 where unsure. */
function stressFile(values: number[], unsure: number[]) {
  const bytes = new Uint8Array(values.length * 5);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => void view.setFloat32(index * 4, value, true));
  bytes.set(unsure, values.length * 4);
  return bytes;
}

const record = (stress: unknown[]) =>
  JSON.stringify({ from: "check", voxelSizeMm: 0.5, sizeMm: [1, 1, 1], parameters: [], modelSha256: "x", stress });

test("the last build's stress comes with it, for the triangles shown", async () => {
  const mesh = sphere(3, 2, 2); // 8 triangles.
  await mkdir(join(folder, ".patina"));
  await writeFile(join(folder, ".patina", "last-build.stl"), stl(mesh));
  await writeFile(
    join(folder, ".patina", "last-build.json"),
    record([
      { load: "shelf", file: "stress-1.bin", triangles: 8, highestMpa: 8 },
      { load: "wrong size", file: "stress-2.bin", triangles: 7, highestMpa: 1 },
      { load: "missing", file: "stress-3.bin", triangles: 8, highestMpa: 1 },
    ]),
  );
  await writeFile(
    join(folder, ".patina", "last-build-stress-1.bin"),
    stressFile([1, 2, 3, 4, 5, 6, 7, 8], [0, 0, 0, 0, 0, 0, 0, 1]),
  );
  await writeFile(
    join(folder, ".patina", "last-build-stress-2.bin"),
    stressFile([1, 2, 3, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0]),
  );
  // Shown as the part is: its own 8 triangles.
  const shown = { mesh: { positions: new Float32Array(72), triangles: 8 } };
  const [stress, ...others] = await readStress(folder, undefined, shown, 8);
  expect(others).toEqual([]);
  expect(stress?.load).toBe("shelf");
  const bytes = Buffer.concat((stress?.chunks ?? []).map((it) => Buffer.from(it, "base64")));
  expect([bytes.readFloatLE(4), bytes.readFloatLE(28), bytes[32 + 1], bytes[32 + 7]]).toEqual([2, 8, 0, 1]);
});

test("a simplified part never loses a peak or a doubtful place, however its triangles were merged", () => {
  const part = sphere(10, 120, 240);
  const shown = simplify(part, 2_000);
  expect(shown.cells).toBeDefined();
  // A low stress everywhere, but for one triangle with a high stress that can't be trusted, and one that wasn't read.
  const values = new Array<number>(part.triangles).fill(1);
  const unsure = new Array<number>(part.triangles).fill(0);
  const [peak, unread] = [Math.floor(part.triangles / 3), Math.floor((part.triangles * 2) / 3)];
  values[peak] = 100;
  unsure[peak] = 1;
  values[unread] = Number.NaN;
  const shownStressOf = shownStress(stressFile(values, unsure), part.triangles, shown);
  expect(Math.max(...shownStressOf.values)).toBe(100);
  const peakAt = shownStressOf.values.indexOf(100);
  expect(shownStressOf.unsure[peakAt]).toBe(1);
  // The unread one shows as unsure too, and doubt never spreads to the whole part.
  const doubtful = shownStressOf.unsure.reduce((sum, it) => sum + it, 0);
  expect(doubtful).toBeGreaterThan(1);
  expect(doubtful).toBeLessThan(shown.mesh.triangles / 20);
  expect(shownStressOf.values.every((it) => it === 1 || it === 100)).toBe(true);
});

test("a version's stress is listed in its stress.json, and a broken list shows none", async () => {
  const version = join(folder, "versions", "0001");
  await mkdir(version, { recursive: true });
  await writeFile(join(version, "stress-1.bin"), stressFile([5, 6], [1, 0]));
  const shown = { mesh: { positions: new Float32Array(18), triangles: 2 } };
  await writeFile(
    join(version, "stress.json"),
    JSON.stringify([{ load: "a", file: "stress-1.bin", triangles: 2, highestMpa: 6 }]),
  );
  expect((await readStress(folder, 1, shown, 2)).map((it) => it.load)).toEqual(["a"]);
  await writeFile(
    join(version, "stress.json"),
    JSON.stringify([{ load: "a", file: "../elsewhere.bin", triangles: 2, highestMpa: 6 }]),
  );
  expect(await readStress(folder, 1, shown, 2)).toEqual([]);
  await writeFile(join(version, "stress.json"), "not json");
  expect(await readStress(folder, 1, shown, 2)).toEqual([]);
});

test("the temperature comes with the last build and with a version, and a file that doesn't fit shows none", async () => {
  const shown = { mesh: { positions: new Float32Array(18), triangles: 2 } };
  const kept = { file: "temperature.bin", triangles: 2, lowestCelsius: 20, highestCelsius: 68 };
  await mkdir(join(folder, ".patina"));
  await writeFile(
    join(folder, ".patina", "last-build.json"),
    JSON.stringify({ ...JSON.parse(record([])), temperature: kept }),
  );
  await writeFile(join(folder, ".patina", "last-build-temperature.bin"), stressFile([20, 68], [0, 1]));
  const last = await readTemperature(folder, undefined, shown, 2);
  expect(last).toMatchObject({ lowestCelsius: 20, highestCelsius: 68 });
  const bytes = Buffer.concat((last?.chunks ?? []).map((it) => Buffer.from(it, "base64")));
  expect([bytes.readFloatLE(0), bytes.readFloatLE(4), bytes[8], bytes[9]]).toEqual([20, 68, 0, 1]);
  expect(await readTemperature(folder, undefined, shown, 3)).toBeUndefined();

  const version = join(folder, "versions", "0001");
  await mkdir(version, { recursive: true });
  expect(await readTemperature(folder, 1, shown, 2)).toBeUndefined();
  await writeFile(join(version, "temperature.bin"), stressFile([30, 40], [0, 0]));
  await writeFile(join(version, "temperature.json"), JSON.stringify(kept));
  expect((await readTemperature(folder, 1, shown, 2))?.highestCelsius).toBe(68);
  await writeFile(join(version, "temperature.json"), JSON.stringify({ ...kept, file: "../elsewhere.bin" }));
  expect(await readTemperature(folder, 1, shown, 2)).toBeUndefined();
  await writeFile(join(version, "temperature.json"), "not json");
  expect(await readTemperature(folder, 1, shown, 2)).toBeUndefined();
});
