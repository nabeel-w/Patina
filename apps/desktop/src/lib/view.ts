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

/**
 * The vertical field of view that still shows that whole sphere when the panel is taller than it is wide, or when only
 * this `share` of its height is free, because a caption covers the rest.
 */
export function fieldOfViewFor(aspect: number, share = 1, fovDeg = 35) {
  const room = Math.min(1, aspect, share);
  return room === 1 ? fovDeg : (Math.atan(Math.tan(((fovDeg / 2) * Math.PI) / 180) / room) * 360) / Math.PI;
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

/** The smallest of 1, 2 and 5 times a power of ten that is at least this, so that a grid's lines are at round numbers. */
export function roundStep(atLeast: number): number {
  const power = 10 ** Math.floor(Math.log10(atLeast));
  const times = [1, 2, 5, 10].find((it) => it * power >= atLeast * (1 - 1e-9)) ?? 10;
  // Dividing keeps 0.2 from becoming 0.20000000000000001.
  return power < 1 ? times / Math.round(1 / power) : times * power;
}

/** The grid that the part stands on (#276), in mm. Its lines are at whole multiples of `step` from the origin. */
export type Grid = {
  step: number;
  /** Between the finer lines. */
  fine: number;
  min: [number, number];
  max: [number, number];
  /** The height of the part's lowest point, which needn't be 0. */
  z: number;
  /** Whether the grid reaches the origin. A part far from it would look tiny on one that did. */
  hasOrigin: boolean;
};

export function gridFor(box: Box): Grid {
  const size = Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1], radiusOf(box) / 2);
  const step = roundStep(size / 6);
  const near = [0, 1].every((axis) => (box.min[axis as 0 | 1] ?? 0) <= size && (box.max[axis as 0 | 1] ?? 0) >= -size);
  const reach = (axis: 0 | 1): [number, number] => {
    const [low, high] = [box.min[axis] - step / 4, box.max[axis] + step / 4];
    const to = (it: number) => round(it * step, step);
    return [
      to(Math.floor((near ? Math.min(low, 0) : low) / step)),
      to(Math.ceil((near ? Math.max(high, 0) : high) / step)),
    ];
  };
  const [x, y] = [reach(0), reach(1)];
  // 1, 2 and 5 divide into 5, 4 and 5 parts that are round numbers too.
  const first = Math.round(step / 10 ** Math.floor(Math.log10(step) + 1e-9));
  return {
    step,
    fine: step / (first === 2 ? 4 : 5),
    min: [x[0], y[0]],
    max: [x[1], y[1]],
    z: box.min[2],
    hasOrigin: near,
  };
}

/** Takes away what adding up leaves behind the digits that a step has, and the sign of a zero. */
const round = (value: number, step: number) => Number(value.toFixed(Math.max(0, 2 - Math.floor(Math.log10(step))))) + 0;

/**
 * The edge across x and the one across y that the numbers stand along, so that the part is never behind or before them:
 * the two nearest to the person, and from below the two furthest away, because the part rises over the near ones there.
 */
export function edgesForNumbers(grid: Grid, from: readonly [number, number, number]): [number, number] {
  const below = from[2] < grid.z;
  const edge = (axis: 0 | 1) =>
    from[axis] < (grid.min[axis] + grid.max[axis]) / 2 !== below ? grid.min[axis] : grid.max[axis];
  return [edge(0), edge(1)];
}

/** Where the grid's numbers stand along one axis, and what they say. */
export function gridNumbers(grid: Grid, axis: 0 | 1): { at: number; text: string }[] {
  const count = Math.round((grid.max[axis] - grid.min[axis]) / grid.step);
  return Array.from({ length: count + 1 }, (_, index) => {
    const at = round(grid.min[axis] + index * grid.step, grid.step);
    return { at, text: String(at).replace("-", "−") };
  });
}

/** How far the part's nearest point is from the origin, in mm. 0 when its box holds the origin. */
export const fromOrigin = ({ min, max }: Box) =>
  Math.hypot(...min.map((low, axis) => Math.max(low, 0, -(max[axis] as number))));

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

/**
 * What the part can be coloured by: each load's stress and the temperature, from a simulation (#57), and how far a scan of
 * the printed part lies from it (#270). The values always come from the worker. Nothing here makes one up.
 */
export type FieldKind = "stress" | "temperature" | "scan";

/** How each kind of value is named and shown. A new kind needs its words here, and its values from the worker. */
export const FIELD_WORDS: Record<
  FieldKind,
  {
    noun: string;
    unit: string;
    digits: number;
    option: (name: string) => string;
    /** Whether the scale starts at nothing, rather than at the lowest value. */
    fromZero: boolean;
    /** Which value a simplified triangle shows of those it stands for. */
    most: string;
    /** Whether a value says which way too, and so always has its sign. */
    signed: boolean;
    /** What is said where there is no value, and where a value is in doubt. */
    unread: string;
    doubtful: (reading: string) => string;
    /** What the colours mean, said under the scale. */
    explain: string;
  }
> = {
  stress: {
    noun: "stress",
    unit: "MPa",
    digits: 1,
    option: (name) => `stress under ${name}`,
    fromZero: true,
    most: "highest stress",
    signed: false,
    unread: "? The stress here couldn't be read.",
    doubtful: (reading) => `? About ${reading} here, but it can't be trusted.`,
    explain:
      "Von Mises stress on the surface, from the simulation, dark to light. Grey marks where it could be the highest " +
      "but can't be trusted, or couldn't be read. It shows where the part works hardest, not whether it passes.",
  },
  temperature: {
    noun: "temperature",
    unit: "°C",
    digits: 1,
    option: () => "temperature",
    fromZero: false,
    most: "highest temperature",
    signed: false,
    unread: "? The temperature here couldn't be read.",
    doubtful: (reading) => `? About ${reading} here, but it can't be trusted.`,
    explain:
      "Temperature on the surface once it no longer changes, from the heat in requirements.yaml, dark to light. Grey " +
      "marks where it could be the highest but can't be trusted, or couldn't be read. It shows where the part runs " +
      "hottest, not whether it passes.",
  },
  scan: {
    noun: "difference",
    unit: "mm",
    digits: 2,
    option: () => "difference to the scan",
    fromZero: false,
    most: "largest difference",
    signed: true,
    unread: "The scan has nothing here.",
    doubtful: (reading) => `About ${reading} here, beside a place where the scan has nothing.`,
    explain:
      "How far the scan of the printed part lies from it: blue where the scan has less, copper where it has more, and " +
      "pale where they agree. Dark marks where the scan has nothing. Larger differences than the scale have its end " +
      "colours. It can't tell a bad scan from a bad print, and it isn't a result.",
  },
};

/** A value with its unit's digits, and its sign when that says which way. */
export function valueText(kind: FieldKind, value: number, digits = FIELD_WORDS[kind].digits): string {
  const text = Math.abs(value).toFixed(digits);
  if (!FIELD_WORDS[kind].signed) return value.toFixed(digits);
  return Number(text) === 0 ? text : `${value < 0 ? "−" : "+"}${text}`;
}

/** One value on each shown triangle, as the core sends it: a load's stress, the temperature, or the difference to a scan. */
export type Field = {
  kind: FieldKind;
  /** What it was simulated for, such as the load's name. Empty for the temperature and the scan, which have one case. */
  name: string;
  lowest: number;
  highest: number;
  values: Float32Array;
  unsure: Uint8Array;
};

/** The range a field is coloured over, when the person hasn't locked one. Stress starts at nothing. */
export function rangeOf(field: Pick<Field, "kind" | "lowest" | "highest">): [number, number] {
  return [FIELD_WORDS[field.kind].fromZero ? 0 : field.lowest, field.highest];
}

/** The grey for a triangle whose value can't be trusted or read: Ash, which isn't on the Inferno scale. */
export const UNSURE_RGB: Vec3 = [0xa8 / 255, 0x99 / 255, 0x8a / 255];

/** Splits what the core sends into the values and the marks, after checking that it fits the triangles. */
export function decodeField(
  chunks: string[],
  triangles: number,
  kind: FieldKind = "stress",
): Pick<Field, "values" | "unsure"> {
  const parts = chunks.map((chunk) => Uint8Array.from(atob(chunk), (it) => it.charCodeAt(0)));
  const length = parts.reduce((sum, it) => sum + it.length, 0);
  if (length !== triangles * 5)
    throw new Error(`The ${FIELD_WORDS[kind].noun} arrived with the wrong size for the part. Show it again.`);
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
 * A colour for each corner of each triangle: the value on Inferno from `range[0]` to `range[1]`, and grey where it
 * can't be trusted or read, so that a doubtful place never looks like a low value.
 */
export function colourTriangles(
  field: Pick<Field, "values" | "unsure">,
  range: [number, number],
  scale: (t: number) => Vec3,
  unsure: Vec3 = UNSURE_RGB,
): Float32Array {
  const colours = new Float32Array(field.values.length * 9);
  const span = range[1] - range[0];
  for (let index = 0; index < field.values.length; index++) {
    const value = field.values[index] as number;
    const rgb =
      field.unsure[index] || !Number.isFinite(value) ? unsure : scale(span > 0 ? (value - range[0]) / span : 1);
    for (let corner = 0; corner < 3; corner++) colours.set(rgb, index * 9 + corner * 3);
  }
  return colours;
}

/**
 * The same colours as the light that makes them, which is what three.js expects at each corner. Without this step every
 * colour would look lighter than on the scale beside the part, and so read as another value.
 */
export const asLight = (colours: Float32Array): Float32Array =>
  colours.map((it) => (it <= 0.04045 ? it / 12.92 : ((it + 0.055) / 1.055) ** 2.4));

/** The words for the value on one shown triangle, with a doubtful one said to be doubtful. */
export function readingAt(field: Pick<Field, "kind" | "values" | "unsure">, triangle: number): string | undefined {
  if (triangle < 0 || triangle >= field.values.length) return undefined;
  const words = FIELD_WORDS[field.kind];
  const value = field.values[triangle] as number;
  if (!Number.isFinite(value)) return words.unread;
  const reading = `${valueText(field.kind, value)} ${words.unit}`;
  return field.unsure[triangle] ? words.doubtful(reading) : `${reading} here.`;
}
