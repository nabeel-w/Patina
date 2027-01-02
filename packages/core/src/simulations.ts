// What each load did to the part, in a few lines for an agent, which can't use millions of numbers. The whole fields stay
// on disk. Nothing here is a result: only the checks say what passes. See "What the agent sees" in docs/simulation.md.
import type {
  HeatSimulation,
  Requirement,
  RequirementResult,
  Requirements,
  SimulatedPlace,
  SimulationRun,
} from "@patina/protocol";
import { checks, isSimulated } from "@patina/requirements";
import { describeValues, requirementsFrom } from "./requirements.ts";
import type { SavedVersion } from "./versions.ts";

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

/** One line for each load, then one for the heat. A run without an answer says that this isn't about the design. */
export function describeSimulations(runs: SimulationRun[], heat?: HeatSimulation): string[] {
  return [...runs.map(describeRun), ...(heat ? [describeHeat(heat)] : [])];
}

function describeHeat(it: HeatSimulation): string {
  if (it.error !== undefined)
    return `heat: error, no answer. ${it.error} This says nothing about whether the design stays cool enough.`;
  const found = it.hottestCelsius
    ? [
        `highest temperature ${digits(it.hottestCelsius.value)} degC ${describePlace(it.hottestCelsius, it.voxelSizeMm)}.`,
      ]
    : [];
  const doubts = it.doubts ?? [];
  if (!found.length && !doubts.length) return "heat: solved, but there was no time left to read where it is hottest.";
  return `heat: ${[...found, ...doubts].join(" ")}`;
}

function describeRun(it: SimulationRun): string {
  if (it.error !== undefined)
    return `${it.load}: error, no answer. ${it.error} This says nothing about whether the design is strong enough.`;
  const found = [
    it.stressMpa && `highest stress ${digits(it.stressMpa.value)} MPa ${describePlace(it.stressMpa, it.voxelSizeMm)}`,
    it.movementMm &&
      `largest movement ${digits(it.movementMm.value)} mm ${describePlace(it.movementMm, it.voxelSizeMm)}`,
  ].filter(Boolean);
  const doubts = it.doubts ?? [];
  if (!found.length && !doubts.length)
    return `${it.load}: solved, but there was no time left to read where the stress is highest.`;
  return `${it.load}: ${[...(found.length ? [`${found.join("; ")}.`] : []), ...doubts].join(" ")}`;
}

type Measured = {
  voxelSizeMm: number;
  picogkVersion: string;
  workerVersion: string;
  checks: RequirementResult[];
  volumeMm3: number;
  /** Undefined if there were none, or they can't be read. */
  requirements: Requirements | undefined;
  simulations?: { load: string; solver: string }[] | undefined;
  heat?: { solver: string } | undefined;
};
type Before = Measured & { number: number };

/** What a saved version says about itself, to compare with. */
export function measuredIn({ number, folder, results, requirements }: SavedVersion): Before {
  let asked: Requirements | undefined;
  try {
    asked = requirements && requirementsFrom(requirements.toString("utf8"), folder);
  } catch {
    // Written for another version of Patina. Then nothing that depends on a load or material is compared.
  }
  return { number, ...results, requirements: asked };
}

/** What a requirement's number depends on, besides the part. It says these only by name, or not at all. */
function conditionsOf({ check, load, heated }: Requirement, all: Requirements | undefined) {
  if (load !== undefined)
    return [
      all?.material,
      all?.loads?.find((it) => it.name === load),
      all?.supports,
      ...(heated ? [all?.heat] : []),
      ...(checks[check]?.repeated ? [all?.fatigue] : []),
    ];
  if (checks[check]?.supports) return [all?.material, all?.supports, all?.carries];
  if (checks[check]?.heat) return [all?.material, all?.heat];
  if (check === "overhang_angle") return [all?.buildDirection];
  return check === "mass" ? [all?.material] : [];
}

/** The same in words, for one that changed. */
function conditionsIn({ check, load, heated }: Requirement): string {
  if (load) {
    const more = `${heated ? ", the heat" : ""}${checks[check]?.repeated ? ", the fatigue strength" : ""}`;
    return `its load, the supports${more} or the material`;
  }
  if (checks[check]?.supports) return "the supports, what the part carries or the material";
  if (check === "overhang_angle") return "the build direction";
  return checks[check]?.heat ? "the heat or the material" : "the material";
}

/**
 * The voxels that the simulated numbers of both come from. Undefined if neither differs from its build, which then says it
 * already. A part that was built again for another check is simulated on larger ones (row 69 in docs/decisions.md).
 */
export function simulatedOn(it: ByVoxels, other: ByVoxels): string | undefined {
  const sizes = (one: ByVoxels, that: ByVoxels) =>
    one.checks
      .filter(
        ({ requirement: { check, load }, values }) => isSimulated(check) && values.length && has(that, check, load),
      )
      .map((result) => result.voxelSizeMm);
  const has = (one: ByVoxels, check: string, load: string | undefined) =>
    one.checks.some((a) => a.requirement.check === check && a.requirement.load === load && a.values.length);
  const [mine, theirs] = [sizes(it, other), sizes(other, it)];
  const isApart = mine.some((size) => size !== it.voxelSizeMm) || theirs.some((size) => size !== other.voxelSizeMm);
  return isApart ? [...new Set(mine)].sort((a, b) => a - b).join(" and ") : undefined;
}
type ByVoxels = { voxelSizeMm: number; checks: RequirementResult[] };

/** How something was measured, in words. The solver is the one of the loads that both simulated. */
function settingsOf(it: Measured, other: Measured): string[] {
  const solvers = (it.simulations ?? [])
    .filter((run) => other.simulations?.some((that) => that.load === run.load))
    .map((run) => run.solver);
  if (it.heat && other.heat) solvers.push(it.heat.solver);
  const simulated = simulatedOn(it, other);
  return [
    `${it.voxelSizeMm} mm voxels`,
    ...(simulated ? [`${simulated} mm voxels in the simulation`] : []),
    `PicoGK ${it.picogkVersion}`,
    `Patina's worker ${it.workerVersion}`,
    ...new Set(solvers),
  ];
}

/**
 * How each number changed since the last saved version, to show whether an edit helped. Only for the same requirement under
 * the same load, supports and material, so that an easier one can't look like progress. Empty if nothing can be compared.
 */
export function describeProgress(before: Before | undefined, now: Measured): string[] {
  if (!before) return [];
  const lines = now.checks.flatMap((it) => {
    const old = before.checks.find((other) => Bun.deepEquals(other.requirement, it.requirement));
    if (!old?.values.length || !it.values.length) return [];
    const { check, load, repeats, region } = it.requirement;
    const what = [check, load && `under "${load}"${repeats ? `, ${repeats} each time` : ""}`, region && `in ${region}`]
      .filter(Boolean)
      .join(" ");
    const conditions = [before, now].map((that) => conditionsOf(it.requirement, that.requirements));
    if (!Bun.deepEquals(conditions[0], conditions[1]))
      return [`${what}: not compared, because ${conditionsIn(it.requirement)} changed`];
    const [from, to] = [describeValues(old), describeValues(it)];
    return [`${what}: ${from === to ? `${to}, same` : `${from} → ${to}`}`];
  });
  if (!lines.length) return [];
  const volume = (now.volumeMm3 / before.volumeMm3 - 1) * 100;
  if (Number.isFinite(volume)) lines.push(`volume: ${volume >= 0 ? "+" : ""}${volume.toFixed(1)}%`);
  const [then, today] = [settingsOf(before, now), settingsOf(now, before)];
  const only = (these: string[], those: string[]) => these.filter((it) => !those.includes(it)).join(", ");
  if (only(then, today) || only(today, then))
    lines.push(
      `Version ${before.number} was measured with ${only(then, today)}, and this part with ${only(today, then)}, so part of the change can come from that.`,
    );
  return lines;
}
