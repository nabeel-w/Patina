// Whether a check brought the design closer to the requirements. Code decides this from the worker's results, never
// from what the model says (#33).
import type { CheckResult } from "@patina/mcp";
import { FINE_VOXEL_MM } from "@patina/requirements";

/** How close one check came: more passes is better, then a smaller total shortfall on the rest. */
export type Score = { passed: number; total: number; shortfall: number };

/**
 * How far a result is from its limit, as a fraction of the limit. Zero for a pass. A result with no value to compare,
 * such as an inconclusive one, counts as 1, a whole limit away, so that it never looks like progress.
 */
function shortfallOf({ requirement, outcome, values }: CheckResult): number {
  if (outcome === "pass") return 0;
  if (outcome !== "fail" || !values.length) return 1;
  // The value is then how many were found, and min and max are sizes.
  if (requirement.count !== undefined)
    return Math.max(requirement.count - (values[0] ?? 0), 0) / requirement.count || 1;
  let total = 0;
  values.forEach((value, index) => {
    const max = requirement.max?.[index] ?? requirement.max?.[0];
    const min = requirement.min?.[index] ?? requirement.min?.[0];
    if (max !== undefined && value > max) total += (value - max) / Math.max(Math.abs(max), Number.EPSILON);
    if (min !== undefined && value < min) total += (min - value) / Math.max(Math.abs(min), Number.EPSILON);
  });
  return Number.isFinite(total) && total > 0 ? total : 1;
}

export function scoreOf(results: CheckResult[]): Score {
  return {
    passed: results.filter((it) => it.outcome === "pass").length,
    total: results.length,
    shortfall: results.reduce((sum, it) => sum + shortfallOf(it), 0),
  };
}

/** Whether `next` is closer than `best`. A changed list of requirements starts the comparison again. */
export function improves(next: Score, best: Score | undefined): boolean {
  if (!best || best.total !== next.total) return true;
  if (next.passed !== best.passed) return next.passed > best.passed;
  // At least a thousandth of a limit, so that rounding can't count as progress.
  return next.shortfall < best.shortfall - 1e-3;
}

/** Whether every requirement passed at a voxel size fine enough to pass a version. */
export function passesFinely(results: CheckResult[], voxelSizeMm: number): boolean {
  return (
    results.length > 0 &&
    voxelSizeMm <= FINE_VOXEL_MM &&
    results.every((it) => it.outcome === "pass" && it.voxelSizeMm <= FINE_VOXEL_MM)
  );
}
