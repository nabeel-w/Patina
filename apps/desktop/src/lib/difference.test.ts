import { expect, test } from "bun:test";
import { COLOURS } from "@patina/ui";
import { DIFFERENCE_GRADIENT, difference, NOT_SCANNED_RGB } from "./difference.ts";

const hex = (it: number[]) =>
  `#${it
    .map((value) =>
      Math.round(value * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`.toUpperCase();

test("is pale where the scan agrees, and has a colour of its own to each side", () => {
  expect([0, 0.5, 1].map((t) => hex(difference(t)))).toEqual([COLOURS.cobalt, COLOURS.bone, COLOURS.copper]);
  expect(difference(-3)).toEqual(difference(0));
  expect(difference(7)).toEqual(difference(1));
  expect(difference(Number.NaN)).toEqual(difference(0.5));
  for (const colour of [COLOURS.cobalt, COLOURS.bone, COLOURS.copper]) expect(DIFFERENCE_GRADIENT).toContain(colour);
});

test("never uses a result's colour, and a place without a scan looks like none of it", () => {
  const results = [COLOURS.verdigris, COLOURS.crimson, COLOURS.amber] as string[];
  const light = (it: number[]) => it.reduce((sum, value) => sum + value, 0);
  for (let t = 0; t <= 1; t += 0.05) {
    expect(results).not.toContain(hex(difference(t)));
    expect(light(difference(t)) - light(NOT_SCANNED_RGB)).toBeGreaterThan(0.8);
  }
});
