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
  const normals = normalsOf(folded(20));
  const [first, second] = [at(normals, 1), at(normals, 3)];
  expect(first).toEqual(second);
  // Halfway between the two, which are the same size.
  expect(Math.atan2(first[0] ?? 0, first[2] ?? 0) * (180 / Math.PI)).toBeCloseTo(10, 3);
  // Where nothing else meets, a corner faces as its own triangle.
  expect(at(normals, 0)[2]).toBeCloseTo(1, 6);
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
