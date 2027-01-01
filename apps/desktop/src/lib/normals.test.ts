import { expect, test } from "bun:test";
import { normalsOf, placesOf } from "./normals.ts";

/** Two triangles that share the edge from (0,0,0) to (0,1,0) and fold by `degrees` along it. */
const folded = (degrees: number) => {
  const turn = (degrees * Math.PI) / 180;
  const far = [Math.cos(turn), 0, -Math.sin(turn)] as const;
  return Float32Array.from([-1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, ...far, 0, 1, 0]);
};
const at = (normals: Float32Array, corner: number) => [...normals.slice(corner * 3, corner * 3 + 3)];

test("corners at the same place are one, and -0 is 0", () => {
  const { place, count } = placesOf(Float32Array.from([0, 1, 2, -0, 1, 2, 3, 1, 2]));
  expect(count).toBe(2);
  expect([...place]).toEqual([0, 0, 1]);
});

test("a gentle fold is smooth, so both triangles face the same way along it", () => {
  // Without evening out, which the next test is about.
  const normals = normalsOf(folded(20), 38, 0);
  const [first, second] = [at(normals, 1), at(normals, 3)];
  expect(first).toEqual(second);
  // Halfway between the two, which are the same size.
  expect(Math.atan2(first[0] ?? 0, first[2] ?? 0) * (180 / Math.PI)).toBeCloseTo(10, 3);
  // Where nothing else meets, a corner faces as its own triangle.
  expect(at(normals, 0)[2]).toBeCloseTo(1, 6);
});

test("a surface that wobbles from cell to cell is evened out for the light, and its corners don't move (#276)", () => {
  // A strip of triangles that tilt 8 degrees one way and then the other, as voxels leave a flat face.
  const high = Math.tan((8 * Math.PI) / 180);
  const strip: number[] = [];
  const point = (x: number, y: number) => [x, y, x % 2 ? high : 0];
  for (let x = 0; x < 12; x++)
    strip.push(
      ...[...point(x, 0), ...point(x + 1, 0), ...point(x + 1, 1)],
      ...[...point(x, 0), ...point(x + 1, 1), ...point(x, 1)],
    );
  const positions = Float32Array.from(strip);
  const before = positions.slice();
  const tilt = (normals: Float32Array) => {
    // In the middle of the strip, away from its ends.
    const corners = Array.from({ length: 24 }, (_, it) => Math.abs(at(normals, 24 + it)[0] ?? 0));
    return corners.reduce((sum, it) => sum + it, 0) / corners.length;
  };
  expect(tilt(normalsOf(positions))).toBeLessThan(tilt(normalsOf(positions, 38, 0)) / 2);
  expect(positions).toEqual(before);
});

test("a sharp edge stays an edge", () => {
  const normals = normalsOf(folded(90));
  expect(at(normals, 1)[2]).toBeCloseTo(1, 6);
  expect(at(normals, 3)[0]).toBeCloseTo(1, 6);
});

test("every direction is a real one of length 1, even for a triangle without an area", () => {
  const normals = normalsOf(Float32Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, ...folded(20)]));
  for (let corner = 0; corner < normals.length / 3; corner++)
    expect(Math.hypot(...at(normals, corner))).toBeCloseTo(1, 5);
});
