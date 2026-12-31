// The sizes that the search may change, and the grid of values that it may try (#78).

export interface Dimension {
  min: number;
  max: number;
  /** Where the search begins. The grid begins here too, so that sizes stay as round as they were. */
  start: number;
  /** The smallest change worth trying. 1 for a whole number. */
  step: number;
}

/** One design: a value for each dimension, in their order. */
export type Point = readonly number[];

/** Without the tail that binary fractions get, because people read these values and type them. */
const tidy = (value: number) => Number(value.toPrecision(12));

/** The nearest value of the grid. Both limits belong to it too, although they may lie between two steps. */
export function snap(space: readonly Dimension[], point: Point): Point {
  return space.map(({ min, max, start, step }, k) => {
    const inside = (value: number) => Math.min(max, Math.max(min, value));
    const value = inside(point[k] as number);
    if (value === min || value === max) return value;
    return tidy(inside(start + Math.round((value - start) / step) * step));
  });
}

export const keyOf = (point: Point) => point.join(" ");

/**
 * Where a value lies between its limits, from 0 to 1. A size that can be many times larger goes by its ratio, so that a tenth
 * more is as far for a thin wall as for a thick one.
 */
const goesByRatio = ({ min, max }: Dimension) => min > 0 && max / min >= 10;

export const placeOf = (it: Dimension, value: number): number =>
  goesByRatio(it) ? Math.log(value / it.min) / Math.log(it.max / it.min) : (value - it.min) / (it.max - it.min);

export const valueAt = (it: Dimension, place: number): number =>
  goesByRatio(it) ? it.min * (it.max / it.min) ** place : it.min + place * (it.max - it.min);

/** Moves a value by a share of its range, or by the same share of `least` steps if that is further. */
export function moved(it: Dimension, value: number, share: number, size: number): number {
  const to = valueAt(it, placeOf(it, value) + share * size);
  const step = share * it.step;
  return Math.abs(to - value) < Math.abs(step) ? value + step : to;
}
