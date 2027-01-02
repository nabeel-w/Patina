// Decides whether a part has to be built again with smaller voxels before its checks can give an answer. See "When the
// voxels are too large" in docs/verification.md.
import type { Stopped } from "@patina/mcp";
import type { BuildResult, FailureKind, RequirementResult } from "@patina/protocol";
import { FINE_VOXEL_MM, isSimulated } from "@patina/requirements";
import { PatinaError } from "./worker.ts";

/** Each one can take 8 times the voxels of the last. */
export const MOST_REBUILDS = 2;

/** Less than this isn't enough to start a build. */
const LEAST_SECONDS = 1;

/** Nothing the worker said can be believed, so an earlier build doesn't help either. */
export class Untrusted extends PatinaError {}

/** Worded for a finer build. For anything else, the worker says what happened. */
const STOPS: Partial<Record<FailureKind, string>> = {
  timed_out: "All the builds of a check share the project's time limit, and it ran out. Raise it in patina.yaml.",
  out_of_memory: "That needs more memory than the project's limit. Raise it in patina.yaml, or make the part simpler.",
};

/** Undefined if the error has to be shown instead of the last part. */
function whyItStopped(error: unknown): string | undefined {
  if (!(error instanceof PatinaError) || error instanceof Untrusted) return undefined;
  const kind = error.details?.kind;
  if (kind === "cancelled" || kind === "sandbox_unavailable") return undefined;
  return (kind && STOPS[kind]) ?? error.message;
}

/** Such as a damaged surface, which leaves every check without an answer. */
const nothingMeasured = (checks: RequirementResult[]) => checks.every((it) => it.method === "");

/** The worker puts a simulation off if another check needs smaller voxels first. See FinerFirst in RequirementChecks.cs. */
const waitsForFiner = (checks: RequirementResult[]) =>
  checks.some((it) => isSimulated(it.requirement.check) && it.outcome === "inconclusive" && it.method === "") &&
  checks.some((it) => !isSimulated(it.requirement.check) && it.finerVoxelSizeMm !== undefined);

/** A check other than a simulated one knew something before, and now doesn't, as when its time ran out. */
const hasLost = (before: RequirementResult[], now: RequirementResult[]) =>
  before.some((old, index) => {
    const it = now[index];
    if (isSimulated(old.requirement.check)) return false;
    return !it || (it.outcome !== old.outcome && it.outcome === "inconclusive") || it.values.length < old.values.length;
  });

/** What an agent can do about it. The message says the rest. */
const REASONS: Partial<Record<FailureKind, Stopped["why"]>> = {
  timed_out: "time",
  out_of_memory: "memory",
};

/** Told about each rebuild. `stopped` is set when there won't be another, although a check asked for one. */
export type Refine = (message: string, stopped?: Stopped) => void;

/** What a build needs to know if it is done again with smaller voxels. */
export type Again = {
  /**
   * The simulation doesn't get finer only because another check needed it: it stays at what was asked for, or at what a
   * version needs to pass if that is finer (decision 69).
   */
  largestSimulationVoxelMm: number;
  /** No build comes after this one, so nothing may wait for it. */
  isLast: boolean;
};

/** The checks that need smaller voxels, and the worst place of the first that knows one. */
function whatIsUnsure(checks: RequirementResult[]): string {
  const unsure = checks.filter((it) => it.outcome === "inconclusive" && it.finerVoxelSizeMm !== undefined);
  const names = [...new Set(unsure.map((it) => it.requirement.check))];
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join();
  const first = unsure.find((it) => it.places?.length);
  const at = first?.places?.[0]?.atMm;
  if (!at) return list;
  const place = [at.x, at.y, at.z].map((it) => Number(it.toFixed(2)) + 0).join(", ");
  return `${list}${names.length > 1 ? `. For ${first.requirement.check} that is` : ","} near (${place}) mm`;
}

/**
 * Only what the checks asked for, and only if nothing failed, because then the design has to change first. It goes no
 * further than 0.4 times the size if it can: a tiny limit that no build can settle must not keep the others from an answer.
 * Half would be too little: from 0.5 mm, an overhang needs 0.2 mm, and a wall that asks for 0.333 mm would win instead.
 * NextVoxelSize in PartChecks.cs has the same limit.
 * Of those it takes the smallest, so that a rebuild isn't spent on a size that is hardly any different.
 */
export function nextVoxelSize(checks: RequirementResult[], voxelSizeMm: number): number | undefined {
  if (checks.some((it) => it.outcome === "fail")) return undefined;
  const sizes = checks
    .filter((it) => it.outcome === "inconclusive")
    .map((it) => it.finerVoxelSizeMm)
    .filter((size): size is number => size !== undefined && size > 0 && size < voxelSizeMm);
  if (!sizes.length) return undefined;
  const near = sizes.filter((size) => size >= voxelSizeMm * 0.4 * (1 - 1e-6));
  return near.length ? Math.min(...near) : Math.max(...sizes);
}

/**
 * Builds, and builds again with smaller voxels while a check needs them. Returns the last build that finished, so its
 * results, its files and its voxel size always belong together. Results of different builds are never mixed.
 *
 * @param build Builds with a voxel size and at most this many seconds. `again` is missing for the first build.
 * @param say Told about each rebuild, and why it stopped. Leave it out to build only once.
 * @param signal Set when the user cancels. The worker may then end by itself, which must not look like a finished check.
 */
export async function buildUntilSure<T extends { result: BuildResult }>(
  build: (voxelSizeMm: number, timeSeconds: number, again?: Again) => Promise<T>,
  options: {
    voxelSizeMm: number;
    timeSeconds: number;
    say?: Refine | undefined;
    signal?: AbortSignal | undefined;
  },
  now: () => number = () => performance.now() / 1000,
): Promise<T> {
  const { timeSeconds, say, signal } = options;
  const started = now();
  let size = options.voxelSizeMm;
  let built = await build(size, timeSeconds);
  if (!say) return built;
  const largestSimulationVoxelMm = Math.min(options.voxelSizeMm, FINE_VOXEL_MM);

  /** The last part, whose simulation waited for a build that then failed. Everything comes from this one build too. */
  const withSimulation = async (why: Stopped): Promise<T> => {
    const left = timeSeconds - (now() - started);
    if (left < LEAST_SECONDS || !waitsForFiner(built.result.checks)) return built;
    // With the reason each time, because the last message is the one that an agent goes by.
    say(`Building again with ${size} mm voxels, because the simulation had waited for that build.`, why);
    const keep = (message: string) => {
      say(`That gave no more results, so these are from before it, without a simulation. ${message}`, why);
      return built;
    };
    try {
      const last = await build(size, left, { largestSimulationVoxelMm, isLast: true });
      const { checks } = last.result;
      return nothingMeasured(checks) || hasLost(built.result.checks, checks)
        ? keep("Something that was measured before couldn't be measured in the time that was left.")
        : last;
    } catch (error) {
      const message = signal?.aborted ? undefined : whyItStopped(error);
      if (!message) throw error;
      return keep(message);
    }
  };

  for (let rebuilds = 0; ; rebuilds++) {
    const { checks } = built.result;
    const next = nextVoxelSize(checks, size);
    if (next === undefined) return built;
    const stop = (message: string, why: Stopped["why"], log = ""): Stopped => {
      const printed = log.trim() ? `\nIn the build that failed, the model printed:\n${log.trimEnd()}` : "";
      const stopped = { why, voxelSizeMm: next };
      say(
        `Patina has no results for ${next} mm voxels, so these are for ${size} mm voxels. ${message}${printed}`,
        stopped,
      );
      return stopped;
    };
    if (rebuilds === MOST_REBUILDS) {
      stop(
        `It has already built the part ${rebuilds + 1} times. Choose that voxel size yourself to go further.`,
        "rebuilds",
      );
      return built;
    }
    const left = timeSeconds - (now() - started);
    if (left < LEAST_SECONDS) {
      stop(STOPS.timed_out ?? "", "time");
      return built;
    }
    say(
      `Building again with ${next} mm voxels, because ${size} mm is too large to be sure of ${whatIsUnsure(checks)}.`,
    );
    try {
      const finer = await build(next, left, {
        largestSimulationVoxelMm,
        isLast: rebuilds === MOST_REBUILDS - 1,
      });
      if (nothingMeasured(finer.result.checks)) {
        const { explanation = "" } = finer.result.checks[0] ?? {};
        return await withSimulation(stop(`Nothing could be measured on that part. ${explanation}`, "failed"));
      }
      built = finer;
      size = next;
    } catch (error) {
      const why = signal?.aborted ? undefined : whyItStopped(error);
      if (!why) throw error;
      const { kind, log } = (error instanceof PatinaError && error.details) || {};
      return await withSimulation(stop(why, (kind && REASONS[kind]) ?? "failed", log));
    }
  }
}
