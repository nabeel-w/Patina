// Reads an STL file into triangles for the 3D viewer (#52). The file comes from the core, which read it from a version
// that a model built, so nothing in it is trusted: every count and number is checked before it is used.

/** Every triangle's three corners, nine numbers each, in mm. */
export type Mesh = { positions: Float32Array; triangles: number };

/** The largest part the viewer takes. A larger one would need a simplified preview mesh first. */
export const MAX_TRIANGLES = 20_000_000;

const HEADER = 80;
const TRIANGLE = 50;

export class StlError extends Error {}

/** Reads a binary or ASCII STL. Throws StlError with a message for the person if it can't. */
export function readStl(bytes: Uint8Array): Mesh {
  if (bytes.length >= HEADER + 4) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint32(HEADER, true);
    // An ASCII file can start with "solid" too, so a binary one is known by its length.
    if (HEADER + 4 + count * TRIANGLE === bytes.length) return readBinary(view, count);
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (/^\s*solid\b/.test(text)) return readAscii(text);
  throw new StlError("The part's file isn't an STL that Patina can read. Build the part again.");
}

function readBinary(view: DataView, count: number): Mesh {
  if (count > MAX_TRIANGLES) throw tooLarge(count);
  const positions = new Float32Array(count * 9);
  for (let triangle = 0; triangle < count; triangle++) {
    // Each triangle is a normal, then three corners, then two bytes that nothing uses.
    const start = HEADER + 4 + triangle * TRIANGLE + 12;
    for (let index = 0; index < 9; index++) {
      const value = view.getFloat32(start + index * 4, true);
      if (!Number.isFinite(value)) throw notANumber(triangle);
      positions[triangle * 9 + index] = value;
    }
  }
  return { positions, triangles: count };
}

function readAscii(text: string): Mesh {
  const values: number[] = [];
  for (const match of text.matchAll(/^\s*vertex\s+(\S+)\s+(\S+)\s+(\S+)/gm)) {
    for (const it of match.slice(1, 4)) {
      const value = Number(it);
      if (!Number.isFinite(value)) throw notANumber(Math.floor(values.length / 9));
      values.push(value);
    }
    if (values.length > MAX_TRIANGLES * 9) throw tooLarge(values.length / 9);
  }
  if (values.length % 9) throw new StlError("The part's file ends partway through a triangle. Build the part again.");
  return { positions: Float32Array.from(values), triangles: values.length / 9 };
}

const tooLarge = (count: number) =>
  new StlError(`The part has ${Math.round(count).toLocaleString("en-GB")} triangles, more than the viewer can show.`);
const notANumber = (triangle: number) =>
  new StlError(`Triangle ${triangle + 1} of the part's file has a corner that isn't a number. Build the part again.`);

/** The box around a mesh, in mm. */
export function boundsOf({ positions }: Mesh): { min: [number, number, number]; max: [number, number, number] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index++) {
    const axis = index % 3;
    const value = positions[index] as number;
    min[axis] = Math.min(min[axis] as number, value);
    max[axis] = Math.max(max[axis] as number, value);
  }
  return { min: min as [number, number, number], max: max as [number, number, number] };
}
