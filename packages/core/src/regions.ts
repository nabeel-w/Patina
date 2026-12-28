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
