import { expect, test } from "bun:test";
import { typedNumber } from "./typed.ts";

test("a point or a comma can come before the decimals", () => {
  expect(typedNumber(" 2.5 ")).toBe(2.5);
  expect(typedNumber("2,5")).toBe(2.5);
  expect(typedNumber("0,125")).toBe(0.125);
  expect(typedNumber("-12,75")).toBe(-12.75);
  expect(typedNumber("1000")).toBe(1000);
});

test("what isn't a number, or could mean two, is refused", () => {
  for (const text of ["", " ", "thick", "1,000", "-1,000", "12,500", "1,000,000", "1,000.5"])
    expect(typedNumber(text)).toBeNaN();
});
