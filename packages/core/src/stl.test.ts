import { expect, test } from "bun:test";
import { boundsOf, MAX_TRIANGLES, readStl, StlError } from "./stl.ts";

/** A binary STL with these triangles, each nine numbers. */
function binary(triangles: number[][], count = triangles.length) {
  const bytes = new Uint8Array(84 + triangles.length * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, count, true);
  triangles.forEach((corners, triangle) => {
    corners.forEach((value, index) => void view.setFloat32(84 + triangle * 50 + 12 + index * 4, value, true));
  });
  return bytes;
}

const ONE = [0, 0, 0, 10, 0, 0, 0, 5, 2];

test("reads a binary STL, even one whose header starts with solid", () => {
  const bytes = binary([ONE, ONE.map((it) => it + 1)]);
  bytes.set(new TextEncoder().encode("solid made by Patina"), 0);
  const mesh = readStl(bytes);
  expect(mesh.triangles).toBe(2);
  expect([...mesh.positions.slice(0, 9)]).toEqual(ONE);
  expect(boundsOf(mesh)).toEqual({ min: [0, 0, 0], max: [11, 6, 3] });
});

test("reads an ASCII STL", () => {
  const text = `solid part
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 10 0 0
      vertex 0 5 2e0
    endloop
  endfacet
endsolid part
`;
  const mesh = readStl(new TextEncoder().encode(text));
  expect(mesh.triangles).toBe(1);
  expect([...mesh.positions]).toEqual(ONE);
});

test("an empty part has no triangles", () => {
  expect(readStl(binary([])).triangles).toBe(0);
  expect(readStl(new TextEncoder().encode("solid empty\nendsolid empty\n")).triangles).toBe(0);
});

test.each([
  ["nothing", new Uint8Array()],
  ["text that isn't an STL", new TextEncoder().encode("hello")],
  ["a count that doesn't match the length", binary([ONE], 7)],
])("refuses %s", (_, bytes) => {
  expect(() => readStl(bytes)).toThrow(StlError);
});

test("refuses a corner that isn't a number", () => {
  expect(() => readStl(binary([[0, 0, Number.NaN, 1, 1, 1, 2, 2, 2]]))).toThrow("Triangle 1");
  expect(() => readStl(binary([ONE, [0, 0, Number.POSITIVE_INFINITY, 1, 1, 1, 2, 2, 2]]))).toThrow("Triangle 2");
  const text = "solid x\nvertex 0 0 nope\nvertex 1 1 1\nvertex 2 2 2\nendsolid x\n";
  expect(() => readStl(new TextEncoder().encode(text))).toThrow("isn't a number");
});

test("refuses an ASCII STL that stops partway through a triangle", () => {
  expect(() => readStl(new TextEncoder().encode("solid x\nvertex 0 0 0\nendsolid x\n"))).toThrow("partway");
});

test("refuses a part too large to show, before reading it", () => {
  const bytes = new Uint8Array(84);
  new DataView(bytes.buffer).setUint32(80, MAX_TRIANGLES + 1, true);
  // Its length can't match, so it's read as text and refused, without making room for every triangle.
  expect(() => readStl(bytes)).toThrow(StlError);
});
