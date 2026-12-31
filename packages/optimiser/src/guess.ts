// Guesses what a design will be like from the ones that were tried, so that fewer have to be built (#78).
//
// Cubic radial basis functions with a linear tail, one set for all of the numbers, as in R. G. Regis, "Constrained optimization by
// radial basis function interpolation for high-dimensional expensive black-box problems with infeasible initial points",
// Engineering Optimization 46 (2014) 218-243. Written from that description. A guess only chooses what to try next: it is never a result.

export type Guess = (at: readonly number[]) => number[];

/** Solves for several right-hand sides at once, and changes both. Undefined if the rows don't settle it. */
function solve(matrix: Float64Array[], sides: Float64Array[]): Float64Array[] | undefined {
  const count = matrix.length;
  const at = (rows: Float64Array[], row: number) => rows[row] as Float64Array;
  for (let column = 0; column < count; column++) {
    let pivot = column;
    for (let row = column + 1; row < count; row++)
      if (Math.abs(at(matrix, row)[column] as number) > Math.abs(at(matrix, pivot)[column] as number)) pivot = row;
    if (!(Math.abs(at(matrix, pivot)[column] as number) > 1e-12)) return undefined;
    for (const rows of [matrix, sides]) [rows[column], rows[pivot]] = [at(rows, pivot), at(rows, column)];
    for (let row = column + 1; row < count; row++) {
      const factor = (at(matrix, row)[column] as number) / (at(matrix, column)[column] as number);
      if (factor === 0) continue;
      for (const rows of [matrix, sides]) {
        const [from, to] = [at(rows, column), at(rows, row)];
        for (let k = 0; k < to.length; k++) to[k] = (to[k] as number) - factor * (from[k] as number);
      }
    }
  }
  for (let row = count - 1; row >= 0; row--) {
    const [line, side] = [at(matrix, row), at(sides, row)];
    for (let k = 0; k < side.length; k++) {
      let sum = side[k] as number;
      for (let column = row + 1; column < count; column++)
        sum -= (line[column] as number) * (at(sides, column)[k] as number);
      side[k] = sum / (line[row] as number);
    }
  }
  return sides;
}

/** The cube of the distance. */
function cube(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let k = 0; k < a.length; k++) sum += ((a[k] as number) - (b[k] as number)) ** 2;
  return sum * Math.sqrt(sum);
}

/**
 * Undefined if there are too few designs to guess from, or they all lie in one line.
 *
 * @param places Where each design is, from 0 to 1 in every direction. No two may be the same.
 * @param values The numbers of each design, as many for all.
 */
export function guessFrom(
  places: readonly (readonly number[])[],
  values: readonly (readonly number[])[],
): Guess | undefined {
  const [count, wide, numbers] = [places.length, places[0]?.length ?? 0, values[0]?.length ?? 0];
  if (count <= wide) return undefined;
  /** What each weight belongs to: the cube of the distance to a design, then each direction, then 1. */
  const basis = (at: readonly number[]) => [...places.map((it) => cube(at, it)), ...at, 1];
  const size = count + wide + 1;
  const rows = places.map(basis);
  const matrix = Array.from({ length: size }, (_, row) =>
    row < count
      ? Float64Array.from(rows[row] as number[])
      : Float64Array.from({ length: size }, (_, column) =>
          column < count ? ((rows[column] as number[])[row] as number) : 0,
        ),
  );
  const sides = Array.from({ length: size }, (_, row) =>
    row < count ? Float64Array.from(values[row] as readonly number[]) : new Float64Array(numbers),
  );
  const weights = solve(matrix, sides);
  if (!weights) return undefined;
  return (at) => {
    const result = new Array<number>(numbers).fill(0);
    basis(at).forEach((it, row) => {
      const weight = weights[row] as Float64Array;
      for (let k = 0; k < numbers; k++) result[k] = (result[k] as number) + it * (weight[k] as number);
    });
    return result;
  };
}
