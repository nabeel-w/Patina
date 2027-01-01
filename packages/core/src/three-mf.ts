// Writes a part as a 3MF file, which says that its sizes are in millimetres and can carry text. It follows the 3MF Core
// Specification 1.3 (https://github.com/3MFConsortium/spec_core), with nothing from the extensions.
import type { Vector } from "@patina/requirements";
import type { Mesh } from "./stl.ts";
import { writeZip } from "./zip.ts";

/** Names that the specification sets. A name of our own has to be in our own namespace. */
export type Facts = {
  title: string;
  description: string;
  application: string;
  createdAt: Date;
  own: [string, string][];
  /** The direction that is up when it is printed, with length 1. Without it, the part stays as it was modelled. */
  up?: Vector;
};

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>
`;
const RELATIONSHIPS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>
`;

/** About how much text is made at a time. */
const PIECE = 1 << 20;

/** The text has no control characters left, which XML can't hold: see `printable`. */
const escaped = (text: string) =>
  text.replace(/[&<>"\n\t]/g, (it) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[it] ?? it);

/** The shortest number that reads back as the same 32-bit one, which is what the STL holds. */
export function shortest(value: number): string {
  for (let digits = 6; digits < 9; digits++) {
    const rounded = Number(value.toPrecision(digits));
    if (Math.fround(rounded) === value) return String(rounded);
  }
  return String(Number(value.toPrecision(9)));
}

/**
 * Gives corners at exactly the same place one number, because a 3MF file lists each corner once. Triangles with two
 * corners at one place have no area, and the specification doesn't allow them, so they are left out.
 */
export function shareCorners({ positions, triangles }: Mesh): { corners: Float32Array; indices: Uint32Array } {
  const corners = new Float32Array(positions.length);
  const bits = new Uint32Array(corners.buffer);
  const indices = new Uint32Array(triangles * 3);
  // A closed surface has about half as many corners as triangles. The table grows if it turns out fuller.
  let table = new Int32Array(1 << Math.max(4, Math.ceil(Math.log2(triangles + 1)) + 1)).fill(-1);
  let count = 0;
  const slotOf = (x: number, y: number, z: number) => {
    let hash = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b) ^ Math.imul(z, 0xc2b2ae35);
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
    let slot = (hash ^ (hash >>> 13)) & (table.length - 1);
    for (;;) {
      const at = table[slot] as number;
      if (at < 0 || (bits[at * 3] === x && bits[at * 3 + 1] === y && bits[at * 3 + 2] === z)) return slot;
      slot = (slot + 1) & (table.length - 1);
    }
  };
  let used = 0;
  for (let triangle = 0; triangle < triangles; triangle++) {
    const own = [0, 0, 0];
    for (let corner = 0; corner < 3; corner++) {
      const from = (triangle * 3 + corner) * 3;
      // Written where the next new corner would go, so its bits can be compared. Adding 0 turns -0 into 0.
      for (let axis = 0; axis < 3; axis++) corners[count * 3 + axis] = (positions[from + axis] as number) + 0;
      const slot = slotOf(bits[count * 3] as number, bits[count * 3 + 1] as number, bits[count * 3 + 2] as number);
      if ((table[slot] as number) < 0) table[slot] = count++;
      own[corner] = table[slot] as number;
      if (count * 2 > table.length) {
        table = new Int32Array(table.length * 2).fill(-1);
        for (let it = 0; it < count; it++)
          table[slotOf(bits[it * 3] as number, bits[it * 3 + 1] as number, bits[it * 3 + 2] as number)] = it;
      }
    }
    const [a, b, c] = own as [number, number, number];
    if (a === b || b === c || a === c) continue;
    indices.set(own, used);
    used += 3;
  }
  return { corners: corners.subarray(0, count * 3), indices: indices.subarray(0, used) };
}

/**
 * Turns the part by the shortest way so that this direction is up, and puts it on the plate, where no number is negative.
 * Returns the specification's twelve numbers: where x, y and z go, and then how far everything moves.
 */
export function placement([x, y, z]: Vector, corners: Float32Array): number[] {
  // For a direction that is straight down, any half turn is as short as another. This one is about x.
  const turn =
    z < -1 + 1e-9
      ? [1, 0, 0, 0, -1, 0, 0, 0, -1]
      : [1 - (x * x) / (1 + z), (-x * y) / (1 + z), x, (-x * y) / (1 + z), 1 - (y * y) / (1 + z), y, -x, -y, z];
  const at = (index: number) => turn[index] as number;
  const least = [Infinity, Infinity, Infinity];
  for (let it = 0; it < corners.length; it += 3) {
    const [a, b, c] = [corners[it] as number, corners[it + 1] as number, corners[it + 2] as number];
    for (let axis = 0; axis < 3; axis++)
      least[axis] = Math.min(least[axis] as number, a * at(axis) + b * at(axis + 3) + c * at(axis + 6));
  }
  // Adding 0 turns -0 into 0.
  return [...turn, ...least.map((it) => (Number.isFinite(it) ? -it : 0))].map((it) => Number(it.toFixed(9)) + 0);
}

function* lines(count: number, line: (index: number) => string): Generator<string> {
  let text = "";
  for (let index = 0; index < count; index++) {
    text += line(index);
    if (text.length < PIECE) continue;
    yield text;
    text = "";
  }
  yield text;
}

function* model(mesh: Mesh, { title, description, application, createdAt, own, up }: Facts): Generator<string> {
  const { corners, indices } = shareCorners(mesh);
  const metadata = [
    ["Title", title],
    ["Description", description],
    ["Application", application],
    ["CreationDate", createdAt.toISOString()],
    ...own.map(([name, text]) => [`patina:${name}`, text]),
  ] as [string, string][];
  yield `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-GB" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:patina="https://github.com/nabeel-w/Patina/3mf/2026">
${metadata.map(([name, text]) => ` <metadata name="${name}">${escaped(text)}</metadata>\n`).join("")} <resources>
  <object id="1" type="model" name="${escaped(title)}">
   <mesh>
    <vertices>
`;
  const at = (index: number) => shortest(corners[index] as number);
  yield* lines(
    corners.length / 3,
    (it) => `     <vertex x="${at(it * 3)}" y="${at(it * 3 + 1)}" z="${at(it * 3 + 2)}"/>\n`,
  );
  yield "    </vertices>\n    <triangles>\n";
  yield* lines(
    indices.length / 3,
    (it) => `     <triangle v1="${indices[it * 3]}" v2="${indices[it * 3 + 1]}" v3="${indices[it * 3 + 2]}"/>\n`,
  );
  yield `    </triangles>
   </mesh>
  </object>
 </resources>
 <build>
  <item objectid="1"${up ? ` transform="${placement(up, corners).join(" ")}"` : ""}/>
 </build>
</model>
`;
}

export const write3mf = (path: string, mesh: Mesh, facts: Facts) =>
  writeZip(
    path,
    [
      { name: "[Content_Types].xml", text: [CONTENT_TYPES] },
      { name: "_rels/.rels", text: [RELATIONSHIPS] },
      { name: "3D/3dmodel.model", text: model(mesh, facts) },
    ],
    facts.createdAt,
  );
