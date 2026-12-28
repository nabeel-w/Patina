import { expect, test } from "bun:test";
import type { Slider } from "@patina/app-protocol";
import { hasRange, shown, stepFor, unsaved, valueFrom } from "./sliders.ts";

const thickness: Slider = {
  name: "T",
  label: "Thickness",
  unit: "mm",
  min: 2,
  max: 20,
  default: 5,
  value: 5,
  saved: 5,
};
const free: Slider = { name: "H", label: "Holes", default: 4, value: 4, saved: 4 };

test("a slider needs both ends from the model, the right way round", () => {
  expect(hasRange(thickness)).toBe(true);
  expect(hasRange(free)).toBe(false);
  expect(hasRange({ ...thickness, max: 2 })).toBe(false);
});

test("the step gives about a hundred positions", () => {
  expect(stepFor(thickness)).toBe(0.1);
  expect(stepFor({ ...thickness, min: 0, max: 1000 })).toBe(10);
  expect(stepFor({ ...thickness, min: 0, max: 0.5 })).toBeCloseTo(0.001);
});

test("a typed value is held to the model's ends, and text that isn't a number is refused", () => {
  expect(valueFrom("7.5", thickness)).toBe(7.5);
  expect(valueFrom("7,5", thickness)).toBe(7.5);
  expect(valueFrom("100", thickness)).toBe(20);
  expect(valueFrom("-3", thickness)).toBe(2);
  expect(valueFrom("", thickness)).toBeUndefined();
  expect(valueFrom("thick", thickness)).toBeUndefined();
  expect(valueFrom("Infinity", free)).toBeUndefined();
  expect(valueFrom("-3", free)).toBe(-3);
});

test("values show with the digits their step needs", () => {
  expect(shown(2.5000001, thickness)).toBe("2.5");
  expect(shown(12, thickness)).toBe("12");
});

test("only values that differ from params.json are unsaved", () => {
  expect(unsaved([thickness, free], { T: 5, H: 6 }).map((it) => it.name)).toEqual(["H"]);
});
