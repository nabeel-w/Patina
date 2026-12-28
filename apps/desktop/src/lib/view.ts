// The viewer's sums, apart from three.js so that they can be tested (#52): where the camera goes for each view, where
// a section cut is, and how the pieces from the core become triangles. Z is up, as in the worker's previews.

export type Vec3 = [number, number, number];
export type Box = { min: Vec3; max: Vec3 };

/** The standard views. Azimuth 0 looks from the front (−y) and 90 from the right (+x), as the worker's previews do. */
export const VIEWS = {
  isometric: { label: "Isometric", azimuthDeg: 45, elevationDeg: 35.264 },
  front: { label: "Front", azimuthDeg: 0, elevationDeg: 0 },
  right: { label: "Right", azimuthDeg: 90, elevationDeg: 0 },
  top: { label: "Top", azimuthDeg: 0, elevationDeg: 90 },
} as const;
export type ViewName = keyof typeof VIEWS;

export const centreOf = ({ min, max }: Box): Vec3 => [
  (min[0] + max[0]) / 2,
  (min[1] + max[1]) / 2,
  (min[2] + max[2]) / 2,
];

/** Half the box's diagonal, so that the whole part fits in a sphere of this radius. Never 0. */
export function radiusOf({ min, max }: Box): number {
  const radius = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2;
  return radius > 0 && Number.isFinite(radius) ? radius : 1;
}

/**
 * Where the camera stands to see a sphere around `target` of `radius` mm whole, from this direction, with a vertical
 * field of view of `fovDeg`. Looking straight down, "up" on the screen is +y, so the camera sits a hair in front.
 */
export function cameraFor(view: ViewName, target: Vec3, radius: number, fovDeg = 35): Vec3 {
  const { azimuthDeg, elevationDeg } = VIEWS[view];
  const distance = radius / Math.sin(((fovDeg / 2) * Math.PI) / 180);
  const [azimuth, elevation] = [(azimuthDeg * Math.PI) / 180, (Math.min(elevationDeg, 89.9) * Math.PI) / 180];
  return [
    target[0] + distance * Math.cos(elevation) * Math.sin(azimuth),
    target[1] - distance * Math.cos(elevation) * Math.cos(azimuth),
    target[2] + distance * Math.sin(elevation),
  ];
}

export type Axis = "x" | "y" | "z";
const AXES: Record<Axis, 0 | 1 | 2> = { x: 0, y: 1, z: 2 };

/**
 * A section cut at `fraction` of the way along an axis, from 0 at the box's low side to 1 at its high side. Returns the
 * plane as three.js takes it: a normal and a constant, which keep what is below the cut and remove what is above it.
 */
export function sectionPlane(box: Box, axis: Axis, fraction: number): { normal: Vec3; constant: number; atMm: number } {
  const index = AXES[axis];
  const clamped = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 1));
  const atMm = box.min[index] + clamped * (box.max[index] - box.min[index]);
  const normal: Vec3 = [0, 0, 0];
  normal[index] = -1;
  return { normal, constant: atMm, atMm };
}

/** Joins the pieces from the core, base64 of little-endian 32-bit floats, into nine numbers for each triangle. */
export function decodeChunks(chunks: string[], triangles: number): Float32Array {
  const parts = chunks.map((chunk) => Uint8Array.from(atob(chunk), (it) => it.charCodeAt(0)));
  const length = parts.reduce((sum, it) => sum + it.length, 0);
  if (length !== triangles * 36)
    throw new Error(
      `The part arrived with ${length} bytes, not the ${triangles * 36} its triangles need. Show it again.`,
    );
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  const view = new DataView(bytes.buffer);
  const positions = new Float32Array(triangles * 9);
  for (let index = 0; index < positions.length; index++) {
    const value = view.getFloat32(index * 4, true);
    if (!Number.isFinite(value)) throw new Error("The part arrived with a corner that isn't a number. Show it again.");
    positions[index] = value;
  }
  return positions;
}

/** A load's stress on each shown triangle, as the core sends it (#57). */
export type Stress = { load: string; highestMpa: number; values: Float32Array; unsure: Uint8Array };

/** The grey for a triangle whose stress can't be trusted or read: Ash, which isn't on the Inferno scale. */
export const UNSURE_RGB: Vec3 = [0xa8 / 255, 0x99 / 255, 0x8a / 255];

/** Splits what the core sends into the values and the marks, after checking that it fits the triangles. */
export function decodeStress(chunks: string[], triangles: number): Pick<Stress, "values" | "unsure"> {
  const parts = chunks.map((chunk) => Uint8Array.from(atob(chunk), (it) => it.charCodeAt(0)));
  const length = parts.reduce((sum, it) => sum + it.length, 0);
  if (length !== triangles * 5) throw new Error("The stress arrived with the wrong size for the part. Show it again.");
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  const view = new DataView(bytes.buffer);
  const values = new Float32Array(triangles);
  for (let index = 0; index < triangles; index++) values[index] = view.getFloat32(index * 4, true);
  return { values, unsure: bytes.slice(triangles * 4) };
}

/**
 * A colour for each corner of each triangle: the stress on Inferno from `range[0]` to `range[1]`, and grey where it
 * can't be trusted or read, so that a doubtful place never looks like a low stress.
 */
export function colourTriangles(
  stress: Pick<Stress, "values" | "unsure">,
  range: [number, number],
  scale: (t: number) => Vec3,
): Float32Array {
  const colours = new Float32Array(stress.values.length * 9);
  const span = range[1] - range[0];
  for (let index = 0; index < stress.values.length; index++) {
    const value = stress.values[index] as number;
    const rgb =
      stress.unsure[index] || !Number.isFinite(value) ? UNSURE_RGB : scale(span > 0 ? (value - range[0]) / span : 1);
    for (let corner = 0; corner < 3; corner++) colours.set(rgb, index * 9 + corner * 3);
  }
  return colours;
}

/** The words for the stress on one shown triangle, with a doubtful one said to be doubtful. */
export function readingAt(stress: Pick<Stress, "values" | "unsure">, triangle: number): string | undefined {
  if (triangle < 0 || triangle >= stress.values.length) return undefined;
  const value = stress.values[triangle] as number;
  if (!Number.isFinite(value)) return "? The stress here couldn't be read.";
  const reading = `${value.toFixed(1)} MPa`;
  return stress.unsure[triangle] ? `? About ${reading} here, but it can't be trusted.` : `${reading} here.`;
}
