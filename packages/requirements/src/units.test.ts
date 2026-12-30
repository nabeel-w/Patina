import { describe, expect, test } from "bun:test";
import { ABSOLUTE_ZERO_C, fromWorkingUnit, lookupUnit, toWorkingUnit, unitsFor } from "./units.ts";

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
      ["K", "temperature"],
      ["°F", "temperature"],
      ["kW", "power"],
      ["W/m²K", "heatTransfer"],
    ] as const) {
      expect(fromWorkingUnit(toWorkingUnit(3.7, unit, dimension), unit, dimension)).toBeCloseTo(3.7, 12);
    }
  });
});

describe("temperatures and heat", () => {
  // NIST SP 811 (2008), sections 4.2.1.1 and B.9: t/°C = T/K − 273.15, and t/°C = (t/°F − 32)/1.8.
  test("temperatures convert to °C with their offset", () => {
    expect(toWorkingUnit(20, "degC", "temperature")).toBe(20);
    expect(toWorkingUnit(20, "°C", "temperature")).toBe(20);
    expect(toWorkingUnit(273.15, "K", "temperature")).toBeCloseTo(0, 12);
    expect(toWorkingUnit(0, "K", "temperature")).toBe(ABSOLUTE_ZERO_C);
    expect(toWorkingUnit(212, "degF", "temperature")).toBeCloseTo(100, 12);
    expect(toWorkingUnit(-40, "°F", "temperature")).toBeCloseTo(-40, 12);
    expect(fromWorkingUnit(100, "K", "temperature")).toBeCloseTo(373.15, 12);
  });

  test("heat flows are in W and heat transfer coefficients in W/(m² K)", () => {
    expect(toWorkingUnit(2, "kW", "power")).toBe(2000);
    expect(toWorkingUnit(500, "mW", "power")).toBe(0.5);
    expect(toWorkingUnit(25, "W/(m²·K)", "heatTransfer")).toBe(25);
  });

  test("pressure drops are in Pa, and flows in kg/s or m³/s", () => {
    expect(toWorkingUnit(20, "mbar", "pressure")).toBe(2000);
    expect(toWorkingUnit(0.02, "bar", "pressure")).toBeCloseTo(2000, 10);
    expect(toWorkingUnit(1.5, "kPa", "pressure")).toBe(1500);
    expect(toWorkingUnit(1, "psi", "pressure")).toBeCloseTo(6894.757, 3);
    expect(toWorkingUnit(1, "psi", "pressure")).toBeCloseTo(toWorkingUnit(1, "psi", "stress") * 1e6, 6);
    expect(toWorkingUnit(3.6, "kg/h", "massFlow")).toBeCloseTo(1e-3, 15);
    expect(toWorkingUnit(60, "g/min", "massFlow")).toBeCloseTo(1e-3, 15);
    expect(toWorkingUnit(60, "l/min", "volumeFlow")).toBeCloseTo(1e-3, 15);
    expect(toWorkingUnit(3.6, "m^3/h", "volumeFlow")).toBeCloseTo(1e-3, 15);
    expect(toWorkingUnit(3600, "L/h", "volumeFlow")).toBeCloseTo(1e-3, 15);
    expect(toWorkingUnit(60, "ml/min", "volumeFlow")).toBeCloseTo(1e-6, 18);
    // Only the density turns one into the other.
    expect(() => toWorkingUnit(1, "l/min", "massFlow")).toThrow("is a unit of volume flow");
  });

  test("a heat flow isn't a temperature", () => {
    const result = lookupUnit("W", "temperature");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem).toBe('"W" is a unit of heat flow, but this value is a temperature.');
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
