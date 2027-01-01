import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { comparedUndecided, FLAT_STRIP_DEFAULTS, isNeverDecided, SIMULATION_SPARE } from "./checks.ts";
import {
  describeDirection,
  formatErrors,
  MOST_FLUIDS,
  parseRequirements,
  type Requirements,
  type RequirementsError,
  upOf,
  WATER_CELSIUS,
} from "./parse.ts";

const valid = `# The example from docs/architecture.md, with units written out.
material: alsi10mg-lpbf-as-built
loads:
  - name: shelf load
    region: load_face
    force: [0, 0, -500]
    unit: N
    source: 50 kg shelf, rounded up
supports:
  - region: bolt_holes
    fixed: all
requirements:
  - { check: mass,            max: 120, unit: g }
  - { check: safety_factor,   min: 2.0, load: shelf load }
  - { check: min_wall,        min: 1.5, unit: mm }
  - { check: overhang_angle,  min: 45,  unit: deg }
`;

function parsed(text: string): Requirements {
  const result = parseRequirements(text);
  if (!result.ok) throw new Error(formatErrors(result.errors));
  return result.value;
}

function errors(text: string, options = {}): RequirementsError[] {
  const result = parseRequirements(text, options);
  if (result.ok) throw new Error("Expected errors, but the file was accepted.");
  return result.errors;
}

/** The single error a file produces. */
function only(text: string, options = {}): RequirementsError {
  const found = errors(text, options);
  if (found.length !== 1) throw new Error(`Expected one error, got:\n${formatErrors(found)}`);
  return found[0] as RequirementsError;
}

const withLoad = (requirement: string) => `loads:
  - { name: shelf load, region: load_face, force: [0, 0, -500], unit: N }
supports:
  - { region: bolt_holes, fixed: all }
requirements:
  - ${requirement}
`;

describe("a valid file", () => {
  test("reads every section and converts to working units", () => {
    const value = parsed(valid);
    expect(value.material).toBe("alsi10mg-lpbf-as-built");
    expect(value.loads).toEqual([
      {
        name: "shelf load",
        region: "load_face",
        kind: "force",
        force: { value: [0, 0, -500], unit: "N", working: [0, 0, -500] },
        source: "50 kg shelf, rounded up",
        line: 4,
      },
    ]);
    expect(value.supports).toEqual([{ region: "bolt_holes", fixed: ["x", "y", "z"], line: 10 }]);
    expect(value.requirements.map((r) => r.check)).toEqual(["mass", "safety_factor", "min_wall", "overhang_angle"]);
    expect(value.requirements[0]?.max).toEqual({ value: 120, unit: "g", working: 0.12 });
    expect(value.requirements[1]).toEqual({
      check: "safety_factor",
      load: "shelf load",
      min: { value: 2, unit: "", working: 2 },
      line: 14,
    });
  });

  test("other units are converted", () => {
    const value = parsed(`loads:
  - { name: wind, region: face, pressure: 2, unit: kPa }
  - { name: hang, region: hook, force: [0, -1, 0], unit: kN }
supports:
  - { region: base, fixed: [z, x] }
requirements:
  - { check: max_stress, max: 30, unit: ksi, load: hang, region: hook }
  - { check: deflection, max: 0.02, unit: in, load: wind }
  - { check: size, max: [4, 2, 1], unit: in }
  - { check: mass, min: 0.1, max: 0.5, unit: lb }
  - { check: stiffness, min: 2, unit: kN/mm, load: hang }
  - { check: single_body }
  - { check: trapped_powder }
`);
    const [wind, hang] = value.loads;
    expect(wind?.kind === "pressure" && wind.pressure.working).toBeCloseTo(0.002, 12);
    expect(hang?.kind === "force" && hang.force.working).toEqual([0, -1000, 0]);
    expect(value.supports[0]?.fixed).toEqual(["x", "z"]);
    const [stress, deflection, size, mass, stiffness] = value.requirements;
    expect(stress?.max?.working as number).toBeCloseTo(206.8427, 4);
    expect(stress?.region).toBe("hook");
    expect(deflection?.max?.working as number).toBeCloseTo(0.508, 12);
    expect(size?.max?.working).toEqual([101.6, 50.8, 25.4]);
    expect(mass?.min?.working as number).toBeCloseTo(0.045359237, 15);
    expect(stiffness?.min?.working).toBe(2000);
  });

  test.each([
    ["", 0.5, 2],
    [", strip_mm: 0.3", 0.3, 2],
    [", bridge_mm: 0.5", 0.5, 0.5],
    [", strip_mm: 3", 3, 3], // A bridge is a strip too, so the default can't be less.
    [", strip_mm: 1, bridge_mm: 3", 1, 3],
    [", strip_mm: 0", 0, 0], // No bridges either, so the default for them doesn't apply.
    [", strip_mm: 0, bridge_mm: 0", 0, 0],
  ])("the flat strips that an overhang check allows: '%s'", (widths, stripMm, bridgeMm) => {
    const { requirements } = parsed(`requirements:\n  - { check: overhang_angle, min: 45, unit: deg${widths} }\n`);
    expect(requirements[0]).toMatchObject({ stripMm, bridgeMm });
  });

  test("no width is -0, which would come back from the worker as another number", () => {
    const text = "requirements:\n  - { check: overhang_angle, min: 45, unit: deg, strip_mm: -0, bridge_mm: -0 }\n";
    const [overhang] = parsed(text).requirements;
    expect(Object.is(overhang?.stripMm, 0)).toBe(true);
    expect(Object.is(overhang?.bridgeMm, 0)).toBe(true);
  });

  test("only an overhang check has flat strips", () => {
    const [wall] = parsed("requirements:\n  - { check: min_wall, min: 1, unit: mm }\n").requirements;
    expect(wall).not.toHaveProperty("stripMm");
    expect(wall).not.toHaveProperty("bridgeMm");
  });

  test("a simulated number needs as much to spare as the worker asks for", async () => {
    const file = new URL("../../../worker/src/Patina.Checks/SimulationChecks.cs", import.meta.url);
    expect(/double Spare = ([\d.]+);/.exec(await Bun.file(file).text())?.[1]).toBe(`${SIMULATION_SPARE}`);
  });

  test("the default widths are the ones that printing.yaml has a source for", async () => {
    const file = new URL("../../../worker/src/Patina.Checks/Printing/printing.yaml", import.meta.url);
    const { presets } = parseYaml(await Bun.file(file).text());
    expect(presets.length).toBeGreaterThan(0);
    for (const { overhang_width, bridge_width } of presets) {
      expect(overhang_width).toMatchObject({ value: FLAT_STRIP_DEFAULTS.stripMm, unit: "mm" });
      expect(bridge_width).toMatchObject({ value: FLAT_STRIP_DEFAULTS.bridgeMm, unit: "mm" });
    }
  });

  test("loads and supports are optional for geometry-only requirements", () => {
    const value = parsed("requirements:\n  - { check: min_gap, min: 0.8, unit: mm }\n");
    expect(value.loads).toEqual([]);
    expect(value.supports).toEqual([]);
  });

  test("known regions and materials are accepted", () => {
    const result = parseRequirements(valid, {
      regions: ["load_face", "bolt_holes"],
      materials: ["alsi10mg-lpbf-as-built"],
    });
    expect(result.ok).toBe(true);
  });
});

describe("errors point to the line and suggest a fix", () => {
  test("an unknown check suggests the closest one", () => {
    expect(only("requirements:\n  - { check: min_wal, min: 1, unit: mm }\n")).toEqual({
      line: 2,
      column: 14,
      path: "requirements[0].check",
      problem: 'There is no check called "min_wal".',
      fix: 'Did you mean "min_wall"?',
    });
  });

  test("an unknown check with nothing close lists them all", () => {
    expect(only("requirements:\n  - { check: colour }\n").fix).toMatch(/^Use one of: mass, size,/);
  });

  test("names that every JavaScript object has are not checks or units", () => {
    for (const name of ["constructor", "toString", "__proto__"]) {
      expect(only(`requirements:\n  - { check: ${name} }\n`).problem).toBe(`There is no check called "${name}".`);
      expect(only(`requirements:\n  - { check: min_wall, min: 1, unit: ${name} }\n`).problem).toContain("not a unit");
    }
  });

  test("a limit that is too large to convert is an error", () => {
    expect(only("requirements:\n  - { check: size, max: [1, 1, 1e308], unit: m }\n").problem).toContain("can't be met");
  });

  test("a missing unit is an error", () => {
    const error = only("requirements:\n  - { check: min_wall, min: 1.5 }\n");
    expect(error.line).toBe(2);
    expect(error.problem).toContain("unit is missing");
    expect(error.fix).toContain('"unit: mm"');
  });

  test("a load with no unit is an error", () => {
    const error = only(withLoad("{ check: mass, max: 1, unit: kg }").replace(", unit: N }", " }"));
    expect(error.line).toBe(2);
    expect(error.problem).toContain("The load is a force");
  });

  test("a number written with its unit is explained", () => {
    const error = only('requirements:\n  - { check: min_wall, min: "1.5 mm" }\n');
    expect(error.fix).toBe('Write the number and the unit separately, as in "min: 1.5, unit: mm".');
  });

  test("a unit of the wrong kind", () => {
    const error = only("requirements:\n  - { check: mass, max: 120, unit: mm }\n");
    expect(error.problem).toBe('"mm" is a unit of length, but this value is a mass.');
    expect(error.column).toBe(36);
  });

  test("a misspelt unit", () => {
    expect(only("requirements:\n  - { check: mass, max: 1, unit: KG }\n").fix).toBe('Did you mean "kg"?');
  });

  test("a plain number given a unit", () => {
    expect(only(withLoad("{ check: safety_factor, min: 2, unit: MPa, load: shelf load }")).fix).toBe('Remove "unit".');
  });

  test.each([
    ["{ check: min_wall, min: 0, unit: mm }", "greater than zero"],
    ["{ check: min_wall, min: -1, unit: mm }", "greater than zero"],
    ["{ check: mass, max: 0, unit: g }", "greater than zero"],
    ["{ check: overhang_angle, min: 0, unit: deg }", "every part would meet it"],
    ["{ check: overhang_angle, min: 95, unit: deg }", "at most 90 deg"],
    ["{ check: overhang_angle, min: 2, unit: rad }", "at most 90 deg"],
    ["{ check: size, max: [10, 0, 10], unit: mm }", "greater than zero"],
  ])("an impossible limit: %s", (requirement, reason) => {
    expect(only(`requirements:\n  - ${requirement}\n`).problem).toContain(reason);
  });

  test.each([
    ["overhang_angle, min: 45, unit: deg, strip_mm: -1", "strip_mm", "can't be -1 mm wide", "from 0"],
    ["overhang_angle, min: 45, unit: deg, bridge_mm: 1e40", "bridge_mm", "mm wide", "to 100"],
    ["overhang_angle, min: 45, unit: deg, strip_mm: 0.3 mm", "strip_mm", '"0.3 mm" isn\'t', "always in mm"],
    ["overhang_angle, min: 45, unit: deg, strip_mm: 0, bridge_mm: 1", "bridge_mm", "no bridges are", "Remove"],
    [
      "overhang_angle, min: 45, unit: deg, bridge_mm: 0",
      "bridge_mm",
      "up to 0.5 mm by default",
      '"strip_mm: 0" allows',
    ],
    ["overhang_angle, min: 45, unit: deg, strip_mm: 2, bridge_mm: 1", "bridge_mm", "up to 2 mm, so", "at least"],
    ["min_wall, min: 1, unit: mm, strip_mm: 0.5", "strip_mm", "nothing to do with flat strips", 'Remove "strip_mm"'],
    ["trapped_powder, bridge_mm: 2", "bridge_mm", "nothing to do with flat strips", 'Remove "bridge_mm"'],
  ])("a flat strip that can't be used: %s", (requirement, key, problem, fix) => {
    const error = only(`requirements:\n  - { check: ${requirement} }\n`);
    expect(error.path).toBe(`requirements[0].${key}`);
    expect(error.problem).toContain(problem);
    expect(error.fix).toContain(fix);
  });

  test("a safety factor below 1 is impossible", () => {
    expect(only(withLoad("{ check: safety_factor, min: 0.8, load: shelf load }")).problem).toContain(
      "allows the part to yield",
    );
  });

  test("a minimum above the maximum", () => {
    const error = only("requirements:\n  - { check: mass, min: 200, max: 100, unit: g }\n");
    expect(error.problem).toBe("The minimum (200) is larger than the maximum (100), so no design can pass.");
  });

  test("a limit the check doesn't take", () => {
    expect(only("requirements:\n  - { check: min_wall, max: 3, unit: mm }\n").fix).toBe(
      'Use "min:" instead of "max:".',
    );
    expect(only("requirements:\n  - { check: single_body, min: 1 }\n").fix).toBe('Remove "min".');
    expect(only("requirements:\n  - { check: min_wall, unit: mm }\n").fix).toBe('Add "min".');
  });

  test("non-finite and non-numeric limits", () => {
    expect(only("requirements:\n  - { check: mass, max: .inf, unit: g }\n").problem).toContain("isn't a usable number");
    expect(only("requirements:\n  - { check: mass, max: [1], unit: g }\n").problem).toBe("A number is missing.");
    expect(only("requirements:\n  - { check: size, max: 10, unit: mm }\n").problem).toContain("three numbers");
  });

  test("a check that needs a load case", () => {
    expect(only(withLoad("{ check: max_stress, max: 100, unit: MPa }")).fix).toBe('Add "load: shelf load".');
    expect(only("requirements:\n  - { check: max_stress, max: 100, unit: MPa }\n").fix).toContain('Add a "loads" list');
  });

  test("an unknown load case suggests the closest", () => {
    expect(only(withLoad("{ check: deflection, max: 1, unit: mm, load: shelf lod }")).fix).toBe(
      'Did you mean "shelf load"?',
    );
  });

  test("a load case on a check that doesn't use one", () => {
    expect(only(withLoad("{ check: mass, max: 1, unit: kg, load: shelf load }")).fix).toBe('Remove "load".');
  });

  test("a region on a whole-part check", () => {
    expect(only("requirements:\n  - { check: mass, max: 1, unit: kg, region: ribs }\n").problem).toContain(
      "whole part",
    );
  });

  test("the same requirement twice", () => {
    const error = only("requirements:\n  - { check: mass, max: 1, unit: kg }\n  - { check: mass, max: 2, unit: kg }\n");
    expect(error.line).toBe(3);
    expect(error.problem).toContain("listed twice");
  });

  test("the same check on different regions is allowed", () => {
    parsed(
      "requirements:\n  - { check: min_wall, min: 1, unit: mm, region: ribs }\n  - { check: min_wall, min: 2, unit: mm }\n",
    );
  });

  test("a distance names two regions and a direction", () => {
    const distance = (rest: string) => `requirements:\n  - { check: distance, ${rest}, unit: mm }\n`;
    const value = parsed(distance("region: motor, from: holes, along: x, min: 7.5, max: 8.5").replace("mm", "cm"));
    expect(value.requirements[0]).toMatchObject({ region: "motor", from: "holes", along: "x" });
    expect([value.requirements[0]?.min?.working, value.requirements[0]?.max?.working]).toEqual([75, 85]);

    const wrong: [string, string][] = [
      ["region: motor, from: holes, min: 75", '"along" is missing'],
      ["along: x, min: 75", '"region" and "from" are missing'],
      ["region: motor, from: holes, along: up, min: 75", '"up" isn\'t a direction'],
      ["region: motor, from: motor, along: x, min: 75", "can't be measured from itself"],
      ["region: motor, from: holes, along: x, min: 75, max: 75", "nothing can be measured that exactly"],
      ["region: motor, from: holes, along: x, min: 80, max: 75", "larger than the maximum"],
      ["region: motor, from: holes, along: x, min: 0", "greater than zero"],
    ];
    for (const [rest, problem] of wrong) expect(only(distance(rest)).problem).toContain(problem);
    expect(only("requirements:\n  - { check: distance, region: motor, from: holes, along: x }\n").problem).toContain(
      "has no limit",
    );
    expect(only("requirements:\n  - { check: min_wall, min: 1, unit: mm, from: holes }\n").fix).toBe('Remove "from".');
    // Each direction is its own requirement, but the distance back is the same one.
    const twice = (second: string) =>
      `${distance("region: motor, from: holes, along: x, min: 75")}  - { check: distance, ${second}, unit: mm }\n`;
    parsed(twice("region: motor, from: holes, along: y, max: 2"));
    expect(only(twice("region: holes, from: motor, along: x, max: 90")).problem).toContain("listed twice");
  });

  test("both regions of a distance can be held in place", () => {
    const file = (region: string) =>
      `regions:\n  - { region: ${region}, min_area_mm2: 10, within_mm: [[0, 0, 0], [5, 5, 5]] }\nrequirements:\n  - { check: distance, region: motor, from: holes, along: x, min: 75, unit: mm }\n`;
    parsed(file("holes"));
    parsed(file("motor"));
    expect(errors(file("other"))).toHaveLength(1);
  });

  const holes = (...lines: string[]) =>
    `requirements:\n${lines.map((it) => `  - { check: through_holes, ${it}, unit: mm }\n`).join("")}`;

  test("holes say how many and which sizes", () => {
    const value = parsed(holes("count: 4, min: 3.9, max: 4.3", "count: 2, min: 4.3, max: 6"));
    expect(value.requirements.map((it) => [it.count, it.min?.working, it.max?.working])).toEqual([
      [4, 3.9, 4.3],
      [2, 4.3, 6],
    ]);
  });

  test("a hole that could be counted twice", () => {
    const error = only(holes("count: 4, min: 3.9, max: 4.3", "count: 2, min: 4.2, max: 5"));
    expect(error.problem).toBe('This "through_holes" overlaps the one on line 2, so one could be counted twice.');
    expect(error.line).toBe(3);
  });

  test("holes without a usable count or sizes", () => {
    expect(only(holes("min: 3.9, max: 4.3")).problem).toBe('The "through_holes" check doesn\'t say how many.');
    for (const count of ["0", "-1", "2.5", "100000"])
      expect(only(holes(`count: ${count}, min: 3.9, max: 4.3`)).problem).toBe(`The count can't be ${count}.`);
    expect(only(holes("count: 4, min: 3.9")).problem).toContain('"max" is missing');
    expect(only(holes("count: 4, max: 3.9")).problem).toContain('"min" is missing');
    expect(only(holes("count: 4, min: 4, max: 4")).problem).toContain("are the same");
    expect(only(holes("count: 4, min: 5, max: 4")).problem).toContain("larger than the maximum");
    expect(only(holes("count: 4, min: 0, max: 4")).problem).toContain("can't");
  });

  test("a count where nothing is counted", () => {
    const error = only("requirements:\n  - { check: mass, count: 2, max: 1, unit: kg }\n");
    expect(error.problem).toBe('The "mass" check doesn\'t count anything.');
  });

  test("a misspelt key", () => {
    const error = only("requirements:\n  - { check: mass, mx: 1, unit: kg }\n");
    expect(error.fix).toBe('Did you mean "max"?');
    expect(error.path).toBe("requirements[0].mx");
  });

  test("a misspelt section", () => {
    const found = errors("requirments:\n  - { check: mass, max: 1, unit: kg }\n");
    expect(found[0]?.fix).toBe('Did you mean "requirements"?');
    expect(found[1]?.problem).toBe("There is no requirements list.");
  });

  test("an empty file or an empty list", () => {
    expect(only("").problem).toBe("The file is empty.");
    expect(only("# only a comment\n").problem).toBe("The file is empty.");
    expect(only("requirements: []\n").problem).toBe("The requirements list is empty.");
  });

  test("YAML that doesn't parse gives its line", () => {
    const error = only("requirements:\n  - check: mass\n    max: 1\n  unit: kg\n");
    expect(error.line).toBe(4);
    expect(error.problem).toContain("isn't valid YAML");
  });

  test("a duplicate key", () => {
    expect(only("requirements:\n  - { check: mass, max: 1, max: 2, unit: kg }\n").problem).toBe(
      "The same key appears twice in one place.",
    );
  });

  test("aliases are refused", () => {
    expect(only("requirements:\n  - &a { check: mass, max: 1, unit: kg }\n  - *a\n").problem).toContain("aliases");
  });

  test("the top level must be a mapping", () => {
    expect(only("- mass\n").problem).toContain('"key: value" pairs');
  });
});

describe("loads and supports", () => {
  test("loads without supports", () => {
    const error = only(
      "loads:\n  - { name: a, region: r, force: [1, 0, 0], unit: N }\nrequirements:\n  - { check: mass, max: 1, unit: kg }\n",
    );
    expect(error.problem).toContain("no supports");
    expect(error.line).toBe(2);
  });

  test("a zero force or pressure", () => {
    expect(only(withLoad("{ check: mass, max: 1, unit: kg }").replace("[0, 0, -500]", "[0, 0, 0]")).problem).toBe(
      "The force is zero.",
    );
    expect(
      only(
        withLoad("{ check: mass, max: 1, unit: kg }").replace("force: [0, 0, -500], unit: N", "pressure: 0, unit: MPa"),
      ).problem,
    ).toBe("The pressure is zero.");
  });

  test("a force needs three components", () => {
    expect(only(withLoad("{ check: mass, max: 1, unit: kg }").replace("[0, 0, -500]", "[0, -500]")).problem).toContain(
      "three numbers",
    );
  });

  test("a load needs exactly one of force and pressure", () => {
    expect(only(withLoad("{ check: mass, max: 1, unit: kg }").replace("force: [0, 0, -500], ", "")).problem).toBe(
      "The load has no force or pressure.",
    );
    expect(only(withLoad("{ check: mass, max: 1, unit: kg }").replace("unit: N", "pressure: 1, unit: N")).problem).toBe(
      "A load can't have both a force and a pressure.",
    );
  });

  test("two loads with one name", () => {
    const text = withLoad("{ check: mass, max: 1, unit: kg }").replace(
      "loads:\n",
      "loads:\n  - { name: shelf load, region: other, force: [1, 0, 0], unit: N }\n",
    );
    expect(only(text).problem).toBe('Two loads are called "shelf load".');
  });

  test("a requirement naming a load that has errors isn't reported twice", () => {
    const found = errors(
      withLoad("{ check: deflection, max: 1, unit: mm, load: shelf load }").replace(", unit: N }", " }"),
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.problem).toContain("unit is missing");
  });

  test("support directions", () => {
    const base = withLoad("{ check: mass, max: 1, unit: kg }");
    expect(only(base.replace("fixed: all", "fixed: [x, x]")).problem).toContain("listed twice");
    expect(only(base.replace("fixed: all", "fixed: [w]")).problem).toBe('"w" isn\'t a direction.');
    expect(only(base.replace("fixed: all", "fixed: []")).problem).toContain("which directions");
    expect(only(base.replace(", fixed: all", "")).problem).toContain("which directions");
    expect(only(base.replace("supports:\n", "supports:\n  - { region: bolt_holes, fixed: [z] }\n")).problem).toBe(
      'The region "bolt_holes" is supported twice.',
    );
  });
});

describe("materials and regions are names only", () => {
  test("material properties can't be written inline", () => {
    const error = only(
      "material: { name: AlSi10Mg, yield_strength: 230 }\nrequirements:\n  - { check: mass, max: 1, unit: kg }\n",
    );
    expect(error.problem).toBe("The material must be a name, not a list of values.");
    expect(error.fix).toContain("material list");
  });

  test("a region with a space suggests the underscore form", () => {
    const error = only(withLoad("{ check: mass, max: 1, unit: kg }").replace("region: load_face", "region: load face"));
    expect(error.fix).toBe('Use "load_face". Region names have no spaces.');
  });

  test("an unknown region, when the model's regions are known", () => {
    const error = only(valid, { regions: ["load_faces", "bolt_holes"] });
    expect(error.problem).toBe('There is no region called "load_face".');
    expect(error.fix).toBe('Did you mean "load_faces"?');
  });

  test("an unknown material, when the material list is known", () => {
    const error = only(valid, { materials: ["316l-lpbf-as-built", "pla-fdm"] });
    expect(error.problem).toBe('There is no material called "alsi10mg-lpbf-as-built".');
    expect(error.fix).toBe("Use one of the ids in the material list: 316l-lpbf-as-built, pla-fdm.");
  });
});

describe("several mistakes", () => {
  test("are all reported, in line order", () => {
    const found = errors(`requirements:
  - { check: mas, max: 1, unit: kg }
  - { check: min_wall, min: 1 }
  - { check: overhang_angle, min: 100, unit: deg }
`);
    expect(found.map((error) => error.line)).toEqual([2, 3, 4]);
  });

  test("format as file:line:column", () => {
    const found = errors("requirements:\n  - { check: mas, max: 1, unit: kg }\n");
    expect(formatErrors(found, "bracket/requirements.yaml")).toBe(
      'bracket/requirements.yaml:2:14: There is no check called "mas". Did you mean "mass"?',
    );
  });
});

describe("the material list", () => {
  test("its ids are accepted as materials, and a short name suggests them", async () => {
    const { parse } = await import("yaml");
    const file = await Bun.file(`${import.meta.dir}/../../../worker/src/Patina.Checks/Materials/materials.yaml`).text();
    const ids = (parse(file) as { materials: { id: string }[] }).materials.map((material) => material.id);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const result = parseRequirements(`material: ${id}\nrequirements:\n  - { check: mass, max: 1, unit: kg }\n`, {
        materials: ids,
      });
      expect(result.ok, id).toBe(true);
    }
    const error = only("material: AlSi10Mg\nrequirements:\n  - { check: mass, max: 1, unit: kg }\n", {
      materials: ids,
    });
    expect(error.fix).toBe('Did you mean "alsi10mg-lpbf-as-built" or "alsi10mg-lpbf-stress-relieved"?');
  });
});

describe("review follow-ups", () => {
  test("a quoted plain number gets the plain fix, not a made-up unit", () => {
    expect(only('requirements:\n  - { check: mass, max: "120", unit: g }\n').fix).toBe("Write a number, such as 1.5.");
    expect(only('requirements:\n  - { check: mass, max: "2kg" }\n').fix).toBe(
      'Write the number and the unit separately, as in "max: 2, unit: kg".',
    );
  });

  test("a negative pressure is accepted as suction", () => {
    const value = parsed(
      withLoad("{ check: mass, max: 1, unit: kg }").replace(
        "force: [0, 0, -500], unit: N",
        "pressure: -0.05, unit: MPa",
      ),
    );
    const load = value.loads[0];
    expect(load?.kind === "pressure" && load.pressure.working).toBe(-0.05);
  });

  test("micrometres with the Greek letter mu", () => {
    expect(
      parsed("requirements:\n  - { check: min_wall, min: 800, unit: μm }\n").requirements[0]?.min?.working,
    ).toBeCloseTo(0.8, 12);
  });
});

describe("what no check covers", () => {
  const list = "requirements:\n  - { check: single_body }\n";
  const needs = (text: string) => {
    const result = parseRequirements(`${list}${text}`);
    return result.ok ? result.value.notCovered : result.errors.map((it) => `${it.line}: ${it.problem}`);
  };

  test("is kept in order and once, and an empty list differs from none", () => {
    expect(needs("not_covered:\n  - Two holes\n  - Flat back\n  - Two holes\n")).toEqual(["Two holes", "Flat back"]);
    expect(needs("not_covered: []\n")).toEqual([]);
    expect(needs("")).toBeUndefined();
  });

  test("must be a list of short texts", () => {
    expect(needs("not_covered: Two holes\n")).toEqual(['3: "not_covered" must be a list of needs.']);
    expect(needs("not_covered:\n  - { holes: 2 }\n")).toEqual(["4: Each need must be one line of text."]);
    expect(needs("not_covered:\n")).toEqual(['3: "not_covered" is blank.']);
    expect(needs("not_covered:\n  - Flat back\n  -\n")).toEqual([expect.stringContaining("This need is blank.")]);
    // YAML reads an unquoted colon as a key, so the advice must work when followed.
    const colon = parseRequirements(`${list}not_covered:\n  - Screw holes: two M4\n`);
    expect(!colon.ok && colon.errors[0]?.fix).toContain("in quotes");
    expect(needs('not_covered:\n  - "Screw holes: two M4"\n')).toEqual(["Screw holes: two M4"]);
    expect(needs('not_covered: ["a\\nWhat changes:"]\n')?.[0]).toContain("line breaks");
  });
});

describe("loads that count the temperatures (#75)", () => {
  const heat = "heat:\n  - { region: hot, temperature: 90, unit: degC }\n";
  const file = (load: string, check = "{ check: max_stress, max: 90, unit: MPa, load: warm }", list = heat) =>
    `loads:\n  - ${load}\nsupports:\n  - { region: base, fixed: all }\n${list}requirements:\n  - ${check}\n`;
  const alone = "{ name: warm, stress_free: 68, stress_free_unit: degF }";

  test("can be of temperature alone, or have a force or a pressure too", () => {
    const value = parsed(file(alone));
    expect(value.loads).toEqual([
      {
        name: "warm",
        kind: "heat",
        stressFree: { value: 68, unit: "degF", working: expect.closeTo(20, 9) },
        line: 2,
      },
    ]);
    expect(value.requirements[0]?.heated).toBe(true);
    for (const push of ["force: [0, 0, -5], unit: N", "pressure: 2, unit: MPa"]) {
      const text = file(`{ name: warm, region: top, ${push}, stress_free: 20, stress_free_unit: degC }`);
      expect(parsed(text).loads[0]).toMatchObject({ region: "top", stressFree: { working: 20 } });
    }
    const [cold] = parsed(file("{ name: warm, region: top, pressure: 2, unit: MPa }")).requirements;
    expect(cold).not.toHaveProperty("heated");
  });

  test("never pass or fail yet, and the same check without the temperatures can", () => {
    expect(isNeverDecided({ check: "max_stress", heated: true })).toBe(true);
    expect(isNeverDecided({ check: "max_stress" })).toBe(false);
    expect(isNeverDecided({ check: "max_temperature" })).toBe(true);
  });

  test("their numbers are compared with the limit only if there is no doubt about them", () => {
    const heat = (value: number, because?: string) =>
      comparedUndecided({
        requirement: { check: "heat_transfer", min: [200] },
        outcome: "inconclusive",
        values: [value],
        because,
      });
    expect([heat(150, "undecided"), heat(250, "undecided"), heat(150), heat(250)]).toEqual([
      "misses",
      "within",
      "doubted",
      "doubted",
    ]);
    const factor = { requirement: { check: "buckling_factor", min: [3] }, values: [2.9], because: "close" };
    expect(comparedUndecided({ ...factor, outcome: "inconclusive" })).toBe("misses");
    expect(comparedUndecided({ ...factor, outcome: "fail" })).toBeUndefined();
    // Patina can pass or fail this one, so its result says all there is.
    const strength = { requirement: { check: "safety_factor", min: [2] }, outcome: "inconclusive", values: [1.9] };
    expect(comparedUndecided({ ...strength, because: "close" })).toBeUndefined();
  });

  test.each([
    ["{ name: warm, stress_free: 20 }", "The unit of the temperature without stress is missing"],
    ["{ name: warm, stress_free: 20, stress_free_unit: MPa }", "unit of stress or pressure"],
    ["{ name: warm, stress_free: -300, stress_free_unit: degC }", "colder than absolute zero"],
    ["{ name: warm, stress_free: cold, stress_free_unit: degC }", "isn't a number"],
    [
      "{ name: warm, stress_free: 20, stress_free_unit: degC, region: top }",
      '"region" is only for a load with a force',
    ],
    ["{ name: warm, stress_free: 20, stress_free_unit: degC, unit: N }", '"unit" is only for a load with a force'],
    ["{ name: warm, region: top, force: [0, 0, -5], unit: N, stress_free_unit: degC }", "but no temperature"],
    ["{ name: warm, region: top }", "no force or pressure"],
  ])("%s", (load, problem) => {
    expect(only(file(load)).problem).toContain(problem);
  });

  test("need a heat list, and can't be used for a stiffness", () => {
    expect(only(file(alone, undefined, "")).problem).toContain("nothing says where heat goes in and out");
    const stiffness = only(file(alone, "{ check: stiffness, min: 5, unit: N/mm, load: warm }"));
    expect(stiffness.problem).toContain("so it has no stiffness");
    expect(stiffness.fix).toContain('"deflection"');
  });
});

describe("heat", () => {
  const withHeat = (heat: string, requirement = "{ check: max_temperature, max: 80, unit: degC }") =>
    `material: alsi10mg-lpbf-as-built\nheat:\n${heat}\nrequirements:\n  - ${requirement}\n`;
  const cooled = "  - { region: base, temperature: 25, unit: degC }";

  test("reads each kind of entry, in °C, W and W/(m² K)", () => {
    const value = parsed(
      withHeat(
        [
          "  - { region: heater, heat_flow: 0.015, unit: kW, source: the chip's data sheet }",
          "  - { region: base, temperature: 298.15, unit: K }",
          "  - { region: fins, convection: 25, unit: W/(m^2*K), fluid: 68, fluid_unit: degF }",
        ].join("\n"),
        "{ check: max_temperature, max: 176, unit: degF, region: heater }",
      ),
    );
    const [heater, base, fins] = value.heat;
    expect(heater).toEqual({
      region: "heater",
      kind: "heat_flow",
      heatFlow: { value: 0.015, unit: "kW", working: 15 },
      source: "the chip's data sheet",
      line: 3,
    });
    expect(base?.kind === "temperature" && base.temperature.working).toBeCloseTo(25, 12);
    expect(fins?.kind === "convection" && fins.coefficient.working).toBe(25);
    expect(fins?.kind === "convection" && fins.fluid.working).toBeCloseTo(20, 12);
    const [check] = value.requirements;
    expect(check?.region).toBe("heater");
    expect(check?.max && !Array.isArray(check.max.working) && check.max.working).toBeCloseTo(80, 12);
  });

  test("a heat flow can be negative, taking heat out", () => {
    const value = parsed(withHeat(`${cooled}\n  - { region: cold_plate, heat_flow: -5, unit: W }`));
    expect(value.heat[1]).toMatchObject({ kind: "heat_flow", heatFlow: { working: -5 } });
  });

  test("files without heat read as before", () => {
    expect(parsed(valid).heat).toEqual([]);
  });

  test("the maximum temperature check needs a heat list", () => {
    const error = only("requirements:\n  - { check: max_temperature, max: 80, unit: degC }\n");
    expect(error.problem).toBe('The "max_temperature" check needs to know where heat goes in and out.');
    expect(error.fix).toContain('Add a "heat" list');
  });

  test("something has to set the temperature", () => {
    const error = only(withHeat("  - { region: heater, heat_flow: 15, unit: W }"));
    expect(error.path).toBe("heat");
    expect(error.problem).toContain("Nothing in the heat list sets the part's temperature");
  });

  test.each([
    ["  - { region: base }", "doesn't say what happens to the heat"],
    ["  - { region: base, temperature: 25, heat_flow: 5, unit: W }", 'both "temperature" and "heat_flow"'],
    ["  - { region: base, temperature: 25 }", "unit is missing. The value is a temperature"],
    ["  - { region: base, temperature: 25, unit: W }", '"W" is a unit of heat flow, but this value is a temperature'],
    ["  - { region: base, temperature: -300, unit: degC }", "-300 degC is colder than absolute zero"],
    ["  - { region: base, temperature: 0, unit: K }", "0 K is colder than absolute zero"],
    ["  - { region: base, temperature: 25, unit: degC, fluid: 20 }", '"fluid" is only for convection'],
    ["  - { region: base, convection: 25, unit: W/(m^2*K) }", "doesn't say how warm the air or liquid is"],
    ["  - { region: base, convection: 0, unit: W/(m^2*K), fluid: 20, fluid_unit: degC }", "can't be 0"],
    ["  - { region: base, convection: 25, unit: W/(m^2*K), fluid: 20 }", "fluid's unit is missing"],
    ["  - { region: base, convection: 25, unit: W/(m^2*K), fluid: 20, fluid_unit: W }", "unit of heat flow"],
    [
      "  - { region: base, temperature: 25, unit: degC, colour: red }",
      '"colour" isn\'t something a heat entry can have',
    ],
  ])("%s is refused", (entry, problem) => {
    expect(only(withHeat(entry)).problem).toContain(problem);
  });

  test("a zero heat flow is refused, and the missing cooling isn't reported on top", () => {
    const error = only(withHeat("  - { region: heater, heat_flow: 0, unit: W }"));
    expect(error.problem).toBe("The heat flow is zero.");
  });

  test("a region can be in the list once", () => {
    const error = only(withHeat(`${cooled}\n  - { region: base, heat_flow: 5, unit: W }`));
    expect(error.problem).toBe('The region "base" is in the heat list twice.');
  });

  test("regions must be ones the model marks", () => {
    const error = only(withHeat(cooled), { regions: ["bace"] });
    expect(error.problem).toBe('There is no region called "base".');
  });

  test("the limit must be above absolute zero, and the check doesn't take a load", () => {
    expect(only(withHeat(cooled, "{ check: max_temperature, max: -280, unit: degC }")).problem).toContain(
      "nothing is colder than absolute zero",
    );
    expect(only(withHeat(cooled, "{ check: max_temperature, max: 80, unit: degC, load: shelf }")).problem).toBe(
      'The "max_temperature" check doesn\'t use a load case.',
    );
  });

  test("heat must be a list", () => {
    expect(only(`heat: hot\n${withLoad("{ check: mass, max: 1, unit: kg }")}`).problem).toBe(
      '"heat" must be a list of heat entries.',
    );
  });
});

describe("fluids", () => {
  const withFluids = (...entries: string[]) =>
    `fluids:\n${entries.map((it) => `  - ${it}\n`).join("")}requirements:\n  - { check: single_body }\n`;
  const hot = "{ name: hot, inlet: hot_in, outlet: hot_out, source: The pump }";

  test("reads each fluid with its openings", () => {
    const value = parsed(withFluids(hot, "{ name: cold, inlet: cold_in, outlet: cold_out }"));
    expect(value.fluids).toEqual([
      { name: "hot", inlet: "hot_in", outlet: "hot_out", source: "The pump", line: 2 },
      { name: "cold", inlet: "cold_in", outlet: "cold_out", line: 3 },
    ]);
  });

  test("files without fluids read as before", () => {
    expect(parsed(valid).fluids).toEqual([]);
    expect(parsed("fluids: []\nrequirements:\n  - { check: single_body }\n").fluids).toEqual([]);
  });

  test.each([
    ["{ name: cold, inlet: cold_in }", "The opening name is missing.", 'Add "outlet: …".'],
    ["{ inlet: cold_in, outlet: cold_out }", "The fluid name is missing.", 'Add "name: …".'],
    ["{ name: cold water, inlet: a, outlet: b }", `"cold water" isn't a valid fluid name.`, 'Use "cold_water".'],
    ["{ name: cold, inlet: 2nd, outlet: b }", `"2nd" isn't a valid opening name.`, "such as hot_in"],
    ["{ name: cold, inlet: [a, b], outlet: c }", "The opening must be a name, not a list of values.", "such as hot_in"],
    ["{ name: hot, inlet: a, outlet: b }", 'Two fluids are called "hot".', "its own name"],
    ["{ name: cold, inlet: a, outlet: a }", 'The opening "a" is both the inlet and the outlet.', "of its own"],
    [
      "{ name: cold, inlet: hot_out, outlet: b }",
      'The opening "hot_out" is already the outlet of "hot".',
      "of its own",
    ],
    ["{ name: cold, inlet: a, outlte: b }", `"outlte" isn't something a fluid can have.`, 'Did you mean "outlet"?'],
    ["cold", 'Each fluid must be a set of "key: value" pairs.', "{ name: hot, inlet: hot_in, outlet: hot_out }"],
  ])("%s is refused", (entry, problem, fix) => {
    const error = only(withFluids(hot, entry));
    expect(error).toMatchObject({ line: 3, problem });
    expect(error.path).toStartWith("fluids[1]");
    expect(error.fix).toContain(fix);
  });

  const own =
    "{ density_kg_m3: 870, heat_capacity_j_kg_k: 2000, viscosity_pa_s: 0.03, conductivity_w_m_k: 0.13, source: A data sheet }";
  const flowing = (name: string, celsius: number, fluid = "water") =>
    `{ name: ${name}, inlet: ${name}_in, outlet: ${name}_out, fluid: ${fluid}, flow: 2, flow_unit: l/min, inlet_temperature: ${celsius}, inlet_temperature_unit: degC }`;
  const asking = (requirement: string, ...entries: string[]) =>
    withFluids(...entries).replace("{ check: single_body }", requirement);

  test("reads what flows, how much and how warm (#73)", () => {
    const [water, oil] = parsed(
      withFluids(
        flowing("hot", 60),
        `{ name: cold, inlet: a, outlet: b, fluid: ${own}, flow: 180, flow_unit: kg/h, inlet_temperature: 59, inlet_temperature_unit: degF }`,
      ),
    ).fluids;
    expect(water?.fluid).toBe("water");
    expect(water?.flow).toMatchObject({ value: 2, unit: "l/min", kind: "volume" });
    expect(water?.flow?.working).toBeCloseTo(2e-3 / 60, 15);
    expect(water?.inletTemperature).toEqual({ value: 60, unit: "degC", working: 60 });
    expect(oil?.fluid).toEqual({
      densityKgPerM3: 870,
      heatCapacityJPerKgK: 2000,
      viscosityPaS: 0.03,
      conductivityWPerMK: 0.13,
      source: "A data sheet",
    });
    expect(oil?.flow).toMatchObject({ kind: "mass" });
    expect(oil?.flow?.working).toBeCloseTo(0.05, 12);
    expect(oil?.inletTemperature?.working).toBeCloseTo(15, 12);
  });

  test("water has the same limits as in the worker", () => {
    const code = readFileSync(join(import.meta.dir, "../../../worker/src/Patina.Checks/Fluids/LiquidWater.cs"), "utf8");
    expect(code).toContain(`public const double LowestCelsius = ${WATER_CELSIUS.lowest};`);
    expect(code).toContain(`public const double HighestCelsius = ${WATER_CELSIUS.highest};`);
  });

  test.each([
    ["fluid: glycol", `Patina doesn't know "glycol".`, 'Use "fluid: water", or give its own properties'],
    ["fluid: 5", "This doesn't say what flows.", 'Use "fluid: water"'],
    ["fluid: { density_kg_m3: 870, source: x, viscosity: 3 }", '"viscosity" isn\'t something', "Did you mean"],
    [`fluid: ${own.replace("0.03", "0")}`, `"viscosity_pa_s" can't be 0.`, "over zero"],
    [
      `fluid: ${own.replace(", source: A data sheet", "")}`,
      "The fluid's own properties need a source.",
      "a data sheet",
    ],
    [`fluid: ${own.replace("density_kg_m3: 870, ", "")}`, 'own properties need "density_kg_m3"', "Give all four"],
    ["flow: 5", "The flow's unit is missing.", "l/min"],
    ["flow: 5, flow_unit: W", `"W" isn't a unit of flow`, "kg/s"],
    ["flow: 0, flow_unit: l/min", "A flow can't be 0.", "over zero"],
    ["flow: -2, flow_unit: g/s", "A flow can't be -2.", "over zero"],
    ["flow_unit: l/min", 'There is a unit but no "flow".', 'Add "flow"'],
    ["inlet_temperature: 20", "The inlet temperature's unit is missing.", "degC"],
    ["inlet_temperature_unit: K", 'There is a unit but no "inlet_temperature".', "remove"],
    ["inlet_temperature: -1, inlet_temperature_unit: K", "colder than absolute zero", "Correct"],
    // Kelvin, given as °C.
    [
      "fluid: water, inlet_temperature: 298, inlet_temperature_unit: degC",
      "Patina knows water from 0 to 100 degC",
      "unit",
    ],
  ])("a fluid with %s is refused", (extra, problem, fix) => {
    const error = only(withFluids(hot, `{ name: cold, inlet: a, outlet: b, ${extra} }`));
    expect(error.line).toBe(3);
    expect(error.problem).toContain(problem);
    expect(error.fix).toContain(fix);
  });

  test("a pressure drop is for one fluid, and heat goes between two", () => {
    const both = [flowing("hot", 60), flowing("cold", 15, own)];
    const drop = parsed(asking("{ check: pressure_drop, max: 0.02, unit: bar, fluid: cold }", ...both)).requirements;
    expect(drop[0]).toMatchObject({ check: "pressure_drop", fluid: "cold", max: { working: 2000 } });
    const heat = parsed(asking("{ check: heat_transfer, min: 1.5, unit: kW }", ...both)).requirements;
    expect(heat[0]).toMatchObject({ check: "heat_transfer", min: { working: 1500 } });
    // One for each fluid is fine, and two for one isn't.
    const each =
      "{ check: pressure_drop, max: 1, unit: kPa, fluid: hot }\n  - { check: pressure_drop, max: 2, unit: kPa, fluid: ";
    expect(parsed(asking(`${each}cold }`, ...both)).requirements).toHaveLength(2);
    expect(only(asking(`${each}hot }`, ...both)).problem).toBe('The "pressure_drop" check is listed twice for "hot".');
  });

  test.each([
    ["{ check: pressure_drop, max: 1, unit: kPa }", [flowing("hot", 60)], "needs to know which fluid", '"fluid: hot"'],
    ["{ check: pressure_drop, max: 1, unit: kPa, fluid: hot }", [], 'no fluid called "hot"', '"fluids" list'],
    ["{ check: pressure_drop, max: 1, unit: kPa, fluid: hit }", [flowing("hot", 60)], 'no fluid called "hit"', '"hot"'],
    ["{ check: pressure_drop, max: 1, unit: kPa, fluid: hot }", [hot], 'more about the fluid "hot"', "on line 2"],
    ["{ check: pressure_drop, min: 1, unit: kPa, fluid: hot }", [flowing("hot", 60)], "only a maximum", '"max:"'],
    ["{ check: pressure_drop, max: 0, unit: kPa, fluid: hot }", [flowing("hot", 60)], "can't be met", "unit"],
    ["{ check: heat_transfer, min: 5, unit: W }", [flowing("hot", 60)], "and the file has 1", "exactly two"],
    ["{ check: heat_transfer, min: 5, unit: W }", [], "and the file has none", "exactly two"],
    [
      "{ check: heat_transfer, min: 5, unit: W }",
      [flowing("a", 60), flowing("b", 50), flowing("c", 40)],
      "and the file has 3",
      "exactly two",
    ],
    ["{ check: heat_transfer, min: 5, unit: W }", [flowing("a", 60), hot], 'more about the fluid "hot"', '"flow"'],
    ["{ check: heat_transfer, min: 5, unit: W }", [flowing("a", 60), flowing("b", 60)], "same temperature", "Correct"],
    // The same temperature, although converting one of them leaves a rounding.
    [
      "{ check: heat_transfer, min: 5, unit: W }",
      [flowing("a", 60), flowing("b", 140).replace("degC", "degF")],
      "same temperature",
      "Correct",
    ],
    ["{ check: heat_transfer, min: 5, unit: W, fluid: a }", [flowing("a", 6), flowing("b", 60)], "one fluid", "Remove"],
    ["{ check: single_body, fluid: hot }", [hot], "isn't about one fluid", "Remove"],
    ["{ check: separate_fluids }", [], "which fluids flow through the part", "inlet: hot_in"],
    ["{ check: separate_fluids, min: 1 }", [hot], "", "Remove"],
    ["{ check: separate_fluids, fluid: hot }", [hot], "isn't about one fluid", "Remove"],
    ["{ check: min_fluid_wall, min: 1, unit: mm }", [], "and the file has none", "inlet: cold_in"],
    ["{ check: min_fluid_wall, min: 1, unit: mm }", [hot], "and the file has only one", "inlet: cold_in"],
    ["{ check: min_fluid_wall }", [hot, "{ name: cold, inlet: a, outlet: b }"], "", "min"],
    ["{ check: min_fluid_wall, min: 0, unit: mm }", [hot, "{ name: cold, inlet: a, outlet: b }"], "can't be met", ""],
  ])("%s with %# is refused", (requirement, fluids, problem, fix) => {
    const error = only(asking(requirement, ...fluids));
    expect(error.problem).toContain(problem);
    expect(error.fix).toContain(fix);
  });

  test("where the fluids go can be checked without saying what they are (#74)", () => {
    const [separate, wall] = parsed(
      asking(
        "{ check: separate_fluids }\n  - { check: min_fluid_wall, min: 0.1, unit: cm }",
        hot,
        "{ name: cold, inlet: a, outlet: b }",
      ),
    ).requirements;
    expect(separate).toMatchObject({ check: "separate_fluids" });
    expect(wall).toMatchObject({ check: "min_fluid_wall", min: { working: 1 } });
    // One fluid can leak out too.
    expect(parsed(asking("{ check: separate_fluids }", hot)).requirements).toHaveLength(1);
    expect(only(asking("{ check: separate_fluids }", flowing("hot", 200))).problem).toContain("Patina knows water");
  });

  test("a mistake in a fluid isn't reported again for the requirement that needs it", () => {
    const text = asking("{ check: heat_transfer, min: 5, unit: W }", flowing("hot", 60), flowing("cold", 200));
    expect(only(text).problem).toContain("Patina knows water");
    const drop = "{ check: pressure_drop, max: 5, unit: kPa, fluid: cold }";
    expect(only(asking(drop, flowing("cold", 200))).problem).toContain("Patina knows water");
  });

  test("a misspelled key at the top is noticed, and so is something that isn't a list", () => {
    expect(only("fluid: []\nrequirements:\n  - { check: single_body }\n").fix).toBe('Did you mean "fluids"?');
    expect(only("fluids: hot\nrequirements:\n  - { check: single_body }\n").problem).toBe(
      '"fluids" must be a list of fluids.',
    );
  });

  test("there can't be more than a model can mark", () => {
    const sdk = readFileSync(join(import.meta.dir, "../../../worker/src/Patina.Sdk/Fluids.cs"), "utf8");
    expect(sdk).toContain(`public const int Most = ${MOST_FLUIDS};`);
    const many = (count: number) =>
      withFluids(...Array.from({ length: count }, (_, i) => `{ name: f${i}, inlet: in${i}, outlet: out${i} }`));
    expect(parsed(many(MOST_FLUIDS)).fluids).toHaveLength(MOST_FLUIDS);
    expect(only(many(MOST_FLUIDS + 1)).problem).toBe("There are 9 fluids, and a part can have at most 8.");
  });
});

describe("what the part carries, and how it shakes", () => {
  const file = (carries: string, check = "{ check: min_frequency, min: 3000, unit: rpm }") =>
    `supports: [{ region: holes, fixed: all }]\n${carries}requirements:\n  - ${check}\n`;

  test("a mass comes with where its middle is", () => {
    const motor = '{ region: motor_face, mass: 1200, unit: g, offset: [0, 0, 25], source: "The data sheet" }';
    const { carries, requirements } = parsed(file(`carries: [${motor}]\n`));
    expect(carries).toMatchObject([
      {
        region: "motor_face",
        offsetMm: [0, 0, 25],
        source: "The data sheet",
        line: 2,
        mass: { value: 1200, unit: "g" },
      },
    ]);
    expect(carries?.[0]?.mass.working).toBeCloseTo(1.2, 12);
    expect(requirements[0]).toMatchObject({ check: "min_frequency", min: { value: 3000, unit: "rpm" } });
    expect((requirements[0]?.min as { working: number } | undefined)?.working).toBeCloseTo(50, 12);
  });

  test("carrying nothing is not the same as not saying", () => {
    expect(parsed(file("carries: none\n")).carries).toEqual([]);
    expect(parsed(file(""))).not.toHaveProperty("carries");
  });

  test.each([
    ["carries:\n", "doesn't say what the part carries"],
    ["carries: []\n", "doesn't say what the part carries"],
    ["carries: a motor\n", "doesn't say what the part carries"],
    ["carries: [{ region: a, mass: 1, unit: kg }]\n", "doesn't say where the middle of the mass is"],
    ["carries: [{ region: a, mass: 0, unit: kg, offset: [0, 0, 0] }]\n", "can't carry 0 kg"],
    ["carries: [{ region: a, mass: -1, unit: kg, offset: [0, 0, 0] }]\n", "can't carry -1 kg"],
    ["carries: [{ region: a, mass: 1, unit: N, offset: [0, 0, 0] }]\n", '"N"'],
    ["carries: [{ region: a, mass: 1, unit: kg, offset: [0, 0, 1e9] }]\n", "too far away"],
    ["carries: [{ region: a, mass: 1, unit: kg, offset: 25 }]\n", ""],
  ])("refuses %s", (carries, problem) => {
    expect(only(file(carries)).problem).toContain(problem);
  });

  test("a region carries one thing", () => {
    const one = "{ region: a, mass: 1, unit: kg, offset: [0, 0, 0] }";
    expect(only(file(`carries: [${one}, ${one}]\n`)).problem).toContain("carries two things");
  });

  test("needs to know what holds the part", () => {
    const text = "carries: none\nrequirements:\n  - { check: min_frequency, min: 60, unit: Hz }\n";
    expect(only(text).problem).toContain("what holds the part");
    expect(only(file("", "{ check: min_frequency, min: 60, unit: Hz, load: a }")).problem).toContain("load");
  });
});

describe("buckling and loads that repeat", () => {
  const strength = "fatigue: { strength: 0.2, unit: GPa, cycles: 10000000, source: The data sheet }\n";
  const repeating = "{ check: fatigue_factor, load: shelf load, repeats: released, min: 1.5 }";

  test("a fatigue strength comes from the user", () => {
    const { fatigue, requirements } = parsed(strength + withLoad(repeating));
    expect(fatigue).toMatchObject({ cycles: 1e7, source: "The data sheet", strength: { working: 200 } });
    expect(requirements[0]).toMatchObject({ check: "fatigue_factor", load: "shelf load", repeats: "released" });
    expect(only(withLoad(repeating)).problem).toContain("the stress that the material takes again and again");
  });

  test.each([
    [", source: The data sheet", "", "needs a source"],
    ["0.2", "0", "can't be 0"],
    ["10000000", "0.5", "can't be 0.5"],
    ["GPa", "mm", '"mm"'],
  ])("refuses a fatigue strength with %s changed to %s", (from, to, problem) => {
    expect(only(strength.replace(from, to) + withLoad(repeating)).problem).toContain(problem);
  });

  test("says how the load repeats, and only that check can", () => {
    const without = strength + withLoad(repeating.replace(" repeats: released,", ""));
    expect(only(without).problem).toContain("doesn't say how the load comes and goes");
    expect(only(strength + withLoad(repeating.replace("released", "daily"))).problem).toContain('"daily"');
    const factor = "{ check: safety_factor, load: shelf load, repeats: released, min: 2 }";
    expect(only(withLoad(factor)).problem).toContain("as if it came once");
    // The same load both ways is two questions.
    const both = withLoad(repeating) + withLoad(repeating.replace("released", "reversed")).split("requirements:\n")[1];
    expect(parsed(strength + both).requirements).toHaveLength(2);
  });

  test("a factor below 1 and a load that counts the temperatures are refused", () => {
    expect(only(withLoad("{ check: buckling_factor, load: shelf load, min: 0.5 }")).problem).toBeTruthy();
    const warm = (check: string) =>
      `${strength}heat: [{ region: hot, temperature: 90, unit: degC }]\n${withLoad(check).replace("unit: N }", "unit: N, stress_free: 20, stress_free_unit: degC }")}`;
    for (const check of [repeating, "{ check: buckling_factor, load: shelf load, min: 3 }"])
      expect(only(warm(check)).problem).toContain("can't take those into account yet");
  });

  test("Patina can't pass either yet, but a frequency can", () => {
    expect(["buckling_factor", "fatigue_factor", "min_frequency"].map((check) => isNeverDecided({ check }))).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe("the build direction", () => {
  const list = "requirements:\n  - { check: overhang_angle, min: 45, unit: deg }\n";

  test("is z unless the file says otherwise, and only its direction counts", () => {
    expect(parsed(list).buildDirection).toBeUndefined();
    expect(upOf(parsed(list))).toEqual([0, 0, 1]);
    expect(parsed(`build_direction: [0, -5, 0]\n${list}`).buildDirection).toEqual([0, -5, 0]);
    expect(upOf(parsed(`build_direction: [0, -5, 0]\n${list}`))).toEqual([0, -1, 0]);
    const [x, y, z] = upOf(parsed(`build_direction: [1, 0, 1]\n${list}`));
    expect([x, y, z]).toEqual([Math.SQRT1_2, 0, Math.SQRT1_2].map((it) => expect.closeTo(it, 12)));
  });

  test("is named by its axis if it has one", () => {
    expect([describeDirection([3, 0, 0]), describeDirection([0, 0, -1]), describeDirection([1, 0, 1])]).toEqual([
      "x",
      "-z",
      "[1, 0, 1]",
    ]);
  });

  test.each([
    ["[0, 0, 0]", "points nowhere"],
    ["x", "three numbers"],
    ["", "three numbers"],
    ["[1, 0]", "three numbers"],
    ["[up, 0, 0]", "isn't a number"],
    ["[1.0e-30, 0, 0]", "can't be used"],
    ["[1.0e+30, 0, 0]", "can't be used"],
    ["[.inf, 0, 0]", "isn't a usable number"],
  ])("refuses %s", (written, problem) => {
    const error = only(`build_direction: ${written}\n${list}`);
    expect(error.problem).toContain(problem);
    expect(error.line).toBe(1);
  });
});
