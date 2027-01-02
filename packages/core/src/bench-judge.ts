// Patina's own judgement of what an agent left behind in a benchmark try (#40). It builds the final model itself, in a
// fresh project with the problem's own requirements, so nothing else in the agent's folder can change the result.
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { type Confirmation, isUnchecked, type Judge, type Judged } from "@patina/bench";
import { DEFAULT_LIMITS, type FailureKind, type Limits, type RequirementResult } from "@patina/protocol";
import { approvedFile, FINE_VOXEL_MM } from "@patina/requirements";
import { runBuild } from "./build.ts";
import type { Refine } from "./refine.ts";
import { type LeftOut, verdictOf } from "./requirements.ts";
import { ProjectVersions } from "./versions.ts";
import { PatinaError } from "./worker.ts";

/** The finer build of a pass has 8 times the voxels, so it gets longer than a project's 120 s. */
const CONFIRM_SECONDS = 600;

/**
 * And more memory, if the computer has it: up to half, so that the system and a local model keep theirs. Only for this build of
 * Patina's own, never for what an agent asks for.
 */
const confirmMemoryMb = () => Math.max(DEFAULT_LIMITS.memoryMb, Math.floor(totalmem() / 2 ** 20 / 2));

/**
 * How much smaller the voxels of the finer build are. The second is only for when half the size needs too much time or memory, and has
 * about a third of the voxels. That is still 1.43 times finer, and grids should differ by more than 1.3 times to say anything about an
 * error: Celik and others, "Procedure for Estimation and Reporting of Uncertainty Due to Discretization in CFD Applications", J. Fluids
 * Eng. 130 (2008), 078001, which takes that number from experience.
 */
const FINER = [0.5, 0.7];

const RAN_OUT: readonly (FailureKind | undefined)[] = ["out_of_memory", "timed_out"];

/**
 * The worker says so for a simulation, and for following fluids. The other checks stop the whole build. A result without a number for any
 * other reason, such as a region outside its limits, is something that the finer build found, so larger voxels must not hide it.
 */
const hasRunOut = (it: RequirementResult) => it.outcome === "inconclusive" && it.ranOut === true;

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

/** Compares a pass with a build of the same part with finer voxels. Only what passed counts. Exported for tests. */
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
    : `Passed again: ${passed.map((it) => it?.requirement.check).join(", ")}.`;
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
      settings: { refine?: Refine; limits?: Limits; largestSimulationVoxelMm?: number; leaveOut?: LeftOut },
    ) => {
      const folder = await mkdtemp(join(tmpdir(), "patina-judge-"));
      try {
        await write(folder, final);
        await writeFile(join(folder, approvedFile), problem.requirements);
        if (settings.limits) {
          const { timeSeconds, memoryMb } = settings.limits;
          await writeFile(
            join(folder, "patina.yaml"),
            `limits:\n  time_seconds: ${timeSeconds}\n  memory_mb: ${memoryMb}\n`,
          );
        }
        const result = await new ProjectVersions(folder).check(
          {
            voxelSizeMm,
            signal,
            refine: settings.refine,
            leaveOut: settings.leaveOut,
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
    return { ...judged, confirmation: await confirmed() };

    /** Half the voxel size, or a little more if that needs too much. Whatever goes wrong, the pass stands and isn't confirmed. */
    async function confirmed(): Promise<Confirmation> {
      // Most of the memory went to simulating a stress that had decided nothing before, and couldn't confirm anything (#298).
      const leaveOut: LeftOut = {
        is: (_, index) => checks[index]?.outcome !== "pass",
        why: "It hadn't passed, so there was nothing to confirm.",
      };
      const largest = Math.max(
        voxelSizeMm,
        ...checks.filter((it) => it.outcome === "pass").map((it) => it.voxelSizeMm),
      );
      const gaveUp: string[] = [];
      for (const share of FINER) {
        const finer = Number((voxelSizeMm * share).toFixed(6));
        let found: Confirmation;
        let ranOut: boolean;
        try {
          const again = await check(finer, {
            limits: { timeSeconds: CONFIRM_SECONDS, memoryMb: confirmMemoryMb() },
            // As much finer than each simulated result too, which can have larger voxels than the build.
            largestSimulationVoxelMm: largest * share,
            leaveOut,
          });
          found = confirm(checks, again.checks, finer);
          ranOut =
            found.outcome === "not_confirmed" &&
            again.checks.every((it) => it.outcome !== "inconclusive" || hasRunOut(it));
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof PatinaError)) throw error;
          found = { outcome: "not_confirmed", voxelSizeMm: finer, explanation: error.message };
          ranOut = RAN_OUT.includes(error.details?.kind);
        }
        if (!ranOut || share === FINER.at(-1))
          return { ...found, explanation: [found.explanation, ...gaveUp].join(" ") };
        gaveUp.push(`With ${finer} mm voxels there was no answer: ${found.explanation}`);
      }
      throw new Error("There is no finer size to try.");
    }
  };
