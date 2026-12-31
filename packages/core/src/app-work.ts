// The slow work that the desktop app starts (#55): a quick build while a slider moves, a check, and saving a version.
// Each answers at once with an id, and says when it is done with "work.done", so that the window can still ask other
// things meanwhile. Starting new work stops the work before it, so only the latest values are ever built.

import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type ExploreAsked,
  type ExploredShapes,
  notificationLine,
  type Plot,
  type Point,
  type Proposal,
  type SearchAsked,
  type Shape as ShapeShown,
  type Slider,
  type Trial,
  type WorkKind,
} from "@patina/app-protocol";
import { readParameters } from "@patina/mcp";
import type { Parameter, Stage } from "@patina/protocol";
import { FINE_VOXEL_MM, hashText } from "@patina/requirements";
import { printable, runBuild, UsageError } from "./build.ts";
import { listConcepts } from "./concepts.ts";
import {
  type Explored,
  exploreShapes,
  keptShapes,
  mostMissed,
  NothingToCompare,
  PRESENT,
  type Shape,
  shapesOf,
} from "./explore.ts";
import { keepLastBuild, readLastBuild, refuseLink } from "./last-build.ts";
import { projectCore, requirementsProblem, UNAPPROVED } from "./mcp.ts";
import { type Ended, NothingToSearch, namesOpen, optimise } from "./optimise.ts";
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

/** Words from the model, which may say anything, so they are made printable and kept to what can be shown. */
const words = (text: string, most: number) => printable(text).replace(/\s+/g, " ").trim().slice(0, most);

/**
 * The sliders: each [Param] field of the part on screen. `value` is what that part has, and `saved` what the next build
 * would use, from params.json.
 */
export async function readSliders(
  project: string,
): Promise<
  | { sliders: Slider[]; about: string; voxelSizeMm: number; startVoxelMm: number; fineVoxelMm: number }
  | { problem: string; startVoxelMm: number; fineVoxelMm: number }
> {
  const record = await partToShow(project);
  const voxels = { startVoxelMm: readStartVoxel(project), fineVoxelMm: FINE_VOXEL_MM };
  if (!record) return { problem: "Check the part once, and its sizes show here, to change with a slider.", ...voxels };
  const saved = await readParameters(project).catch(() => ({}) as Record<string, number>);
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
    about: await stateOf(project),
    voxelSizeMm: record.voxelSizeMm,
    ...voxels,
  };
}

/** One short text for everything that a search's proposal is about. */
async function stateOf(project: string): Promise<string> {
  const model = await new ProjectVersions(project).currentModel().then(
    ({ text }) => text.toString("utf8"),
    () => "",
  );
  const texts = await Promise.all(
    ["requirements.yaml", "params.json"].map((name) => readFile(join(project, name), "utf8").catch(() => "")),
  );
  return hashText(JSON.stringify([model, ...texts]));
}

/** The shapes that can be compared, and one short text for all that a comparison of them is about. */
export async function readShapes(project: string): Promise<{ shapes: ShapeShown[]; about: string; problem?: string }> {
  let problem: string | undefined;
  // Something wrong with the present design is no reason to hide the others.
  const shapes = await shapesOf(new ProjectVersions(project)).catch((error) => {
    problem = `Your own design can't be compared. ${error instanceof Error ? error.message : String(error)}`;
    return keptShapes(project).catch(() => []);
  });
  const requirements = await readFile(join(project, "requirements.yaml"), "utf8").catch(() => "");
  // Not the present design: using another one changes it, and the comparison holds it as it was.
  const kept = (await listConcepts(project).catch(() => [])).map((it) => [it.id, it.name, it.model, it.parameters]);
  return {
    shapes: shapes.map(({ id, name, idea }) => ({ id, name, ...(idea ? { idea } : {}) })),
    about: hashText(JSON.stringify([requirements, kept])),
    ...(problem ? { problem } : {}),
  };
}

/** Where the design that the window shows from a comparison is kept, as a project keeps its last part. */
export async function shownFolder(project: string): Promise<string> {
  const folder = join(project, ".patina", "shown-design");
  for (const path of [join(project, ".patina"), folder]) await refuseLink(path);
  return folder;
}

type Build = typeof runBuild;
/** What some kinds of work need besides values. */
export interface Asked {
  note?: string | undefined;
  fine?: boolean | undefined;
  search?: SearchAsked | undefined;
  explore?: ExploreAsked | undefined;
  point?: number | undefined;
}
type Said = { trial?: Trial; plot?: Plot; point?: Point };
type Done =
  | { ok: true; text: string; proposal?: Proposal; explored?: ExploredShapes; used?: true }
  | { ok: false; problem: string; finerHelps?: true; used?: true };

const NO_MODEL = "There is no model to build yet. Ask the agent for one, in Chat or in Claude Code.";
const NOT_APPROVED_BY_YOU =
  "Nothing was checked, because requirements.yaml isn't approved as it is now. Read it over and approve it, then check the part.";

const names = (requirements: string[]) =>
  requirements.slice(0, 3).join(", ") + (requirements.length > 3 ? " and others" : "");

/** Why a search found nothing, for somebody at the window. Exported for its test. */
export function whyNothing({ why, requirements, problem, timeUp, mayGoOn }: Ended, tried: number): string {
  const reason = {
    unanswered: `None of them had an answer for ${names(requirements)}, so no size seems to help. Change the shape, or think that requirement over.`,
    not_lighter: "Those that are good enough aren't lighter than the design as it is now.",
    fell_short: requirements.length
      ? `Those that looked good didn't hold with fine voxels, because of ${names(requirements)}.`
      : `Those that looked good couldn't be built with fine voxels. ${problem ?? ""}`.trim(),
    none_good: requirements.length
      ? `None was good enough. Most often it was because of ${names(requirements)}.`
      : "None of them could be built.",
  }[why];
  const more = !mayGoOn
    ? ""
    : timeUp
      ? " The time was over. Start it again with the same limits, and it goes on from there."
      : " Start it again with the same limits and more designs, and it goes on from there.";
  return `Nothing lighter found among ${tried} designs. ${reason}${more}`;
}

/** What came of comparing shapes, for somebody at the window. It never says that a design passed. */
export function whatCompared({ best, tried, ended, shapes, unanswered }: Explored): string {
  const many = `Compared ${tried.length} ${tried.length === 1 ? "design" : "designs"} of ${shapes.length} ${shapes.length === 1 ? "shape" : "shapes"}.`;
  const found = best.length
    ? `No other one beats ${best.length === 1 ? "one of them" : `${best.length} of them`} in both. They are estimates: choose one to see it.`
    : `None is good enough. ${mostMissed(tried)}`.trim();
  const why = unanswered?.[0];
  const more = {
    settled: "",
    trials: " Start it again with more designs, and it goes on from there.",
    minutes: " The time was over. Start it again, and it goes on from there.",
    stopped: " Stopped. Start it again, and it goes on from there.",
    unanswered: why
      ? ` It stopped early, because no design had an answer for ${names((unanswered ?? []).map((it) => it.name))}. ${why.why}`
      : "",
  }[ended];
  return `${many} ${found}${more}`;
}

/**
 * Runs one piece of work at a time for one project, and tells the window about it with `notify`. `shown` shows the
 * window the project as the work left it, before it hears that the work is done, so that the two never disagree.
 */
export function workFor(
  project: string,
  notify: (line: string) => void,
  build: Build = runBuild,
  shown: () => Promise<void> = async () => {},
) {
  const versions = new ProjectVersions(project);
  /** Why it didn't work, for the person at the window. The words of the commands are for a terminal or an agent. */
  const failed = async (problem: string, kind?: string): Promise<Done> => {
    if (problem === UNAPPROVED) return { ok: false, problem: NOT_APPROVED_BY_YOU };
    const aboutRequirements = kind === "requirements" || kind === "unapproved";
    if (!aboutRequirements && !(await versions.hasModel().catch(() => true))) return { ok: false, problem: NO_MODEL };
    // The worker and the building blocks say so themselves, in one of these ways, when that is the problem.
    return {
      ok: false,
      problem,
      ...(/\bsmaller voxel(s| size)\b/i.test(problem) ? { finerHelps: true as const } : {}),
    };
  };
  const core = projectCore(project, build);
  let count = 0;
  let running: { id: number; controller: AbortController } | undefined;
  let tail = Promise.resolve();
  /** The last comparison, with its shapes as they were. It is only here, so the window can name a design but never bring one. */
  let compared: { found: Explored; shapes: Shape[]; about: string; startVoxelMm: number } | undefined;

  /** Compares shapes, as "patina explore" does. It changes nothing in the project. */
  const compare = async (
    values: Record<string, number>,
    explore: ExploreAsked | undefined,
    signal: AbortSignal,
    say: (text: string, more?: Said) => void,
  ): Promise<Done> => {
    if (!explore) return { ok: false, problem: "Choose which shapes to compare first." };
    const refused = await requirementsProblem(project);
    if (refused)
      return typeof refused === "string" ? failed(refused, "requirements") : failed(refused.message, refused.kind);
    const { about } = await readShapes(project);
    // Which voxels these shapes need was found out already, and trying that again takes minutes.
    const startVoxelMm = readStartVoxel(project);
    const before = compared?.about === about && compared.startVoxelMm === startVoxelMm ? compared.found : undefined;
    const isKnown = before !== undefined && explore.shapes.every((id) => before.shapes.some((it) => it.id === id));
    compared = undefined;
    let described = new Map<number, Parameter[]>();
    const shapes = (
      explore.shapes.includes(PRESENT) ? await shapesOf(versions, values) : await keptShapes(project)
    ).filter((it) => explore.shapes.includes(it.id));
    if (shapes.length !== new Set(explore.shapes).size)
      return { ok: false, problem: "One of these shapes isn't there any more. Choose them again." };
    const found = await exploreShapes(
      versions,
      {
        shapes,
        trials: explore.trials,
        minutes: explore.minutes,
        ...(explore.goal ? { goal: explore.goal } : {}),
        voxelSizeMm: isKnown ? before.voxelSizeMm : startVoxelMm,
        exactVoxelSize: isKnown,
        again: false,
      },
      (params) => build(params, signal, () => {}),
      signal,
      {
        onStep: (text) => say(printable(text)),
        onGoal: (plot, sizes) => {
          described = sizes;
          say("Comparing the shapes…", { plot });
        },
        onTried: ({ number, shape, values: tried, volumeMm3, goal, good, missing }) =>
          say(`Tried ${number} ${number === 1 ? "design" : "designs"}…`, {
            point: {
              number,
              shape,
              sizes: Object.entries(tried)
                .slice(0, MOST_SLIDERS)
                .map(([name, value]) => {
                  const it = described.get(shape)?.find((one) => one.name === name);
                  return {
                    name,
                    ...(it?.label ? { label: words(it.label, 500) } : {}),
                    ...(it?.unit ? { unit: words(it.unit, 50) } : {}),
                    value,
                  };
                }),
              ...(volumeMm3 === undefined ? {} : { volumeMm3 }),
              ...(goal === undefined ? {} : { goal }),
              good,
              text:
                volumeMm3 === undefined
                  ? "It couldn't be built."
                  : missing.length
                    ? printable(`Not good enough: ${missing.join(", ")}`)
                    : good
                      ? "Looks good"
                      : "It has no number to compare.",
            },
          }),
      },
    ).catch((error) => {
      // What was asked for can be from requirements that changed since.
      if (error instanceof NothingToCompare) return error.message;
      throw error;
    });
    if (typeof found === "string") return { ok: false, problem: printable(found) };
    compared = { found, shapes, about, startVoxelMm };
    return {
      ok: true,
      text: printable(whatCompared(found)),
      explored: {
        best: found.best,
        shapes: found.shapes.map(({ defaults: _, problem, ...it }) => ({
          ...it,
          ...(problem ? { problem: printable(problem) } : {}),
        })),
        about,
      },
    };
  };

  /** Builds one design of the last comparison to look at, or puts it in the project and checks it finely. */
  const pick = async (
    kind: "show" | "use",
    number: number | undefined,
    signal: AbortSignal,
    stage: (stage: Stage, voxelSizeMm: number) => void,
  ): Promise<Done> => {
    const tried = compared?.found.tried.find((it) => it.number === number);
    const shape = compared?.shapes.find((it) => it.id === tried?.shape);
    if (!compared || !tried || !shape)
      return { ok: false, problem: "That design isn't there any more. Compare again." };
    if ((await readShapes(project)).about !== compared.about)
      return {
        ok: false,
        problem:
          "The requirements or the shapes changed since this comparison, so it says nothing about them any more. Compare again.",
      };
    if (tried.volumeMm3 === undefined) return { ok: false, problem: "That design couldn't be built." };
    const { file, text } = shape.design;
    if (kind === "show") {
      const { voxelSizeMm } = compared.found;
      const folder = await shownFolder(project);
      await versions.check(
        {
          voxelSizeMm,
          signal,
          isTrial: true,
          design: { file, text, parameters: tried.values },
          keep: async (result, model) => {
            await mkdir(folder, { recursive: true });
            await keepLastBuild(folder, result, model, "check");
          },
        },
        (params) => build(params, signal, (it) => stage(it, voxelSizeMm)),
      );
      return { ok: true, text: `Showing design ${tried.number}, "${shape.name}". It isn't in your project.` };
    }
    if (signal.aborted) return { ok: false, problem: String(signal.reason) };
    const defaults = compared.found.shapes.find((it) => it.id === shape.id)?.defaults ?? {};
    const parameters = Object.entries(tried.values).map(([name, value]) => ({
      name,
      value,
      default: defaults[name] ?? value,
    }));
    const { replacedIn } = await versions.putDesign({ modelFile: file, model: text, parameters });
    const put = `"${shape.name}" is in your project now.${replacedIn ? ` What it replaced is kept in ${replacedIn.replaceAll("\\", "/")}.` : ""}`;
    await shown();
    const result = await core.check({ voxelSizeMm: FINE_VOXEL_MM, parameters: {} }, stage, signal);
    if (!result.ok) {
      const problem = await failed(result.message, result.kind);
      return problem.ok ? problem : { ...problem, problem: `${put} ${problem.problem}`, used: true };
    }
    return {
      ok: true,
      text: `${put} ${result.summary} This is about the part built with ${result.voxelSizeMm} mm voxels, and isn't saved.`,
      used: true,
    };
  };

  /** Looks for lighter sizes, as "patina optimise" does, and says how it goes in the window's words. It changes nothing. */
  const look = async (
    values: Record<string, number>,
    search: SearchAsked | undefined,
    signal: AbortSignal,
    say: (text: string, trial?: Trial) => void,
  ): Promise<Done> => {
    if (!search) return { ok: false, problem: "Choose which sizes may change first." };
    const refused = await requirementsProblem(project);
    if (refused)
      return typeof refused === "string" ? failed(refused, "requirements") : failed(refused.message, refused.kind);
    const about = await stateOf(project);
    let phase = "";
    let count = 0;
    const found = await optimise(
      versions,
      {
        ...search,
        voxelSizeMm: readStartVoxel(project),
        exactVoxelSize: false,
        again: false,
        onlyNamed: true,
        parameters: values,
      },
      (params) => {
        if (!signal.aborted)
          say(
            phase === "search"
              ? `Trying design ${count + 1}, with ${params.voxelSizeMm} mm voxels…`
              : `${phase === "present" ? "Checking the design as it is now" : "Building the best again"}, with ${params.voxelSizeMm} mm voxels…`,
          );
        return build(params, signal, () => {});
      },
      () => {},
      signal,
      {
        onPhase: (it) => {
          phase = it;
        },
        onTrial: ({ values: tried, volumeMm3, missing }) => {
          count++;
          say(`Tried ${count} ${count === 1 ? "design" : "designs"}…`, {
            number: count,
            sizes: Object.entries(tried)
              .filter(([name]) => Object.hasOwn(search.limits, name))
              .slice(0, MOST_SLIDERS)
              .map(([name, value]) => ({ name, value })),
            ...(volumeMm3 === undefined ? {} : { volumeMm3 }),
            good: volumeMm3 !== undefined && !missing.length,
            text:
              volumeMm3 === undefined
                ? "It couldn't be built."
                : missing.length
                  ? printable(`Not good enough: ${missing.join(", ")}`)
                  : "Looks good",
          });
        },
      },
    ).catch((error) => {
      if (error instanceof UsageError || error instanceof NothingToSearch)
        return "These limits leave nothing to try, or don't fit the model any more. Choose them again.";
      throw error;
    });
    if (typeof found === "string") return { ok: false, problem: found };
    const { present = {}, volumeMm3, checks = [], voxelSizeMm } = found;
    if (found.ended) return { ok: true, text: printable(whyNothing(found.ended, found.tried)) };
    if (!found.values || !volumeMm3 || !voxelSizeMm) return { ok: false, problem: "Stopped." };
    const change = (volumeMm3.to / volumeMm3.from - 1) * 100;
    return {
      ok: true,
      text: `Found sizes that make the part ${Math.abs(change).toFixed(1)}% ${change < 0 ? "lighter" : "heavier"}. They are under Sizes, and nothing has changed yet.`,
      proposal: {
        confirmed: found.kind === "confirmed",
        open: namesOpen(checks).map(printable),
        sizes: Object.entries(found.values)
          .filter(([name, value]) => present[name] !== value)
          .map(([name, value]) => ({ name, was: present[name] ?? value, value })),
        volumeMm3: { was: volumeMm3.from, value: volumeMm3.to },
        ...(found.presentHolds === undefined ? {} : { presentHolds: found.presentHolds }),
        voxelSizeMm,
        about,
      },
    };
  };

  const run = async (
    kind: WorkKind,
    parameters: Record<string, number>,
    { note, fine, search, explore, point }: Asked,
    signal: AbortSignal,
    stage: (stage: Stage, voxelSizeMm: number) => void,
    say: (text: string, more?: Said) => void,
  ): Promise<Done> => {
    const values = { ...(await readParameters(project).catch(() => ({}))), ...parameters };
    // Stopped before it began, so nothing is built for values that are already old.
    if (signal.aborted) return { ok: false, problem: String(signal.reason) };
    if (kind === "optimise") return look(values, search, signal, (text, trial) => say(text, trial ? { trial } : {}));
    if (kind === "explore") return compare(values, explore, signal, say);
    if (kind === "show" || kind === "use") return pick(kind, point, signal, stage);
    if (kind === "preview") {
      const voxelSizeMm = coarseVoxelMm((await readLastBuild(project))?.sizeMm);
      const result = await core.build({ voxelSizeMm, parameters: values }, (it) => stage(it, voxelSizeMm), signal);
      if (!result.ok) return failed(result.message, result.kind);
      return {
        ok: true,
        text: `Built roughly, with ${result.voxelSizeMm} mm voxels, in ${result.seconds.toFixed(1)} s. Nothing was checked.`,
      };
    }
    const first = readStartVoxel(project);
    const start = fine ? Math.min(first, FINE_VOXEL_MM) : first;
    if (kind === "check") {
      const result = await core.check({ voxelSizeMm: start, parameters: values }, stage, signal);
      if (!result.ok) return failed(result.message, result.kind);
      return {
        ok: true,
        text: `${result.summary} This is about the part built with ${result.voxelSizeMm} mm voxels, and isn't saved.`,
      };
    }
    const notes: string[] = [];
    const saved = await versions.save(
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
    start(kind: WorkKind, parameters: Record<string, number>, asked: Asked = {}): number {
      running?.controller.abort("Stopped, because newer work started.");
      const id = ++count;
      const controller = new AbortController();
      running = { id, controller };
      const say = (text: string, more: Said = {}) => {
        if (!controller.signal.aborted) notify(notificationLine("work.stage", { id, kind, text, ...more }));
      };
      const stage = (it: Stage, voxelSizeMm: number) => say(`${STAGES[it]}, with ${voxelSizeMm} mm voxels…`);
      // One piece of work at a time: this starts only once the work it stopped has ended, so that two builds never
      // keep their parts in the project at the same time.
      const before = tail;
      tail = (async () => {
        await before;
        let done: Done;
        try {
          done = await run(kind, parameters, asked, controller.signal, stage, say);
        } catch (error) {
          done = await failed(error instanceof Error ? error.message : String(error));
        }
        // Work that finished is reported as it is, even when it was stopped as it ended: a version that was saved was.
        if (!done.ok && controller.signal.aborted) {
          const goesOn = kind === "optimise" ? " Start it again with the same limits, and it goes on from there." : "";
          done = {
            ok: false,
            problem: done.used ? done.problem : `${controller.signal.reason}${goesOn}`,
            ...(done.used ? { used: true as const } : {}),
          };
        }
        if (running?.id === id) running = undefined;
        if (done.ok || !controller.signal.aborted) await shown();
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
