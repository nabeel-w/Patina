// The logo in half blocks, against points whose part is known from logo.svg.
import { describe, expect, test } from "bun:test";
import { logoCells, logoPixels, partAt } from "./logo.ts";

describe("the logo", () => {
  test.each([
    // Inside each shape of logo.svg, by its own corners.
    [[140, 45], "rust"],
    [[50, 170], "rust"],
    [[115, 140], "core"],
    [[230, 140], "verdigris"],
    // Between the shapes, and outside them.
    [[160, 160], undefined],
    [[10, 10], undefined],
    [[270, 270], undefined],
  ] as const)("knows which part covers %j", (point, part) => {
    expect(partAt(point)).toBe(part);
  });

  test("is drawn square, with all three parts, and nothing else", () => {
    const pixels = logoPixels(20);
    expect(pixels).toHaveLength(20);
    for (const row of pixels) expect(row).toHaveLength(20);
    const parts = new Set(pixels.flat());
    expect(parts).toEqual(new Set(["rust", "core", "verdigris", undefined]));
  });

  test("keeps the top of the P at the top and the verdigris at the lower right", () => {
    const pixels = logoPixels(20);
    // The tip of the top face is in the middle of the first row.
    expect(pixels[0]?.slice(9, 11)).toEqual(["rust", "rust"]);
    expect(pixels[0]?.[8]).toBeUndefined();
    expect(pixels[0]?.[0]).toBeUndefined();
    expect(pixels[15]?.[17]).toBe("verdigris");
    expect(pixels[12]?.[2]).toBe("rust");
  });

  test("gives two pixels to each character, the upper one in front", () => {
    const pixels = logoPixels(20);
    const cells = logoCells(20);
    expect(cells).toHaveLength(10);
    cells.forEach((row, y) => {
      expect(row).toHaveLength(20);
      row.forEach((cell, x) => {
        const [top, bottom] = [pixels[2 * y]?.[x], pixels[2 * y + 1]?.[x]];
        if (!top && !bottom) expect(cell).toEqual({ text: " " });
        else if (top && top === bottom) expect(cell).toEqual({ text: "█", fg: top });
        else if (top) expect(cell).toEqual({ text: "▀", fg: top, ...(bottom ? { bg: bottom } : {}) });
        else expect(cell).toEqual({ text: "▄", fg: bottom });
      });
    });
  });

  test.each([0, 1, 7])("refuses %d columns", (size) => {
    expect(() => logoCells(size)).toThrow("even number of columns");
  });
});
