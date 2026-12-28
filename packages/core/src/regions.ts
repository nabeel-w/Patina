// Shows the regions that a model marks. The worker measures them, so an agent that shrinks a load face can't hide it (#20).
import type { Region } from "@patina/protocol";

const area = (region: Region | undefined) => (region ? `${region.areaMm2.toFixed(1)} mm²` : "not marked");

const middle = ({ bounds: { min, max } }: Region) => [(min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2];

const place = (region: Region) =>
  `(${middle(region)
    .map((at) => at.toFixed(1).replace(/^-0\.0$/, "0.0"))
    .join(", ")})`;

const size = ({ bounds: { min, max } }: Region) =>
  [max.x - min.x, max.y - min.y, max.z - min.z].map((length) => length.toFixed(1)).join(" × ");

/** Marks stay clear of the edges of a face by at most this many voxels, so a measured box is that much too small. */
const CLEAR_VOXELS = 1.5;
/** A tenth less than was measured, because another voxel size can measure a small hole that much smaller. */
const AREA_SHARE = 0.9;

/**
 * A line for "regions" in requirements.yaml that holds a region as it is now, for an agent to propose. Undefined if its
 * whole area wasn't measured. The user decides whether it is right.
 */
export function limitsFor(region: Region, part: Region["bounds"], voxelSizeMm: number): string | undefined {
  if (!region.wholeAreaMm2) return undefined;
  const { min, max } = region.bounds;
  const axes = (["x", "y", "z"] as const).map((axis) => {
    // A flat face has no thickness, and must not get room to move that way.
    const wider = max[axis] - min[axis] < voxelSizeMm / 2 ? 0 : CLEAR_VOXELS * voxelSizeMm;
    const tenths = (value: number, round: (it: number) => number) => round(Number((value * 10).toFixed(3))) / 10 + 0;
    return [
      tenths(Math.max(part.min[axis], min[axis] - wider), Math.floor),
      tenths(Math.min(part.max[axis], max[axis] + wider), Math.ceil),
    ] as const;
  });
  const corner = (end: 0 | 1) => `[${axes.map((it) => it[end]).join(", ")}]`;
  const area = Number((region.wholeAreaMm2 * AREA_SHARE).toPrecision(3));
  return `{ region: ${region.name}, min_area_mm2: ${area}, within_mm: [${corner(0)}, ${corner(1)}] }`;
}

/** One line for each region, with its area and the middle of the box around it. */
export const describeRegions = (regions: Region[]): string[] =>
  regions.map((it) => `${it.name}: ${area(it)} around ${place(it)}`);

export type RegionChange = { name: string; from: Region | undefined; to: Region | undefined };

/** Every region that either version marks. Undefined if one was saved before Patina measured regions. */
export function compareRegions(from: Region[] | undefined, to: Region[] | undefined): RegionChange[] | undefined {
  if (!from || !to) return undefined;
  const names = [...new Set([...from, ...to].map((it) => it.name))];
  const find = (regions: Region[], name: string) => regions.find((it) => it.name === name);
  return names.map((name) => ({ name, from: find(from, name), to: find(to, name) }));
}

export function describeRegionChange({ name, from, to }: RegionChange): string {
  if (!from || !to) return `${name}: ${area(from)} → ${area(to)}`;
  const parts = [];
  if (area(from) !== area(to)) {
    const percent = (to.areaMm2 / from.areaMm2 - 1) * 100;
    parts.push(`${area(from)} → ${area(to)} (${percent >= 0 ? "+" : ""}${percent.toFixed(1)}%)`);
  }
  if (place(from) !== place(to)) parts.push(`moved from ${place(from)} to ${place(to)}`);
  // Two holes that move apart keep their area and their middle.
  if (size(from) !== size(to)) parts.push(`now spreads over ${size(to)} mm instead of ${size(from)} mm`);
  return `${name}: ${parts.join(", ") || `${area(to)}, same`}`;
}
