import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checks } from "./checks.ts";
import { limitsOf, withLimits } from "./limits.ts";
import { PLAIN_CHECKS, plainName, withPlainName } from "./names.ts";

const FILE = `# My bracket
material: pla-fdm
requirements:
  - { check: mass, max: 120, unit: g } # light enough to post
  - check: size
    max: [70, 50, 70.5]
    unit: mm
  - { check: single_body }
  - { check: through_holes, count: 4, min: 3.9, max: 4.3, unit: mm }
not_covered: []
`;

test("reads each limit as the file writes it", () => {
  expect(limitsOf(FILE)).toEqual([
    { index: 0, check: "mass", unit: "g", fields: [{ field: "max", value: 120 }] },
    {
      index: 1,
      check: "size",
      unit: "mm",
      fields: [
        { field: "max", axis: 0, value: 70 },
        { field: "max", axis: 1, value: 50 },
        { field: "max", axis: 2, value: 70.5 },
      ],
    },
    {
      index: 3,
      check: "through_holes",
      unit: "mm",
      fields: [
        { field: "count", value: 4 },
        { field: "min", value: 3.9 },
        { field: "max", value: 4.3 },
      ],
    },
  ]);
  expect(limitsOf("requirements: [{ check: nothing }]")).toBeUndefined();
});

test("changes only the numbers asked for, and keeps the comments and the layout", () => {
  const edited = withLimits(FILE, [
    { index: 0, field: "max", value: 1500 },
    { index: 3, field: "count", value: 6 },
    { index: 1, field: "max", axis: 2, value: 8 },
  ]);
  expect(edited).toBe(
    FILE.replace("max: 120", "max: 1500").replace("count: 4", "count: 6").replace("70, 50, 70.5", "70, 50, 8"),
  );
  expect(withLimits(FILE, [])).toBe(FILE);
});

test("a place that isn't in the file is refused, not guessed", () => {
  expect(withLimits(FILE, [{ index: 9, field: "max", value: 1 }])).toBeUndefined();
  expect(withLimits(FILE, [{ index: 0, field: "min", value: 1 }])).toBeUndefined();
  expect(withLimits(FILE, [{ index: 0, field: "max", value: Number.NaN }])).toBeUndefined();
});

test("every check has a plain name, and the user guide calls it the same", () => {
  const guide = readFileSync(join(import.meta.dir, "../../../docs/guide.md"), "utf8");
  expect(Object.keys(PLAIN_CHECKS).sort()).toEqual(Object.keys(checks).sort());
  for (const [check, { name }] of Object.entries(PLAIN_CHECKS))
    expect({ check, inGuide: guide.includes(`**${name}** (\`${check}\`)`) }).toEqual({ check, inGuide: true });
  expect(plainName("toString")).toBe("toString");
});

test("a change is told with the check's plain name", () => {
  expect(withPlainName("min_wall on arm: min changed from 1 mm to 2 mm")).toBe(
    "Thinnest wall on arm: min changed from 1 mm to 2 mm",
  );
  expect(withPlainName("Requirement added: mass: at most 30 g")).toBe("Requirement added: Mass: at most 30 g");
  expect(withPlainName('Load "mass": force changed')).toBe('Load "mass": force changed');
});
