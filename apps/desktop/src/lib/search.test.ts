import { expect, test } from "bun:test";
import type { Slider, Trial } from "@patina/app-protocol";
import { difference, firstForm, type Search, type SearchForm, searchFrom, withTrial } from "./search.ts";

const SLIDERS: Slider[] = [
  { name: "Thickness", label: "Plate thickness", unit: "mm", min: 2, max: 20, default: 5, value: 6, saved: 6 },
  { name: "Hole", label: "Screw hole", unit: "mm", min: 3, max: 6, default: 4.5, value: 4.5, saved: 4.5 },
  { name: "Ribs", label: "Ribs", default: 4, value: 4, saved: 4 },
];
const asked = (change: (form: SearchForm) => void) => {
  const form = firstForm(SLIDERS);
  change(form);
  return searchFrom(form, SLIDERS, (it) => (it.name === "Hole" ? 5 : it.saved));
};
const size = (form: SearchForm, name: string) => form.sizes[name] as SearchForm["sizes"][string];

test("every size with limits may change at first, and one without stays", () => {
  expect(asked(() => {})).toEqual({
    search: { limits: { Thickness: { min: 2, max: 20 }, Hole: { min: 3, max: 6 } }, trials: 100, minutes: 60 },
  });
});

test("a size that isn't ticked is held where its slider stands", () => {
  const held = asked((form) => {
    size(form, "Hole").may = false;
    Object.assign(size(form, "Ribs"), { may: true, from: "2", to: "8" });
    Object.assign(size(form, "Thickness"), { from: "3.5" });
  });
  expect(held).toMatchObject({
    search: { limits: { Thickness: { min: 3.5, max: 20 }, Hole: { min: 5, max: 5 }, Ribs: { min: 2, max: 8 } } },
  });
});

test.each<[string, (form: SearchForm) => void]>([
  ["Tick at least one", (form) => Object.assign(form, { sizes: {} })],
  ["how small and how large Ribs", (form) => Object.assign(size(form, "Ribs"), { may: true })],
  ["how small and how large Plate", (form) => Object.assign(size(form, "Thickness"), { from: "thin" })],
  ["smallest has to be less", (form) => Object.assign(size(form, "Thickness"), { from: "8", to: "8" })],
  ["The model allows 2 to 20 for Plate thickness", (form) => Object.assign(size(form, "Thickness"), { to: "21" })],
  ["whole number from 2 to 10000", (form) => Object.assign(form, { trials: "1.5" })],
  ["minutes have to be more than 0", (form) => Object.assign(form, { minutes: "0" })],
])("says what is wrong: %s", (problem, change) => {
  expect(asked(change)).toEqual({ problem: expect.stringContaining(problem) });
});

test("keeps the latest designs and the lightest of those that look good", () => {
  const trial = (number: number, volumeMm3: number | undefined, good: boolean): Trial => ({
    number,
    sizes: [],
    good,
    text: "",
    ...(volumeMm3 === undefined ? {} : { volumeMm3 }),
  });
  const all = [
    trial(1, 900, true),
    trial(2, 100, false),
    trial(3, 700, true),
    trial(4, undefined, false),
    trial(5, 800, true),
    trial(6, 750, false),
  ];
  const search = all.reduce<Search>(withTrial, { from: {}, tried: 0, good: 0, recent: [] });
  expect(search).toMatchObject({ tried: 6, good: 3, lightest: { number: 3 } });
  expect(search.recent.map((it) => it.number)).toEqual([6, 5, 4, 3, 2]);
});

test("says how much less material, also when it is more", () => {
  expect(difference({ was: 16_230, value: 12_710 })).toBe("21.7% less");
  expect(difference({ was: 100, value: 122 })).toBe("22.0% more");
  expect(difference({ was: 10_000, value: 9_999 })).toBe("about the same");
});
