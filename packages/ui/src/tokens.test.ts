import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COLOURS, contrast, ON_ACTION, ROLES, SHAPE_COLOURS, SURFACES, TEXT } from "./tokens.ts";

const css = readFileSync(join(import.meta.dir, "theme.css"), "utf8");
const design = readFileSync(join(import.meta.dir, "..", "..", "..", "docs", "design.md"), "utf8");

test("the colours are the design document's", () => {
  for (const [name, hex] of Object.entries(COLOURS)) {
    const title = name[0]?.toUpperCase() + name.slice(1);
    expect(design, name).toContain(`| ${title} | \`${hex}\` |`);
  }
});

test("Tailwind has the same colours, and no others", () => {
  const found = [...css.matchAll(/--color-([a-z]+):\s*(#[0-9a-f]{6})/gi)].map(([, name, hex]) => [
    name,
    hex?.toUpperCase(),
  ]);
  expect(Object.fromEntries(found)).toEqual(COLOURS);
  expect(css).toContain("--color-*: initial;");
});

test("every text colour can be read on every surface, at 4.5 to 1 or more", () => {
  for (const text of TEXT)
    for (const surface of SURFACES)
      expect(contrast(COLOURS[text], COLOURS[surface]), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
  expect(contrast(COLOURS[ON_ACTION], COLOURS[ROLES.action])).toBeGreaterThanOrEqual(4.5);
});

test("contrast is WCAG's, against known answers", () => {
  expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
  expect(contrast("#FFFFFF", "#FFFFFF")).toBe(1);
  // The figures in docs/design.md, against Soot.
  expect(contrast(COLOURS.bone, COLOURS.soot)).toBeCloseTo(15.4, 1);
  expect(contrast(COLOURS.verdigris, COLOURS.soot)).toBeCloseTo(7.2, 1);
  expect(contrast(COLOURS.crimson, COLOURS.soot)).toBeCloseTo(5.7, 1);
  expect(() => contrast("red", "#000000")).toThrow("#RRGGBB");
});

test("the shapes of a comparison never wear a result's colour, and their markers stand out", () => {
  for (const colour of SHAPE_COLOURS) {
    expect([ROLES.pass, ROLES.fail, ROLES.doubt, ROLES.action] as string[]).not.toContain(colour);
    expect(contrast(COLOURS[colour], COLOURS[ROLES.panel])).toBeGreaterThanOrEqual(3);
  }
});

test("pass, fail and doubt each have their own colour", () => {
  const results = [ROLES.pass, ROLES.fail, ROLES.doubt];
  expect(new Set(results).size).toBe(3);
  expect(results).not.toContain(ROLES.action);
});
