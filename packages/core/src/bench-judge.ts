// Patina's own judgement of what an agent left behind in a benchmark try (#40). It builds the final model itself, in a
// fresh project with the problem's own requirements, so nothing else in the agent's folder can change the result.
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Confirmation, Judge, Judged } from "@patina/bench";
import type { RequirementResult } from "@patina/protocol";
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

/** The model and its values, read once, so that every build is of the same part. */
async function readFinal(project: string): Promise<Final | string> {
  // An agent with tools of its own could have put anything here.
  for (const name of ["", "model", "params.json"])
    if (await isLink(join(project, name))) return `${name || "The project"} is a link, which Patina won't follow.`;
  const versions = new ProjectVersions(project);
  try {
    const { file, path } = await versions.currentModel();
    if (await isLink(path)) return `${file} is a link, which Patina won't follow.`;
    return { file, text: await readFile(path), parameters: await versions.currentParameters() };
  } catch (error) {
    if (error instanceof PatinaError) return error.message.replaceAll(project, "the project");
    throw error;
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
    if (typeof final === "string") return { kind: "no_model", message: final };
    await write(keep, final);

    /** Its own project each time, with nothing in it but the part and what it has to meet. */
    const check = async (voxelSizeMm: number, settings: { refine?: Refine; timeSeconds?: number }) => {
      const folder = await mkdtemp(join(tmpdir(), "patina-judge-"));
      try {
        await write(folder, final);
        await writeFile(join(folder, approvedFile), problem.requirements);
        if (settings.timeSeconds)
          await writeFile(join(folder, "patina.yaml"), `limits:\n  time_seconds: ${settings.timeSeconds}\n`);
        const result = await new ProjectVersions(folder).check(
          { voxelSizeMm, signal, refine: settings.refine },
          (params) => build(params, signal, () => {}),
        );
        signal.throwIfAborted();
        return result;
      } finally {
        await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    };
    /** What a failed build says about the part. A failure of Patina itself is thrown, because it says nothing. */
    const problemOf = (error: unknown) => {
      signal.throwIfAborted();
      if (!(error instanceof PatinaError)) throw error;
      const { kind } = error.details ?? {};
      if (kind === "sandbox_unavailable" || kind === "cancelled" || kind === "version_mismatch") throw error;
      return error.message;
    };

    let result: Awaited<ReturnType<typeof check>>;
    try {
      // As "patina save" does it: from 0.25 mm, and finer only if a check needs it.
      result = await check(FINE_VOXEL_MM, { refine: () => {} });
    } catch (error) {
      return { kind: "not_built", message: problemOf(error) };
    }
    const { checks, voxelSizeMm } = result;
    // The requirements are the problem's own, approved when the run was started.
    const passes = (results: RequirementResult[]) => verdictOf(results, voxelSizeMm, true).passed;
    const judged = {
      kind: "built" as const,
      voxelSizeMm,
      checks,
      passed: passes(checks),
      passedChecked: passes(checks.filter((it) => it.outcome !== "not_checked")),
    };
    if (!judged.passedChecked) return judged;
    const finer = voxelSizeMm / 2;
    try {
      const again = await check(finer, { timeSeconds: CONFIRM_SECONDS });
      return { ...judged, confirmation: confirm(checks, again.checks, finer) };
    } catch (error) {
      return {
        ...judged,
        confirmation: { outcome: "not_confirmed", voxelSizeMm: finer, explanation: problemOf(error) },
      };
    }
  };
