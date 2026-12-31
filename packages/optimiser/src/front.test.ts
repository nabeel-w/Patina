// The search for a trade-off, against two problems whose exact one is known. The limit of 5% was set before the first run (row 60 in
// docs/decisions.md) and must not be raised.
import { expect, test } from "bun:test";
import { explore, frontOf, type Measured } from "./front.ts";
import { type Dimension, keyOf, type Point } from "./space.ts";

const size = (min: number, max: number, step: number): Dimension => ({ min, max, start: (min + max) / 2, step });
type Pair = [number, number];

interface Problem {
  space: Dimension[];
  measure: (x: Point) => Measured;
  /** The exact trade-off, from the least of the first to the least of the second. `t` goes from 0 to 1. */
  exact: (t: number) => Pair;
}

/** A cantilever with a rectangular section, by beam theory: 100 mm long, with 100 N at its end, in aluminium. */
const beam = ([width = 0, height = 0]: Point): Measured => ({
  objective: width * height * 100,
  other: (4 * 100 * 100 ** 3) / (70_000 * width * height ** 3),
  margins: [(6 * 100 * 100) / (width * height ** 2) / 100 - 1],
});
const LEAST_HEIGHT = Math.sqrt((6 * 100 * 100) / (5 * 100));

const PROBLEMS: Record<string, Problem> = {
  // T. T. Binh and U. Korn, "MOBES: A multiobjective evolution strategy for constrained optimization problems", MENDEL 97 (1997)
  // 176-182, as https://pymoo.org/problems/multi/bnh.html gives it, with its exact answer: x1 = x2 from 0 to 3, and then x2 = 3 with x1
  // from 3 to 5.
  "Binh and Korn": {
    space: [size(0, 5, 0.01), size(0, 3, 0.01)],
    measure: ([a = 0, b = 0]) => ({
      objective: 4 * a * a + 4 * b * b,
      other: (a - 5) ** 2 + (b - 5) ** 2,
      margins: [((a - 5) ** 2 + b * b) / 25 - 1, 1 - ((a - 8) ** 2 + (b + 3) ** 2) / 7.7],
    }),
    exact: (t) => {
      const a = 5 * t;
      const b = Math.min(a, 3);
      return [4 * a * a + 4 * b * b, (a - 5) ** 2 + (b - 5) ** 2];
    },
  },
  // Height helps more than width for the same volume, so the best are as narrow as they may be until they are as high as they may be.
  cantilever: {
    space: [size(5, 20, 0.05), size(5, 20, 0.05)],
    measure: beam,
    exact: (t) => {
      const it = t < 0.5 ? beam([5, LEAST_HEIGHT + (20 - LEAST_HEIGHT) * t * 2]) : beam([5 + 15 * (t - 0.5) * 2, 20]);
      return [it.objective as number, it.other as number];
    },
  },
};

/** How much of the box between the ends is beaten by some of these, from 0 to 1. */
function covered(points: Pair[], [left, top]: Pair, [right, bottom]: Pair): number {
  let area = 0;
  let level = top;
  for (const [x, y] of [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (x > right || y >= level) continue;
    area += (right - Math.max(x, left)) * (level - Math.max(y, bottom));
    level = Math.max(y, bottom);
  }
  return area / ((right - left) * (top - bottom));
}

const exactly = ({ exact }: Problem) => Array.from({ length: 20_001 }, (_, index) => exact(index / 20_000));
const shareOf = (problem: Problem, points: Pair[]) => {
  const [from, to] = [problem.exact(0), problem.exact(1)];
  return covered(points, from, to) / covered(exactly(problem), from, to);
};
const pairs = (tried: Parameters<typeof frontOf>[0]) => frontOf(tried).map((it): Pair => [it.objective, it.other]);

test.each(Object.entries(PROBLEMS))("no design beats the exact trade-off of %s", (_, { space, measure, exact }) => {
  const line = Array.from({ length: 2_001 }, (_, index) => exact(index / 2_000));
  const [a, b] = space as [Dimension, Dimension];
  for (let i = 0; i <= 100; i++)
    for (let j = 0; j <= 100; j++) {
      const it = measure([a.min + ((a.max - a.min) * i) / 100, b.min + ((b.max - b.min) * j) / 100]);
      const [x, y] = [it.objective as number, it.other as number];
      if (it.margins.some((margin) => margin > 0)) continue;
      const [allX, allY] = [exact(1)[0] - exact(0)[0], exact(0)[1] - exact(1)[1]];
      expect(line.some((other) => other[0] <= x + allX * 1e-3 && other[1] <= y + allY * 1e-3)).toBe(true);
    }
});

test.each(
  Object.entries(PROBLEMS).flatMap(([name, problem]) => [1, 2, 3, 4, 5].map((seed) => [name, seed, problem] as const)),
)("covers the trade-off of %s to 5%% with seed %i, in 200 designs", async (_name, seed, problem) => {
  const { tried } = await explore([problem.space], async (_, point) => problem.measure(point), { trials: 200, seed });
  expect(tried[0]?.length).toBeLessThanOrEqual(200);
  const share = shareOf(problem, pairs(tried[0] ?? []));
  expect(share).toBeGreaterThan(0.95);
  // Better than the exact one would mean that a formula is wrong.
  expect(share).toBeLessThan(1.0001);
});

/** A plain trade-off along one size, moved by some amount: the first is `x`, and the second falls as it grows. */
const curve =
  (add: number, scale: number) =>
  ([x = 0]: Point): Measured => ({ objective: x + add, other: scale / x, margins: [] });
const LINE = [size(1, 10, 0.01)];
const fewer = { trials: 120, seed: 1 };

test("keeps two shapes that are each better somewhere, and covers what both can do together to 5%", async () => {
  // The first is better up to 6, and the second from there: 6 / x = 3 / (x - 3).
  const shapes = [curve(0, 6), curve(3, 3)];
  const { tried, beaten } = await explore(
    [LINE, LINE],
    async (shape, point) => (shapes[shape] as typeof beam)(point),
    fewer,
  );
  expect(beaten).toEqual([false, false]);
  const both: Problem = {
    space: [],
    measure: beam,
    exact: (t) => [1 + 12 * t, 1 + 12 * t < 6 ? 6 / (1 + 12 * t) : 3 / (12 * t - 2)],
  };
  expect(shareOf(both, pairs(tried.flat()))).toBeGreaterThan(0.95);
  // Neither can do that alone.
  for (const alone of tried) expect(shareOf(both, pairs(alone))).toBeLessThan(shareOf(both, pairs(tried.flat())));
  expect(Math.abs((tried[0]?.length ?? 0) - (tried[1]?.length ?? 0))).toBeLessThanOrEqual(12);
});

test("light designs get their share although others are a hundred times stiffer", async () => {
  // Without going by ratio, almost every design would be a heavy one.
  const { tried } = await explore(
    [[size(1, 10, 0.01)]],
    async (_, [x = 0]) => ({ objective: x, other: 1 / x ** 3, margins: [] }),
    { trials: 60, seed: 1 },
  );
  const xs = pairs(tried[0] ?? []).map(([x]) => x);
  expect(xs.filter((x) => x < 3).length).toBeGreaterThan(xs.length / 4);
  expect(xs.filter((x) => x > 5).length).toBeGreaterThan(3);
});

test("a shape that is beaten everywhere gets no more designs, and the others get them", async () => {
  const shapes = [curve(0, 6), curve(2, 12), curve(0, 7)];
  const { tried, beaten } = await explore(
    [LINE, LINE, [size(1, 10, 0.01)]],
    async (shape, point) => (shapes[shape] as typeof beam)(point),
    { trials: 150, seed: 1 },
  );
  expect(beaten.slice(0, 2)).toEqual([false, true]);
  expect(tried[1]?.length).toBeLessThan(30);
  expect(tried[0]?.length).toBeGreaterThan(tried[1]?.length as number);
  expect(tried.flat().length).toBeLessThanOrEqual(150);
});

test("a shape with no good design gets more time, and is never said to be beaten", async () => {
  const bad = ([x = 0]: Point): Measured => ({ objective: x, other: 1 / x, margins: [1 + x] });
  const run = (first: typeof bad) =>
    explore([LINE, LINE], async (shape, point) => (shape ? bad : first)(point), { trials: 160, seed: 1 });
  const one = await run(curve(0, 6));
  expect(one.beaten).toEqual([false, false]);
  // More than one that is beaten gets, but not all that is left.
  expect(one.tried[1]?.length).toBeGreaterThan(30);
  expect(one.tried[1]?.length).toBeLessThan(one.tried[0]?.length as number);
  const none = await run(bad);
  expect(none.beaten).toEqual([false, false]);
  expect(none.tried.flatMap((it) => frontOf(it))).toEqual([]);
});

test("the same seed tries the same designs, so that a run that was stopped can go on", async () => {
  const { space, measure } = PROBLEMS.cantilever as Problem;
  const run = async (most = Number.POSITIVE_INFINITY, trials = 90) => {
    const order: string[] = [];
    await explore(
      [space, space],
      async (shape, point) => {
        order.push(`${shape} ${keyOf(point)}`);
        return measure(point);
      },
      { trials, seed: 3, stopped: () => order.length >= most },
    );
    return order;
  };
  const whole = await run();
  expect(whole).toHaveLength(90);
  expect(new Set(whole).size).toBe(90);
  expect(await run()).toEqual(whole);
  expect(await run(40)).toEqual(whole.slice(0, 40));
  // One with more designs begins with those of a shorter one, so none of them is lost.
  expect((await run(undefined, 200)).slice(0, 90)).toEqual(whole);
});

test("a shape without sizes is measured once, and one that can't be measured is never good", async () => {
  const { tried, settled } = await explore(
    [[], [size(1, 3, 1)], [size(1, 3, 1)], [size(1, 3, 1)]],
    async (shape) =>
      [
        { objective: 5, other: 5, margins: [-1] },
        { objective: undefined, other: undefined, margins: [] },
        { objective: 1, other: undefined, margins: [-1] },
        { objective: 1, other: Number.NaN, margins: [-1] },
      ][shape] as Measured,
    { trials: 100, seed: 1 },
  );
  expect(tried[0]).toHaveLength(1);
  expect(tried.map((it) => frontOf(it).length)).toEqual([1, 0, 0, 0]);
  expect(settled).toBe(true);
});

test("ends by itself when every design is known", async () => {
  const { tried, settled } = await explore(
    [[{ min: 1, max: 4, start: 2, step: 1 }]],
    async (_, point) => curve(0, 6)(point),
    fewer,
  );
  expect(settled).toBe(true);
  expect(pairs(tried[0] ?? [])).toEqual([
    [1, 6],
    [2, 3],
    [3, 2],
    [4, 1.5],
  ]);
}, 20_000);

test("a design only counts as better if none is as good in both", () => {
  const at = (objective: number, other: number, violation = 0) => ({
    point: [objective],
    objective,
    other,
    margins: [],
    violation,
  });
  expect(frontOf([at(3, 1), at(1, 3), at(2, 3), at(1, 4), at(2, 2), at(0, 0, 0.1)]).map((it) => it.point[0])).toEqual([
    1, 2, 3,
  ]);
});
