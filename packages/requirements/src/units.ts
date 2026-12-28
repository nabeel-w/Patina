// Every unit conversion in this package happens here, so there is one place to check and test.
//
// µm is accepted with either the micro sign (U+00B5) or the Greek letter mu (U+03BC), which look the same.
//
// Values are converted to Patina's working units: mm, N, MPa and kg (see AGENTS.md), with angles
// in degrees and stiffness in N/mm. Factors are exact definitions, from NIST Special Publication
// 811 (2008), appendix B, unless a comment says otherwise.
import { didYouMean } from "./suggest.ts";

export type Dimension = "length" | "mass" | "force" | "stress" | "angle" | "stiffness" | "ratio";

/** The unit every value of a dimension is converted to. Ratios have no unit. */
export const workingUnits: Record<Dimension, string> = {
  length: "mm",
  mass: "kg",
  force: "N",
  stress: "MPa",
  angle: "deg",
  stiffness: "N/mm",
  ratio: "",
};

/** How to describe a dimension in an error message. */
export const dimensionNames: Record<Dimension, string> = {
  length: "a length",
  mass: "a mass",
  force: "a force",
  stress: "a stress or pressure",
  angle: "an angle",
  stiffness: "a stiffness",
  ratio: "a plain number",
};

const inch = 25.4; // mm, exact
const poundForce = 4.4482216152605; // N, exact
const pound = 0.45359237; // kg, exact

/** Multiply a value in the unit by this factor to get the working unit. */
const factors: Record<Exclude<Dimension, "ratio">, Record<string, number>> = {
  length: { µm: 1e-3, μm: 1e-3, um: 1e-3, mm: 1, cm: 10, m: 1000, in: inch },
  mass: { mg: 1e-6, g: 1e-3, kg: 1, lb: pound },
  force: { N: 1, kN: 1000, lbf: poundForce },
  stress: {
    Pa: 1e-6,
    kPa: 1e-3,
    MPa: 1,
    "N/mm^2": 1,
    "N/mm²": 1,
    GPa: 1000,
    bar: 0.1, // 1 bar = 100 kPa
    psi: poundForce / inch ** 2,
    ksi: (1000 * poundForce) / inch ** 2,
  },
  angle: { deg: 1, rad: 180 / Math.PI },
  stiffness: { "N/mm": 1, "kN/mm": 1000, "N/m": 1e-3, "lbf/in": poundForce / inch },
};

/** Units accepted for a dimension, in the order they are suggested. */
export function unitsFor(dimension: Dimension): string[] {
  return dimension === "ratio" ? [] : Object.keys(factors[dimension]);
}

export type UnitLookup = { ok: true; factor: number } | { ok: false; problem: string; fix: string };

/** Finds the factor that converts `unit` to the working unit of `dimension`, or explains why it can't. */
export function lookupUnit(unit: string, dimension: Dimension): UnitLookup {
  if (dimension === "ratio") {
    return {
      ok: false,
      problem: `"${unit}" was given as a unit, but this value is a plain number.`,
      fix: "Remove the unit.",
    };
  }
  // Not factors[dimension][unit], which would also find what every object has, such as "constructor".
  const factorIn = (it: Exclude<Dimension, "ratio">) =>
    Object.hasOwn(factors[it], unit) ? factors[it][unit] : undefined;
  const factor = factorIn(dimension);
  if (factor !== undefined) return { ok: true, factor };

  const allowed = unitsFor(dimension);
  const otherDimension = (Object.keys(factors) as Exclude<Dimension, "ratio">[]).find(
    (other) => factorIn(other) !== undefined,
  );
  if (otherDimension) {
    return {
      ok: false,
      problem: `"${unit}" is a unit of ${otherDimension}, but this value is ${dimensionNames[dimension]}.`,
      fix: `Use one of: ${allowed.join(", ")}.`,
    };
  }
  const suggestion = didYouMean(unit, allowed);
  return {
    ok: false,
    problem: `"${unit}" is not a unit Patina knows.`,
    fix: suggestion || `Use one of: ${allowed.join(", ")}.`,
  };
}

/** Converts a value to the working unit of its dimension. Throws if the unit doesn't fit, since callers should validate first. */
export function toWorkingUnit(value: number, unit: string, dimension: Dimension): number {
  if (dimension === "ratio") {
    if (unit !== "") throw new Error(`A plain number can't have the unit "${unit}".`);
    return value;
  }
  const found = lookupUnit(unit, dimension);
  if (!found.ok) throw new Error(`${found.problem} ${found.fix}`);
  return value * found.factor;
}

/** Converts a value in the working unit back to another unit of the same dimension. */
export function fromWorkingUnit(value: number, unit: string, dimension: Dimension): number {
  return value / toWorkingUnit(1, unit, dimension);
}
