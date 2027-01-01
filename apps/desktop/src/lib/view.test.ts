import { expect, test } from "bun:test";
import { difference } from "./difference.ts";
import { inferno } from "./inferno.ts";
import {
  asLight,
  cameraFor,
  centreOf,
  colourTriangles,
  decodeChunks,
  decodeField,
  FIELD_WORDS,
  fieldOfViewFor,
  radiusOf,
  rangeOf,
  readingAt,
  sectionPlane,
  UNSURE_RGB,
} from "./view.ts";

const BOX = { min: [0, 0, 0] as [number, number, number], max: [60, 40, 20] as [number, number, number] };

test("the camera sees the whole part from each standard view", () => {
  const target = centreOf(BOX);
  const radius = radiusOf(BOX);
  expect(target).toEqual([30, 20, 10]);
  const front = cameraFor("front", target, radius);
  expect(front[0]).toBeCloseTo(30, 6);
  expect(front[1]).toBeLessThan(0); // In front is −y.
  expect(front[2]).toBeCloseTo(10, 6);
  const right = cameraFor("right", target, radius);
  expect(right[0]).toBeGreaterThan(60);
  const top = cameraFor("top", target, radius);
  expect(top[2]).toBeGreaterThan(20);
  // Every view stands at the same distance, far enough for the sphere around the part to fit the field of view.
  for (const view of ["isometric", "front", "right", "top"] as const) {
    const at = cameraFor(view, target, radius, 35);
    const distance = Math.hypot(at[0] - target[0], at[1] - target[1], at[2] - target[2]);
    expect(Math.asin(radius / distance)).toBeCloseTo((17.5 * Math.PI) / 180, 6);
  }
});

test("a part with no size still has a camera distance", () => {
  expect(radiusOf({ min: [1, 1, 1], max: [1, 1, 1] })).toBe(1);
  expect(radiusOf({ min: [0, 0, 0], max: [Number.NaN, 0, 0] })).toBe(1);
});

test("a section cut keeps what is below it", () => {
  expect(sectionPlane(BOX, "z", 0.5)).toEqual({ normal: [0, 0, -1], constant: 10, atMm: 10 });
  expect(sectionPlane(BOX, "x", 0.25).atMm).toBe(15);
  // A point at height 5 is kept: normal · p + constant is above 0.
  const { normal, constant } = sectionPlane(BOX, "z", 0.5);
  expect(normal[2] * 5 + constant).toBeGreaterThan(0);
  expect(normal[2] * 15 + constant).toBeLessThan(0);
  expect(sectionPlane(BOX, "y", 7).atMm).toBe(40);
  expect(sectionPlane(BOX, "y", -1).atMm).toBe(0);
  expect(sectionPlane(BOX, "y", Number.NaN).atMm).toBe(40);
});

test("the pieces join back into triangles, and broken ones are refused", () => {
  const values = Float32Array.from({ length: 18 }, (_, index) => index / 2);
  const bytes = new Uint8Array(values.buffer);
  const half = (from: number, to: number) => Buffer.from(bytes.subarray(from, to)).toString("base64");
  expect([...decodeChunks([half(0, 36), half(36, 72)], 2)]).toEqual([...values]);
  expect(() => decodeChunks([half(0, 36)], 2)).toThrow("Show it again");
  const broken = new Float32Array(9).fill(Number.NaN);
  expect(() => decodeChunks([Buffer.from(new Uint8Array(broken.buffer)).toString("base64")], 1)).toThrow(
    "isn't a number",
  );
  expect(decodeChunks([], 0)).toEqual(new Float32Array());
});

test("stress arrives as values then marks, and must fit the part", () => {
  const bytes = new Uint8Array(10);
  const view = new DataView(bytes.buffer);
  view.setFloat32(0, 12.5, true);
  view.setFloat32(4, Number.NaN, true);
  bytes[9] = 1;
  const stress = decodeField([Buffer.from(bytes).toString("base64")], 2);
  expect(stress.values[0]).toBe(12.5);
  expect(Number.isNaN(stress.values[1])).toBe(true);
  expect([...stress.unsure]).toEqual([0, 1]);
  expect(() => decodeField([Buffer.from(bytes).toString("base64")], 3)).toThrow("wrong size");
});

test("each triangle is coloured by its stress, and grey where it can't be trusted or read", () => {
  const scale = (t: number): [number, number, number] => [t, t, t];
  const colours = colourTriangles(
    { values: Float32Array.from([0, 50, 100, 80, Number.NaN]), unsure: Uint8Array.from([0, 0, 0, 1, 0]) },
    [0, 100],
    scale,
  );
  const first = (triangle: number) => [...colours.slice(triangle * 9, triangle * 9 + 3)];
  expect(first(0)).toEqual([0, 0, 0]);
  expect(first(1)).toEqual([0.5, 0.5, 0.5]);
  expect(first(2)).toEqual([1, 1, 1]);
  expect(first(3)).toEqual([...UNSURE_RGB].map((it) => Math.fround(it)));
  expect(first(4)).toEqual([...UNSURE_RGB].map((it) => Math.fround(it)));
  // All three corners of a triangle have its colour.
  expect([...colours.slice(9, 18)]).toEqual([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
  // A range of nothing shows everything at the top, rather than dividing by zero.
  expect([
    ...colourTriangles({ values: Float32Array.from([5]), unsure: new Uint8Array(1) }, [5, 5], scale).slice(0, 3),
  ]).toEqual([1, 1, 1]);
});

test("the reading under the pointer says when it can't be trusted or read", () => {
  const stress = {
    kind: "stress" as const,
    values: Float32Array.from([12.34, 80, Number.NaN]),
    unsure: Uint8Array.from([0, 1, 0]),
  };
  expect(readingAt(stress, 0)).toBe("12.3 MPa here.");
  expect(readingAt(stress, 1)).toBe("? About 80.0 MPa here, but it can't be trusted.");
  expect(readingAt(stress, 2)).toBe("? The stress here couldn't be read.");
  expect(readingAt(stress, 3)).toBeUndefined();
  expect(readingAt(stress, -1)).toBeUndefined();
});

test("each kind of value has its words, and stress is coloured from nothing up", () => {
  expect(FIELD_WORDS.stress).toMatchObject({ noun: "stress", unit: "MPa" });
  expect(FIELD_WORDS.stress.option("shelf")).toBe("stress under shelf");
  expect(rangeOf({ kind: "stress", lowest: 12, highest: 80 })).toEqual([0, 80]);
});

test("temperature is coloured from its lowest, and read in °C", () => {
  expect(FIELD_WORDS.temperature).toMatchObject({ noun: "temperature", unit: "°C", fromZero: false });
  expect(FIELD_WORDS.temperature.option("")).toBe("temperature");
  expect(rangeOf({ kind: "temperature", lowest: 20, highest: 68.4 })).toEqual([20, 68.4]);
  const field = {
    kind: "temperature" as const,
    values: Float32Array.from([68.44, 50, Number.NaN]),
    unsure: Uint8Array.from([1, 0, 0]),
  };
  expect(readingAt(field, 0)).toBe("? About 68.4 °C here, but it can't be trusted.");
  expect(readingAt(field, 1)).toBe("50.0 °C here.");
  expect(readingAt(field, 2)).toBe("? The temperature here couldn't be read.");
  expect(() => decodeField([], 1, "temperature")).toThrow("The temperature arrived with the wrong size");
});

test("a difference always says which way, and a place without a scan is no doubt about one (#270)", () => {
  const field = {
    kind: "scan" as const,
    values: Float32Array.from([0.314, -0.5, 0.001, Number.NaN, 0.2]),
    unsure: Uint8Array.from([0, 0, 0, 1, 1]),
  };
  expect([0, 1, 2, 3, 4].map((it) => readingAt(field, it))).toEqual([
    "+0.31 mm here.",
    "−0.50 mm here.",
    "0.00 mm here.",
    "The scan has nothing here.",
    "About +0.20 mm here, beside a place where the scan has nothing.",
  ]);
  expect(rangeOf({ kind: "scan", lowest: -0.5, highest: 0.5 })).toEqual([-0.5, 0.5]);
  const dark: [number, number, number] = [0, 0, 0];
  expect([...colourTriangles(field, [-0.5, 0.5], difference, dark).subarray(27, 30)]).toEqual(dark);
});

test("a colour from the scale is the same colour on the part (#235)", () => {
  // What three.js does with the light at a corner on its way to the screen.
  const onScreen = (it: number) => (it <= 0.0031308 ? it * 12.92 : 1.055 * it ** (1 / 2.4) - 0.055);
  for (const t of [0, 0.1, 0.5, 0.75, 1]) {
    const colour = inferno(t);
    [...asLight(new Float32Array(colour))].forEach((it, index) => {
      expect(onScreen(it)).toBeCloseTo(colour[index] as number, 4);
    });
  }
});

test("a panel that is taller than wide still shows the whole part from side to side (#235)", () => {
  const across = (aspect: number) => Math.atan(Math.tan((fieldOfViewFor(aspect) * Math.PI) / 360) * aspect);
  expect(fieldOfViewFor(1.6)).toBe(35);
  expect(across(0.5)).toBeCloseTo(across(1), 6);
});

test("a caption over a short panel leaves room for the whole part above it", () => {
  // How much of the panel's height the part takes, which has to fit in the share that is free.
  const taken = (share: number) =>
    Math.tan((35 * Math.PI) / 360) / Math.tan((fieldOfViewFor(2.8, share) * Math.PI) / 360);
  expect(taken(1)).toBeCloseTo(1, 6);
  expect(taken(0.8)).toBeCloseTo(0.8, 6);
});
