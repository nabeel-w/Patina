// Which way each corner of the part faces, for the light (#235). The core sends loose triangles, and lighting each by
// itself makes a curved surface look like cut glass. Here a corner takes the average of the triangles that meet there,
// except across a sharp edge, so that a round wall looks round and the edge of a plate stays an edge.

/** Triangles that meet at more than this are two faces with an edge between them. */
const EDGE_DEGREES = 38;

/** A number for each corner that is the same for corners at the same place, and how many places there are. */
export function placesOf(positions: Float32Array): { place: Uint32Array; count: number } {
  const corners = positions.length / 3;
  // The bits of the numbers, so that only corners at exactly the same place count as one. -0 is made 0 first.
  const bits = new Uint32Array(Float32Array.from(positions, (it) => it + 0).buffer);
  const size = 2 ** Math.ceil(Math.log2(Math.max(2, corners * 2)));
  const table = new Int32Array(size).fill(-1);
  const place = new Uint32Array(corners);
  let count = 0;
  for (let corner = 0; corner < corners; corner++) {
    const [x, y, z] = [bits[corner * 3] ?? 0, bits[corner * 3 + 1] ?? 0, bits[corner * 3 + 2] ?? 0];
    let hash = Math.imul(x, 73_856_093) ^ Math.imul(y, 19_349_663) ^ Math.imul(z, 83_492_791);
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
    let slot = (hash ^ (hash >>> 13)) & (size - 1);
    for (;;) {
      const other = table[slot] ?? -1;
      if (other < 0) {
        table[slot] = corner;
        place[corner] = count++;
        break;
      }
      if (bits[other * 3] === x && bits[other * 3 + 1] === y && bits[other * 3 + 2] === z) {
        place[corner] = place[other] ?? 0;
        break;
      }
      slot = (slot + 1) & (size - 1);
    }
  }
  return { place, count };
}

/** A direction for each corner of the triangles, three numbers each, of length 1. */
export function normalsOf(positions: Float32Array, edgeDegrees = EDGE_DEGREES): Float32Array {
  const corners = positions.length / 3;
  const triangles = corners / 3;
  // Each triangle's direction, with its area as the length, so that slivers count for little.
  const faces = new Float32Array(triangles * 3);
  const units = new Float32Array(triangles * 3);
  for (let it = 0; it < triangles; it++) {
    const p = (index: number) => positions[it * 9 + index] ?? 0;
    const [ax, ay, az] = [p(3) - p(0), p(4) - p(1), p(5) - p(2)];
    const [bx, by, bz] = [p(6) - p(0), p(7) - p(1), p(8) - p(2)];
    const [x, y, z] = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    const length = Math.sqrt(x * x + y * y + z * z);
    faces.set([x, y, z], it * 3);
    if (length > 0) units.set([x / length, y / length, z / length], it * 3);
  }

  // The corners at each place, one list after another.
  const { place, count } = placesOf(positions);
  const starts = new Uint32Array(count + 1);
  for (const it of place) starts[it + 1] = (starts[it + 1] ?? 0) + 1;
  for (let it = 0; it < count; it++) starts[it + 1] = (starts[it + 1] ?? 0) + (starts[it] ?? 0);
  const next = starts.slice();
  const meeting = new Uint32Array(corners);
  for (let corner = 0; corner < corners; corner++) {
    const at = next[place[corner] ?? 0] ?? 0;
    meeting[at] = corner;
    next[place[corner] ?? 0] = at + 1;
  }

  const least = Math.cos((edgeDegrees * Math.PI) / 180);
  const normals = new Float32Array(positions.length);
  for (let corner = 0; corner < corners; corner++) {
    const own = Math.floor(corner / 3) * 3;
    const [ux, uy, uz] = [units[own] ?? 0, units[own + 1] ?? 0, units[own + 2] ?? 0];
    const flat = ux === 0 && uy === 0 && uz === 0;
    let [x, y, z] = [0, 0, 0];
    const here = place[corner] ?? 0;
    for (let at = starts[here] ?? 0; at < (starts[here + 1] ?? 0); at++) {
      const other = Math.floor((meeting[at] ?? 0) / 3) * 3;
      const along = ux * (units[other] ?? 0) + uy * (units[other + 1] ?? 0) + uz * (units[other + 2] ?? 0);
      // A triangle without an area has no direction of its own, so it takes everyone's.
      if (!flat && along < least) continue;
      x += faces[other] ?? 0;
      y += faces[other + 1] ?? 0;
      z += faces[other + 2] ?? 0;
    }
    const length = Math.sqrt(x * x + y * y + z * z);
    if (length > 0) normals.set([x / length, y / length, z / length], corner * 3);
    else normals.set(flat ? [0, 0, 1] : [ux, uy, uz], corner * 3);
  }
  return normals;
}
