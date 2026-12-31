// The "patina explore" command: compares several shapes, by mass and one other number, without any AI (#79).
//
// Row 60 in docs/decisions.md: it only proposes, as "patina optimise" does. Every number is an estimate with larger voxels, no
// design is called passed, and nothing here writes a model, params.json, a result or a version.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { explore, frontOf, keyOf, type Point, snap, type Weighed } from "@patina/optimiser";
import type { MaterialUsed, Parameter, Requirement, RequirementResult } from "@patina/protocol";
import { checks as CHECKS, FINE_VOXEL_MM, isSimulated, plainName } from "@patina/requirements";
import { z } from "zod";
import { sayingWork } from "./agent-work.ts";
import { interruptible, parseNumber, printable, runBuild, UsageError } from "./build.ts";
import { type Concept, listConcepts } from "./concepts.ts";
import { Journal } from "./journal.ts";
import { sha256 } from "./last-build.ts";
import { requirementsProblem } from "./mcp.ts";
import {
  howToGoOn,
  Interrupted,
  MOST_UNANSWERED,
  marginOf,
  NO_ANSWER,
  nameOf,
  spaceOf,
  unlessSizes,
} from "./optimise.ts";
import { readLimits, readStartVoxel } from "./project.ts";
import { plain } from "./requirements.ts";
import { type Parameters, ProjectVersions, type RunBuild } from "./versions.ts";
import { PatinaError } from "./worker.ts";

export const EXPLORE_USAGE = `       patina explore [--shape <name>] [--goal <check>] [--trials <n>] [--minutes <n>] [--voxel <mm>] [--again]
                                       Compare the shapes that an agent kept, by mass and stiffness, without any AI

  It tries sizes of the present design and of every shape kept with "keep_concept", or only of those that --shape names,
  and lists the designs that no other one beats. --goal is what to compare besides mass, such as stiffness, deflection or
  min_frequency, and has to be one of the requirements. 150 designs or 60 minutes unless you say otherwise. It changes
  nothing, and its numbers are estimates. Ctrl+C stops it, and the same command goes on from there`;

export const EXPLORE_JOURNAL = join(".patina", "explore", "journal.jsonl");
/** The present design's place among the shapes. Those that were kept begin at 1. */
export const PRESENT = 0;
export const PRESENT_NAME = "Your design at the start";
const MOST_TRIALS = 10_000;

/** What can be compared with mass, the first that the requirements ask for. The rest only if they are asked for. */
const GOALS = ["stiffness", "deflection", "min_frequency", "safety_factor", "max_stress"];

export interface Goal {
  /** The requirement's place in requirements.yaml. */
  index: number;
  check: string;
  name: string;
  unit: string;
  /** Whether more of it is better. */
  isMore: boolean;
}

/** The numbers that mass can be compared with, the one to begin with first. */
export function goalsOf(list: Requirement[], unitOf: (index: number) => string): Goal[] {
  const found = list.flatMap((it, index): Goal[] => {
    const sided = (it.min?.length === 1) !== (it.max?.length === 1);
    if (!isSimulated(it.check) || !sided || CHECKS[it.check]?.shape !== "number") return [];
    const where = [it.load && `under "${it.load}"`, it.region && `on ${it.region}`].filter(Boolean).join(", ");
    return [
      {
        index,
        check: it.check,
        name: [plainName(it.check), where].filter(Boolean).join(" "),
        unit: unitOf(index),
        isMore: it.min !== undefined,
      },
    ];
  });
  const rank = ({ check }: Goal) => (GOALS.includes(check) ? GOALS.indexOf(check) : GOALS.length);
  return found.sort((a, b) => rank(a) - rank(b) || a.index - b.index);
}

/** A shape to compare, with the model as it was when it was read. */
export interface Shape {
  id: number;
  name: string;
  idea?: string;
  design: { file: string; text: Buffer };
  parameters: Parameters;
}

/** One design that was tried. "Good" says only that it is worth a closer look, never that it passed. */
export interface Tried {
  number: number;
  shape: number;
  values: Parameters;
  /** Missing if it couldn't be built. */
  volumeMm3?: number;
  /** What the goal was measured as, if there is a number. */
  goal?: number;
  good: boolean;
  /** The requirements that it misses. */
  missing: string[];
}

export interface Explored {
  goal: Goal;
  goals: Goal[];
  tried: Tried[];
  /** The numbers of those that no other design beats, the lightest first. */
  best: number[];
  shapes: {
    id: number;
    name: string;
    tried: number;
    beaten: boolean;
    problem?: string;
    /** Each size as the model has it by itself. */
    defaults: Parameters;
  }[];
  /** In grams, to make a mass of a volume. Missing if the material's density isn't known. */
  gramsPerMm3?: number;
  voxelSizeMm: number;
  requirementsSha256: string;
  ended: "settled" | "trials" | "minutes" | "stopped" | "unanswered";
  /** For "unanswered": the requirements that no design had an answer to, and why the first shape had none. */
  unanswered?: { name: string; why: string }[];
}

export interface ExploreOptions {
  shapes: Shape[];
  trials: number;
  minutes: number;
  /** The check to compare with mass, and its place among the requirements if there is more than one of it. */
  goal?: { check: string; index?: number };
  voxelSizeMm: number;
  exactVoxelSize: boolean;
  again: boolean;
}

export interface Watching {
  /** What it is about to build, in words that say nothing about a result. */
  onStep?: (text: string) => void;
  onGoal?: (
    about: Pick<Explored, "goal" | "goals" | "gramsPerMm3" | "voxelSizeMm">,
    /** Each shape's sizes, as its model describes them. */
    sizes: Map<number, Parameter[]>,
  ) => void;
  onTried?: (tried: Tried) => void;
  now?: () => number;
}

/** Nothing can be compared as things are. The message says what to do. */
export class NothingToCompare extends PatinaError {}

const Entry = z.object({
  /** The shape's model and the sizes that stay, so that a changed one starts again and the others don't. */
  of: z.string(),
  values: z.array(z.number()),
  volumeMm3: z.number().positive().nullable(),
  /** One for each requirement: its margin, and its number if it has a single one. */
  margins: z.array(z.number()),
  numbers: z.array(z.number().nullable()),
});
type Entry = z.infer<typeof Entry>;

export function gramsPerMm3(material: MaterialUsed | undefined): number | undefined {
  const density = material?.properties.find((it) => it.name === "density");
  return density?.unit === "g/cm3" && density.value > 0 ? density.value / 1000 : undefined;
}

export async function exploreShapes(
  project: ProjectVersions,
  options: ExploreOptions,
  build: RunBuild,
  signal: AbortSignal,
  { onStep = () => {}, onGoal = () => {}, onTried = () => {}, now = () => performance.now() }: Watching = {},
): Promise<Explored> {
  const until = now() + options.minutes * 60_000;
  const check = async (shape: Shape, voxelSizeMm: number, parameters: Parameters) => {
    const result = await project
      .check(
        {
          voxelSizeMm,
          parameters: { ...shape.parameters, ...parameters },
          signal,
          isTrial: true,
          design: { ...shape.design, parameters: shape.parameters },
        },
        build,
      )
      .catch((error) => {
        throw signal.aborted ? new Interrupted() : error;
      });
    if (signal.aborted) throw new Interrupted();
    return result;
  };
  type Built = Awaited<ReturnType<typeof check>>;

  // Every shape as it was kept, first. The search needs its sizes and limits, and one that doesn't build is left out.
  const begin = async (voxelSizeMm: number) => {
    const found = new Map<number, Built | PatinaError>();
    for (const shape of options.shapes) {
      onStep(`Building "${shape.name}" as it is, with ${voxelSizeMm} mm voxels…`);
      found.set(shape.id, await unlessSizes(check(shape, voxelSizeMm, {}), ["compile", "invalid_parameter"]));
    }
    return found;
  };
  const isBuilt = (it: Built | PatinaError | undefined): it is Built =>
    it !== undefined && !(it instanceof PatinaError);
  const unseen = (found: Map<number, Built | PatinaError>) =>
    [...found.values()].filter(isBuilt).flatMap((it) => it.checks.filter((other) => marginOf(other) === NO_ANSWER))
      .length;

  let started: Map<number, Built | PatinaError>;
  try {
    started = await begin(options.voxelSizeMm);
    // The same voxels for every shape, or their numbers couldn't be compared.
    if (!options.exactVoxelSize && options.voxelSizeMm > FINE_VOXEL_MM && unseen(started)) {
      const finer = await begin(FINE_VOXEL_MM);
      const count = (it: typeof finer) => [...it.values()].filter(isBuilt).length;
      if (count(finer) >= count(started) && unseen(finer) < unseen(started)) started = finer;
    }
  } catch (error) {
    if (error instanceof Interrupted) throw new PatinaError({ message: "Stopped before anything was compared." });
    throw error;
  }
  const first = [...started.values()].find(isBuilt);
  if (!first) {
    const why = [...started.values()].find((it) => it instanceof PatinaError);
    throw new NothingToCompare({
      message: `None of the shapes could be built. ${why instanceof PatinaError ? why.message : ""}`,
    });
  }
  const { requirementsSha256, voxelSizeMm } = first;
  const unitOf = (index: number) =>
    [...started.values()]
      .filter(isBuilt)
      .map((it) => it.checks[index]?.unit)
      .find(Boolean) ?? "";
  const goals = goalsOf(
    first.checks.map((it) => it.requirement),
    unitOf,
  );
  const { goal: asked } = options;
  const goal = goals.find(
    (it) => !asked || (it.check === asked.check && (asked.index === undefined || it.index === asked.index)),
  );
  if (!goal)
    throw new NothingToCompare({
      message: goals.length
        ? `The requirements don't ask for ${asked?.check}. They have ${goals.map((it) => it.check).join(", ")}.`
        : "The requirements ask for no number that mass could be compared with. Add one, such as the least stiffness or the largest movement under a load, and approve it.",
    });
  const grams = gramsPerMm3(first.material);
  onGoal(
    { goal, goals, voxelSizeMm, ...(grams === undefined ? {} : { gramsPerMm3: grams }) },
    new Map([...started].flatMap(([id, it]) => (isBuilt(it) ? [[id, it.parameters] as const] : []))),
  );

  const { journal } = await Journal.open(
    project.folder,
    EXPLORE_JOURNAL,
    JSON.stringify({
      requirementsSha256,
      voxelSizeMm,
      limits: readLimits(join(project.folder, "model")),
      versions: [first.workerVersion, first.picogkVersion],
    }),
    Entry,
    options.again,
  );

  const count = first.checks.length;
  const taking = options.shapes.flatMap((shape) => {
    const present = started.get(shape.id);
    if (!isBuilt(present)) return [];
    const { names, space } = spaceOf(present.parameters, {}, voxelSizeMm);
    const all = Object.fromEntries(present.parameters.map((it) => [it.name, it.value]));
    const of = sha256(
      JSON.stringify([
        present.modelSha256,
        names,
        space,
        Object.entries(all).filter(([name]) => !names.includes(name)),
      ]),
    );
    const known = new Map(
      journal.entries
        // A line that somebody else wrote could have any number of them.
        .filter(
          (it) =>
            it.of === of && (it.volumeMm3 === null || (it.margins.length === count && it.numbers.length === count)),
        )
        .map((it) => [keyOf(it.values), it]),
    );
    const start = snap(
      space,
      space.map((it) => it.start),
    );
    const entryOf = (point: Point, it: Pick<Built, "volumeMm3" | "checks">): Entry => ({
      of,
      values: [...point],
      volumeMm3: it.volumeMm3,
      margins: it.checks.map(marginOf),
      numbers: it.checks.map(numberOf),
    });
    // Built in this very run, so it counts more than what the journal says.
    if (names.every((name, index) => start[index] === all[name])) known.set(keyOf(start), entryOf(start, present));
    return [{ shape, names, space, all, of, known, entryOf, modelSha256: present.modelSha256, checks: present.checks }];
  });

  const tried: Tried[] = [];
  /** The requirements that no design had an answer to so far, and how many designs could tell. */
  let unanswered: number[] | undefined;
  let measured = 0;
  const isHopeless = () => measured >= MOST_UNANSWERED && !!unanswered?.length;
  const weigh = async (index: number, point: Point) => {
    const it = taking[index] as (typeof taking)[number];
    const values = { ...it.all, ...Object.fromEntries(it.names.map((name, k) => [name, point[k] as number])) };
    let entry = it.known.get(keyOf(point));
    if (!entry) {
      onStep(`Trying design ${tried.length + 1}, a size of "${it.shape.name}", with ${voxelSizeMm} mm voxels…`);
      const result = await unlessSizes(check(it.shape, voxelSizeMm, values));
      if (
        isBuilt(result) &&
        (result.requirementsSha256 !== requirementsSha256 || result.modelSha256 !== it.modelSha256)
      )
        throw new PatinaError({
          message: "The model or the requirements changed during the search, so it stopped. Start it again.",
        });
      entry = isBuilt(result)
        ? it.entryOf(point, result)
        : { of: it.of, values: [...point], volumeMm3: null, margins: [], numbers: [] };
      it.known.set(keyOf(point), entry);
      await journal.add(entry);
    }
    const { volumeMm3, margins } = entry;
    const number = entry.numbers[goal.index] ?? undefined;
    if (volumeMm3 !== null) {
      measured++;
      unanswered = (unanswered ?? [...margins.keys()]).filter((k) => margins[k] === NO_ANSWER);
    }
    const missing = [...new Set(it.checks.filter((_, k) => (margins[k] ?? 0) > 0).map(nameOf))];
    const one: Tried = {
      number: tried.length + 1,
      shape: it.shape.id,
      values,
      ...(volumeMm3 === null ? {} : { volumeMm3 }),
      ...(number === undefined ? {} : { goal: number }),
      good: volumeMm3 !== null && number !== undefined && !missing.length,
      missing,
    };
    tried.push(one);
    onTried(one);
    return {
      objective: volumeMm3 ?? undefined,
      // The search makes both small, so what should be large goes in upside down. None of these is ever below zero.
      other: number === undefined || number <= 0 ? undefined : goal.isMore ? 1 / number : number,
      margins,
    };
  };

  let isOver = false;
  let found: Awaited<ReturnType<typeof explore>> | undefined;
  try {
    found = await explore(
      taking.map((it) => it.space),
      weigh,
      {
        trials: options.trials,
        seed: 1,
        stopped: () => {
          isOver ||= now() > until;
          return signal.aborted || isOver || isHopeless();
        },
      },
    );
  } catch (error) {
    if (!(error instanceof Interrupted)) throw error;
  }
  const whyUnanswered = () => {
    const checks = taking[0]?.checks ?? [];
    return (unanswered ?? []).flatMap((k) => {
      const it = checks[k];
      return it ? [{ name: nameOf(it), why: it.explanation }] : [];
    });
  };
  const isLost = signal.aborted || !found;
  const asWeighed = tried.map(
    (it): Weighed => ({
      point: [it.number],
      objective: it.volumeMm3,
      other: it.goal === undefined ? undefined : goal.isMore ? -it.goal : it.goal,
      margins: [],
      violation: it.good ? 0 : Number.POSITIVE_INFINITY,
    }),
  );
  return {
    goal,
    goals,
    tried,
    best: frontOf(asWeighed).map((it) => it.point[0] as number),
    shapes: options.shapes.map(({ id, name }) => {
      const start = started.get(id);
      return {
        id,
        name,
        tried: tried.filter((it) => it.shape === id).length,
        beaten: found?.beaten[taking.findIndex((it) => it.shape.id === id)] ?? false,
        ...(start instanceof PatinaError ? { problem: start.message } : {}),
        defaults: isBuilt(start) ? Object.fromEntries(start.parameters.map((it) => [it.name, it.default])) : {},
      };
    }),
    ...(grams === undefined ? {} : { gramsPerMm3: grams }),
    voxelSizeMm,
    requirementsSha256,
    ...(isHopeless() ? { unanswered: whyUnanswered() } : {}),
    ended: isLost
      ? "stopped"
      : isHopeless()
        ? "unanswered"
        : isOver
          ? "minutes"
          : found?.settled
            ? "settled"
            : "trials",
  };
}

const numberOf = ({ values }: RequirementResult): number | null =>
  values.length === 1 && Number.isFinite(values[0]) ? (values[0] as number) : null;

/**
 * The present design and those that were kept, as they can be compared. The present one has the values in `parameters` too, and is
 * left out if it is one of those that were kept.
 */
export async function shapesOf(project: ProjectVersions, parameters: Parameters = {}): Promise<Shape[]> {
  const kept = await listConcepts(project.folder);
  const present = (await project.hasModel()) ? await project.currentModel() : undefined;
  const isKept = kept.some((it) => present && Buffer.from(it.model).equals(present.text));
  return [
    ...(present && !isKept
      ? [
          {
            id: PRESENT,
            name: PRESENT_NAME,
            design: { file: present.file, text: present.text },
            parameters: { ...(await project.currentParameters()), ...parameters },
          },
        ]
      : []),
    ...kept.map(asShape),
  ];
}

/** Only those that were kept, which can be read whatever is wrong with the present design. */
export const keptShapes = async (folder: string): Promise<Shape[]> => (await listConcepts(folder)).map(asShape);

const asShape = (it: Concept): Shape => ({
  id: it.id,
  name: it.name,
  idea: it.idea,
  design: { file: it.modelFile, text: Buffer.from(it.model) },
  parameters: Object.fromEntries(it.parameters.map(({ name, value }) => [name, value])),
});

const parse = (args: string[]) =>
  parseArgs({
    args,
    options: {
      project: { type: "string", default: "." },
      shape: { type: "string", multiple: true, default: [] },
      goal: { type: "string" },
      trials: { type: "string", default: "150" },
      minutes: { type: "string", default: "60" },
      voxel: { type: "string" },
      again: { type: "boolean", default: false },
    },
  });

export function parseExplore(args: string[]): Omit<ExploreOptions, "shapes"> & { project: string; names: string[] } {
  let values: ReturnType<typeof parse>["values"];
  try {
    values = parse(args).values;
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const project = resolve(values.project);
  if (!existsSync(project)) throw new UsageError(`There is no folder at ${project}.`);
  const trials = parseNumber(values.trials, "--trials");
  if (!Number.isInteger(trials) || trials < 2 || trials > MOST_TRIALS)
    throw new UsageError(`--trials must be a whole number from 2 to ${MOST_TRIALS}.`);
  const minutes = parseNumber(values.minutes, "--minutes");
  if (!(minutes > 0)) throw new UsageError("--minutes must be more than 0.");
  const voxelSizeMm = values.voxel === undefined ? readStartVoxel(project) : parseNumber(values.voxel, "--voxel");
  if (!(voxelSizeMm > 0)) throw new UsageError("--voxel must be more than 0.");
  return {
    project,
    names: values.shape,
    ...(values.goal === undefined ? {} : { goal: { check: values.goal } }),
    trials,
    minutes,
    voxelSizeMm,
    exactVoxelSize: values.voxel !== undefined,
    again: values.again,
  };
}

/** What a design weighs, or how much material it has if Patina doesn't know the material's density. */
export const massOf = (volumeMm3: number, grams: number | undefined) =>
  grams === undefined ? `${(volumeMm3 / 1000).toFixed(2)} cm³` : `${plain(volumeMm3 * grams, 3)} g`;

/** What came of it, for a terminal. It never says that a design passed. */
export function describeExplored(it: Explored, again = false): string {
  const name = (id: number) => it.shapes.find((shape) => shape.id === id)?.name ?? "";
  const rows = it.best.map((number) => {
    const tried = it.tried[number - 1] as Tried;
    return [
      massOf(tried.volumeMm3 as number, it.gramsPerMm3),
      `${plain(tried.goal as number, 3)} ${it.goal.unit}`.trim(),
      name(tried.shape),
      Object.entries(tried.values)
        .map(([size, value]) => `${size}=${value}`)
        .join(" "),
    ];
  });
  const table = [["Mass", it.goal.name, "Shape", "Sizes"], ...rows];
  const wide = [0, 1, 2].map((column) => Math.max(...table.map((row) => (row[column] as string).length)));
  const ended = {
    settled: "It found nothing more to try.",
    trials: `It tried as many designs as it may. The same command with more --trials goes on from here.`,
    unanswered: `It stopped early: no design of any shape had an answer for ${(it.unanswered ?? []).map((one) => one.name).join(", ")}, so no size seems to help. For the first shape: ${it.unanswered?.[0]?.why ?? ""}`,
    minutes: `The time is over. ${howToGoOn(again)}`,
    stopped: `Stopped. ${howToGoOn(again)}`,
  }[it.ended];
  return [
    ...(rows.length
      ? [
          "No other design that was tried beats these in both:",
          "",
          ...table.map((row) =>
            row
              .map((cell, column) => cell.padEnd(wide[column] ?? 0))
              .join("  ")
              .trimEnd(),
          ),
        ]
      : [`None of the ${it.tried.length} designs is good enough to compare. ${mostMissed(it.tried)}`.trim()]),
    "",
    ...it.shapes.map(
      (shape) =>
        `${shape.name}: ${shape.problem ? `left out, because it couldn't be built. ${shape.problem}` : `${shape.tried} designs tried${shape.beaten ? ", and others beat it everywhere" : shape.tried && !it.tried.some((one) => one.shape === shape.id && one.good) ? ", and none is good enough" : ""}.`}`,
    ),
    "",
    ended,
    `These are estimates with ${it.voxelSizeMm} mm voxels, not results. Look at one and use it in Patina's desktop app, under "Compare shapes". Then check it, and save a version.`,
  ].join("\n");
}

/** Which requirements kept most designs out. */
export function mostMissed(tried: Pick<Tried, "missing">[]): string {
  const times = new Map<string, number>();
  for (const name of tried.flatMap((it) => it.missing)) times.set(name, (times.get(name) ?? 0) + 1);
  const names = [...times].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  return names.length ? `Most often it was because of ${names.slice(0, 3).join(", ")}.` : "";
}

/** Returns the exit code: 0 when there is something to compare, 1 when there isn't. */
export async function runExplore(args: string[]): Promise<number> {
  const { project: folder, names, ...options } = parseExplore(args);
  const project = new ProjectVersions(folder);
  try {
    const refused = await requirementsProblem(folder);
    if (refused) throw new PatinaError({ message: typeof refused === "string" ? refused : refused.message });
    const all = await shapesOf(project);
    const missing = names.find((name) => !all.some((it) => it.name.toLowerCase() === name.toLowerCase()));
    if (missing !== undefined)
      throw new UsageError(
        `There is no shape called "${missing}". There are: ${all.map((it) => it.name).join(", ") || "none"}.`,
      );
    const shapes = names.length
      ? all.filter((it) => names.some((name) => it.name.toLowerCase() === name.toLowerCase()))
      : all;
    if (!shapes.length)
      throw new PatinaError({
        message: "There is no shape to compare yet. Ask your agent to make a few and keep each one.",
      });
    const say = (line: string) => console.error(printable(line));
    const found = await interruptible((signal) =>
      sayingWork(folder, "explore", options.voxelSizeMm, (size) => {
        const build: RunBuild = (params) => {
          size(params.voxelSizeMm);
          return runBuild(params, signal, () => {});
        };
        return exploreShapes(project, { ...options, shapes }, build, signal, {
          onGoal: ({ goal }) => say(`Comparing mass with ${goal.name}, by trying at most ${options.trials} designs…`),
          onTried: (it) =>
            say(
              `${String(it.number).padStart(4)}  ${all.find((shape) => shape.id === it.shape)?.name}: ${
                it.volumeMm3 === undefined
                  ? "couldn't be built or measured"
                  : `${(it.volumeMm3 / 1000).toFixed(2)} cm³, ${it.goal === undefined ? "no number" : plain(it.goal, 3)}${it.missing.length ? `, not good enough: ${it.missing.join(", ")}` : ""}`
              }`,
            ),
        });
      }),
    );
    console.log(printable(`\n${describeExplored(found, options.again)}`));
    return found.best.length ? 0 : 1;
  } catch (error) {
    if (!(error instanceof PatinaError)) throw error;
    console.error(printable(error.message));
    return 1;
  }
}
