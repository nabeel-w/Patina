// What each load did to the part, in a few lines for an agent, which can't use millions of numbers. The whole fields stay
// on disk. Nothing here is a result: only the checks say what passes. See "What the agent sees" in docs/simulation.md.
import type { RequirementResult, SimulatedPlace, SimulationRun } from "@patina/protocol";
import { describeValues } from "./requirements.ts";

const digits = (value: number) => Number(value.toPrecision(3)).toString();

/** Closer than this many voxels to a region is at it, as far as the voxels can tell. */
const AT_REGION_VOXELS = 1.5;

function describePlace({ atMm, region, regionMm }: SimulatedPlace, voxelSizeMm: number): string {
  const at = `at (${[atMm.x, atMm.y, atMm.z].map((it) => it.toFixed(1).replace(/^-0\.0$/, "0.0")).join(", ")}) mm`;
  if (region === undefined || regionMm === undefined) return at;
  return regionMm <= voxelSizeMm * AT_REGION_VOXELS
    ? `${at}, at region ${region}`
    : `${at}, ${digits(regionMm)} mm from region ${region}`;
}

/** One line for each load. A load without an answer says that this isn't about the design. */
export function describeSimulations(runs: SimulationRun[]): string[] {
  return runs.map((it) => {
    if (it.error !== undefined)
      return `${it.load}: error, no answer. ${it.error} This says nothing about whether the design is strong enough.`;
    const found = [
      it.stressMpa && `highest stress ${digits(it.stressMpa.value)} MPa ${describePlace(it.stressMpa, it.voxelSizeMm)}`,
      it.movementMm &&
        `largest movement ${digits(it.movementMm.value)} mm ${describePlace(it.movementMm, it.voxelSizeMm)}`,
    ].filter(Boolean);
    return `${it.load}: ${found.join("; ") || "solved, but there was no time left to read where the stress is highest"}.`;
  });
}

type Before = { number: number; voxelSizeMm: number; checks: RequirementResult[]; volumeMm3: number };

/**
 * How each number changed since the last saved version, to show whether an edit helped. Only for the same requirement, and
 * empty if nothing can be compared.
 */
export function describeProgress(
  before: Before | undefined,
  now: { voxelSizeMm: number; checks: RequirementResult[]; volumeMm3: number },
): string[] {
  if (!before) return [];
  const lines = now.checks.flatMap((it) => {
    const old = before.checks.find((other) => Bun.deepEquals(other.requirement, it.requirement));
    if (!old?.values.length || !it.values.length) return [];
    const { check, load, region } = it.requirement;
    const what = [check, load && `under "${load}"`, region && `in ${region}`].filter(Boolean).join(" ");
    const [from, to] = [describeValues(old), describeValues(it)];
    return [`${what}: ${from === to ? `${to}, same` : `${from} → ${to}`}`];
  });
  if (!lines.length) return [];
  const volume = (now.volumeMm3 / before.volumeMm3 - 1) * 100;
  if (Number.isFinite(volume)) lines.push(`volume: ${volume >= 0 ? "+" : ""}${volume.toFixed(1)}%`);
  if (before.voxelSizeMm !== now.voxelSizeMm)
    lines.push(
      `Version ${before.number} was measured with ${before.voxelSizeMm} mm voxels and this part with ${now.voxelSizeMm} mm, so part of the change can come from that.`,
    );
  return lines;
}
