// The slow work that the desktop app starts (#55): a quick build while a slider moves, a check, and saving a version.
// Each answers at once with an id, and says when it is done with "work.done", so that the window can still ask other
// things meanwhile. Starting new work stops the work before it, so only the latest values are ever built.

import { notificationLine, type Slider, type WorkKind } from "@patina/app-protocol";
import { readParameters } from "@patina/mcp";
import type { Stage } from "@patina/protocol";
import { FINE_VOXEL_MM } from "@patina/requirements";
import { printable, runBuild } from "./build.ts";
import { readLastBuild } from "./last-build.ts";
import { projectCore } from "./mcp.ts";
import { readStartVoxel } from "./project.ts";
import { summarise } from "./requirements.ts";
import { partToShow } from "./shown-part.ts";
import { ProjectVersions } from "./versions.ts";

/** The most sliders shown. A model with more is unusual, and the rest keep the values in params.json. */
export const MOST_SLIDERS = 500;

/** The voxel size that checks and saves start from, as "patina check" and "patina save" do. */
export const CHECK_VOXEL_MM = 0.5;

/** The quick build while a slider moves: about 80 voxels along the part, and never finer than a check. */
export function coarseVoxelMm(sizeMm: readonly number[] | undefined): number {
  const longest = Math.max(0, ...(sizeMm ?? []).filter(Number.isFinite));
  return Math.max(CHECK_VOXEL_MM * 2, Math.ceil((longest / 80) * 20) / 20);
}

const STAGES: Record<Stage, string> = { compile: "Compiling the model", build: "Building", measure: "Measuring" };

/**
 * The sliders: each [Param] field of the part on screen. `value` is what that part has, and `saved` what the next build
 * would use, from params.json.
 */
export async function readSliders(
  project: string,
): Promise<
  | { sliders: Slider[]; voxelSizeMm: number; startVoxelMm: number; fineVoxelMm: number }
  | { problem: string; startVoxelMm: number; fineVoxelMm: number }
> {
  const record = await partToShow(project);
  const voxels = { startVoxelMm: readStartVoxel(project), fineVoxelMm: FINE_VOXEL_MM };
  if (!record) return { problem: "Check the part once, and its sizes show here, to change with a slider.", ...voxels };
  const saved = await readParameters(project).catch(() => ({}) as Record<string, number>);
  // Words from the model, which may say anything, so they are made printable and kept to what a slider can show.
  const words = (text: string, most: number) => printable(text).replace(/\s+/g, " ").trim().slice(0, most);
  const trying = (await new ProjectVersions(project).lastCheck().catch(() => undefined))?.trying ?? {};
  const usable = record.parameters.filter((it) => it.name.length <= 200).slice(0, MOST_SLIDERS);
  const sliders = usable.map(({ name, label, unit, min, max, value, default: fallback }) => ({
    name,
    label: words(label ?? name, 500) || name,
    ...(unit === undefined ? {} : { unit: words(unit, 50) }),
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    default: fallback,
    value,
    saved: saved[name] ?? fallback,
    ...(trying[name] === undefined ? {} : { trying: trying[name] }),
  }));
  return {
    sliders,
    voxelSizeMm: record.voxelSizeMm,
    ...voxels,
  };
}

type Build = typeof runBuild;

/** Runs one piece of work at a time for one project, and tells the window about it with `notify`. */
export function workFor(project: string, notify: (line: string) => void, build: Build = runBuild) {
  const core = projectCore(project, build);
  let count = 0;
  let running: { id: number; controller: AbortController } | undefined;
  let tail = Promise.resolve();

  const run = async (
    kind: WorkKind,
    parameters: Record<string, number>,
    note: string | undefined,
    fine: boolean,
    signal: AbortSignal,
    stage: (stage: Stage, voxelSizeMm: number) => void,
  ): Promise<{ ok: true; text: string } | { ok: false; problem: string }> => {
    const values = { ...(await readParameters(project).catch(() => ({}))), ...parameters };
    // Stopped before it began, so nothing is built for values that are already old.
    if (signal.aborted) return { ok: false, problem: String(signal.reason) };
    if (kind === "preview") {
      const voxelSizeMm = coarseVoxelMm((await readLastBuild(project))?.sizeMm);
      const result = await core.build({ voxelSizeMm, parameters: values }, (it) => stage(it, voxelSizeMm), signal);
      if (!result.ok) return { ok: false, problem: result.message };
      return {
        ok: true,
        text: `Built roughly, with ${result.voxelSizeMm} mm voxels, in ${result.seconds.toFixed(1)} s. Nothing was checked.`,
      };
    }
    const first = readStartVoxel(project);
    const start = fine ? Math.min(first, FINE_VOXEL_MM) : first;
    if (kind === "check") {
      const result = await core.check({ voxelSizeMm: start, parameters: values }, stage, signal);
      if (!result.ok) return { ok: false, problem: result.message };
      return {
        ok: true,
        text: `${result.summary} This is about the part built with ${result.voxelSizeMm} mm voxels, and isn't saved.`,
      };
    }
    const notes: string[] = [];
    const saved = await new ProjectVersions(project).save(
      {
        voxelSizeMm: start,
        parameters: values,
        note,
        signal,
        refine: (message) => notes.push(message),
      },
      (params) => build(params, signal, (it) => stage(it, params.voxelSizeMm)),
    );
    const verdict = saved.results.verdict;
    // The reason already says "It didn't pass" and how many requirements did.
    const outcome = !verdict
      ? summarise(saved.results.checks)
      : verdict.passed
        ? `It passed. ${verdict.reason}`
        : verdict.reason;
    return {
      ok: true,
      text: `Saved version ${saved.number}. ${outcome}`,
    };
  };

  return {
    /** Stops whatever runs, and starts this instead. */
    start(kind: WorkKind, parameters: Record<string, number>, note?: string, fine = false): number {
      running?.controller.abort("Stopped, because newer work started.");
      const id = ++count;
      const controller = new AbortController();
      running = { id, controller };
      const stage = (it: Stage, voxelSizeMm: number) => {
        if (!controller.signal.aborted)
          notify(notificationLine("work.stage", { id, kind, text: `${STAGES[it]}, with ${voxelSizeMm} mm voxels…` }));
      };
      // One piece of work at a time: this starts only once the work it stopped has ended, so that two builds never
      // keep their parts in the project at the same time.
      const before = tail;
      tail = (async () => {
        await before;
        let done: { ok: true; text: string } | { ok: false; problem: string };
        try {
          done = await run(kind, parameters, note, fine, controller.signal, stage);
        } catch (error) {
          done = { ok: false, problem: error instanceof Error ? error.message : String(error) };
        }
        // Work that finished is reported as it is, even when it was stopped as it ended: a version that was saved was.
        if (!done.ok && controller.signal.aborted) done = { ok: false, problem: String(controller.signal.reason) };
        if (running?.id === id) running = undefined;
        notify(notificationLine("work.done", { id, kind, ...done }));
      })();
      return id;
    },
    /** Stops whatever runs. Its "work.done" still follows, saying it was stopped. */
    stop() {
      running?.controller.abort("Stopped.");
    },
  };
}
