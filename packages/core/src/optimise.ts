// The "patina optimise" command: looks for the lightest sizes that keep to every requirement, without any AI (#78).
//
// It only proposes. Nothing here writes a result, a version or params.json, and only a save gives a verdict (row 56 in
// docs/decisions.md). The journal sits in the project, where anything could write it, so it only saves builds: what is proposed is
// always built again in the same run.
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { passesFinely, shortfallOf } from "@patina/agent";
import { type Dimension, keyOf, type Point, search, snap, type Trial, type Tried } from "@patina/optimiser";
import type { FailureKind, Parameter, RequirementResult } from "@patina/protocol";
import { FINE_VOXEL_MM, isNeverDecided, isSimulated, SIMULATION_SPARE } from "@patina/requirements";
import { z } from "zod";
import { sayingWork } from "./agent-work.ts";
import { explain, interruptible, parseNumber, printable, runBuild, UsageError } from "./build.ts";
import { refuseLink } from "./last-build.ts";
import { readLimits, readStartVoxel } from "./project.ts";
import { describeLimit, describeResults } from "./requirements.ts";
import { approvalOf, ProjectVersions, type RunBuild } from "./versions.ts";
import { PatinaError } from "./worker.ts";

export const OPTIMISE_USAGE = `       patina optimise [--trials <n>] [--minutes <n>] [--limit <Name=from..to>] [--voxel <mm>] [--again]
                                       Look for the lightest sizes that keep to requirements.yaml, without any AI

  It tries other values of the model's parameters, 100 designs or 60 minutes unless you say otherwise, and builds the
  best again with fine voxels. It changes nothing: it gives you the command that saves what it found. Ctrl+C stops it,
  and the same command goes on from there. --limit is for a parameter that has no limits in the model, or narrower ones
  for this run, and Hole=4.5..4.5 holds one still. --again forgets the designs that were tried before`;

const FOLDER = join(".patina", "optimise");
export const JOURNAL = join(FOLDER, "journal.jsonl");

/** Row 56: how many designs are built again with fine voxels, and how often it searches on if none of them holds. */
export const MOST_CONFIRMED = 3;
/** What share of the designs may have been tried by the end of each round, so that some are left to search on with. */
const ROUNDS = [0.8, 0.9, 1];

/** A design has to be this much lighter than the present one to be worth proposing. */
const WORTH_IT = 1e-3;
/** For a check that passed or needs smaller voxels, and gives no number to say how much room there is. */
const ROOM_UNKNOWN = -0.05;
/** No size of the voxels would give an answer for this design. Worse than most answers. */
const NO_ANSWER = 2;
const MOST_TRIALS = 10_000;
/** After this many designs without an answer to the same requirement, trying more would only cost time. */
const MOST_UNANSWERED = 20;
/** How much more room a search leaves at most, after fine voxels showed that the larger ones flatter the design. */
const MOST_BIAS = 0.2;

/** Failures that a design's sizes can cause. Any other would only repeat itself. */
const OF_THE_SIZES: FailureKind[] = [
  "model_error",
  "crashed",
  "invalid_output",
  "missing_region",
  "invalid_fluids",
  "too_large",
  "timed_out",
  "out_of_memory",
];

/** How far the numbers are outside their limits, as a part of the limit, or how much room is left if it is negative. */
function overLimit({ requirement, values, because }: RequirementResult): number | undefined {
  if (requirement.count !== undefined || !values.length) return undefined;
  const spare = isSimulated(requirement.check) && because !== "undecided" ? SIMULATION_SPARE : 1;
  const over = values.flatMap((value, index) => {
    const [most, least] = [
      requirement.max?.[index] ?? requirement.max?.[0],
      requirement.min?.[index] ?? requirement.min?.[0],
    ];
    return [
      ...(most === undefined ? [] : [(value - most / spare) / (Math.abs(most) || 1)]),
      ...(least === undefined ? [] : [(least * spare - value) / (Math.abs(least) || 1)]),
    ];
  });
  return over.length ? Math.max(...over) : undefined;
}

/**
 * One result as the search sees it: zero or less if it is good enough to try with fine voxels, and more the further it is from that.
 * Only for choosing what to build next. What is proposed is judged by its results themselves, in `holds`.
 */
export function marginOf(result: RequirementResult): number {
  const { requirement, outcome, because, finerVoxelSizeMm, dependsOnVoxels } = result;
  const over = overLimit(result);
  if (outcome === "pass") return Math.min(over ?? ROOM_UNKNOWN, 0);
  if (outcome === "not_checked") return NO_ANSWER;
  if (outcome === "fail") return Math.max(shortfallOf(result), 0.01);
  // Its number has no doubt, but Patina can't pass or fail this check yet (row 54).
  if (because === "undecided") return over ?? NO_ANSWER;
  // Only smaller voxels can settle it, so what matters is on which side of the limit it seems to be. The number of an overhang
  // doesn't say that: it is also the angle of strips that are narrow enough to print.
  if (finerVoxelSizeMm !== undefined) return over !== undefined && requirement.check !== "overhang_angle" ? over : 0;
  if (because) return Math.max(shortfallOf(result), 0.01);
  // Whether it does can change with half a voxel, so it says nothing against the design. The number is still a good guess.
  if (dependsOnVoxels && over !== undefined) return over;
  return NO_ANSWER;
}

/** Whether a check of a design leaves nothing in doubt, except what Patina can't pass or fail for any part yet. */
export const holds = (checks: RequirementResult[]) =>
  checks.length > 0 &&
  checks.every(
    (it) =>
      it.voxelSizeMm <= FINE_VOXEL_MM &&
      (it.outcome === "pass" ||
        (it.outcome === "inconclusive" &&
          it.because === "undecided" &&
          isNeverDecided(it.requirement) &&
          (overLimit(it) ?? 1) <= 0)),
  );

const nameOf = ({ requirement: { check, load, repeats, region, fluid } }: RequirementResult) =>
  [
    check,
    load && `for "${load}"${repeats ? `, ${repeats} each time` : ""}`,
    region && `on ${region}`,
    fluid && `of ${fluid}`,
  ]
    .filter(Boolean)
    .join(" ");

type Limits = Record<string, { min: number; max: number }>;
type Values = Record<string, number>;

/** 1, 2 or 5 times a power of ten, so that values stay easy to read. */
function roundStep(most: number): number {
  const power = 10 ** Math.floor(Math.log10(most));
  return Number(((most / power >= 5 ? 5 : most / power >= 2 ? 2 : 1) * power).toPrecision(1));
}

/** The parameters to search over, and why each of the others stays as it is. */
export function spaceOf(
  parameters: Parameter[],
  limits: Limits,
  voxelSizeMm: number,
  onlyNamed = false,
): { names: string[]; space: Dimension[]; fixed: string[] } {
  for (const [name, { min, max }] of Object.entries(limits)) {
    const it = parameters.find((other) => other.name === name);
    if (!it)
      throw new UsageError(
        `The model has no parameter called "${name}". It has ${parameters.map((other) => other.name).join(", ") || "none"}.`,
      );
    if (min < (it.min ?? min) || max > (it.max ?? max))
      throw new UsageError(
        `--limit ${name} goes past the model's own limits, ${it.min ?? "none"} to ${it.max ?? "none"}. Stay inside them, or change them in the model.`,
      );
  }
  const [names, space, fixed]: [string[], Dimension[], string[]] = [[], [], []];
  for (const it of parameters) {
    if (onlyNamed && !Object.hasOwn(limits, it.name)) {
      fixed.push(`${it.name} stays ${it.value}, because nobody said that it may change.`);
      continue;
    }
    const [min, max] = [limits[it.name]?.min ?? it.min, limits[it.name]?.max ?? it.max];
    const as = `${it.name} stays ${it.value}`;
    if (min === undefined || max === undefined) {
      fixed.push(`${as}, because the model gives it no limits. To search over it: --limit ${it.name}=<from>..<to>`);
      continue;
    }
    const [low, high] = it.whole ? [Math.ceil(min), Math.floor(max)] : [min, max];
    if (limits[it.name] && (low > high || (low === high && low !== it.value)))
      throw new UsageError(
        `--limit ${it.name}=${min}..${max} would hold ${it.name} at another value than its present ${it.value}, or leaves none. To hold it still, use ${it.value}..${it.value}.`,
      );
    if (!(low < high)) {
      fixed.push(`${as}, because its limits leave no other value.`);
      continue;
    }
    names.push(it.name);
    space.push({
      min: low,
      max: high,
      start: Math.min(high, Math.max(low, it.value)),
      step: it.whole ? 1 : it.unit === "mm" ? voxelSizeMm : roundStep((high - low) / 50),
    });
  }
  return { names, space, fixed };
}

const Header = z.object({ format: z.literal(1), key: z.string() });
const Entry = z.object({
  values: z.array(z.number()),
  objective: z.number().positive().nullable(),
  margins: z.array(z.number()),
});

/** The designs that were tried, one line each, so that a run that was stopped can go on. */
class Journal {
  readonly known = new Map<string, Trial>();
  readonly #path: string;

  private constructor(path: string) {
    this.#path = path;
  }

  /** @param key What the designs depend on. If any of it changed, those tried before say nothing any more. */
  static async open(project: string, key: string, again: boolean): Promise<{ journal: Journal; changed: boolean }> {
    for (const part of [".patina", FOLDER, JOURNAL]) await refuseLink(join(project, part));
    await mkdir(join(project, FOLDER), { recursive: true });
    const journal = new Journal(join(project, JOURNAL));
    const lines = again
      ? []
      : (await readFile(journal.#path, "utf8").catch(() => "")).split("\n").filter((it) => it.trim() !== "");
    const parse = <T>(type: z.ZodType<T>, line: string | undefined): T | undefined => {
      try {
        return type.safeParse(JSON.parse(line ?? "")).data;
      } catch {
        return undefined;
      }
    };
    if (parse(Header, lines[0])?.key !== key) {
      await rm(journal.#path, { force: true });
      await writeFile(journal.#path, `${JSON.stringify({ format: 1, key })}\n`);
      return { journal, changed: lines.length > 1 };
    }
    for (const line of lines.slice(1)) {
      // One that was cut off is tried again.
      const entry = parse(Entry, line);
      if (entry)
        journal.known.set(keyOf(entry.values), { objective: entry.objective ?? undefined, margins: entry.margins });
    }
    // The next line must not be added to half of one.
    await appendFile(journal.#path, "\n");
    return { journal, changed: false };
  }

  async add(point: Point, trial: Trial): Promise<void> {
    this.known.set(keyOf(point), trial);
    const entry: z.infer<typeof Entry> = {
      values: [...point],
      objective: trial.objective ?? null,
      margins: [...trial.margins],
    };
    await appendFile(this.#path, `${JSON.stringify(entry)}\n`);
  }
}

/** What a build gives, or why the design's sizes kept it from giving anything. Any other error goes on. */
const unlessSizes = <T>(built: Promise<T>): Promise<T | PatinaError> =>
  built.catch((error) => {
    const kind = error instanceof PatinaError ? error.details?.kind : undefined;
    if (!kind || !OF_THE_SIZES.includes(kind)) throw error;
    return error as PatinaError;
  });

const howToGoOn = (again: boolean) =>
  again ? "The same command without --again goes on from here." : "The same command goes on from here.";

/** The person stopped it. */
class Interrupted extends Error {}

export interface OptimiseOptions {
  trials: number;
  minutes: number;
  limits: Limits;
  voxelSizeMm: number;
  /** A size that the user chose is used as it is. */
  exactVoxelSize: boolean;
  again: boolean;
  /** Whether a size that `limits` doesn't name stays as it is, for a person who chose from a list that may be older than the model. */
  onlyNamed?: boolean;
  /** Values to start from in place of those in params.json, such as sliders that were moved. */
  parameters?: Values;
}

/** What it is doing, for whoever shows it in other words than `say`. */
export interface Watching {
  /** Building the present design, trying others, or building the best again with fine voxels. */
  onPhase?: (phase: "present" | "search" | "confirm") => void;
  /** Each design that it tried, once, also those that it knew from before. */
  onTrial?: (trial: { values: Values; volumeMm3: number | undefined; missing: string[] }) => void;
  now?: () => number;
}

/** Why it found nothing, with the requirements that it is about. */
export interface Ended {
  why: "unanswered" | "not_lighter" | "fell_short" | "none_good";
  requirements: string[];
  /** Why the last one that fell short couldn't even be built, in the build's own words. */
  problem?: string;
  /** Whether the time was over, or as many designs were tried as it may, so that it could go on. */
  timeUp: boolean;
  mayGoOn: boolean;
}

/** What came of it. The words "pass" and "passed" belong to a saved version, so none of these has them. */
export type Optimised = {
  kind: "confirmed" | "candidate" | "nothing" | "stopped";
  /** Every parameter's value now, and in the design that it proposes, for the first two. */
  present?: Values;
  values?: Values;
  /** The results of the build that confirmed it. */
  checks?: RequirementResult[];
  voxelSizeMm?: number;
  /** Of the present design and the proposed one, both built with fine voxels in this run. */
  volumeMm3?: { from: number; to: number };
  /** Whether the present design was good enough itself. If not, a heavier one is worth proposing too. */
  presentHolds?: boolean;
  tried: number;
  /** For "nothing". */
  ended?: Ended;
  requirementsSha256: string;
};

export class NothingToSearch extends PatinaError {}

export async function optimise(
  project: ProjectVersions,
  options: OptimiseOptions,
  build: RunBuild,
  say: (line: string) => void,
  signal: AbortSignal,
  { onPhase = () => {}, onTrial = () => {}, now = () => performance.now() }: Watching = {},
): Promise<Optimised> {
  const until = now() + options.minutes * 60_000;
  const check = async (voxelSizeMm: number, parameters: Values, refine?: (message: string) => void) => {
    const result = await project
      .check({ voxelSizeMm, parameters, refine, signal, isTrial: true }, build)
      .catch((error) => {
        throw signal.aborted ? new Interrupted() : error;
      });
    if (signal.aborted) throw new Interrupted();
    return result;
  };

  let tried = 0;
  let requirementsSha256 = "";
  try {
    say(`Checking the design as it is now, with ${options.voxelSizeMm} mm voxels…`);
    onPhase("present");
    const base = options.parameters ?? {};
    let present = await check(options.voxelSizeMm, base);
    requirementsSha256 = present.requirementsSha256;
    // Such as a stress in a wall of only a few voxels. A search that can't see it would find only designs that are too weak.
    const unseen = (checks: RequirementResult[]) => checks.filter((it) => marginOf(it) === NO_ANSWER).length;
    if (!options.exactVoxelSize && options.voxelSizeMm > FINE_VOXEL_MM && unseen(present.checks)) {
      say(`Some requirements have no answer yet, so it checks again with ${FINE_VOXEL_MM} mm voxels…`);
      const finer = await unlessSizes(check(FINE_VOXEL_MM, base));
      if (!(finer instanceof PatinaError) && unseen(finer.checks) < unseen(present.checks)) present = finer;
    }
    const { voxelSizeMm, modelSha256 } = present;
    const { names, space, fixed } = spaceOf(present.parameters, options.limits, voxelSizeMm, options.onlyNamed);
    for (const line of fixed) say(line);
    if (!space.length)
      throw new NothingToSearch({
        message:
          "There is nothing to search over: the model has no parameter with limits. Mark one with [Param(…, Min = …, Max = …)], or give its limits with --limit.",
      });
    for (const it of present.checks)
      if (it.outcome !== "pass" && it.outcome !== "fail" && marginOf(it) === NO_ANSWER)
        say(
          `${nameOf(it)} has no answer for the present design, and the search skips every design where that stays so. ${it.explanation}`,
        );

    const all = Object.fromEntries(present.parameters.map((it) => [it.name, it.value]));
    const valuesOf = (point: Point): Values => ({
      ...all,
      ...Object.fromEntries(names.map((name, index) => [name, point[index] as number])),
    });
    // Everything that a trial's numbers depend on.
    const key = JSON.stringify({
      modelSha256,
      requirementsSha256,
      voxelSizeMm,
      fixed: Object.entries(all).filter(([name]) => !names.includes(name)),
      space: space.map((it, index) => [names[index], it]),
      // A design that ran out of time may not with more of it.
      limits: readLimits(join(project.folder, "model")),
      versions: [present.workerVersion, present.picogkVersion],
    });
    const { journal, changed } = await Journal.open(project.folder, key, options.again);
    if (changed)
      say(
        "The model, the requirements or the settings changed since the last search, so it starts from the beginning.",
      );
    if (journal.known.size) say(`Going on from the ${journal.known.size} designs that were tried before.`);

    const trialOf = (it: { volumeMm3: number; checks: RequirementResult[] }): Trial => ({
      objective: it.volumeMm3,
      margins: it.checks.map(marginOf),
    });
    const isPresent = names.every((name, index) => space[index]?.start === all[name]);
    const start = snap(
      space,
      space.map((it) => it.start),
    );
    const presentTrial = trialOf(present);
    // Built in this very run, so it counts more than what the journal says.
    if (isPresent) journal.known.set(keyOf(start), presentTrial);
    const count = present.checks.length;
    /** What fine voxels said of a design, which counts more than what the search saw. */
    const corrected = new Map<string, Trial>();
    const bias = new Array<number>(count).fill(0);

    /** A build of the design with these values, or why its sizes don't allow one. */
    const buildOf = async (size: number, values: Values, refine?: (message: string) => void) => {
      const result = await unlessSizes(check(size, values, refine));
      if (
        !(result instanceof PatinaError) &&
        (result.modelSha256 !== modelSha256 || result.requirementsSha256 !== requirementsSha256)
      )
        throw new PatinaError({
          message: "The model or the requirements changed during the search, so it stopped. Start it again.",
        });
      return result;
    };
    const measure = async (point: Point): Promise<Trial> => {
      const result = await buildOf(voxelSizeMm, valuesOf(point));
      return result instanceof PatinaError ? { objective: undefined, margins: [] } : trialOf(result);
    };

    const fineVoxelSizeMm = Math.min(voxelSizeMm, FINE_VOXEL_MM);
    /** The present design's volume with each voxel size, because each measures a little differently. */
    const presentVolumes = new Map([[present.voxelSizeMm, present.volumeMm3]]);
    const presentVolumeAt = async (size: number): Promise<number> => {
      const known = presentVolumes.get(size);
      if (known !== undefined) return known;
      const result = await buildOf(size, all);
      // If it can't be built with these, the nearest that there is.
      const volume = result instanceof PatinaError ? ([...presentVolumes.values()].at(-1) as number) : result.volumeMm3;
      presentVolumes.set(size, volume);
      return volume;
    };
    let fellShort = 0;
    const shortOf = new Set<string>();
    let unbuilt: string | undefined;
    /** Keeps what fine voxels said of a design that looked good, so that no later round takes it for good again. */
    const learnFrom = (point: Point, result: { volumeMm3: number; checks: RequirementResult[] }) => {
      fellShort++;
      const fine = result.checks.map((it) => (holds([it]) ? Math.min(marginOf(it), 0) : Math.max(marginOf(it), 0.01)));
      say(`      ${describe({ objective: result.volumeMm3, margins: fine }, point)}`);
      for (const [index, it] of result.checks.entries())
        if ((fine[index] as number) > 0) {
          say(`        ${nameOf(it)}: ${it.explanation}`);
          shortOf.add(nameOf(it));
        }
      // Its neighbours would be flattered as much, so the next search leaves that much more room.
      const coarse = journal.known.get(keyOf(point))?.margins ?? [];
      corrected.set(keyOf(point), { objective: result.volumeMm3, margins: fine });
      fine.forEach((margin, index) => {
        const before = coarse[index] ?? 0;
        // Only by how far the number itself moved. A doubt about it says nothing about that.
        const after = overLimit(result.checks[index] as RequirementResult);
        if (margin > 0 && before !== 0 && before !== ROOM_UNKNOWN && after !== undefined)
          bias[index] = Math.min(Math.max(bias[index] as number, after - before), MOST_BIAS);
      });
    };
    /**
     * Whether the present design holds itself, judged with fine voxels as every other is, once there is one to compare. It stays
     * undefined if it couldn't be built with them: that says nothing against it, so only something lighter is worth proposing.
     */
    let presentHolds: boolean | undefined;
    let isPresentJudged = false;
    const judgePresent = async () => {
      if (present.checks.some((it) => it.outcome === "fail")) return false;
      const result = await buildOf(fineVoxelSizeMm, all, () => {});
      if (result instanceof PatinaError) {
        say(`      The design as it is now couldn't be built with these: ${result.message}`);
        return undefined;
      }
      presentVolumes.set(result.voxelSizeMm, result.volumeMm3);
      const isGood = holds(result.checks);
      if (!isGood && isPresent) learnFrom(start, result);
      return isGood;
    };
    // Limits for this run that leave the present design out ask for the lightest inside them, whatever that weighs.
    const isLighter = (volumeMm3: number | undefined, than: number) =>
      volumeMm3 !== undefined && (presentHolds === false || !isPresent || volumeMm3 < than * (1 - WORTH_IT));

    const missingIn = (trial: Trial) => [
      ...new Set(present.checks.filter((_, index) => (trial.margins[index] ?? 0) > 0).map(nameOf)),
    ];
    const describe = (trial: Trial, point: Point) => {
      const broken = missingIn(trial);
      const what =
        trial.objective === undefined
          ? "couldn't be built or measured"
          : broken.length
            ? `not good enough: ${broken.join(", ")}`
            : "looks good";
      const size = trial.objective === undefined ? "" : `  ${(trial.objective / 1000).toFixed(2)} cm³`;
      return `${names.map((name, index) => `${name}=${point[index]}`).join(" ")}${size}  ${what}`;
    };

    let shown = 0;
    const told = new Set<string>();
    /** How many designs missed each requirement, for a search that finds nothing. */
    const missed = new Map<string, number>();
    /** The requirements that no design had an answer to, while there were enough designs to tell. */
    let unanswered: Set<number> | undefined;
    const measured = new Set<string>();
    const isHopeless = () => measured.size >= MOST_UNANSWERED && !!unanswered?.size;
    const evaluate = async (point: Point): Promise<Trial> => {
      const id = keyOf(point);
      let trial = corrected.get(id) ?? journal.known.get(id);
      // A line that somebody else wrote could have any number of margins.
      if (!trial || (trial.objective !== undefined && trial.margins.length !== count)) {
        trial = await measure(point);
        await journal.add(point, trial);
        say(`${String(++shown).padStart(4)}  ${describe(trial, point)}`);
      }
      if (trial.objective !== undefined) {
        const { margins } = trial;
        const open = [...(unanswered ?? margins.keys())].filter((index) => margins[index] === NO_ANSWER);
        unanswered = new Set(open);
        measured.add(id);
      }
      if (!told.has(id)) {
        told.add(id);
        const missing = missingIn(trial);
        for (const name of missing) missed.set(name, (missed.get(name) ?? 0) + 1);
        onTrial({ values: valuesOf(point), volumeMm3: trial.objective, missing });
      }
      if (corrected.has(id) || trial.objective === undefined) return trial;
      return { ...trial, margins: trial.margins.map((it, index) => it + (bias[index] as number)) };
    };

    let found: { tried: Tried[]; settled: boolean } = { tried: [], settled: false };
    let heldButNotLighter = 0;
    let unansweredNames: string[] = [];
    for (const [round, share] of ROUNDS.entries()) {
      onPhase("search");
      found = await search(space, evaluate, {
        trials: Math.max(1, Math.round(options.trials * share)),
        seed: 1,
        stopped: () => signal.aborted || now() > until || isHopeless(),
      });
      tried = found.tried.length;
      if (signal.aborted) throw new Interrupted();
      const good = found.tried.filter((it) => it.violation === 0);
      const before = fellShort;
      if (good.length && !isPresentJudged) {
        say(`Checking the design as it is now with ${fineVoxelSizeMm} mm voxels or smaller, to compare with…`);
        onPhase("present");
        isPresentJudged = true;
        presentHolds = await judgePresent();
      }
      const best = good
        .filter((it) => isLighter(it.objective, present.volumeMm3) && !corrected.has(keyOf(it.point)))
        // Judged already, just above.
        .filter((it) => !isPresent || keyOf(it.point) !== keyOf(start))
        .sort((a, b) => (a.objective as number) - (b.objective as number))
        .slice(0, MOST_CONFIRMED);
      if (isHopeless()) {
        const names = [...(unanswered ?? [])].map((index) => nameOf(present.checks[index] as RequirementResult));
        unansweredNames = [...new Set(names)];
        say(
          `It stopped early: none of the ${measured.size} designs so far had an answer for ${unansweredNames.join(", ")}, so no size seems to help. Change the shape, or ask whether that requirement is right. patina check says more.`,
        );
        break;
      }
      // Nothing to build again yet, so the rest of the designs may be tried too. That also goes for a search that ended by itself, if
      // the design it took for the best has just turned out not to be good.
      if (!best.length && (!found.settled || fellShort > before) && now() <= until) continue;
      if (!best.length) break;
      say(
        `${round ? "Now" : `Tried ${tried} designs. Now`} building the ${best.length === 1 ? "lightest" : `${best.length} lightest`} again, with ${Math.min(voxelSizeMm, FINE_VOXEL_MM)} mm voxels or smaller, until one holds…`,
      );
      onPhase("confirm");
      for (const it of best) {
        const values = valuesOf(it.point);
        const result = await buildOf(fineVoxelSizeMm, values, (message) => say(`      ${message}`));
        if (result instanceof PatinaError) {
          const trial: Trial = { objective: undefined, margins: [] };
          say(`      ${describe(trial, it.point)}: ${result.message}`);
          corrected.set(keyOf(it.point), trial);
          fellShort++;
          unbuilt = result.message;
          continue;
        }
        if (holds(result.checks)) {
          // Not from the journal, which anything could have written.
          const from = await presentVolumeAt(result.voxelSizeMm);
          if (isLighter(result.volumeMm3, from))
            return {
              kind: passesFinely(result.checks, result.voxelSizeMm) ? "confirmed" : "candidate",
              present: all,
              values,
              checks: result.checks,
              voxelSizeMm: result.voxelSizeMm,
              volumeMm3: { from, to: result.volumeMm3 },
              ...(presentHolds === undefined ? {} : { presentHolds }),
              tried,
              requirementsSha256,
            };
          const trial: Trial = {
            objective: result.volumeMm3,
            margins: result.checks.map((other) => Math.min(marginOf(other), 0)),
          };
          say(`      ${describe(trial, it.point)}, but it isn't lighter than the design as it is now`);
          corrected.set(keyOf(it.point), trial);
          heldButNotLighter++;
          continue;
        }
        learnFrom(it.point, result);
      }
      if (now() > until) break;
    }
    if (heldButNotLighter)
      say("The best designs that hold with fine voxels aren't lighter than the design as it is now.");
    else if (fellShort) say("None of the designs that looked good held with fine voxels.");
    const more = Math.min(options.trials * 3, MOST_TRIALS);
    if (now() > until) say(`The ${options.minutes} minutes are over. ${howToGoOn(options.again)}`);
    else if (!found.settled && !isHopeless() && more > options.trials)
      say(`It tried as many designs as it may. More of them would go on from here: --trials ${more}`);
    const ended: Ended = {
      timeUp: now() > until,
      mayGoOn: !found.settled && !isHopeless(),
      ...(isHopeless()
        ? { why: "unanswered", requirements: unansweredNames }
        : heldButNotLighter
          ? { why: "not_lighter", requirements: [] }
          : fellShort
            ? { why: "fell_short", requirements: [...shortOf], ...(unbuilt === undefined ? {} : { problem: unbuilt }) }
            : found.tried.some((it) => it.violation === 0)
              ? { why: "not_lighter", requirements: [] }
              : {
                  why: "none_good",
                  requirements: [...missed].sort((a, b) => b[1] - a[1]).map(([name]) => name),
                }),
    };
    return { kind: "nothing", ended, tried, requirementsSha256 };
  } catch (error) {
    if (error instanceof Interrupted) return { kind: "stopped", tried, requirementsSha256 };
    throw error;
  }
}

export function parseOptimise(args: string[]): OptimiseOptions & { project: string } {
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
    throw new UsageError("--trials must be a whole number from 2 to 10000.");
  const minutes = parseNumber(values.minutes, "--minutes");
  if (!(minutes > 0)) throw new UsageError("--minutes must be more than 0.");
  const voxelSizeMm = values.voxel === undefined ? readStartVoxel(project) : parseNumber(values.voxel, "--voxel");
  if (!(voxelSizeMm > 0)) throw new UsageError("--voxel must be more than 0.");
  const limits: Limits = {};
  for (const text of values.limit) {
    const [, name, from, to] = /^([^=]+)=(.+?)\.\.(.+)$/.exec(text) ?? [];
    if (!name || from === undefined || to === undefined)
      throw new UsageError(`--limit needs Name=from..to, such as Width=10..40, not "${text}".`);
    if (Object.hasOwn(limits, name)) throw new UsageError(`--limit ${name} is given twice.`);
    const [min, max] = [parseNumber(from, `--limit ${name}`), parseNumber(to, `--limit ${name}`)];
    if (min > max) throw new UsageError(`--limit ${name} goes from ${min} to ${max}. Put the smaller one first.`);
    limits[name] = { min, max };
  }
  return {
    project,
    trials,
    minutes,
    limits,
    voxelSizeMm,
    exactVoxelSize: values.voxel !== undefined,
    again: values.again,
  };
}

const parse = (args: string[]) =>
  parseArgs({
    args,
    options: {
      project: { type: "string", default: "." },
      trials: { type: "string", default: "100" },
      minutes: { type: "string", default: "60" },
      limit: { type: "string", multiple: true, default: [] },
      voxel: { type: "string" },
      again: { type: "boolean", default: false },
    },
  });

/** The requirements that didn't pass, with what they ask for. */
export const namesOpen = (checks: RequirementResult[]) =>
  checks
    .filter((it) => it.outcome !== "pass")
    .map((it) => [nameOf(it), describeLimit(it.requirement)].filter(Boolean).join(", "));

/**
 * For the shell that the person pastes it into, which must read it as one word and nothing else. On Windows that can be PowerShell or
 * the older command line, and no quotes are safe in both, so a path that either could read as more than a name gives nothing.
 */
export function quoted(path: string, windows = process.platform === "win32"): string | undefined {
  if (!windows) return `'${path.replaceAll("'", "'\\''")}'`;
  return /[$`%!"\u201c-\u201e]|\\$/.test(path) ? undefined : `"${path}"`;
}

/** What it found, and what the person can do with it. It never says that a design passed. */
export function describeOptimised(it: Optimised, project: string, again = false): string {
  if (it.kind === "stopped") return `Stopped. ${howToGoOn(again)}`;
  if (it.kind === "nothing" || !it.values || !it.checks || !it.volumeMm3)
    return `Nothing lighter found that keeps to every requirement, among ${it.tried} designs. The model wasn't changed. The lines above say what was missing. Other limits for the sizes, or another shape, may help.`;
  const { present = {}, volumeMm3 } = it;
  const { from, to } = volumeMm3;
  const changed = Object.entries(it.values).filter(([name, value]) => present[name] !== value);
  const folder = quoted(project);
  const isHere = resolve(project) === process.cwd();
  const where = isHere || folder === undefined ? "" : ` --project ${folder}`;
  const names = changed.map(([name, value]) => ` --param ${name}=${value}`).join("");
  return [
    describeResults(it.checks),
    "",
    ...changed.map(([name, value]) => `${name.padEnd(12)}  ${present[name]} → ${value}`),
    `${"Volume".padEnd(12)}  ${(from / 1000).toFixed(2)} → ${(to / 1000).toFixed(2)} cm³ (${to > from ? "+" : ""}${((to / from - 1) * 100).toFixed(1)}%)`,
    ...(it.presentHolds === false
      ? ["The design as it is now isn't good enough itself, so this one may be heavier."]
      : it.presentHolds === undefined
        ? [
            "The design as it is now couldn't be built with fine voxels, so it isn't known whether it is good enough itself.",
          ]
        : []),
    "",
    it.kind === "confirmed"
      ? `Confirmed with ${it.voxelSizeMm} mm voxels. It isn't a result until you save it:`
      : `A candidate, not confirmed. Nothing fails, but Patina can't pass or fail these for any part yet: ${namesOpen(it.checks).join("; ")}. To save it:`,
    `  patina save --voxel ${it.voxelSizeMm}${names}${where}`,
    ...(isHere || folder !== undefined
      ? []
      : [
          "Run that in the project's own folder, because its name has characters that a shell could take for a command.",
        ]),
    "",
    "It knows only the requirements. If one of these sizes has to stay for another reason, such as a hole for a screw that you " +
      `have, hold it still and search again: --limit ${changed[0]?.[0] ?? "Name"}=${present[changed[0]?.[0] ?? ""] ?? "4"}..${present[changed[0]?.[0] ?? ""] ?? "4"}`,
  ].join("\n");
}

/** Returns the exit code: 0 when it proposes something, 1 when it doesn't. */
export async function runOptimise(args: string[]): Promise<number> {
  const options = parseOptimise(args);
  const project = new ProjectVersions(options.project);
  let modelPath = "The model";
  try {
    modelPath = (await project.currentModel()).path;
    const say = (line: string) => console.error(printable(line));
    const found = await interruptible((signal) =>
      sayingWork(options.project, "optimise", options.voxelSizeMm, (size) => {
        const build: RunBuild = (params) => {
          size(params.voxelSizeMm);
          return runBuild(params, signal, () => {});
        };
        return optimise(project, options, build, say, signal);
      }),
    );
    console.log(printable(`\n${describeOptimised(found, options.project, options.again)}`));
    if (found.values) {
      const state = await approvalOf(options.project);
      if (state.state !== "approved" || state.hash !== found.requirementsSha256)
        console.log(
          "\nrequirements.yaml has changed since it was last approved in Patina, or was never approved, so no version " +
            "can pass with it. Approve it in Patina's desktop app.",
        );
    }
    return found.values ? 0 : 1;
  } catch (error) {
    if (!(error instanceof PatinaError)) throw error;
    console.error(explain(error, modelPath));
    return 1;
  }
}
