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

test("more holes is progress, although their number is outside the range of sizes", () => {
  expect(improves(scoreOf(holes(10)), scoreOf(holes(3)))).toBe(true);
  expect(improves(scoreOf(holes(3)), scoreOf(holes(10)))).toBe(false);
  expect(scoreOf(holes(9)).shortfall).toBe(0.25);
  expect(scoreOf(holes(12)).shortfall).toBe(0);
});
