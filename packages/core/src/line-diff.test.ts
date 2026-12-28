import { expect, test } from "bun:test";
import { diffLines, MOST_PAIRS } from "./line-diff.ts";

const model = (thickness: string) =>
  [
    "using Patina.Sdk;",
    "",
    "class Bracket",
    "{",
    `    [Param("Plate")] public float Plate = ${thickness};`,
    "}",
    "",
  ].join("\n");

test("an edited line shows as removed then added, with the lines around it", () => {
  expect(diffLines(model("5f"), model("6f"), 1)).toEqual([
    { kind: "skipped", count: 3 },
    { kind: "same", text: "{" },
    { kind: "removed", text: '    [Param("Plate")] public float Plate = 5f;' },
    { kind: "added", text: '    [Param("Plate")] public float Plate = 6f;' },
    { kind: "same", text: "}" },
  ]);
});

test("the same text has no changes, and a new file is all added", () => {
  expect(diffLines("a\nb\n", "a\nb\n")?.every((it) => it.kind === "same" || it.kind === "skipped")).toBe(true);
  expect(diffLines("", "a\nb")).toEqual([
    { kind: "added", text: "a" },
    { kind: "added", text: "b" },
  ]);
  expect(diffLines("a\r\nb\r\n", "a\nb\n")?.some((it) => it.kind === "added" || it.kind === "removed")).toBe(false);
});

test("lines added and removed in several places are each found", () => {
  const before = ["1", "2", "3", "4", "5", "6", "7", "8", "9"].join("\n");
  const after = ["0", "1", "2", "3", "4", "6", "7", "8", "9", "10"].join("\n");
  const changed = diffLines(before, after, 0)?.filter((it) => it.kind !== "skipped");
  expect(changed).toEqual([
    { kind: "added", text: "0" },
    { kind: "removed", text: "5" },
    { kind: "added", text: "10" },
  ]);
});

test("files too large to match line by line are only said to differ", () => {
  const side = Math.ceil(Math.sqrt(MOST_PAIRS)) + 10;
  const many = (prefix: string) => Array.from({ length: side }, (_, index) => `${prefix}${index}`).join("\n");
  expect(diffLines(many("a"), many("b"))).toBeUndefined();
  // A small edit to a large file is still matched, because the same start and end are set aside first.
  expect(
    diffLines(`${many("a")}\nend`, `${many("a")}\nend!`)?.filter((it) => it.kind !== "same" && it.kind !== "skipped"),
  ).toEqual([
    { kind: "removed", text: "end" },
    { kind: "added", text: "end!" },
  ]);
});
