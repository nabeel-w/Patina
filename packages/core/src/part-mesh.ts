// The part's triangles for the desktop app's 3D viewer (#52). The core reads the STL that a build or a version saved,
// simplifies it when it is large, and sends it in pieces small enough for one message each. The window never reads the
// project's files itself.
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { KeptStress, LAST_BUILD, readLastBuild } from "./mcp.ts";
import { boundsOf, type Mesh, readStl, StlError } from "./stl.ts";
import { ProjectVersions } from "./versions.ts";

/** A large lattice part is simplified to about this many triangles, which a laptop draws smoothly. */
export const PREVIEW_TRIANGLES = 300_000;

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
  const info = await lstat(path).catch(() => undefined);
  if (!info)
    throw new PartMeshError(
      version === undefined
        ? "No part has been built yet. Build it first."
        : `Version ${version} was saved before Patina kept each version's surface, so it can't be shown.`,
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
  if (!(size > 0)) return { mesh: { positions: new Float32Array(), triangles: 0 }, kept: new Int32Array() };
  // A surface of n triangles is about √(n/2) cells across. Each try that leaves too many makes the cells larger.
  let cells = Math.max(2, Math.floor(Math.sqrt(most / 2)));
  for (let tries = 0; tries < 30; tries++) {
    const cellMm = size / cells;
    const result = cluster(mesh, min, size, cellMm);
    if (result.mesh.triangles <= most) return { ...result, cellMm };
    cells = Math.max(1, Math.floor(cells / 1.25));
  }
  // Never reached for a real part: one cell holds the whole part, which leaves no triangles.
  return { mesh: { positions: new Float32Array(), triangles: 0 }, kept: new Int32Array(), cellMm: size };
}

/** A mesh to show. `kept` is, for each of its triangles, the one of the part's own that it came from, if simplified. */
export type Simplified = { mesh: Mesh; cellMm?: number; kept?: Int32Array };

function cluster(
  mesh: Mesh,
  min: [number, number, number],
  sizeMm: number,
  cellMm: number,
): { mesh: Mesh; kept: Int32Array } {
  const { positions } = mesh;
  // Cells are numbered across the part. With up to about 200,000 cells along a side, every number is an exact integer.
  const across = Math.ceil(sizeMm / cellMm) + 2;
  const cellOf = new Map<number, number>();
  const sums: number[] = [];
  const counts: number[] = [];
  const corner = new Int32Array(mesh.triangles * 3);
  for (let vertex = 0; vertex < mesh.triangles * 3; vertex++) {
    const [x, y, z] = [positions[vertex * 3] ?? 0, positions[vertex * 3 + 1] ?? 0, positions[vertex * 3 + 2] ?? 0];
    const key =
      Math.floor((x - min[0]) / cellMm) +
      across * (Math.floor((y - min[1]) / cellMm) + across * Math.floor((z - min[2]) / cellMm));
    let cell = cellOf.get(key);
    if (cell === undefined) {
      cell = counts.length;
      cellOf.set(key, cell);
      counts.push(0);
      sums.push(0, 0, 0);
    }
    counts[cell] = (counts[cell] ?? 0) + 1;
    sums[cell * 3] = (sums[cell * 3] ?? 0) + x;
    sums[cell * 3 + 1] = (sums[cell * 3 + 1] ?? 0) + y;
    sums[cell * 3 + 2] = (sums[cell * 3 + 2] ?? 0) + z;
    corner[vertex] = cell;
  }
  const kept: number[] = [];
  const from: number[] = [];
  const seen = new Set<string>();
  for (let triangle = 0; triangle < mesh.triangles; triangle++) {
    const [a, b, c] = [corner[triangle * 3] ?? 0, corner[triangle * 3 + 1] ?? 0, corner[triangle * 3 + 2] ?? 0];
    if (a === b || b === c || a === c) continue;
    // The same three cells in another order face another way, so the order is kept but rotated to start at the least.
    const first = Math.min(a, b, c);
    const key = first === a ? `${a},${b},${c}` : first === b ? `${b},${c},${a}` : `${c},${a},${b}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(a, b, c);
    from.push(triangle);
  }
  const out = new Float32Array(kept.length * 3);
  kept.forEach((cell, index) => {
    const count = counts[cell] ?? 1;
    for (let axis = 0; axis < 3; axis++) out[index * 3 + axis] = (sums[cell * 3 + axis] ?? 0) / count;
  });
  return { mesh: { positions: out, triangles: kept.length / 3 }, kept: Int32Array.from(from) };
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
    if (it.triangles !== partTriangles) continue;
    const name = version === undefined ? `last-build-${it.file}` : it.file;
    const bytes = await readPlain(join(where, name), partTriangles * 5 + 1).catch(() => undefined);
    if (bytes?.length !== partTriangles * 5) continue;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const count = shown.mesh.triangles;
    const values = new Float32Array(count);
    const unsure = new Uint8Array(count);
    for (let index = 0; index < count; index++) {
      const from = shown.kept ? (shown.kept[index] ?? 0) : index;
      values[index] = view.getFloat32(from * 4, true);
      unsure[index] = bytes[partTriangles * 4 + from] === 1 ? 1 : 0;
    }
    const joined = new Uint8Array(count * 5);
    joined.set(floatBytes(values), 0);
    joined.set(unsure, count * 4);
    found.push({ load: it.load, highestMpa: it.highestMpa, chunks: piecesOf(joined) });
  }
  return found;
}

/** A plain file of at most `most` bytes. A link is never followed. */
async function readPlain(path: string, most: number) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > most) throw new PartMeshError(`${path} can't be read.`);
  return readFile(path);
}
