// The sums behind the light and the finer picture (#276). What they draw was looked at by eye: see the README.
import { expect, test } from "bun:test";
import { lookInPixel, PICTURES } from "./picture.ts";
import { directionsOfLight, LAMP_AT } from "./shade.ts";

const length = (of: readonly number[]) => Math.hypot(...of);

test("the room's light comes evenly from all around, from the first few directions on", () => {
  const all = directionsOfLight();
  for (const { towards } of all) expect(length(towards)).toBeCloseTo(1, 6);
  for (const count of [36, all.length]) {
    const room = all.slice(0, count).filter((it) => it.from === "room");
    const mean = [0, 1, 2].map((axis) => room.reduce((sum, it) => sum + (it.towards[axis] ?? 0), 0) / room.length);
    expect(length(mean)).toBeLessThan(0.08);
  }
});

test("the lamp is a small round one where the scene's lamp is", () => {
  expect(length(LAMP_AT)).toBeCloseTo(1, 6);
  const lamp = directionsOfLight().filter((it) => it.from === "lamp");
  expect(lamp.length).toBeGreaterThanOrEqual(48);
  for (const { towards } of lamp) {
    const along = towards.reduce((sum, it, axis) => sum + it * (LAMP_AT[axis] ?? 0), 0);
    // Within 8 degrees of its middle.
    expect(along).toBeGreaterThan(Math.cos((8 * Math.PI) / 180));
  }
});

test("the finer pictures look all over the pixel, and the first at its middle", () => {
  const looks = Array.from({ length: PICTURES }, (_, it) => lookInPixel(it));
  expect(looks[0]).toEqual([0, 0]);
  expect(new Set(looks.map(String)).size).toBe(PICTURES);
  for (const axis of [0, 1] as const) {
    const at = looks.map((it) => it[axis]);
    expect(Math.min(...at)).toBeGreaterThanOrEqual(-0.5);
    expect(Math.max(...at)).toBeLessThan(0.5);
    expect(Math.abs(at.reduce((sum, it) => sum + it, 0) / PICTURES)).toBeLessThan(0.06);
  }
});
