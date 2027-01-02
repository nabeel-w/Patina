// Patina's own judgement of what an agent left behind in a benchmark try (#40). It builds the final model itself, in a
// fresh project with the problem's own requirements, so nothing else in the agent's folder can change the result.
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Confirmation, isUnchecked, type Judge, type Judged } from "@patina/bench";
import type { FailureKind, RequirementResult } from "@patina/protocol";
import { approvedFile, FINE_VOXEL_MM } from "@patina/requirements";
import { runBuild } from "./build.ts";
import type { Refine } from "./refine.ts";
import { summarise, verdictOf } from "./requirements.ts";
import { ProjectVersions } from "./versions.ts";
import { PatinaError } from "./worker.ts";

/** The finer build of a pass has 8 times the voxels, so it gets longer than a project's 120 s. */
const CONFIRM_SECONDS = 600;

const isLink = (path: string) =>
  lstat(path).then(
    (it) => it.isSymbolicLink(),
    () => false,
  );

type Final = { file: string; text: Buffer; parameters: Record<string, number> };
type Unusable = { kind: "no_model" | "not_built"; message: string };

/** Failures that are about the model. Any other says nothing about it, so the try has to be done again. */
const ABOUT_THE_MODEL: readonly FailureKind[] = [
  "compile",
  "invalid_parameter",
  "model_error",
  "crashed",
  "invalid_output",
  "missing_region",
  "invalid_fluids",
  "too_large",
  "timed_out",
  "out_of_memory",
];

/** The model and its values, read once, so that every build is of the same part. */
async function readFinal(project: string): Promise<Final | Unusable> {
  const unusable = (kind: Unusable["kind"], error: unknown): Unusable => {
    // The agent may have left anything here, such as a file where a folder belongs.
    const code = (error as NodeJS.ErrnoException).code;
    if (error instanceof PatinaError) return { kind, message: error.message.replaceAll(project, "the project") };
    if (code) return { kind, message: `The files that the agent left can't be read (${code}).` };
    throw error;
  };
  const linked = (name: string): Unusable => ({
    kind: "no_model",
    message: `${name} is a link, which Patina won't follow.`,
  });
  // An agent with tools of its own could have put anything here.
  for (const name of ["", "model", "params.json"])
    if (await isLink(join(project, name))) return linked(name || "The project");
  const versions = new ProjectVersions(project);
  let model: Pick<Final, "file" | "text">;
  try {
    const { file, path } = await versions.currentModel();
    if (await isLink(path)) return linked(file);
    model = { file, text: await readFile(path) };
  } catch (error) {
    return unusable("no_model", error);
  }
  try {
    return { ...model, parameters: await versions.currentParameters() };
  } catch (error) {
    return unusable("not_built", error);
  }
}

async function write(folder: string, { file, text, parameters }: Final) {
  await mkdir(join(folder, "model"), { recursive: true });
  await writeFile(join(folder, "model", file), text);
  await writeFile(join(folder, "params.json"), `${JSON.stringify(parameters, null, 2)}\n`);
}

/** Compares a pass with a build of the same part with finer voxels. Exported for tests. */
export function confirm(first: RequirementResult[], finer: RequirementResult[], voxelSizeMm: number): Confirmation {
  const passed = first.flatMap((it, index) => (it.outcome === "pass" ? [finer[index]] : []));
  const overturned = passed.filter((it) => it?.outcome === "fail");
  const outcome = overturned.length
    ? "false_pass"
    : passed.every((it) => it?.outcome === "pass")
      ? "confirmed"
      : "not_confirmed";
  const about = overturned.length ? overturned : passed.filter((it) => it?.outcome !== "pass");
  const explanation = about.length
    ? about.map((it) => (it ? `${it.requirement.check}: ${it.explanation}` : "A result is missing.")).join(" ")
    : summarise(finer);
  return { outcome, voxelSizeMm, explanation };
}

export const judgeWith =
  (build: typeof runBuild = runBuild): Judge =>
  async (problem, project, keep, signal): Promise<Judged> => {
    const now = (await isLink(join(project, approvedFile)))
      ? undefined
      : await readFile(join(project, approvedFile), "utf8").catch(() => undefined);
    if (now !== problem.requirements)
      return { kind: "requirements_changed", message: "the requirements in the project were changed during the try." };
    const final = await readFinal(project);
    if ("kind" in final) return final;
    await write(keep, final);

    /** Its own project each time, with nothing in it but the part and what it has to meet. */
    const check = async (
      voxelSizeMm: number,
      settings: { refine?: Refine; timeSeconds?: number; largestSimulationVoxelMm?: number },
    ) => {
      const folder = await mkdtemp(join(tmpdir(), "patina-judge-"));
      try {
        await write(folder, final);
        await writeFile(join(folder, approvedFile), problem.requirements);
        if (settings.timeSeconds)
          await writeFile(join(folder, "patina.yaml"), `limits:\n  time_seconds: ${settings.timeSeconds}\n`);
        const result = await new ProjectVersions(folder).check(
          {
            voxelSizeMm,
            signal,
            refine: settings.refine,
            ...(settings.largestSimulationVoxelMm === undefined
              ? {}
              : { largestSimulationVoxelMm: settings.largestSimulationVoxelMm }),
          },
          (params) => build(params, signal, () => {}),
        );
        signal.throwIfAborted();
        return result;
      } finally {
        await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    };

    let result: Awaited<ReturnType<typeof check>>;
    try {
      // As "patina save" does it: from 0.25 mm, and finer only if a check needs it.
      result = await check(FINE_VOXEL_MM, { refine: () => {} });
    } catch (error) {
      signal.throwIfAborted();
      const kind = error instanceof PatinaError ? error.details?.kind : undefined;
      if (!kind || !ABOUT_THE_MODEL.includes(kind)) throw error;
      return { kind: "not_built", message: (error as PatinaError).message };
    }
    const { checks, voxelSizeMm } = result;
    // The requirements are the problem's own, approved when the run was started.
    const passes = (results: RequirementResult[]) => verdictOf(results, voxelSizeMm, true).passed;
    const judged = {
      kind: "built" as const,
      voxelSizeMm,
      checks,
      passed: passes(checks),
      passedChecked: passes(checks.filter((it) => !isUnchecked(it))),
    };
    if (!judged.passedChecked) return judged;
    const finer = voxelSizeMm / 2;
    try {
      const again = await check(finer, {
        timeSeconds: CONFIRM_SECONDS,
        // Half of what each simulated result used too, which can be larger than the voxels of the build.
        largestSimulationVoxelMm: Math.max(...checks.map((it) => it.voxelSizeMm)) / 2,
      });
      return { ...judged, confirmation: confirm(checks, again.checks, finer) };
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof PatinaError)) throw error;
      // Whatever went wrong, the pass isn't confirmed. The first result stands.
      return { ...judged, confirmation: { outcome: "not_confirmed", voxelSizeMm: finer, explanation: error.message } };
    }
  };
