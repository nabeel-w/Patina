// The comparison of shapes as the window holds it (#79), kept apart from React so that it can be tested on its own. The core
// builds every design and says which ones no other beats. Nothing here is a result.
import type { ExploreAsked, ExploredShapes, Plot, Point } from "@patina/app-protocol";
import { SHAPE_COLOURS } from "@patina/ui";
import type { WorkNotice } from "./session.ts";
import { typedNumber } from "./typed.ts";

export type Exploration = {
  /** The work's number, so that word about older work is dropped. */
  id: number;
  running: boolean;
  points: Point[];
  plot?: Plot;
  explored?: ExploredShapes;
};

/** The comparison after one more notice from the core. */
export function withNotice(it: Exploration | undefined, notice: WorkNotice): Exploration | undefined {
  if (notice.kind !== "explore" || (it && notice.id < it.id)) return it;
  const now: Exploration = it?.id === notice.id ? it : { id: notice.id, running: true, points: [] };
  if (notice.method === "work.stage")
    return {
      ...now,
      ...(notice.plot ? { plot: notice.plot } : {}),
      ...(notice.point ? { points: [...now.points, notice.point] } : {}),
    };
  if (!notice.ok || !notice.explored) return undefined;
  return { ...now, running: false, explored: notice.explored };
}

export type ExploreForm = { trials: string; minutes: string };
export const FIRST_FORM: ExploreForm = { trials: "150", minutes: "60" };

/** What to ask of the core, or what is wrong in the form. */
export function exploreFrom(form: ExploreForm, shapes: number[]): { explore: ExploreAsked } | { problem: string } {
  if (!shapes.length) return { problem: "Tick at least one shape." };
  const [trials, minutes] = [typedNumber(form.trials), typedNumber(form.minutes)];
  if (!Number.isInteger(trials) || trials < 2 || trials > 10_000)
    return { problem: "The number of designs has to be a whole number from 2 to 10000." };
  if (!(minutes > 0 && minutes <= 10_080))
    return { problem: "The minutes have to be more than 0, and at most a week, 10080." };
  return { explore: { shapes, trials, minutes } };
}

/** A marker for each shape, in a square from -1 to 1. With three colours, no two of nine shapes look the same. */
export const MARKERS = [
  "M1 0A1 1 0 1 1-1 0A1 1 0 1 1 1 0Z",
  "M-.9-.9H.9V.9H-.9Z",
  "M0-1.1L1 .8H-1Z",
  "M0-1.2L1.2 0L0 1.2L-1.2 0Z",
  "M0 1.1L-1-.8H1Z",
  "M-.4-1.1H.4V-.4H1.1V.4H.4V1.1H-.4V.4H-1.1V-.4H-.4Z",
  "M-1.1-.6L1.1-.6L.5 1H-.5Z",
  "M0-1.2L.3-.4L1.2-.35L.5.2L.75 1.05L0 .55L-.75 1.05L-.5.2L-1.2-.35L-.3-.4Z",
  "M-1.2-.5H1.2V.5H-1.2Z",
] as const;

/** By the shape's own number, so that it keeps its marker whatever else is compared. */
export const markerOf = (shape: number) => ({
  path: MARKERS[shape % MARKERS.length] as string,
  colour: SHAPE_COLOURS[shape % SHAPE_COLOURS.length] as (typeof SHAPE_COLOURS)[number],
});

const digits = (value: number, most = 3) => Number(value.toPrecision(most)).toString();
export const massOf = ({ gramsPerMm3 }: Plot, volumeMm3: number) =>
  gramsPerMm3 === undefined ? volumeMm3 / 1000 : volumeMm3 * gramsPerMm3;
export const massUnit = ({ gramsPerMm3 }: Plot) => (gramsPerMm3 === undefined ? "cm³" : "g");
export const massText = (plot: Plot, volumeMm3: number) => `${digits(massOf(plot, volumeMm3))} ${massUnit(plot)}`;
export const goalText = ({ goal }: Plot, value: number) => `${digits(value)} ${goal.unit}`.trim();

export type Scale = { at: (value: number) => number; ticks: number[]; isLog: boolean };

/** From 0 to 1 over these values, with a little room at both ends. By powers of ten if they span more than that. */
export function scaleFor(values: number[], most = 6): Scale {
  const usable = values.filter((it) => Number.isFinite(it));
  let [low, high] = usable.length ? [Math.min(...usable), Math.max(...usable)] : [0, 1];
  const isLog = low > 0 && high / low >= 10;
  const to = isLog ? Math.log10 : (it: number) => it;
  if (low === high) [low, high] = [low - (Math.abs(low) * 0.1 || 1), high + (Math.abs(high) * 0.1 || 1)];
  const room = (to(high) - to(low)) * 0.06;
  const [from, until] = [to(low) - room, to(high) + room];
  return {
    at: (value) => (to(value) - from) / (until - from),
    ticks: isLog ? logTicks(from, until, most) : evenTicks(from, until, most),
    isLog,
  };
}

function evenTicks(from: number, to: number, most: number): number[] {
  const rough = (to - from) / most;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 5, 10].find((it) => it * power >= rough) ?? 10) * power;
  const first = Math.ceil(from / step);
  return Array.from({ length: Math.floor(to / step) - first + 1 }, (_, index) =>
    Number(((first + index) * step).toPrecision(12)),
  );
}

function logTicks(from: number, to: number, most: number): number[] {
  const within = (steps: number[]) => {
    const found: number[] = [];
    for (let power = Math.floor(from); power <= Math.ceil(to); power++)
      for (const step of steps) {
        const value = Number((step * 10 ** power).toPrecision(12));
        if (Math.log10(value) >= from && Math.log10(value) <= to) found.push(value);
      }
    return found;
  };
  return [[1, 2, 5], [1, 3], [1]].map(within).find((it) => it.length <= most) ?? within([1]);
}

/** Short enough for an axis, such as 20k. */
export const tickText = (value: number) => (Math.abs(value) >= 10_000 ? `${digits(value / 1000)}k` : digits(value, 4));

export type Placed = { point: Point; x: number; y: number };

/** Those with both numbers, in the plot's own size. More is always up, also where less is better, which the axis says. */
export function place(points: Point[], plot: Plot, width: number, height: number) {
  const shown = points.filter((it) => it.volumeMm3 !== undefined && it.goal !== undefined);
  const x = scaleFor(shown.map((it) => massOf(plot, it.volumeMm3 as number)));
  const y = scaleFor(shown.map((it) => it.goal as number));
  const placed = shown.map(
    (point): Placed => ({
      point,
      x: x.at(massOf(plot, point.volumeMm3 as number)) * width,
      y: (1 - y.at(point.goal as number)) * height,
    }),
  );
  return { x, y, placed };
}

/** The one closest to the pointer, if any is close enough to be meant. */
export function nearest(placed: Placed[], x: number, y: number, withinPx = 24): Placed | undefined {
  let best: Placed | undefined;
  let least = withinPx;
  for (const it of placed) {
    const away = Math.hypot(it.x - x, it.y - y);
    if (away <= least) [best, least] = [it, away];
  }
  return best;
}
