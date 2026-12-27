import { describe, expect, test } from "bun:test";
import { fromWorkingUnit, lookupUnit, toWorkingUnit, unitsFor } from "./units.ts";

// Known answers from NIST Special Publication 811 (2008), appendix B.8 and B.9.
// Values marked exact there are compared exactly; the rest to the digits NIST gives.
describe("conversion to working units", () => {
  test("lengths", () => {
    expect(toWorkingUnit(1, "in", "length")).toBe(25.4); // exact
    expect(toWorkingUnit(2, "m", "length")).toBe(2000);
    expect(toWorkingUnit(3, "cm", "length")).toBe(30);
    expect(toWorkingUnit(500, "µm", "length")).toBeCloseTo(0.5, 12);
    expect(toWorkingUnit(500, "um", "length")).toBeCloseTo(0.5, 12);
    expect(toWorkingUnit(1.5, "mm", "length")).toBe(1.5);
  });

  test("masses, in kg", () => {
    expect(toWorkingUnit(1, "lb", "mass")).toBe(0.45359237); // exact
    expect(toWorkingUnit(120, "g", "mass")).toBeCloseTo(0.12, 15);
    expect(toWorkingUnit(250, "mg", "mass")).toBeCloseTo(0.00025, 15);
    expect(toWorkingUnit(2, "kg", "mass")).toBe(2);
  });

  test("forces, in N", () => {
    expect(toWorkingUnit(1, "lbf", "force")).toBe(4.4482216152605); // exact
    expect(toWorkingUnit(1.5, "kN", "force")).toBe(1500);
  });

  test("stresses and pressures, in MPa", () => {
    expect(toWorkingUnit(1, "psi", "stress")).toBeCloseTo(6.894757e-3, 9); // 6.894757 E+03 Pa
    expect(toWorkingUnit(1, "ksi", "stress")).toBeCloseTo(6.894757, 6); // 6.894757 E+06 Pa
    expect(toWorkingUnit(1, "bar", "stress")).toBeCloseTo(0.1, 15); // 1.0 E+05 Pa, exact
    expect(toWorkingUnit(1, "GPa", "stress")).toBe(1000);
    expect(toWorkingUnit(250, "kPa", "stress")).toBeCloseTo(0.25, 15);
    expect(toWorkingUnit(1e6, "Pa", "stress")).toBeCloseTo(1, 15);
    expect(toWorkingUnit(7, "N/mm^2", "stress")).toBe(7);
    expect(toWorkingUnit(7, "N/mm²", "stress")).toBe(7);
  });

  test("angles, in degrees", () => {
    expect(toWorkingUnit(Math.PI, "rad", "angle")).toBeCloseTo(180, 12);
    expect(toWorkingUnit(45, "deg", "angle")).toBe(45);
  });

  test("stiffness, in N/mm", () => {
    expect(toWorkingUnit(1, "lbf/in", "stiffness")).toBeCloseTo(0.1751268, 7); // 1.751268 E+02 N/m
    expect(toWorkingUnit(1000, "N/m", "stiffness")).toBeCloseTo(1, 15);
    expect(toWorkingUnit(2, "kN/mm", "stiffness")).toBe(2000);
  });

  test("plain numbers have no unit", () => {
    expect(toWorkingUnit(2, "", "ratio")).toBe(2);
    expect(() => toWorkingUnit(2, "mm", "ratio")).toThrow();
  });

  test("converting back gives the original value", () => {
    for (const [unit, dimension] of [
      ["in", "length"],
      ["lb", "mass"],
      ["psi", "stress"],
      ["lbf", "force"],
      ["rad", "angle"],
      ["lbf/in", "stiffness"],
    ] as const) {
      expect(fromWorkingUnit(toWorkingUnit(3.7, unit, dimension), unit, dimension)).toBeCloseTo(3.7, 12);
    }
  });
});

describe("unit lookup", () => {
  test("a unit of another dimension is named as such", () => {
    const result = lookupUnit("mm", "mass");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problem).toContain("length");
      expect(result.fix).toContain("kg");
    }
  });

  test("units are case sensitive, with a suggestion", () => {
    const result = lookupUnit("Mpa", "stress");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fix).toBe('Did you mean "MPa"?');
  });

  test("an unknown unit lists the allowed ones when nothing is close", () => {
    const result = lookupUnit("furlongs", "length");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fix).toBe(`Use one of: ${unitsFor("length").join(", ")}.`);
  });

  test("conversion refuses a unit that doesn't fit", () => {
    expect(() => toWorkingUnit(1, "N", "length")).toThrow(/unit of force/);
  });
});
