import { describe, expect, test } from "bun:test";
import { diffRequirements } from "./changes.ts";
import { formatErrors, parseRequirements, type Requirements } from "./parse.ts";
import { carryingRegions, openRegions } from "./regions.ts";

const base = `loads:
  - { name: shelf, region: top, force: [0, 0, -100], unit: N }
  - { name: knock, region: side, force: [10, 0, 0], unit: N }
supports:
  - { region: back, fixed: all }
heat:
  - { region: heater, heat_flow: 5, unit: W }
  - { region: back, temperature: 20, unit: degC }
`;
const asked = "requirements:\n  - { check: safety_factor, min: 2, load: shelf }\n";
const limit = (region = "top", area = "2100", box = "[[0, 0, 50], [60, 40, 50]]") =>
  `regions:\n  - { region: ${region}, min_area_mm2: ${area}, within_mm: ${box} }\n`;

function read(text: string): Requirements {
  const result = parseRequirements(text);
  if (!result.ok) throw new Error(formatErrors(result.errors));
  return result.value;
}
function only(text: string) {
  const result = parseRequirements(text);
  if (result.ok) throw new Error("It should have failed.");
  expect(result.errors).toHaveLength(1);
  return result.errors[0] as (typeof result.errors)[number];
}

describe("limits on regions", () => {
  test("say the least area and the box to stay in", () => {
    expect(read(base + limit() + asked).regions).toEqual([
      { region: "top", minAreaMm2: 2100, withinMm: { min: [0, 0, 50], max: [60, 40, 50] }, line: 10 },
    ]);
    expect(read(base + asked).regions).toEqual([]);
  });

  test("mistakes are named, with what to do", () => {
    const wrong = (text: string) => {
      const { path, problem, fix } = only(base + text + asked);
      return `${path}: ${problem} ${fix}`;
    };
    expect(wrong(limit("topp"))).toContain(
      'regions[0].region: No load, support, carried mass, heat entry or requirement is on "topp"',
    );
    expect(wrong(limit("topp"))).toContain('"top"');
    expect(wrong(limit("top", "0"))).toContain("The smallest area can't be 0.");
    expect(wrong(limit("top", "2100 mm^2"))).toContain("isn't a number");
    expect(wrong(limit("top", "2100", "[0, 0, 50]"))).toContain("needs two corners");
    expect(wrong(limit("top", "2100", "[[0, 0, 50], [60, 40]]"))).toContain("three numbers");
    expect(wrong(limit("top", "2100", "[[0, 50, 50], [60, 40, 50]]"))).toContain("above the second in y");
    expect(wrong("regions:\n  - { region: top, min_area_mm2: 2100 }\n")).toContain("needs two corners");
    expect(wrong(`${limit()}  - { region: top, min_area_mm2: 1, within_mm: [[0, 0, 0], [1, 1, 1]] }\n`)).toContain(
      "in the regions list twice",
    );
  });

  test("another mistake in the file doesn't make a region look unused", () => {
    const text = `loads:\n  - { name: shelf, region: top, force: [0, 0, 0], unit: N }\nsupports:\n  - { region: back, fixed: all }\n${limit()}requirements:\n  - { check: mass, max: 1, unit: kg }\n`;
    expect(only(text).problem).toBe("The force is zero.");
  });

  test("the user sees which way each change goes", () => {
    const changes = (before: string, after: string) =>
      diffRequirements(read(base + before + asked), read(base + after + asked)).map((it) => [
        it.section,
        it.kind,
        it.direction,
        it.description,
      ]);
    const start = limit();
    expect(changes("", start)).toEqual([
      [
        "regions",
        "added",
        "stricter",
        'Added limits on the region "top": at least 2100 mm², and inside the box from (0, 0, 50) to (60, 40, 50) mm',
      ],
    ]);
    expect(changes(start, "")[0]?.slice(0, 3)).toEqual(["regions", "removed", "looser"]);
    expect(changes(start, limit("top", "1000"))).toEqual([
      ["regions", "changed", "looser", 'Limits on the region "top": smallest area changed from 2100 to 1000 mm²'],
    ]);
    expect(changes(start, limit("top", "2200"))[0]?.[2]).toBe("stricter");
    const box = (text: string) => changes(start, limit("top", "2100", text)).map((it) => it[2]);
    expect(box("[[0, 0, 40], [60, 40, 50]]")).toEqual(["looser"]);
    expect(box("[[0, 0, 50], [50, 40, 50]]")).toEqual(["stricter"]);
    expect(box("[[10, 0, 50], [70, 40, 50]]")).toEqual(["unclear"]);
    expect(changes(start, start)).toEqual([]);
  });
});

test("only a region that changes a simulated answer has to be held, and is open until it is", () => {
  const heat = "requirements:\n  - { check: max_temperature, max: 80, unit: degC }\n";
  const mass = "requirements:\n  - { check: mass, max: 1, unit: kg }\n";
  expect(carryingRegions(read(base + asked))).toEqual(["top", "back"]);
  expect(carryingRegions(read(base + heat))).toEqual(["heater", "back"]);
  expect(carryingRegions(read(base + mass))).toEqual([]);
  const warm = base.replace("unit: N }", "unit: N, stress_free: 20, stress_free_unit: degC }");
  expect(carryingRegions(read(warm + asked))).toEqual(["top", "back", "heater"]);
  expect(openRegions(read(base + limit() + asked))).toEqual(["back"]);
  // Where a stress is read decides it as much as where the load acts, but where a wall is measured isn't simulated.
  const web = `${asked}  - { check: max_stress, max: 90, unit: MPa, load: shelf, region: web }\n`;
  expect(openRegions(read(base + limit() + web))).toEqual(["back", "web"]);
  const wall = `${asked}  - { check: min_wall, min: 2, unit: mm, region: web }\n`;
  expect(openRegions(read(base + limit() + wall))).toEqual(["back"]);
});

test("a frequency depends on what holds the part and on what it carries, and on no load", () => {
  const shakes = "requirements:\n  - { check: min_frequency, min: 60, unit: Hz }\n";
  const carries = "carries: [{ region: motor_face, mass: 1, unit: kg, offset: [0, 0, 9] }]\n";
  expect(carryingRegions(read(base + shakes))).toEqual(["back"]);
  expect(carryingRegions(read(base + carries + shakes))).toEqual(["back", "motor_face"]);
  expect(carryingRegions(read(base + carries + asked))).toEqual(["top", "back"]);
});
