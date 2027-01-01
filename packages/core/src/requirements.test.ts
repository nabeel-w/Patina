import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Outcome, Requirement, RequirementResult } from "@patina/protocol";
import {
  allPassed,
  answersAll,
  describeLimit,
  describeMeasured,
  describeNotCovered,
  describeOpenRegions,
  describeResults,
  notCoveredBy,
  openRegionsIn,
  requirementsFrom,
  shortValue,
  summarise,
} from "./requirements.ts";

const result = (outcome: Outcome, requirement: RequirementResult["requirement"]): RequirementResult => ({
  requirement,
  outcome,
  values: [],
  unit: "",
  explanation: "What was found.",
  method: "",
  voxelSizeMm: 0.5,
});
const results = (...outcomes: Outcome[]) => outcomes.map((it) => result(it, { check: "single_body" }));

test("converts limits to working units, and keeps the order", () => {
  const text = `
material: pla-fdm
loads:
  - { name: shelf load, region: face, force: [0, 0, -1], unit: kN }
  - { name: wind, region: face, pressure: -2, unit: kPa }
supports: [{ region: holes, fixed: all }, { region: foot, fixed: [z] }]
requirements:
  - { check: mass, min: 10, max: 120, unit: g }
  - { check: size, max: [6, 4, 6], unit: cm }
  - { check: single_body }
  - { check: safety_factor, min: 2, load: shelf load }
  - { check: min_wall, min: 1.5, unit: mm, region: face }
`;
  expect(requirementsFrom(text, "requirements.yaml")).toEqual({
    material: "pla-fdm",
    list: [
      { check: "mass", min: [0.01], max: [0.12] },
      { check: "size", max: [60, 40, 60] },
      { check: "single_body" },
      { check: "safety_factor", min: [2], load: "shelf load" },
      { check: "min_wall", min: [1.5], region: "face" },
    ],
    loads: [
      { name: "shelf load", region: "face", forceN: [0, 0, -1000] },
      { name: "wind", region: "face", pressureMpa: -0.002 },
    ],
    supports: [
      { region: "holes", fixed: ["x", "y", "z"] },
      { region: "foot", fixed: ["z"] },
    ],
    // From the loads, the supports and the wall, each once.
    regions: ["face", "holes", "foot"],
  });
});

test("a load that counts the temperatures says so to the worker, and each requirement that uses it", () => {
  const text = `loads:
  - { name: warm, stress_free: 293.15, stress_free_unit: K }
  - { name: both, region: top, force: [0, 0, -1], unit: N, stress_free: 20, stress_free_unit: degC }
supports: [{ region: back, fixed: all }]
heat: [{ region: hot, temperature: 90, unit: degC }]
requirements:
  - { check: deflection, max: 1, unit: mm, load: warm }
`;
  const asked = requirementsFrom(text, "requirements.yaml");
  expect(asked?.loads).toEqual([
    { name: "warm", stressFreeCelsius: 20 },
    { name: "both", region: "top", forceN: [0, 0, -1], stressFreeCelsius: 20 },
  ]);
  expect(asked?.list).toEqual([{ check: "deflection", max: [1], load: "warm", heated: true }]);
  expect(asked?.regions).toEqual(["top", "back", "hot"]);
});

test("the limits on regions go to the worker, which needs those regions marked", () => {
  const text = `loads: [{ name: a, region: top, force: [0, 0, -1], unit: N }]
supports: [{ region: back, fixed: all }]
regions:
  - { region: top, min_area_mm2: 2100, within_mm: [[0, 0, 50], [60, 40, 50]] }
requirements: [{ check: deflection, max: 1, unit: mm, load: a }]
`;
  const asked = requirementsFrom(text, "requirements.yaml");
  expect(asked?.locks).toEqual([
    { region: "top", minAreaMm2: 2100, minMm: { x: 0, y: 0, z: 50 }, maxMm: { x: 60, y: 40, z: 50 } },
  ]);
  expect(asked?.regions).toEqual(["top", "back"]);
  expect(openRegionsIn(text)).toEqual(["back"]);
  expect(describeOpenRegions(["back"])).toContain("don't hold back in place");
  expect(describeOpenRegions([])).toBe("");
});

test("the heat goes to the worker in °C, W and W/(m² K), with its regions", () => {
  const text = `material: alsi10mg-lpbf-as-built
heat:
  - { region: heater, heat_flow: 0.5, unit: kW }
  - { region: base, temperature: 300, unit: K }
  - { region: fins, convection: 25, unit: W/(m^2*K), fluid: 68, fluid_unit: degF }
requirements:
  - { check: max_temperature, max: 80, unit: degC, region: tip }
`;
  const asked = requirementsFrom(text, "requirements.yaml");
  expect(asked?.list).toEqual([{ check: "max_temperature", max: [80], region: "tip" }]);
  expect(asked?.heat?.[0]).toEqual({ region: "heater", watts: 500 });
  expect(asked?.heat?.[1]?.celsius).toBeCloseTo(26.85, 10);
  expect(asked?.heat?.[2]?.convection?.wattsPerM2K).toBe(25);
  expect(asked?.heat?.[2]?.convection?.fluidCelsius).toBeCloseTo(20, 10);
  expect(asked?.regions).toEqual(["heater", "base", "fins", "tip"]);
  // A file without heat sends none.
  expect(requirementsFrom("requirements:\n  - { check: single_body }\n", "requirements.yaml")).not.toHaveProperty(
    "heat",
  );
});

test("the fluids go to the worker by name, without what only the user reads", () => {
  const text = "fluids: [{ name: hot, inlet: a, outlet: b, source: Ann }]\nrequirements:\n  - { check: single_body }\n";
  const asked = requirementsFrom(text, "requirements.yaml");
  expect(asked?.fluids).toEqual([{ name: "hot", inlet: "a", outlet: "b" }]);
  expect(asked?.regions).toEqual([]);
  expect(requirementsFrom("requirements:\n  - { check: single_body }\n", "requirements.yaml")).not.toHaveProperty(
    "fluids",
  );
});

test("what flows goes to the worker in its own units, and the checks name their fluid", () => {
  const text = `fluids:
  - { name: hot, inlet: a, outlet: b, fluid: water, flow: 6, flow_unit: l/min, inlet_temperature: 333.15, inlet_temperature_unit: K }
  - name: cold
    inlet: c
    outlet: d
    fluid: { density_kg_m3: 870, heat_capacity_j_kg_k: 2000, viscosity_pa_s: 0.03, conductivity_w_m_k: 0.13, source: A data sheet }
    flow: 50
    flow_unit: g/s
    inlet_temperature: 15
    inlet_temperature_unit: degC
requirements:
  - { check: pressure_drop, max: 20, unit: mbar, fluid: hot }
  - { check: heat_transfer, min: 1.5, unit: kW }
`;
  const asked = requirementsFrom(text, "requirements.yaml");
  expect(asked?.list).toEqual([
    { check: "pressure_drop", max: [2000], fluid: "hot" },
    { check: "heat_transfer", min: [1500] },
  ]);
  const [hot, cold] = asked?.fluids ?? [];
  expect(hot).toEqual({
    name: "hot",
    inlet: "a",
    outlet: "b",
    known: "water",
    volumeFlowM3PerS: 1e-4,
    inletCelsius: 60,
  });
  expect(cold).toEqual({
    name: "cold",
    inlet: "c",
    outlet: "d",
    properties: {
      densityKgPerM3: 870,
      heatCapacityJPerKgK: 2000,
      viscosityPaS: 0.03,
      conductivityWPerMK: 0.13,
      source: "A data sheet",
    },
    massFlowKgPerS: 0.05,
    inletCelsius: 15,
  });
  expect(describeLimit(asked?.list[0] as Requirement)).toBe('at most 2000 Pa, for "hot"');
  expect(describeLimit(asked?.list[1] as Requirement)).toBe("at least 1500 W");
});

test("a file with nothing in it asks for nothing", () => {
  for (const text of ["", "\n \n", "# nothing yet\r\n\n  # later\n"])
    expect(requirementsFrom(text, "requirements.yaml")).toBeUndefined();
  expect(() => requirementsFrom("requirements: []", "requirements.yaml")).toThrow("list is empty");
});

test("a misspelt material is an error with a line, before anything is built", () => {
  const text = "material: pla-fmd\nrequirements: [{ check: single_body }]\n";
  expect(() => requirementsFrom(text, "requirements.yaml")).toThrow(
    'requirements.yaml:1:11: There is no material called "pla-fmd". Did you mean "pla-fdm"?',
  );
});

test("reads every benchmark problem", () => {
  const folder = join(import.meta.dir, "../../../bench/problems");
  const problems = readdirSync(folder).filter((name) => /^\d/.test(name));
  expect(problems.length).toBeGreaterThan(0);
  for (const name of problems) {
    const path = join(folder, name, "requirements.yaml");
    expect(requirementsFrom(readFileSync(path, "utf8"), path)?.list.length).toBeGreaterThan(0);
  }
});

test("the worker is told how many holes there must be, and in mm", () => {
  const text = "requirements:\n  - { check: through_holes, count: 4, min: 0.39, max: 0.43, unit: cm }\n";
  const [asked] = requirementsFrom(text, "a")?.list ?? [];
  expect(asked?.count).toBe(4);
  expect(asked?.min?.[0]).toBeCloseTo(3.9, 9);
  expect(asked?.max?.[0]).toBeCloseTo(4.3, 9);
});

test("the worker is always told which flat strips are allowed, also when the file doesn't say", () => {
  const asked = (widths: string) =>
    requirementsFrom(`requirements:\n  - { check: overhang_angle, min: 45, unit: deg${widths} }\n`, "a")?.list[0];
  expect(asked("")).toMatchObject({ min: [45], stripMm: 0.5, bridgeMm: 2 });
  expect(asked(", strip_mm: 0.3, bridge_mm: 1")).toMatchObject({ stripMm: 0.3, bridgeMm: 1 });
});

test("a missing, extra or different result is noticed", () => {
  const asked = { list: [{ check: "mass", max: [1] }, { check: "single_body" }] };
  const [mass, body] = asked.list.map((it) => result("pass", it)) as [RequirementResult, RequirementResult];
  expect(answersAll(asked, [mass, body])).toBe(true);
  expect(answersAll(undefined, [])).toBe(true);
  expect(answersAll(asked, [mass])).toBe(false);
  expect(answersAll(asked, [body, mass])).toBe(false);
  expect(answersAll(asked, [mass, body, body])).toBe(false);
  expect(answersAll(undefined, [mass])).toBe(false);
  expect(answersAll(asked, [result("pass", { check: "mass", max: [2] }), body])).toBe(false);
});

test("only a pass for every requirement counts as passed", () => {
  expect(allPassed(results("pass", "pass"))).toBe(true);
  expect(allPassed([])).toBe(false);
  for (const other of ["fail", "inconclusive", "not_checked"] as const)
    expect(allPassed(results("pass", other))).toBe(false);
});

test("the summary counts everything that didn't pass", () => {
  expect(summarise([])).toContain("nothing was checked");
  expect(summarise(results("pass"))).toBe("The only requirement passed.");
  expect(summarise(results("pass", "pass"))).toBe("All 2 requirements passed.");
  expect(summarise(results("pass", "fail", "inconclusive", "not_checked", "not_checked"))).toBe(
    "1 of 5 requirements passed: 1 failed, 1 inconclusive, 2 not checked.",
  );
});

test("shows an icon, a word, the limit and the reason", () => {
  const text = describeResults([
    result("pass", { check: "mass", max: [0.12] }),
    result("fail", { check: "size", max: [60, 40, 60] }),
    result("inconclusive", { check: "min_wall", min: [1.5] }),
    result("not_checked", { check: "safety_factor", min: [2], load: "shelf load" }),
    result("pass", { check: "single_body" }),
    result("fail", { check: "through_holes", count: 4, min: [3.9], max: [4.3] }),
    result("pass", { check: "overhang_angle", min: [45], stripMm: 0.5, bridgeMm: 2 }),
    result("pass", { check: "overhang_angle", min: [45], stripMm: 0, bridgeMm: 0 }),
  ]);
  expect(text.split("\n").filter((_, line) => line % 2 === 0)).toEqual([
    "✓ Pass          mass: at most 120 g",
    "✕ Fail          size: at most 60 × 40 × 60 mm",
    "? Inconclusive  min_wall: at least 1.5 mm",
    '– Not checked   safety_factor: at least 2, under "shelf load"',
    "✓ Pass          single_body",
    "✕ Fail          through_holes: at least 4, from 3.9 mm to 4.3 mm",
    "✓ Pass          overhang_angle: at least 45 deg, flat strips up to 0.5 mm wide, bridges up to 2 mm wide",
    "✓ Pass          overhang_angle: at least 45 deg, no flat strips, no bridges",
  ]);
  expect(text).toContain("\n                What was found.\n");
});

test("a pass thanks to allowed flat strips doesn't show a value below its limit", () => {
  const overhang = { check: "overhang_angle", min: [45], stripMm: 0.5, bridgeMm: 0 } as const;
  const flat = { ...result("pass", { ...overhang, min: [45] }), values: [0], unit: "deg" };
  expect(describeMeasured(flat)).toBe(
    "at least 45 deg, flat strips up to 0.5 mm wide, no bridges. Only narrow flat strips are flatter, and they are allowed",
  );
  // Any other result keeps its value: a failure has to say how flat it is.
  expect(describeMeasured({ ...flat, outcome: "fail" })).toStartWith("0 deg, at least 45 deg");
  expect(describeMeasured({ ...flat, values: [50] })).toStartWith("50 deg, at least 45 deg");
  expect(describeMeasured({ ...result("fail", { check: "mass", max: [0.12] }), values: [0.13], unit: "kg" })).toBe(
    "130 g, at most 120 g",
  );
});

test("a short value is easy to read, and never rounds across its limit", () => {
  const short = (check: string, value: number, unit: string, limit: Partial<RequirementResult["requirement"]>) =>
    shortValue({ ...result("pass", { check, ...limit }), values: [value], unit });
  expect(short("mass", 0.0962345, "kg", { max: [0.12] })).toBe("96.2 g");
  expect(short("min_wall", 1.23456, "mm", { min: [1.5] })).toBe("1.23 mm");
  expect(short("overhang_angle", 47.31, "deg", { min: [45] })).toBe("47.3°");
  expect(short("safety_factor", 2.3456, "", { min: [2] })).toBe("2.35");
  // Three digits would show each of these as exactly its limit.
  expect(short("min_wall", 1.4996, "mm", { min: [1.5] })).toBe("1.4996 mm");
  expect(short("deflection", 1.0004, "mm", { max: [1] })).toBe("1.0004 mm");
  expect(short("through_holes", 4, "", { count: 4, min: [3.9], max: [4.3] })).toBe("4");
  const size = { ...result("fail", { check: "size", max: [60, 40, 60] }), values: [60.0123, 40, 5.4321], unit: "mm" };
  expect(shortValue(size)).toBe("60.01 × 40 × 5.43 mm");
});

test("a file that doesn't say what no check covers gets a reminder, and an empty list doesn't", () => {
  const list = "requirements:\n  - { check: single_body }\n";
  expect(describeNotCovered(notCoveredBy(list))).toContain("doesn't say what no check covers");
  expect(describeNotCovered(notCoveredBy(`${list}not_covered: []\n`))).toBe("");
  // The worker never sees the list, so it can't affect a result.
  expect(requirementsFrom(`${list}not_covered: [Two holes]\n`, "a")).toEqual(requirementsFrom(list, "a"));
  expect(describeNotCovered(notCoveredBy(`${list}not_covered: [Two holes]\n`))).toEndWith("\n  - Two holes");
});

test("what the part carries and its fatigue strength go to the worker in kg and MPa", () => {
  const text = `loads: [{ name: a, region: top, force: [0, 0, -1], unit: N }]
supports: [{ region: back, fixed: all }]
carries: [{ region: motor_face, mass: 500, unit: g, offset: [0, 0, 25], source: Ann }]
fatigue: { strength: 0.2, unit: GPa, cycles: 1000000, source: The data sheet }
requirements:
  - { check: min_frequency, min: 3000, unit: rpm }
  - { check: fatigue_factor, min: 2, load: a, repeats: reversed }
`;
  const asked = requirementsFrom(text, "requirements.yaml");
  expect(asked?.carries).toEqual([{ region: "motor_face", kg: 0.5, offsetMm: { x: 0, y: 0, z: 25 } }]);
  expect(asked?.fatigue).toEqual({ strengthMpa: 200, cycles: 1e6, source: "The data sheet" });
  expect(asked?.list[0]?.min?.[0]).toBeCloseTo(50, 12);
  expect(asked?.list[1]).toEqual({ check: "fatigue_factor", min: [2], load: "a", repeats: "reversed" });
  expect(asked?.regions).toEqual(["top", "back", "motor_face"]);
  // Nothing is not the same as not saying.
  const none = text.replace(/carries: .*/, "carries: none");
  expect(requirementsFrom(none, "requirements.yaml")?.carries).toEqual([]);
  expect(requirementsFrom(text.replace(/carries: .*\n/, ""), "requirements.yaml")).not.toHaveProperty("carries");
});

test("the build direction goes to the worker as it was written, and not at all if the file says nothing", () => {
  const list = "requirements:\n  - { check: single_body }\n";
  expect(requirementsFrom(`build_direction: [0, -2, 0]\n${list}`, "a")?.buildDirection).toEqual({ x: 0, y: -2, z: 0 });
  expect(requirementsFrom(list, "a")).not.toHaveProperty("buildDirection");
});
