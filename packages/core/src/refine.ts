// Decides whether a part has to be built again with smaller voxels before its checks can give an answer. See "When the
// voxels are too large" in docs/verification.md.
import type { BuildResult, FailureKind, RequirementResult } from "@patina/protocol";
import { PatinaError, WorkerStopped } from "./worker.ts";

/** Each one can take 8 times the voxels of the last. */
export const MOST_REBUILDS = 2;

/** Less than this isn't enough to start a build. */
const LEAST_SECONDS = 1;

/** The finer build didn't work out, but the last one did. Anything else is a problem with Patina, not with this part. */
const STOPS: Partial<Record<FailureKind, string>> = {
  timed_out: "All the builds of a check share the project's time limit, and it ran out. Raise it in patina.yaml.",
  out_of_memory: "That needs more memory than the project's limit. Raise it in patina.yaml, or make the part simpler.",
  model_error: "The model stopped with an error at that size.",
  crashed: "The model ended its process at that size.",
  invalid_output: "The part can't be measured at that size.",
};

/** Undefined if the error has to be shown instead of the last part. */
function whyItStopped(error: unknown): string | undefined {
  if (error instanceof WorkerStopped) return error.message;
  if (!(error instanceof PatinaError) || !error.details) return undefined;
  // Either the memory limit or the model's [MaxSize], and the worker says which and what to do.
  return error.details.kind === "too_large" ? error.message : STOPS[error.details.kind];
}

const count = (number: number) => (number === 1 ? "1 result" : `${number} results`);

/**
 * Only what the checks asked for, and only if nothing failed, because then the design has to change first. The largest
 * comes first: it is much quicker, and a tiny limit that no build can settle must not keep the others from an answer.
 */
export function nextVoxelSize(checks: RequirementResult[], voxelSizeMm: number): number | undefined {
  if (checks.some((it) => it.outcome === "fail")) return undefined;
  const sizes = checks
    .filter((it) => it.outcome === "inconclusive")
    .map((it) => it.finerVoxelSizeMm)
    .filter((size) => size !== undefined && size > 0 && size < voxelSizeMm);
  return sizes.length ? Math.max(...(sizes as number[])) : undefined;
}

/**
 * Builds, and builds again with smaller voxels while a check needs them. Returns the last build that finished, so its
 * results, its files and its voxel size always belong together. Results of different builds are never mixed.
 *
 * @param build Builds with a voxel size and at most this many seconds.
 * @param say Told about each rebuild, and why it stopped. Leave it out to build only once.
 * @param signal Set when the user cancels. The worker may then end by itself, which must not look like a finished check.
 */
export async function buildUntilSure<T extends { result: BuildResult }>(
  build: (voxelSizeMm: number, timeSeconds: number) => Promise<T>,
  options: {
    voxelSizeMm: number;
    timeSeconds: number;
    say?: ((message: string) => void) | undefined;
    signal?: AbortSignal | undefined;
  },
  now: () => number = () => performance.now() / 1000,
): Promise<T> {
  const { timeSeconds, say, signal } = options;
  const started = now();
  let size = options.voxelSizeMm;
  let built = await build(size, timeSeconds);
  if (!say) return built;

  for (let rebuilds = 0; ; rebuilds++) {
    const { checks } = built.result;
    const next = nextVoxelSize(checks, size);
    if (next === undefined) return built;
    const stop = (why: string) =>
      say(`Patina has no results for ${next} mm voxels. ${why} These results are for ${size} mm voxels.`);
    if (rebuilds === MOST_REBUILDS) {
      stop(`It has already built the part ${rebuilds + 1} times. Choose that voxel size yourself to go further.`);
      return built;
    }
    const left = timeSeconds - (now() - started);
    if (left < LEAST_SECONDS) {
      stop(STOPS.timed_out ?? "");
      return built;
    }
    const unsure = checks.filter((it) => it.outcome === "inconclusive" && it.finerVoxelSizeMm !== undefined).length;
    say(`Building again with ${next} mm voxels, because ${size} mm is too large to be sure of ${count(unsure)}.`);
    try {
      built = await build(next, left);
      size = next;
    } catch (error) {
      const why = signal?.aborted ? undefined : whyItStopped(error);
      if (!why) throw error;
      stop(why);
      return built;
    }
  }
}
