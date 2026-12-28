// The slow work that the desktop app starts (#55): a quick build while a slider moves, a check, and saving a version.
// Each answers at once with an id, and says when it is done with "work.done", so that the window can still ask other
// things meanwhile. Starting new work stops the work before it, so only the latest values are ever built.

import { notificationLine, type Slider, type WorkKind } from "@patina/app-protocol";
import { readParameters } from "@patina/mcp";
import type { Stage } from "@patina/protocol";
import { runBuild } from "./build.ts";
import { projectCore, readLastBuild } from "./mcp.ts";
import { summarise } from "./requirements.ts";
import { ProjectVersions } from "./versions.ts";

/** The voxel size that checks and saves start from, as "patina check" and "patina save" do. */
export const CHECK_VOXEL_MM = 0.5;

/** The quick build while a slider moves: about 80 voxels along the part, and never finer than a check. */
export function coarseVoxelMm(sizeMm: readonly number[] | undefined): number {
  const longest = Math.max(0, ...(sizeMm ?? []).filter(Number.isFinite));
  return Math.max(CHECK_VOXEL_MM * 2, Math.ceil((longest / 80) * 20) / 20);
}

const STAGES: Record<Stage, string> = { compile: "Compiling the model", build: "Building", measure: "Measuring" };

/** The sliders: each [Param] field from the last build, with the value in that build and the one in params.json. */
export async function readSliders(
  project: string,
): Promise<{ sliders: Slider[]; voxelSizeMm: number } | { problem: string }> {
  const record = await readLastBuild(project);
  if (!record) return { problem: "Build the part once, and its parameters will show here as sliders." };
  const saved = await readParameters(project).catch(() => ({}) as Record<string, number>);
  const sliders = record.parameters.map(({ name, label, unit, min, max, value, default: fallback }) => ({
    name,
    label: label ?? name,
    ...(unit === undefined ? {} : { unit }),
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    default: fallback,
    value,
    saved: saved[name] ?? fallback,
  }));
  return { sliders, voxelSizeMm: record.voxelSizeMm };
}

type Build = typeof runBuild;

/** Runs one piece of work at a time for one project, and tells the window about it with `notify`. */
export function workFor(project: string, notify: (line: string) => void, build: Build = runBuild) {
  const core = projectCore(project, build);
  let count = 0;
  let running: { id: number; controller: AbortController } | undefined;

  const run = async (
    kind: WorkKind,
    parameters: Record<string, number>,
    note: string | undefined,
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
    if (kind === "check") {
      const result = await core.check({ voxelSizeMm: CHECK_VOXEL_MM, parameters: values }, stage, signal);
      if (!result.ok) return { ok: false, problem: result.message };
      return {
        ok: true,
        text: `${result.summary} This is about the part built with ${result.voxelSizeMm} mm voxels, and isn't saved.`,
      };
    }
    const notes: string[] = [];
    const saved = await new ProjectVersions(project).save(
      { voxelSizeMm: CHECK_VOXEL_MM, parameters: values, note, signal, refine: (message) => notes.push(message) },
      (params) => build(params, signal, (it) => stage(it, params.voxelSizeMm)),
    );
    const verdict = saved.results.verdict;
    const passed = verdict ? `${verdict.passed ? "It passed." : "It didn't pass."} ${verdict.reason}` : "";
    return {
      ok: true,
      text: [`Saved version ${saved.number}.`, summarise(saved.results.checks), passed].filter(Boolean).join(" "),
    };
  };

  return {
    /** Stops whatever runs, and starts this instead. */
    start(kind: WorkKind, parameters: Record<string, number>, note?: string): number {
      running?.controller.abort("Stopped, because newer work started.");
      const id = ++count;
      const controller = new AbortController();
      running = { id, controller };
      const stage = (it: Stage, voxelSizeMm: number) => {
        if (!controller.signal.aborted)
          notify(notificationLine("work.stage", { id, kind, text: `${STAGES[it]}, with ${voxelSizeMm} mm voxels…` }));
      };
      void (async () => {
        let done: { ok: true; text: string } | { ok: false; problem: string };
        try {
          done = await run(kind, parameters, note, controller.signal, stage);
        } catch (error) {
          done = { ok: false, problem: error instanceof Error ? error.message : String(error) };
        }
        if (controller.signal.aborted) done = { ok: false, problem: String(controller.signal.reason) };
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
