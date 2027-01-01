// The part's triangles for the desktop app's 3D viewer (#52). The core reads the STL that a build or a version saved,
// simplifies it when it is large, and sends it in pieces small enough for one message each. The window never reads the
// project's files itself.
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { KeptScan, SCANS, scanFiles } from "./compare-scan.ts";
import { KeptTemperature } from "./kept-fields.ts";
import { KeptStress, LAST_BUILD, readLastBuild } from "./last-build.ts";
import { boundsOf, type Mesh, readStl, StlError } from "./stl.ts";
import { ProjectVersions } from "./versions.ts";

/** A large lattice part is simplified to about this many triangles. Most parts at 0.5 mm voxels have fewer. */
export const PREVIEW_TRIANGLES = 600_000;

/** Bytes of triangles in each piece: 2 MB, which is under 3 MB as base64, inside the 4 MB a message may hold. */
export const CHUNK_BYTES = 2 * 1024 * 1024;

/** The largest part file read, so that a broken one can't fill the memory. */
export const MOST_FILE_BYTES = 1024 * 1024 * 1024;

export class PartMeshError extends Error {}

/** Reads the STL of a saved version, or of the last part built when `version` is left out. */
export async function readPart(project: string, version?: number): Promise<Mesh> {
  const path =
    version === undefined ? join(project, LAST_BUILD) : join(new ProjectVersions(project).pathOf(version), "part.stl");
  if (version !== undefined && !(await lstat(new ProjectVersions(project).pathOf(version)).catch(() => undefined)))
    throw new PartMeshError(`There is no version ${version}.`);
  await refuseLinkedFolders(project, version);
  const info = await lstat(path).catch(() => undefined);
  if (!info)
    throw new PartMeshError(
      version === undefined
        ? "No part has been built yet. Build it first."
        : `Version ${version} has no surface to show. It was saved before Patina kept one, or this copy of the project came without it, because it isn't committed to Git. Run "patina rebuild ${version}" to make it again.`,
    );
  // A link could lead anywhere, so it is never followed.
  if (!info.isFile()) throw new PartMeshError(`${path} isn't a plain file, so Patina won't read it.`);
  if (info.size > MOST_FILE_BYTES) throw new PartMeshError(`${path} is too large to show.`);
  try {
    return readStl(new Uint8Array(await readFile(path)));
  } catch (error) {
    if (error instanceof StlError) throw new PartMeshError(error.message);
    throw error;
  }
}

/**
 * Fewer triangles for the same shape, by vertex clustering (Rossignac and Borrel, 1993): corners that fall in the same
 * cube of a grid become one, at their average, and triangles that lose a corner that way go. Small details smaller than
 * a cube are lost, which is why it is only for looking at the part, never for checking it. Returns the mesh as it is
 * when it is small enough already.
 */
export function simplify(mesh: Mesh, most = PREVIEW_TRIANGLES): Simplified {
  if (mesh.triangles <= most) return { mesh };
  if (most < 1 || most > 20_000_000) throw new RangeError("A preview has from 1 to 20,000,000 triangles.");
  const { min, max } = boundsOf(mesh);
  const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!(size > 0)) return { mesh: { positions: new Float32Array(), triangles: 0 }, ...noCells(mesh) };
  // A surface of n triangles is about √(n/2) cells across. Each try that leaves too many makes the cells larger.
  let cells = Math.max(2, Math.floor(Math.sqrt(most / 2)));
  for (let tries = 0; tries < 30; tries++) {
    const cellMm = size / cells;
    const result = cluster(mesh, min, size, cellMm, most);
    if (result) return { ...result, cellMm };
    cells = Math.max(1, Math.floor(cells / 1.25));
  }
  // Never reached for a real part: one cell holds the whole part, which leaves no triangles.
  return { mesh: { positions: new Float32Array(), triangles: 0 }, ...noCells(mesh), cellMm: size };
}

/**
 * A mesh to show. When simplified, `cells` says how its triangles stand for the part's own: `ofCorner` is the cell of
 * each corner of the part's triangles, `shown` the three cells of each shown triangle, and `count` how many cells.
 */
export type Simplified = { mesh: Mesh; cellMm?: number; cells?: Cells };
export type Cells = { ofCorner: Int32Array; shown: Int32Array; count: number };

const noCells = (mesh: Mesh) => ({
  cells: { ofCorner: new Int32Array(mesh.triangles * 3).fill(-1), shown: new Int32Array(), count: 0 },
});

/** Gives each different key the next number, from 0. A `Map` does the same, several times slower for millions of keys. */
class Numbered {
  #slots: Int32Array;
  #keys: Float64Array;
  #second: Float64Array;
  size = 0;

  constructor(expected: number) {
    const capacity = 2 ** Math.ceil(Math.log2(Math.max(16, expected * 2)));
    this.#slots = new Int32Array(capacity).fill(-1);
    this.#keys = new Float64Array(capacity / 2);
    this.#second = new Float64Array(capacity / 2);
  }

  /** The number of this pair of whole numbers. It is a new one when it equals `size` from before the call. */
  of(key: number, second = 0): number {
    const mask = this.#slots.length - 1;
    let slot = this.#hash(key, second) & mask;
    for (;;) {
      const number = this.#slots[slot] as number;
      if (number < 0) break;
      if (this.#keys[number] === key && this.#second[number] === second) return number;
      slot = (slot + 1) & mask;
    }
    if (this.size === this.#keys.length) {
      this.#grow();
      return this.of(key, second);
    }
    this.#slots[slot] = this.size;
    this.#keys[this.size] = key;
    this.#second[this.size] = second;
    return this.size++;
  }

  #hash(key: number, second: number): number {
    // Both halves of a key count, because it can be larger than 32 bits.
    let hash = Math.imul(key | 0, 0x9e3779b1) ^ Math.imul((key / 4294967296) | 0, 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 15) ^ (second | 0), 0xc2b2ae35);
    return hash ^ (hash >>> 13);
  }

  #grow() {
    const [keys, second] = [this.#keys, this.#second];
    this.#keys = new Float64Array(keys.length * 2);
    this.#second = new Float64Array(keys.length * 2);
    this.#keys.set(keys);
    this.#second.set(second);
    this.#slots = new Int32Array(keys.length * 4).fill(-1);
    const mask = this.#slots.length - 1;
    for (let number = 0; number < this.size; number++) {
      let slot = this.#hash(keys[number] as number, second[number] as number) & mask;
      while ((this.#slots[slot] as number) >= 0) slot = (slot + 1) & mask;
      this.#slots[slot] = number;
    }
  }
}

/** The mesh on a grid of this size, or nothing as soon as it is known to have more than `most` triangles. */
function cluster(
  mesh: Mesh,
  min: [number, number, number],
  sizeMm: number,
  cellMm: number,
  most: number,
): { mesh: Mesh; cells: Cells } | undefined {
  const { positions, triangles } = mesh;
  // Cells are numbered across the part. With up to about 200,000 cells along a side, every number is an exact integer.
  const across = Math.ceil(sizeMm / cellMm) + 2;
  const cells = new Numbered(most);
  let sums = new Float64Array(most * 3);
  let counts = new Uint32Array(most);
  const corner = new Int32Array(triangles * 3);
  for (let vertex = 0; vertex < triangles * 3; vertex++) {
    const x = positions[vertex * 3] as number;
    const y = positions[vertex * 3 + 1] as number;
    const z = positions[vertex * 3 + 2] as number;
    const cell = cells.of(
      Math.floor((x - min[0]) / cellMm) +
        across * (Math.floor((y - min[1]) / cellMm) + across * Math.floor((z - min[2]) / cellMm)),
    );
    if (cell >= counts.length) {
      const [oldSums, oldCounts] = [sums, counts];
      sums = new Float64Array(oldSums.length * 2 + 3);
      counts = new Uint32Array(oldCounts.length * 2 + 1);
      sums.set(oldSums);
      counts.set(oldCounts);
    }
    counts[cell] = (counts[cell] as number) + 1;
    sums[cell * 3] = (sums[cell * 3] as number) + x;
    sums[cell * 3 + 1] = (sums[cell * 3 + 1] as number) + y;
    sums[cell * 3 + 2] = (sums[cell * 3 + 2] as number) + z;
    corner[vertex] = cell;
  }
  const kept = new Int32Array(Math.min(triangles, most) * 3);
  const seen = new Numbered(most);
  for (let triangle = 0; triangle < triangles; triangle++) {
    const a = corner[triangle * 3] as number;
    const b = corner[triangle * 3 + 1] as number;
    const c = corner[triangle * 3 + 2] as number;
    if (a === b || b === c || a === c) continue;
    // The same three cells in another order face another way, so the order is kept but rotated to start at the least.
    const count = seen.size;
    const number =
      a < b && a < c
        ? seen.of(a * cells.size + b, c)
        : b < c
          ? seen.of(b * cells.size + c, a)
          : seen.of(c * cells.size + a, b);
    if (number < count) continue;
    if (count === most) return undefined;
    kept[count * 3] = a;
    kept[count * 3 + 1] = b;
    kept[count * 3 + 2] = c;
  }
  const shown = kept.slice(0, seen.size * 3);
  const out = new Float32Array(shown.length * 3);
  for (let index = 0; index < shown.length; index++) {
    const cell = shown[index] as number;
    const count = counts[cell] as number;
    for (let axis = 0; axis < 3; axis++) out[index * 3 + axis] = (sums[cell * 3 + axis] as number) / count;
  }
  return {
    mesh: { positions: out, triangles: seen.size },
    cells: { ofCorner: corner, shown, count: cells.size },
  };
}

/** The triangles as little-endian 32-bit floats, split into pieces of at most CHUNK_BYTES, each in base64. */
export function chunksOf({ positions }: Mesh): string[] {
  return piecesOf(floatBytes(positions));
}

const floatBytes = (values: Float32Array) => {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => void view.setFloat32(index * 4, value, true));
  return bytes;
};

/** Bytes in pieces of at most CHUNK_BYTES, each in base64. A piece of the mesh holds whole triangles, 36 bytes each. */
function piecesOf(bytes: Uint8Array): string[] {
  const chunks: string[] = [];
  const size = CHUNK_BYTES - (CHUNK_BYTES % 36);
  for (let start = 0; start < bytes.length; start += size)
    chunks.push(Buffer.from(bytes.subarray(start, start + size)).toString("base64"));
  return chunks;
}

/** A load's stress on each shown triangle (#57): a 32-bit float each, NaN where unread, then a byte each, 1 if unsure. */
export type ShownStress = { load: string; highestMpa: number; chunks: string[] };

const KeptStressList = z.array(KeptStress).max(100);

/**
 * The stress that a build or a version kept beside its part, for the triangles shown. A file that doesn't fit the part
 * is left out, and so is the whole list if its record can't be read: the overlay is only a picture, never a result.
 */
export async function readStress(
  project: string,
  version: number | undefined,
  shown: Simplified,
  partTriangles: number,
) {
  const where = version === undefined ? join(project, ".patina") : new ProjectVersions(project).pathOf(version);
  if (
    !(await refuseLinkedFolders(project, version).then(
      () => true,
      () => false,
    ))
  )
    return [];
  let listed: KeptStress[] | undefined;
  if (version === undefined) listed = (await readLastBuild(project))?.stress;
  else {
    const record = await readPlain(join(where, "stress.json"), 1024 * 1024).catch(() => undefined);
    let json: unknown;
    try {
      json = record ? JSON.parse(record.toString("utf8")) : undefined;
    } catch {
      json = undefined;
    }
    const parsed = KeptStressList.safeParse(json);
    listed = parsed.success ? parsed.data : undefined;
  }
  const found: ShownStress[] = [];
  for (const it of listed ?? []) {
    const chunks = await shownField(where, version, it.file, it.triangles, partTriangles, shown);
    if (chunks) found.push({ load: it.load, highestMpa: it.highestMpa, chunks });
  }
  return found;
}

/** The temperature on each shown triangle, laid out like the stress, in °C. */
export type ShownTemperature = { lowestCelsius: number; highestCelsius: number; chunks: string[] };

/**
 * The temperature that a build or a version kept beside its part, for the triangles shown, or undefined if there is none
 * that fits the part. Only a picture, never a result.
 */
export async function readTemperature(
  project: string,
  version: number | undefined,
  shown: Simplified,
  partTriangles: number,
): Promise<ShownTemperature | undefined> {
  const where = version === undefined ? join(project, ".patina") : new ProjectVersions(project).pathOf(version);
  if (
    !(await refuseLinkedFolders(project, version).then(
      () => true,
      () => false,
    ))
  )
    return undefined;
  let kept: KeptTemperature | undefined;
  if (version === undefined) kept = (await readLastBuild(project))?.temperature;
  else {
    const record = await readPlain(join(where, "temperature.json"), 64 * 1024).catch(() => undefined);
    try {
      const parsed = KeptTemperature.safeParse(record ? JSON.parse(record.toString("utf8")) : undefined);
      kept = parsed.success ? parsed.data : undefined;
    } catch {
      kept = undefined;
    }
  }
  if (!kept) return undefined;
  const chunks = await shownField(where, version, kept.file, kept.triangles, partTriangles, shown);
  return chunks && { lowestCelsius: kept.lowestCelsius, highestCelsius: kept.highestCelsius, chunks };
}

/** How far a scan of the printed part lies outwards or inwards on each shown triangle, laid out like the stress, in mm. */
export type ShownScan = { scaleMm: number; chunks: string[] };

/** The latest scan that was compared with this version, or undefined if there is none that fits. Never a result. */
export async function readScan(
  project: string,
  version: number | undefined,
  shown: Simplified,
  partTriangles: number,
): Promise<ShownScan | undefined> {
  if (version === undefined) return undefined;
  const files = scanFiles(project, version);
  try {
    for (const path of [join(project, ".patina"), join(project, SCANS)])
      if ((await lstat(path)).isSymbolicLink()) return undefined;
    const kept = KeptScan.parse(JSON.parse((await readPlain(files.record, 64 * 1024)).toString("utf8")));
    const { results } = await new ProjectVersions(project).read(version);
    if (kept.surfaceSha256 !== results.surfaceSha256 || kept.triangles !== partTriangles) return undefined;
    const bytes = await readPlain(files.field, partTriangles * 5);
    if (bytes.length !== partTriangles * 5) return undefined;
    return { scaleMm: kept.scaleMm, chunks: piecesOfField(bytes, partTriangles, shown, Math.abs) };
  } catch {
    // Only a picture, so one that can't be read is left out.
    return undefined;
  }
}

/** One kept field on the shown triangles, ready to send, or undefined if its file doesn't fit the part. */
async function shownField(
  where: string,
  version: number | undefined,
  file: string,
  triangles: number,
  partTriangles: number,
  shown: Simplified,
): Promise<string[] | undefined> {
  if (triangles !== partTriangles) return undefined;
  const name = version === undefined ? `last-build-${file}` : file;
  const bytes = await readPlain(join(where, name), partTriangles * 5 + 1).catch(() => undefined);
  if (bytes?.length !== partTriangles * 5) return undefined;
  return piecesOfField(bytes, partTriangles, shown);
}

function piecesOfField(bytes: Uint8Array, partTriangles: number, shown: Simplified, size?: (value: number) => number) {
  const { values, unsure } = shownStress(bytes, partTriangles, shown, size);
  const count = shown.mesh.triangles;
  const joined = new Uint8Array(count * 5);
  joined.set(floatBytes(values), 0);
  joined.set(unsure, count * 4);
  return piecesOf(joined);
}

/**
 * The stress, or the temperature, on each shown triangle. A simplified one stands for many of the part's own, so it takes the highest stress
 * of any of them that touch its corners' cells, and is unsure if any of them is, or couldn't be read. That way a peak, or
 * a doubtful place, never disappears into a low colour because its own triangle was merged away. `size` says which value is
 * the highest: for a scan that is the one furthest from 0, to either side.
 */
export function shownStress(
  bytes: Uint8Array,
  partTriangles: number,
  shown: Simplified,
  size: (value: number) => number = (value) => value,
) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const stressOf = (triangle: number) => view.getFloat32(triangle * 4, true);
  // Unread counts as unsure, so that it shows grey rather than as no stress at all.
  const unsureOf = (triangle: number) =>
    bytes[partTriangles * 4 + triangle] === 1 || !Number.isFinite(stressOf(triangle));
  const count = shown.mesh.triangles;
  const values = new Float32Array(count);
  const unsure = new Uint8Array(count);
  const { cells } = shown;
  if (!cells) {
    for (let index = 0; index < count; index++) {
      values[index] = stressOf(index);
      unsure[index] = unsureOf(index) ? 1 : 0;
    }
    return { values, unsure };
  }
  const highest = new Float32Array(cells.count).fill(Number.NaN);
  const doubt = new Uint8Array(cells.count);
  for (let triangle = 0; triangle < partTriangles; triangle++) {
    const value = stressOf(triangle);
    const unsureHere = unsureOf(triangle);
    for (let corner = 0; corner < 3; corner++) {
      const cell = cells.ofCorner[triangle * 3 + corner] ?? -1;
      if (cell < 0) continue;
      if (Number.isFinite(value) && !(size(value) <= size(highest[cell] as number))) highest[cell] = value;
      if (unsureHere) doubt[cell] = 1;
    }
  }
  for (let index = 0; index < count; index++) {
    let value = Number.NaN;
    let unsureHere = false;
    for (let corner = 0; corner < 3; corner++) {
      const cell = cells.shown[index * 3 + corner] ?? 0;
      const here = highest[cell] as number;
      if (Number.isFinite(here) && !(size(here) <= size(value))) value = here;
      if (doubt[cell]) unsureHere = true;
    }
    values[index] = value;
    unsure[index] = unsureHere ? 1 : 0;
  }
  return { values, unsure };
}

/** The folders on the way to a part, which must not be links, as for its file. */
async function refuseLinkedFolders(project: string, version: number | undefined) {
  const folders =
    version === undefined
      ? [join(project, ".patina")]
      : [join(project, "versions"), new ProjectVersions(project).pathOf(version)];
  for (const folder of folders)
    if ((await lstat(folder).catch(() => undefined))?.isSymbolicLink())
      throw new PartMeshError(`${folder} is a link, so Patina won't read the part through it.`);
}

/** A plain file of at most `most` bytes. A link is never followed. */
async function readPlain(path: string, most: number) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > most) throw new PartMeshError(`${path} can't be read.`);
  return readFile(path);
}
