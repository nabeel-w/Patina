import { expect, test } from "bun:test";
import type { Plot, Point } from "@patina/app-protocol";
import {
  exploreFrom,
  FIRST_FORM,
  goalText,
  markerOf,
  massText,
  nearest,
  place,
  scaleFor,
  tickText,
  withNotice,
} from "./explore.ts";

const PLOT: Plot = {
  goal: { index: 2, check: "stiffness", name: "Stiffness", unit: "N/mm", isMore: true },
  goals: [],
  gramsPerMm3: 0.00268,
  voxelSizeMm: 0.5,
};
const point = (number: number, volumeMm3?: number, goal?: number, shape = 0): Point => ({
  number,
  shape,
  sizes: [],
  ...(volumeMm3 === undefined ? {} : { volumeMm3 }),
  ...(goal === undefined ? {} : { goal }),
  good: true,
  text: "",
});
const about = { best: [1], shapes: [], about: "x" };

test("gathers the points of one comparison, and drops word about others", () => {
  let it = withNotice(undefined, { method: "work.stage", id: 3, kind: "explore", text: "", plot: PLOT });
  it = withNotice(it, { method: "work.stage", id: 3, kind: "explore", text: "", point: point(1, 1, 1) });
  // Older work that ended late, and other kinds of work.
  it = withNotice(it, { method: "work.done", id: 2, kind: "explore", ok: false, problem: "Stopped" });
  it = withNotice(it, { method: "work.done", id: 4, kind: "check", ok: true, text: "" });
  expect(it).toMatchObject({ id: 3, running: true, plot: PLOT, points: [{ number: 1 }] });
  it = withNotice(it, { method: "work.done", id: 3, kind: "explore", ok: true, text: "", explored: about });
  expect(it).toMatchObject({ running: false, explored: about, points: [{ number: 1 }] });
  // The next one starts with nothing, and leaves nothing when it fails.
  it = withNotice(it, { method: "work.stage", id: 5, kind: "explore", text: "" });
  expect(it).toEqual({ id: 5, running: true, points: [] });
  expect(withNotice(it, { method: "work.done", id: 5, kind: "explore", ok: false, problem: "No" })).toBeUndefined();
});

test("the form says what is wrong in it", () => {
  expect(exploreFrom(FIRST_FORM, [0, 2])).toEqual({ explore: { shapes: [0, 2], trials: 150, minutes: 60 } });
  expect(exploreFrom(FIRST_FORM, [])).toEqual({ problem: "Tick at least one shape." });
  expect(exploreFrom({ trials: "1.5", minutes: "60" }, [1])).toHaveProperty("problem");
  expect(exploreFrom({ trials: "50", minutes: "" }, [1])).toHaveProperty("problem");
});

test("a scale goes by powers of ten only for a wide range, and its ticks are round and inside it", () => {
  const even = scaleFor([61, 288]);
  expect(even.isLog).toBe(false);
  expect(even.ticks).toEqual([50, 100, 150, 200, 250, 300]);
  const wide = scaleFor([557, 149_000]);
  expect(wide.isLog).toBe(true);
  expect(wide.ticks).toEqual([1000, 3000, 10_000, 30_000, 100_000]);
  for (const { ticks, at } of [even, wide])
    for (const it of ticks) {
      expect(at(it)).toBeGreaterThanOrEqual(0);
      expect(at(it)).toBeLessThanOrEqual(1);
    }
  expect(even.at(61)).toBeGreaterThan(0);
  expect(even.at(288)).toBeLessThan(1);
  // One value, zero and none still give a scale.
  for (const values of [[5], [0], [0, 3], []]) expect(scaleFor(values).ticks.every(Number.isFinite)).toBe(true);
  expect(scaleFor([5]).at(5)).toBeCloseTo(0.5);
  expect([800, 20_000, 150_000].map(tickText)).toEqual(["800", "20k", "150k"]);
});

test("places lighter to the left and more upwards, and leaves out what has no number", () => {
  const { placed } = place([point(1, 10_000, 100), point(2, 20_000, 300), point(3), point(4, 5_000)], PLOT, 400, 200);
  expect(placed.map((it) => it.point.number)).toEqual([1, 2]);
  const [light, stiff] = placed as [(typeof placed)[number], (typeof placed)[number]];
  expect(light.x).toBeLessThan(stiff.x);
  expect(light.y).toBeGreaterThan(stiff.y);
  expect(nearest(placed, light.x + 5, light.y - 5)?.point.number).toBe(1);
  expect(nearest(placed, light.x + 40, light.y)).toBeUndefined();
});

test("says a mass in grams, or how much material it is without a density", () => {
  expect(massText(PLOT, 32_400)).toBe("86.8 g");
  const { gramsPerMm3: _, ...without } = PLOT;
  expect(massText(without, 32_400)).toBe("32.4 cm³");
  expect(goalText(PLOT, 7773.2)).toBe("7770 N/mm");
});

test("no two of the nine shapes that can be compared look the same", () => {
  const all = Array.from({ length: 9 }, (_, index) => markerOf(index));
  expect(new Set(all.map((it) => it.path)).size).toBe(9);
  expect(all.map((it) => it.colour).slice(0, 3)).toEqual(["copper", "cobalt", "mallow"]);
});
