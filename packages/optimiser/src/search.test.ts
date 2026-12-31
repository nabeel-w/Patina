// The search against three design problems whose best answers are published. The limit of 5% was set before the first run
// (row 56 in docs/decisions.md) and must not be raised.
import { expect, test } from "bun:test";
import { guessFrom } from "./guess.ts";
import { search } from "./search.ts";
import { type Dimension, keyOf, moved, type Point, placeOf, snap, valueAt } from "./space.ts";

type Four = [number, number, number, number];
type Three = [number, number, number];

interface Problem {
  space: Dimension[];
  objective: (x: Point) => number;
  /** Zero or less when a limit is kept. */
  margins: (x: Point) => number[];
  best: number;
  /** The design that was published with it. */
  at: Point;
}

const size = (min: number, max: number, step: number): Dimension => ({ min, max, start: (min + max) / 2, step });

// The best values are in A. Maesani, G. Iacca and D. Floreano, "Memetic Viability Evolution for Constrained Optimization",
// arXiv:1810.02702, in its table for engineering problems. The formulas of the vessel and the spring, and their best designs, are in
// X.-S. Yang, "A Generalized Evolutionary Metaheuristic (GEM) Algorithm for Engineering Optimization", arXiv:2407.02113, section
// 4.2, equations 23 to 44. (It prints 40.098446 for the vessel's radius, but 42.0984 in its table of results.) The beam's best
// design is in table 8 of X. Wang and others, "Artificial Protozoa Optimizer", Knowledge-Based Systems 295 (2024) 111737. The
// first test shows that the formulas here give those values for those designs.
const PROBLEMS: Record<string, Problem> = {
  /** The cheapest beam welded to a wall, under a load at its end. Weld height and length, beam height and width, in inches. */
  "welded beam": {
    space: [size(0.1, 2, 1e-4), size(0.1, 10, 1e-3), size(0.1, 10, 1e-3), size(0.1, 2, 1e-4)],
    objective: (x) => {
      const [h, l, t, b] = x as Four;
      return 1.10471 * h * h * l + 0.04811 * t * b * (14 + l);
    },
    margins: (x) => {
      const [h, l, t, b] = x as Four;
      const [load, length, elastic, shear] = [6000, 14, 30e6, 12e6];
      const direct = load / (Math.SQRT2 * h * l);
      const moment = load * (length + l / 2);
      const radius = Math.sqrt(l ** 2 / 4 + ((h + t) / 2) ** 2);
      const polar = 2 * Math.SQRT2 * h * l * (l ** 2 / 12 + ((h + t) / 2) ** 2);
      const twist = (moment * radius) / polar;
      const inWeld = Math.sqrt(direct ** 2 + (direct * twist * l) / radius + twist ** 2);
      const bending = (6 * load * length) / (b * t ** 2);
      const movement = (4 * load * length ** 3) / (elastic * t ** 3 * b);
      const buckling =
        ((4.013 * elastic * Math.sqrt((t ** 2 * b ** 6) / 36)) / length ** 2) *
        (1 - (t / (2 * length)) * Math.sqrt(elastic / (4 * shear)));
      return [
        inWeld / 13600 - 1,
        bending / 30000 - 1,
        h / b - 1,
        (0.10471 * h ** 2 + 0.04811 * t * b * (14 + l)) / 5 - 1,
        0.125 / h - 1,
        movement / 0.25 - 1,
        1 - buckling / load,
      ];
    },
    best: 1.724852,
    at: [0.20573, 3.470489, 9.036624, 0.20573],
  },
  /** The cheapest tank for a volume. Both thicknesses only come in sixteenths of an inch. Then its radius and length. */
  "pressure vessel": {
    space: [size(0.0625, 6.1875, 0.0625), size(0.0625, 6.1875, 0.0625), size(10, 200, 0.01), size(10, 200, 0.01)],
    objective: (x) => {
      const [shell, head, radius, length] = x as Four;
      return (
        0.6224 * shell * radius * length +
        1.7781 * head * radius ** 2 +
        3.1661 * shell ** 2 * length +
        19.84 * shell ** 2 * radius
      );
    },
    margins: (x) => {
      const [shell, head, radius, length] = x as Four;
      const volume = Math.PI * radius ** 2 * length + (4 / 3) * Math.PI * radius ** 3;
      return [(0.0193 * radius) / shell - 1, (0.00954 * radius) / head - 1, 1296000 / volume - 1, length / 240 - 1];
    },
    best: 6059.7143,
    at: [0.8125, 0.4375, 42.098446, 176.636596],
  },
  /** The lightest spring for a load. Wire, coil and number of turns. Its first two limits leave only a thin curved strip. */
  spring: {
    space: [size(0.05, 2, 1e-4), size(0.25, 1.3, 1e-3), size(2, 15, 1e-2)],
    objective: (x) => {
      const [wire, coil, turns] = x as Three;
      return (turns + 2) * coil * wire ** 2;
    },
    margins: (x) => {
      const [wire, coil, turns] = x as Three;
      return [
        1 - (coil ** 3 * turns) / (71785 * wire ** 4),
        (4 * coil ** 2 - wire * coil) / (12566 * (coil * wire ** 3 - wire ** 4)) + 1 / (5108 * wire ** 2) - 1,
        1 - (140.45 * wire) / (coil ** 2 * turns),
        (wire + coil) / 1.5 - 1,
      ];
    },
    best: 0.0126652,
    at: [0.051689, 0.356718, 11.288966],
  },
};

test.each(Object.entries(PROBLEMS))(
  "the formulas of the %s give the published answer",
  (_, { objective, margins, best, at }) => {
    expect(Math.abs(objective(at) / best - 1)).toBeLessThan(1e-5);
    // The published values are rounded.
    expect(Math.max(...margins(at))).toBeLessThan(1e-5);
  },
);

const run = ({ space, objective, margins }: Problem, options: Partial<Parameters<typeof search>[2]> = {}) =>
  search(space, async (point) => ({ objective: objective(point), margins: margins(point) }), {
    trials: 1000,
    seed: 1,
    ...options,
  });
const lowest = (tried: { violation: number; objective: number | undefined }[]) =>
  Math.min(...tried.filter((it) => it.violation === 0).map((it) => it.objective ?? Number.POSITIVE_INFINITY));

test.each(
  Object.entries(PROBLEMS).flatMap(([name, problem]) => [1, 2, 3, 4, 5].map((seed) => [name, seed, problem] as const)),
)(
  "finds the %s to 5%% with seed %i, in 1,000 trials",
  async (_, seed, problem) => {
    const { tried } = await run(problem, { seed });
    expect(tried.length).toBeLessThanOrEqual(1000);
    const found = lowest(tried);
    expect(found / problem.best).toBeLessThan(1.05);
    // Better than the best would mean that a formula is wrong.
    expect(found / problem.best).toBeGreaterThan(0.9999);
  },
  120_000,
);

const SMALL = PROBLEMS["welded beam"] as Problem;

test("tries every design once, inside the limits and on the grid, and the first is the start", async () => {
  const { tried } = await run(SMALL, { trials: 150 });
  expect(tried).toHaveLength(150);
  expect(new Set(tried.map((it) => keyOf(it.point))).size).toBe(150);
  expect(tried[0]?.point).toEqual(SMALL.space.map((it) => it.start));
  for (const { point } of tried) expect(snap(SMALL.space, point)).toEqual(point);
});

test("the same seed tries the same designs, and a longer run begins with those of a shorter one", async () => {
  const points = async (trials: number, seed: number) =>
    (await run(SMALL, { trials, seed })).tried.map((it) => keyOf(it.point));
  const long = await points(120, 7);
  expect(await points(120, 7)).toEqual(long);
  expect(await points(50, 7)).toEqual(long.slice(0, 50));
  expect(await points(120, 8)).not.toEqual(long);
});

test("takes no longer to choose with many sizes", async () => {
  const space = Array.from({ length: 30 }, () => size(0, 10, 0.1));
  const { tried } = await search(
    space,
    async (point) => ({ objective: point.reduce((sum, it) => sum + it, 1), margins: [] }),
    { trials: 150, seed: 1 },
  );
  expect(lowest(tried)).toBeLessThan(151);
}, 60_000);

test("stops when it is asked to", async () => {
  let count = 0;
  const { tried, settled } = await run(SMALL, { stopped: () => ++count > 20 });
  expect(tried.length).toBeLessThan(25);
  expect(settled).toBe(false);
});

test("settles when there is nothing left to try", async () => {
  const space = [
    { min: 0, max: 3, start: 3, step: 1 },
    { min: 0, max: 3, start: 3, step: 1 },
  ];
  const { tried, settled } = await search(
    space,
    async ([a = 0, b = 0]) => ({ objective: 1 + a + b, margins: [3 - a - b] }),
    { trials: 1000, seed: 1 },
  );
  expect(settled).toBe(true);
  expect(tried.length).toBeLessThanOrEqual(16);
  expect(lowest(tried)).toBe(4);
});

test.each([1, 2, 3, 4, 5])(
  "goes round designs that can't be measured, and never calls one good, with seed %i",
  async (seed) => {
    const { tried } = await search(
      [size(0, 10, 0.1), size(0, 10, 0.1)],
      async ([a = 0, b = 0]) =>
        a < 3 ? { objective: undefined, margins: [] } : { objective: a + b, margins: [2 - b] },
      { trials: 200, seed },
    );
    expect(tried.some((it) => it.objective === undefined)).toBe(true);
    for (const it of tried) if (it.objective === undefined) expect(it.violation).toBe(Number.POSITIVE_INFINITY);
    // The best is 5, right beside those that can't be measured. The same 5% as above.
    expect(lowest(tried)).toBeGreaterThanOrEqual(5 - 1e-9);
    expect(lowest(tried)).toBeLessThan(5 * 1.05);
  },
);

test("a margin that isn't a number never counts as kept", async () => {
  const { tried } = await search([size(0, 1, 0.1)], async () => ({ objective: 1, margins: [Number.NaN] }), {
    trials: 5,
    seed: 1,
  });
  expect(tried.every((it) => it.violation === Number.POSITIVE_INFINITY)).toBe(true);
});

test("the grid keeps round values, and both limits belong to it", () => {
  const space = [{ min: 1.3, max: 4.05, start: 2, step: 0.1 }];
  const at = (value: number) => snap(space, [value])[0];
  expect([at(2.32), at(2.29), at(0), at(9), at(4.04)]).toEqual([2.3, 2.3, 1.3, 4.05, 4]);
});

test("a size that can be many times larger goes by its ratio, and a move is never lost in the grid", () => {
  const wide = { min: 1, max: 100, start: 10, step: 0.5 };
  expect(placeOf(wide, 10)).toBeCloseTo(0.5, 12);
  expect(valueAt(wide, 0.5)).toBeCloseTo(10, 12);
  expect(placeOf(size(2, 8, 1), 5)).toBeCloseTo(0.5, 12);
  expect(moved({ min: 0, max: 1, start: 0, step: 0.5 }, 0.5, 1, 0.01)).toBe(1);
});

test("a guess gives the designs that it was made from, and any plane exactly", () => {
  const places = [
    [0, 0],
    [1, 0],
    [0, 1],
    [0.4, 0.7],
    [0.9, 0.2],
  ];
  const plane = ([a = 0, b = 0]: readonly number[]) => 3 + 2 * a - b;
  const curve = ([a = 0, b = 0]: readonly number[]) => a * a + Math.sin(3 * b);
  const guess = guessFrom(
    places,
    places.map((it) => [plane(it), curve(it)]),
  );
  for (const it of places) expect(guess?.(it)[1]).toBeCloseTo(curve(it), 9);
  expect(guess?.([0.3, 0.3])[0]).toBeCloseTo(plane([0.3, 0.3]), 9);
  expect(guessFrom(places.slice(0, 2), [[1], [2]])).toBeUndefined();
  // All in one line, so nothing is known about the way across it.
  const line = [0, 0.3, 0.6, 1].map((it) => [it, it]);
  expect(guessFrom(line, line)).toBeUndefined();
});
