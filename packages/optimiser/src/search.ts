// Looks for the design with the lowest objective that keeps to its limits, by trying designs and nothing else (#78).
//
// A mesh adaptive direct search, written from these papers and from no other program:
// - C. Audet and J. E. Dennis, "Mesh adaptive direct search algorithms for constrained optimization", SIAM Journal on
//   Optimization 17 (2006) 188-217.
// - M. A. Abramson, C. Audet, J. E. Dennis and S. Le Digabel, "OrthoMADS: a deterministic MADS instance with orthogonal
//   directions", SIAM Journal on Optimization 20 (2009) 948-966.
// - C. Audet and J. E. Dennis, "A progressive barrier for derivative-free nonlinear programming", SIAM Journal on Optimization 20
//   (2009) 445-472.
// Before each round it tries the designs that look best from those it already knows, which guess.ts works out. It has no notion of a
// part, and decides nothing about one. With the same seed and the same answers it always tries the same designs in the same order,
// which is how a run that was stopped can go on.
import { guessFrom } from "./guess.ts";
import { type Dimension, keyOf, moved, type Point, placeOf, snap, valueAt } from "./space.ts";

export interface Trial {
  /** What to make small, such as the volume. Undefined if the design couldn't be measured. */
  objective: number | undefined;
  /**
   * For each limit, how far the design is outside it, as a part of that limit. Zero or less if it keeps to it, and then how much
   * room is left. Always in the same order. Empty if it couldn't be measured.
   */
  margins: readonly number[];
}

export interface Tried extends Trial {
  point: Point;
  /** How far it is outside its limits, all together. 0 if it keeps to every one, and infinite if it couldn't be measured. */
  violation: number;
}

export interface SearchOptions {
  /** The most designs to try. */
  trials: number;
  seed: number;
  /** Asked before each design. */
  stopped?: () => boolean;
  /** Where to begin, in place of each size's own start. */
  from?: Point;
  /** Designs that are known from another search, with the objective and margins of this one. Only guesses use them. */
  known?: readonly Tried[];
}

export interface Found {
  /** Every design that was tried, in order. The first is where the search began. */
  tried: Tried[];
  /** Whether it ended by itself, because nothing it tried was better any more. */
  settled: boolean;
}

/** How far the first moves go, and the longest, as a share of each range. */
const FIRST_FRAME = 0.25;
const LONGEST_FRAME = 0.5;
/** Under this, a round that brings hardly anything ends the search around one design. */
const SMALL_FRAME = 0.004;
const HARDLY = 1e-4;
/** How often it then begins somewhere else without finding anything better, before it calls the search settled. */
const MOST_IN_VAIN = 8;
/** How far a guess may go from the best design, in turn. 0 stands for as far as the present round. */
const REACHES = [0, 0.3, 0.05];
/** What a guess is made from: the nearest designs, but none closer to another than this share of how far away it is. */
const MOST_KNOWN = 60;
const APART = 0.15;
const CLIMBS = 4;
const CLIMB_STEPS = 400;
/** How much room a guess leaves at each limit. It grows when a guess turns out to break one. */
const LEAST_CARE = 1e-4;
const MOST_CARE = 0.05;

/** Random numbers that are the same for the same seed: mulberry32, which its author, Tommy Ettinger, put in the public domain. */
function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let it = state;
    it = Math.imul(it ^ (it >>> 15), it | 1);
    it ^= it + Math.imul(it ^ (it >>> 7), it | 61);
    return ((it ^ (it >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Directions at right angles to each other, and their opposites. The longest part of each is 1. */
function directionsFrom(gauss: () => number, count: number): number[][] {
  // Every direction is as likely this way, and it takes no longer with many sizes.
  const normal = Array.from({ length: count }, gauss);
  const length = Math.hypot(...normal) || 1;
  const unit = normal.map((it) => it / length);
  // A Householder matrix, whose columns are at right angles whatever the direction it is made from.
  const columns = unit.map((a, row) => unit.map((b, column) => (row === column ? 1 : 0) - 2 * a * b));
  return [...columns, ...columns.map((it) => it.map((value) => -value))].map((it) => {
    const longest = Math.max(...it.map(Math.abs));
    return it.map((value) => value / longest);
  });
}

/** Whether `a` has the lower objective. One without an objective is never lower. */
const isLower = (a: Trial, b: Trial | undefined) =>
  a.objective !== undefined && (b?.objective === undefined || a.objective < b.objective - 1e-12);

const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((it, k) => it - (b[k] as number)));

/** Numbers that differ by thousands would otherwise hide the small differences near a limit. */
const squash = (it: number) => Math.sign(it) * Math.log1p(Math.abs(it));

type Outcome = "better" | "closer" | "no";

export async function search(
  space: readonly Dimension[],
  evaluate: (point: Point) => Promise<Trial>,
  { trials, seed, stopped = () => false, from: first, known: before = [] }: SearchOptions,
): Promise<Found> {
  const random = randomFrom(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const place = (point: Point) => space.map((it, k) => placeOf(it, point[k] as number));
  const tried = new Map<string, Tried>();
  const isDone = () => tried.size >= trials || stopped();

  /** The best that keeps to its limits, and the lightest of those that nearly do, since the search last began somewhere. */
  let inside: Tried | undefined;
  let outside: Tried | undefined;
  /** What breaks its limits by more than this isn't looked at any more. It only ever comes down. */
  let barrier = Number.POSITIVE_INFINITY;
  let since: Tried[] = [];
  let care = 0;

  async function attempt(point: Point): Promise<Outcome> {
    const key = keyOf(point);
    if (tried.has(key) || isDone()) return "no";
    const trial = await evaluate(point);
    const over = trial.margins.reduce((sum, it) => sum + Math.max(it, 0), 0);
    const it: Tried = {
      point,
      ...trial,
      violation: trial.objective === undefined || Number.isNaN(over) ? Number.POSITIVE_INFINITY : over,
    };
    tried.set(key, it);
    since.push(it);
    if (it.violation === 0) {
      if (!isLower(it, inside)) return "no";
      inside = it;
      return "better";
    }
    if (it.objective === undefined || it.violation > barrier) return "no";
    const isCloser = !outside || it.violation < outside.violation - 1e-12;
    if (!isCloser) return "no";
    if (outside && !isLower(it, outside)) return "closer";
    outside = it;
    return "better";
  }

  /** After a round: brings the barrier down, and goes on from the lightest design under it. */
  function lowerBarrier(outcome: Outcome) {
    if (!outside) return;
    const broken = since.filter((it) => it.violation > 0 && Number.isFinite(it.violation));
    const { violation } = outside;
    barrier =
      outcome === "closer" ? Math.max(...broken.map((it) => it.violation).filter((it) => it < violation)) : violation;
    outside = broken
      .filter((it) => it.violation <= barrier)
      .reduce<Tried | undefined>((best, it) => (isLower(it, best) ? it : best), undefined);
  }

  /** The design that looks best from those that are known, or undefined if none does. */
  function promising(reach: number): Point | undefined {
    const centre = inside ?? outside;
    if (!centre) return undefined;
    const middle = place(centre.point);
    const known: { it: Tried; at: number[] }[] = [];
    const nearest = [...tried.values(), ...before.filter((it) => !tried.has(keyOf(it.point)))]
      .filter((it) => Number.isFinite(it.violation))
      .map((it) => ({ it, at: place(it.point) }))
      .sort((a, b) => distance(a.at, middle) - distance(b.at, middle));
    for (const it of nearest) {
      if (known.length === MOST_KNOWN) break;
      // Many in one place would say nothing about anywhere else.
      const apart = APART * distance(it.at, middle);
      if (known.every((other) => distance(other.at, it.at) >= apart)) known.push(it);
    }
    const scale = Math.abs(centre.objective ?? 1) || 1;
    const guess = guessFrom(
      known.map(({ at }) => at),
      known.map(({ it }) => [squash((it.objective as number) / scale), ...it.margins.map(squash)]),
    );
    if (!guess) return undefined;

    type Hope = { point: Point; over: number; objective: number };
    const isBetter = (a: Hope, b: Hope | undefined) =>
      !b || a.over < b.over - 1e-9 || (a.over <= b.over + 1e-9 && a.objective < b.objective);
    let best: Hope | undefined;
    // Several climbs, because a guess can have more than one low place too. They cost nothing beside a build.
    for (let climb = 0; climb < CLIMBS; climb++) {
      let top: Hope | undefined;
      let size = reach;
      for (let step = 0; step < CLIMB_STEPS; step++) {
        const from: Point = top?.point ?? centre.point;
        const point = snap(
          space,
          // Some sizes stay as they are, so that a step can also change only one.
          space.map((it, k) => {
            const value = from[k] as number;
            return space.length > 1 && random() < 0.3 ? value : moved(it, value, gauss(), size);
          }),
        );
        if (tried.has(keyOf(point))) continue;
        const [objective = 0, ...margins] = guess(place(point));
        const hope = { point, objective, over: margins.reduce((sum, it) => sum + Math.max(0, it + care), 0) };
        const isUp = isBetter(hope, top);
        if (isUp) top = hope;
        size = isUp ? Math.min(size * 1.5, reach) : Math.max(size * 0.95, 1e-5);
      }
      if (top && isBetter(top, best)) best = top;
    }
    return best?.point;
  }

  /** Of a few random designs, the one furthest from all that were tried. */
  function elsewhere(): Point {
    const known = [...tried.values()].map((it) => place(it.point));
    const picks = Array.from({ length: 50 }, () => {
      const point = snap(
        space,
        space.map((it) => valueAt(it, random())),
      );
      const at = place(point);
      return { point, room: Math.min(...known.map((it) => distance(it, at))) };
    });
    return picks.reduce((a, b) => (b.room > a.room ? b : a)).point;
  }

  const smallest = Math.min(...space.map((it) => it.step / (it.max - it.min)));
  let from = snap(space, first ?? space.map((it) => it.start));
  let best: Tried | undefined;
  for (let inVain = 0; inVain < MOST_IN_VAIN && !isDone(); from = elsewhere()) {
    [inside, outside, barrier, since, care] = [undefined, undefined, Number.POSITIVE_INFINITY, [], 0];
    await attempt(from);
    await settle(from);
    const last = best?.objective;
    if (inside && isLower(inside, best)) best = inside;
    const gain = last === undefined || best?.objective === undefined ? 0 : (last - best.objective) / Math.abs(last);
    inVain = gain > 1e-3 || (last === undefined && best) ? 0 : inVain + 1;
  }
  return { tried: [...tried.values()], settled: !isDone() };

  /**
   * Tries the best design with one size a single step smaller or larger, until one is better. The directions above are random, so
   * without this it could end beside a better design that a person would see at once.
   */
  async function oneStep(): Promise<boolean> {
    const centre = inside?.point;
    if (!centre) return false;
    for (const [k, { step }] of space.entries())
      for (const by of [-step, step]) {
        const point = snap(
          space,
          centre.map((it, other) => (other === k ? it + by : it)),
        );
        if ((await attempt(point)) === "better") return true;
      }
    return false;
  }

  /** Searches around one design, with shorter and shorter moves, until they bring hardly anything. */
  async function settle(start: Point): Promise<void> {
    let frame = FIRST_FRAME;
    let way: number[] | undefined;
    let atHalving = Number.POSITIVE_INFINITY;
    while (!isDone()) {
      let outcome: Outcome = "no";
      for (const reach of REACHES) {
        const point = promising(Math.max(frame, reach));
        if (!point) break;
        const got = await attempt(point);
        const broke = (tried.get(keyOf(point))?.violation ?? 0) > 0;
        care = broke ? Math.min(Math.max(care * 2, LEAST_CARE), MOST_CARE) : care / 2;
        if (got !== "no") outcome = got;
        if (got === "better") break;
      }
      if (outcome === "better") {
        lowerBarrier(outcome);
        continue;
      }
      const centres = [inside, outside].filter((it) => it !== undefined).map((it) => it.point);
      if (!centres.length) centres.push(start);
      const go = (centre: Point, direction: number[]) =>
        attempt(
          snap(
            space,
            space.map((it, k) => moved(it, centre[k] as number, direction[k] as number, frame)),
          ),
        );
      const directions = directionsFrom(gauss, space.length);
      if (way) {
        // What helped last comes first.
        const last = way;
        outcome = await go(centres[0] as Point, last);
        const along = (it: number[]) => it.reduce((sum, value, k) => sum + value * (last[k] as number), 0);
        directions.sort((a, b) => along(b) - along(a));
      }
      for (const [number, centre] of centres.entries()) {
        // The second centre is only there to find a way round a limit, so it gets fewer.
        for (const direction of number === 0 ? directions : directions.slice(0, space.length + 1)) {
          if (outcome === "better") break;
          const got = await go(centre, direction);
          if (got === "better") way = direction;
          if (got !== "no") outcome = got;
        }
      }
      lowerBarrier(outcome);
      if (outcome === "better") frame = Math.min(frame * 2, LONGEST_FRAME);
      if (outcome !== "no") continue;
      frame /= 2;
      way = undefined;
      const now = inside?.objective ?? Number.POSITIVE_INFINITY;
      if (frame < smallest / 2 && (await oneStep())) {
        lowerBarrier("better");
        frame = smallest;
        continue;
      }
      if (frame < smallest / 2 || (frame < SMALL_FRAME && !(now < atHalving - HARDLY * Math.abs(now)))) return;
      atHalving = now;
    }
  }
}
