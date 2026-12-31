// Looks for the trade-off between two things that should both be small, such as volume and movement, for one or more shapes that
// share the designs that may be tried (#79).
//
// It runs the search in search.ts again and again: for the least of each, and then for the least of the first with a limit on the
// second, in the middle of the largest gap that is left. Limiting one goal and searching the other is the "epsilon-constraint" method:
// Y. Y. Haimes, L. S. Lasdon and D. A. Wismer, "On a bicriterion formulation of the problems of integrated system identification and
// system optimization", IEEE Transactions on Systems, Man, and Cybernetics SMC-1 (1971) 296-297. Shapes take turns, and one that is
// beaten everywhere gets no more of them, after the idea of "successive halving" in L. Li and others, "Hyperband", Journal of Machine
// Learning Research 18 (2018) 1-52.
//
// As the search, it has no notion of a part, decides nothing about one, and is repeatable, so a run that was stopped can go on.
import { search, type Trial, type Tried } from "./search.ts";
import { type Dimension, keyOf, type Point, snap } from "./space.ts";

export interface Measured extends Trial {
  /** The second thing to make small. Undefined if there is no number for it. */
  other: number | undefined;
}

export interface Weighed extends Measured {
  point: Point;
  /** How far it is outside its limits, all together. 0 if it keeps to every one, and infinite if a number is missing. */
  violation: number;
}

export interface FrontOptions {
  /** The most designs to try, for all shapes together. */
  trials: number;
  seed: number;
  /** Asked before each design. */
  stopped?: () => boolean;
}

export interface Explored {
  /** Every design that was tried, for each shape, in order. */
  tried: Weighed[][];
  /** For each shape, whether it got no more designs because others beat it everywhere. Never for one without a good design. */
  beaten: boolean[];
  /** Whether it ended by itself, because there was nothing left worth trying. */
  settled: boolean;
}

/** The new designs in one turn. It doesn't depend on how many there may be in all, so that a longer run begins with a shorter one. */
const IN_A_TURN = 7;
/** How many turns every shape gets before one can be left out: both ends, and two places between them. */
const FAIR_TURNS = 4;
/** How many it gets if none of its designs keeps to the limits, while another shape has one that does. */
const TURNS_WITHOUT_GOOD = 8;
/** What a gap counts for after a search in it brought nothing, as a share of its size. */
const AFTER_NOTHING = 0.25;
/** A search may walk over designs that are known already, which cost nothing. This only stops one that never ends. */
const MOST_STEPS = 5_000;

/** Numbers that can be this many times larger go by their ratio, so that the small ones get as many designs as the large ones. */
const BY_RATIO = 10;

type Good = Weighed & { objective: number; other: number };
const isGood = (it: Weighed): it is Good =>
  it.violation === 0 && it.objective !== undefined && it.other !== undefined && Number.isFinite(it.other);

/** The designs that keep to their limits and that no other one beats in both, from the least of the first to the least of the second. */
export function frontOf(tried: readonly Weighed[]): Good[] {
  const front: Good[] = [];
  for (const it of tried.filter(isGood).sort((a, b) => a.objective - b.objective || a.other - b.other))
    if (it.other < (front.at(-1)?.other ?? Number.POSITIVE_INFINITY)) front.push(it);
  return front;
}

/** Whether for each of these there is one of the others that is at least as good in both. */
const isBeaten = (front: Good[], others: Good[]) =>
  front.every((it) => others.some((other) => other.objective <= it.objective && other.other <= it.other));

/** How far a number is along a range that begins and ends with these. */
function scaleOf(from: number, to: number): (value: number) => number {
  const [least, most] = [Math.min(from, to), Math.max(from, to)];
  return least > 0 && most / least >= BY_RATIO
    ? (it) => (it > 0 ? Math.log(it) : Number.NEGATIVE_INFINITY)
    : (it) => it;
}

/** One shape: what is known about it, and which search comes next. */
class Shape {
  readonly #known = new Map<string, Weighed>();
  readonly #gaps = new Map<string, number>();
  turns = 0;
  done = false;
  /** It gets no more designs, because another shape does better. */
  isLeft = false;

  constructor(
    readonly space: readonly Dimension[],
    readonly measure: (point: Point) => Promise<Measured>,
    readonly seed: number,
  ) {}

  get tried(): Weighed[] {
    return [...this.#known.values()];
  }

  /** Tries at most `most` designs that weren't tried before. Says how many it tried. */
  async turn(most: number, stopped: () => boolean): Promise<number> {
    const before = this.#known.size;
    const isOver = () => this.#known.size - before >= most || stopped();
    const start = snap(
      this.space,
      this.space.map((it) => it.start),
    );
    if (!this.space.length) {
      await this.#weigh(start);
      this.done = true;
      return this.#known.size - before;
    }
    const front = frontOf(this.tried);
    if (this.turns === 0) await this.#least(start, isOver);
    else if (this.turns === 1 || front.length < 2) await this.#leastOther(front.at(-1)?.point ?? start, isOver);
    else await this.#between(front, isOver);
    this.turns++;
    return this.#known.size - before;
  }

  async #weigh(point: Point): Promise<Weighed> {
    const key = keyOf(point);
    const known = this.#known.get(key);
    if (known) return known;
    const it = await this.measure(point);
    const over = it.margins.reduce((sum, margin) => sum + Math.max(margin, 0), 0);
    const isMissing = it.objective === undefined || it.other === undefined || Number.isNaN(over + it.other);
    const weighed = { ...it, point, violation: isMissing ? Number.POSITIVE_INFINITY : over };
    this.#known.set(key, weighed);
    return weighed;
  }

  async #search(from: Point, isOver: () => boolean, as: (it: Weighed) => Trial): Promise<boolean> {
    const asTrial = (it: Weighed): Trial =>
      Number.isFinite(it.violation) ? as(it) : { objective: undefined, margins: [] };
    const known = this.tried.map((it): Tried => ({ point: it.point, ...asTrial(it), violation: it.violation }));
    const { settled } = await search(this.space, async (point) => asTrial(await this.#weigh(point)), {
      trials: MOST_STEPS,
      seed: this.seed + this.turns,
      stopped: isOver,
      from,
      known,
    });
    return settled;
  }

  async #least(from: Point, isOver: () => boolean) {
    await this.#search(from, isOver, ({ objective, margins }) => ({ objective, margins }));
  }

  async #leastOther(from: Point, isOver: () => boolean) {
    const settled = await this.#search(from, isOver, ({ other, margins }) => ({ objective: other, margins }));
    // Nothing is left to try, and there is still no gap to look into.
    if (settled && this.turns > 1) this.done = true;
  }

  /** Looks for the least of the first in the middle of the largest gap, from the design at its far side, which is known to be inside. */
  async #between(front: Good[], isOver: () => boolean) {
    const [first, last] = [front[0] as Good, front.at(-1) as Good];
    const [x, y] = [scaleOf(first.objective, last.objective), scaleOf(first.other, last.other)];
    const areaOf = (left: Good, right: Good) =>
      (x(right.objective) - x(left.objective)) * (y(left.other) - y(right.other));
    const gaps = front.slice(1).map((right, index) => {
      const left = front[index] as Good;
      const key = `${keyOf(left.point)}|${keyOf(right.point)}`;
      return { left, right, key, worth: areaOf(left, right) * AFTER_NOTHING ** (this.#gaps.get(key) ?? 0) };
    });
    const gap = gaps.reduce((a, b) => (b.worth > a.worth ? b : a));
    // All that could still be found there is too little to see.
    if (gap.worth < areaOf(first, last) * 1e-5) {
      this.done = true;
      return;
    }
    const again = this.#gaps.get(gap.key) ?? 0;
    // Another place in the gap each time.
    const share = [0.5, 0.25, 0.75][again % 3] as number;
    const level = y(gap.right.other) + (y(gap.left.other) - y(gap.right.other)) * share;
    const range = y(first.other) - y(last.other);
    await this.#search(gap.right.point, isOver, ({ objective, other, margins }) => ({
      objective,
      margins: [...margins, (y(other as number) - level) / range],
    }));
    this.#gaps.set(gap.key, again + 1);
  }
}

/**
 * Looks for the trade-off of each shape. `spaces` has the sizes of each, and `evaluate` measures one design of one of them. The margins
 * of every design of a shape have to be in the same order, as for `search`.
 */
export async function explore(
  spaces: readonly (readonly Dimension[])[],
  evaluate: (shape: number, point: Point) => Promise<Measured>,
  { trials, seed, stopped = () => false }: FrontOptions,
): Promise<Explored> {
  const shapes = spaces.map((space, index) => new Shape(space, (point) => evaluate(index, point), seed + index * 1000));
  let used = 0;
  while (used < trials && !stopped()) {
    const going = shapes.filter((it) => !it.done && !it.isLeft);
    if (!going.length) break;
    for (const shape of going) {
      if (used >= trials || stopped()) break;
      used += await shape.turn(Math.min(IN_A_TURN, trials - used), stopped);
    }
    // Only after a whole round, so that all have had as many turns.
    const fronts = shapes.map((it) => frontOf(it.tried));
    if (fronts.some((it) => it.length))
      for (const [index, shape] of shapes.entries())
        if (!shape.isLeft && shape.turns >= (fronts[index]?.length ? FAIR_TURNS : TURNS_WITHOUT_GOOD)) {
          const others = fronts.filter((_, other) => other !== index && !shapes[other]?.isLeft).flat();
          shape.isLeft = others.length > 0 && isBeaten(fronts[index] as Good[], others);
        }
  }
  return {
    tried: shapes.map((it) => it.tried),
    beaten: shapes.map((it) => it.isLeft && frontOf(it.tried).length > 0),
    settled: shapes.every((it) => it.done || it.isLeft),
  };
}
