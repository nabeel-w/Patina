import { expect, test } from "bun:test";
import { parseRequirements } from "@patina/requirements";
import { limitsFor } from "./regions.ts";

const box = (min: number[], max: number[]) => {
  const point = ([x = 0, y = 0, z = 0]: number[]) => ({ x, y, z });
  return { min: point(min), max: point(max) };
};
const part = box([0, 0, 0], [60, 10, 10]);

test("suggests limits that hold a region where it is, at any voxel size", () => {
  // Measured on the bar of RegionLockTests.cs, whose loaded face really goes from (40, 0, 10) to (60, 10, 10).
  const tip = { name: "tip", areaMm2: 157.25, wholeAreaMm2: 194, bounds: box([40.75, 0.75, 10], [59.25, 9.25, 10]) };
  const line = limitsFor(tip, part, 0.5);
  // The face is flat, so it gets no room to move up or down, and never any outside the part.
  expect(line).toBe("{ region: tip, min_area_mm2: 175, within_mm: [[40, 0, 10], [60, 10, 10]] }");
  const file = `loads: [{ name: a, region: tip, force: [0, 0, -1], unit: N }]\nsupports: [{ region: root, fixed: all }]\nregions:\n  - ${line}\nrequirements: [{ check: stiffness, min: 1, unit: N/mm, load: a }]\n`;
  expect(parseRequirements(file).ok).toBe(true);
});

test("suggests nothing for a region whose whole area wasn't measured", () => {
  expect(limitsFor({ name: "tip", areaMm2: 157, bounds: part }, part, 0.5)).toBeUndefined();
});
