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

test("a check that Patina can't pass or fail yet still shows whether a design comes closer", () => {
  const cooler = (check: string, value: number, limit: object, because?: CheckResult["because"]): CheckResult[] => [
    {
      requirement: { check, ...limit },
      outcome: "inconclusive",
      values: [value],
      voxelSizeMm: 0.25,
      ...(because && { because }),
    },
  ];
  const better = (next: CheckResult[], best: CheckResult[]) => improves(scoreOf(next), scoreOf(best));
  const heat = (watts: number, because: CheckResult["because"] = "undecided") =>
    cooler("heat_transfer", watts, { min: [200] }, because);
  const drop = (pa: number) => cooler("pressure_drop", pa, { max: [5000] }, "undecided");
  const warm = (celsius: number, most = 80) => cooler("max_temperature", celsius, { max: [most] }, "undecided");
  for (const [next, best] of [
    [heat(150), heat(100)],
    [drop(8000), drop(60_000)],
    [drop(2_500_000), drop(4_000_000)], // Still 500 times too much, but much better.
    [warm(85), warm(95)],
    [warm(5, 0), warm(10, 0)],
  ] as const) {
    expect(better(next, best)).toBe(true);
    expect(better(best, next)).toBe(false);
  }
  // Within its limit, more is no better, so it can't keep the loop going. It never counts as a pass.
  expect(better(heat(400), heat(201))).toBe(false);
  expect(better(warm(60), warm(79))).toBe(false);
  expect(scoreOf(heat(400))).toEqual({ passed: 0, total: 1, shortfall: 0.01 });
  // Any number is better than one with a doubt, which never looks like progress, however good it is.
  const doubted = cooler("heat_transfer", 400, { min: [200] });
  expect(better(drop(500_000), cooler("pressure_drop", 1, { max: [5000] }))).toBe(true);
  expect(better(doubted, heat(1))).toBe(false);
  expect(better(doubted, cooler("heat_transfer", 1, { min: [200] }))).toBe(false);
});

test("more holes is progress, although their number is outside the range of sizes", () => {
  expect(improves(scoreOf(holes(10)), scoreOf(holes(3)))).toBe(true);
  expect(improves(scoreOf(holes(3)), scoreOf(holes(10)))).toBe(false);
  expect(scoreOf(holes(9)).shortfall).toBe(0.25);
  expect(scoreOf(holes(12)).shortfall).toBe(0);
});
