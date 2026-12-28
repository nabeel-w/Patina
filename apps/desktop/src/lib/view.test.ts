import { expect, test } from "bun:test";
import { cameraFor, centreOf, decodeChunks, radiusOf, sectionPlane } from "./view.ts";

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
