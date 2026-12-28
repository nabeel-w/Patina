import { expect, test } from "bun:test";
import type { CheckResult } from "@patina/mcp";
import { improves, scoreOf } from "./progress.ts";

const holes = (found: number): CheckResult[] => [
  {
    requirement: { check: "through_holes", count: 12, min: [3.9], max: [4.3] },
    outcome: found >= 12 ? "pass" : "fail",
    values: [found],
    voxelSizeMm: 0.25,
  },
];

const moved = (mm: number, outcome: CheckResult["outcome"], because?: CheckResult["because"]): CheckResult[] => [
  {
    requirement: { check: "deflection", max: [1] },
    outcome,
    values: [mm],
    voxelSizeMm: 0.25,
    ...(because && { because }),
  },
];

test("a simulated design that gets better keeps making progress until it passes", () => {
  const steps = [
    moved(1.5, "fail"),
    moved(1.12, "fail"),
    moved(1.08, "inconclusive", "close"),
    moved(0.95, "inconclusive", "close"),
    moved(0.9, "inconclusive", "bends"), // Its movement is fine, but its stress isn't.
    moved(0.9, "pass"),
  ].map(scoreOf);
  for (const [index, step] of steps.entries()) if (index) expect(improves(step, steps[index - 1])).toBe(true);
  // One that Patina couldn't tell still never looks like progress.
  expect(improves(scoreOf(moved(0.5, "inconclusive")), steps[0])).toBe(false);
});

test("more holes is progress, although their number is outside the range of sizes", () => {
  expect(improves(scoreOf(holes(10)), scoreOf(holes(3)))).toBe(true);
  expect(improves(scoreOf(holes(3)), scoreOf(holes(10)))).toBe(false);
  expect(scoreOf(holes(9)).shortfall).toBe(0.25);
  expect(scoreOf(holes(12)).shortfall).toBe(0);
});
