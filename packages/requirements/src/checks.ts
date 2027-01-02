// The checks a requirements file may name, and what a valid limit looks like for each.
//
// This lists what the file format accepts. It does not mean the check is built: see
// docs/verification.md and docs/simulation.md for what each check measures and when it is planned.
import { ABSOLUTE_ZERO_C, type Dimension } from "./units.ts";

export interface Bound {
  /** Smallest sensible limit, in the working unit. */
  lowest?: number;
  /** Whether a limit equal to `lowest` is allowed. */
  lowestAllowed?: boolean;
  /** Largest sensible limit, in the working unit. */
  highest?: number;
  /** Why a limit outside the range can't be met, for the error message. */
  reason: string;
  /** Why a limit that is too low says nothing at all, if every part would meet it. */
  uselessBelow?: string;
}

export interface CheckDefinition {
  /** What it measures, in plain words. */
  description: string;
  /** Dimension of its limits. `undefined` means the check takes no limit: it passes or fails on its own. */
  dimension?: Dimension;
  /** Whether a limit is a single number or one per axis (x, y, z). */
  shape?: "number" | "vector";
  /** Which limits may be given. */
  limits: ("min" | "max")[];
  /** Range every limit must fall in. */
  bound?: Bound;
  /** Whether the check needs a named load case, may take one, or must not have one. */
  load: "required" | "none";
  /** Whether the check needs the file's `heat` list, which says where heat goes in and out. */
  heat?: boolean;
  /**
   * Whether it needs the file's `fluids` list, with what flows, how much and how warm it enters: "one" for a check of the
   * fluid that the requirement names, and "both" for the heat between the only two.
   */
  flow?: "one" | "both";
  /** The fewest fluids that the file's `fluids` list needs, for a check of where they go. What flows doesn't matter to it. */
  fluids?: 1 | 2;
  /** Whether it needs the file's `supports` list although it has no load, because it asks how the held part moves by itself. */
  supports?: boolean;
  /** Whether it is about a load that comes and goes. It then needs `repeats`, and the file's `fatigue` entry. */
  repeated?: boolean;
  /** Whether it can't pass yet, whatever the part is like, although the maintainer lets it fail or show a number (docs/decisions.md). */
  neverPasses?: boolean;
  /** Whether the check can be limited to one named region. */
  region: boolean;
  /**
   * Whether it says how many there must be, each between its two limits. It then needs a count and both limits, and may
   * be listed again for another size.
   */
  counted?: boolean;
  /** Whether it lets short flat strips pass, up to `strip_mm` and `bridge_mm` wide. */
  flatStrips?: boolean;
  /** Whether it measures from one region to another: it then needs `region`, `from` and `along`. */
  between?: boolean;
}

/**
 * How wide a flat strip may be when the file doesn't say, in mm: held up at all, and held up on two opposite sides. Copied
 * from worker/src/Patina.Checks/Printing/printing.yaml, which has their sources. A test compares them.
 */
export const FLAT_STRIP_DEFAULTS = { stripMm: 0.5, bridgeMm: 2 };

/**
 * Whether the worker simulates this check. Such a result is often inconclusive for good reasons, such as a stress that is highest
 * beside a sharp corner. docs/verification.md says when one can pass or fail.
 */
export const isSimulated = (check: string): boolean =>
  checks[check]?.load === "required" || checks[check]?.heat === true || checks[check]?.supports === true;

/** How many times worse a simulated number may be and still pass. A copy of Spare in SimulationChecks.cs, which a test compares. */
export const SIMULATION_SPARE = 1.1;

/**
 * Whether Patina can't pass this requirement yet, whatever the part is like, although it accepts it: any temperature, any flow,
 * buckling, fatigue, and any stress or movement under a load that counts the temperatures. Of these only buckling may fail.
 */
export const isNeverDecided = ({ check, heated }: { check: string; heated?: boolean | undefined }): boolean =>
  heated === true ||
  checks[check]?.heat === true ||
  checks[check]?.flow !== undefined ||
  checks[check]?.neverPasses === true;

type Numbered = {
  requirement: { check: string; heated?: boolean | undefined; min?: number[] | undefined; max?: number[] | undefined };
  outcome: string;
  values: number[];
  because?: string | undefined;
};

/**
 * How the number of a check that Patina can't pass or fail yet compares with its limit. "doubted" means that Patina has a doubt about
 * the number, so that it is never held against the limit. Undefined for any other result. For advice and for reading only: it never
 * changes a result (decision 54).
 */
export function comparedUndecided({
  requirement,
  outcome,
  values,
  because,
}: Numbered): "within" | "misses" | "doubted" | undefined {
  const isSure = because === "undecided";
  if (outcome !== "inconclusive" || !(isSure || isNeverDecided(requirement)) || !values.length) return undefined;
  // A buckling factor just below its limit is too close to call a fail, but it is on the wrong side.
  if (!isSure && because !== "close") return "doubted";
  const { min, max } = requirement;
  const isOutside = (value: number, index: number) =>
    value > (max?.[index] ?? max?.[0] ?? Infinity) || value < (min?.[index] ?? min?.[0] ?? -Infinity);
  return values.some(isOutside) ? "misses" : "within";
}

/** Short to read, but always on the same side of its limits as the real number. */
export function shortNumber(value: number, limits: number[] = []): number {
  const isSame = (short: number) => limits.every((it) => Math.sign(short - it) === Math.sign(value - it));
  const whole = Math.trunc(Math.abs(value)).toString().length;
  const shorts = [Math.max(3, whole), 5, 7, 9].map((digits) => Number(value.toPrecision(digits)));
  return shorts.find(isSame) ?? value;
}

const positive: Bound = { lowest: 0, lowestAllowed: false, reason: "it must be greater than zero" };

export const checks: Record<string, CheckDefinition> = {
  mass: {
    description: "Mass of the part, from its volume and the material's density",
    dimension: "mass",
    shape: "number",
    limits: ["min", "max"],
    bound: positive,
    load: "none",
    region: false,
  },
  size: {
    description: "Bounding box of the part, along x, y and z",
    dimension: "length",
    shape: "vector",
    limits: ["max"],
    bound: positive,
    load: "none",
    region: false,
  },
  single_body: {
    description: "The part is one connected piece",
    limits: [],
    load: "none",
    region: false,
  },
  min_wall: {
    description: "Thinnest solid wall",
    dimension: "length",
    shape: "number",
    limits: ["min"],
    bound: positive,
    load: "none",
    region: true,
  },
  min_gap: {
    description: "Narrowest gap or channel",
    dimension: "length",
    shape: "number",
    limits: ["min"],
    bound: positive,
    load: "none",
    region: true,
  },
  through_holes: {
    description: "Round holes that go right through, at least this many, each with a diameter between min and max",
    dimension: "length",
    shape: "number",
    limits: ["min", "max"],
    bound: positive,
    load: "none",
    region: false,
    counted: true,
  },
  distance: {
    description: "How far the middle of one region is from the middle of another, along x, y or z",
    dimension: "length",
    shape: "number",
    limits: ["min", "max"],
    bound: positive,
    load: "none",
    region: true,
    between: true,
  },
  overhang_angle: {
    description: "Smallest angle between a downward-facing surface and the build plate",
    dimension: "angle",
    shape: "number",
    limits: ["min"],
    bound: {
      lowest: 0,
      lowestAllowed: false,
      highest: 90,
      reason: "an angle to the build plate is at most 90 deg, an upright wall",
      uselessBelow: "even a level ceiling is at 0 deg, so every part would meet it. Use an angle over 0",
    },
    load: "none",
    region: false,
    flatStrips: true,
  },
  trapped_powder: {
    description: "No empty space is sealed inside the part",
    limits: [],
    load: "none",
    region: false,
  },
  separate_fluids: {
    description:
      "No fluid leaks into another or out of the part, and each gets from its inlet to its outlet without a blocked channel",
    limits: [],
    load: "none",
    fluids: 1,
    region: false,
  },
  min_fluid_wall: {
    description: "Thinnest solid wall between two fluids, and where it is",
    dimension: "length",
    shape: "number",
    limits: ["min"],
    bound: positive,
    load: "none",
    fluids: 2,
    region: false,
  },
  safety_factor: {
    description: "Yield strength divided by the peak von Mises stress, for one load case",
    dimension: "ratio",
    shape: "number",
    limits: ["min"],
    bound: {
      lowest: 1,
      lowestAllowed: true,
      reason: "a safety factor below 1 allows the part to yield under the load",
    },
    load: "required",
    region: false,
  },
  max_stress: {
    description: "Peak von Mises stress, for one load case",
    dimension: "stress",
    shape: "number",
    limits: ["max"],
    bound: positive,
    load: "required",
    region: true,
  },
  deflection: {
    description: "Largest movement, overall or of one region, for one load case",
    dimension: "length",
    shape: "number",
    limits: ["max"],
    bound: positive,
    load: "required",
    region: true,
  },
  stiffness: {
    description: "Load divided by the movement of the loaded region, for one load case",
    dimension: "stiffness",
    shape: "number",
    limits: ["min"],
    bound: positive,
    load: "required",
    region: false,
  },
  buckling_factor: {
    description: "How many times a load can grow before the part bends away sideways, for one load case",
    dimension: "ratio",
    shape: "number",
    limits: ["min"],
    bound: { lowest: 1, lowestAllowed: true, reason: "with a factor below 1 the part gives way under the load itself" },
    load: "required",
    neverPasses: true,
    region: false,
  },
  fatigue_factor: {
    description:
      "How many times larger a load that comes and goes could be before it reaches the fatigue strength in the file, for one load case",
    dimension: "ratio",
    shape: "number",
    limits: ["min"],
    bound: { lowest: 1, lowestAllowed: true, reason: "a factor below 1 is already over the fatigue strength" },
    load: "required",
    repeated: true,
    neverPasses: true,
    region: false,
  },
  min_frequency: {
    description: "Lowest frequency at which the held part shakes by itself, with what it carries",
    dimension: "frequency",
    shape: "number",
    limits: ["min"],
    bound: positive,
    load: "none",
    supports: true,
    region: false,
  },
  max_temperature: {
    description: "Highest temperature, overall or of one region, once the heat in the file no longer changes it",
    dimension: "temperature",
    shape: "number",
    limits: ["max"],
    bound: {
      lowest: ABSOLUTE_ZERO_C,
      lowestAllowed: false,
      reason: "nothing is colder than absolute zero, -273.15 degC",
    },
    load: "none",
    heat: true,
    region: true,
  },
  pressure_drop: {
    description: "Pressure that one fluid loses on its way through the part",
    dimension: "pressure",
    shape: "number",
    limits: ["max"],
    bound: positive,
    load: "none",
    flow: "one",
    region: false,
  },
  heat_transfer: {
    description: "Heat that goes from the warmer of the two fluids to the colder one, in the whole part",
    dimension: "power",
    shape: "number",
    limits: ["min"],
    bound: positive,
    load: "none",
    flow: "both",
    region: false,
  },
};
