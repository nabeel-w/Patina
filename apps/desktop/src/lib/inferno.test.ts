import { expect, test } from "bun:test";
import { inferno } from "./inferno.ts";

const rgb = (t: number) => inferno(t).map((it) => Math.round(it * 255));

test("the scale runs from Inferno's black to its pale yellow", () => {
  expect(rgb(0)).toEqual([0, 0, 4]);
  expect(rgb(1)).toEqual([252, 255, 164]);
  // matplotlib's table gives (188, 55, 84) at 0.5. Drawn straight between the points, it is within a few steps of that.
  const half = rgb(0.5);
  for (const [index, expected] of [188, 55, 84].entries())
    expect(Math.abs((half[index] ?? 0) - expected)).toBeLessThan(12);
});

test("it gets lighter all the way, so that higher always reads as more", () => {
  const lightness = (t: number) => {
    const [r, g, b] = inferno(t);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (let t = 0.05; t <= 1; t += 0.05) expect(lightness(t)).toBeGreaterThan(lightness(t - 0.05));
});

test("anything outside the scale is held at its ends", () => {
  expect(inferno(-3)).toEqual(inferno(0));
  expect(inferno(7)).toEqual(inferno(1));
  expect(inferno(Number.NaN)).toEqual(inferno(0));
});
