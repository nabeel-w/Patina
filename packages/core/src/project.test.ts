import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLimits } from "./project.ts";

let folder: string;
let model: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "patina-project-"));
  mkdirSync(join(folder, "model"));
  model = join(folder, "model", "Bracket.cs");
});
afterEach(() => rmSync(folder, { recursive: true }));
const settings = (text: string) => writeFileSync(join(folder, "patina.yaml"), text);

test("uses 2 minutes and 4 GB when the project doesn't say", () => {
  expect(readLimits(model)).toEqual({ timeSeconds: 120, memoryMb: 4096 });
  settings("name: bracket\n");
  expect(readLimits(model)).toEqual({ timeSeconds: 120, memoryMb: 4096 });
  settings("");
  expect(readLimits(model)).toEqual({ timeSeconds: 120, memoryMb: 4096 });
});

test("reads either limit from the project", () => {
  settings("limits:\n  time_seconds: 300\n");
  expect(readLimits(model)).toEqual({ timeSeconds: 300, memoryMb: 4096 });
  settings("limits: { memory_mb: 8192 }\n");
  expect(readLimits(model)).toEqual({ timeSeconds: 120, memoryMb: 8192 });
});

test.each([
  ["limits: { time_second: 300 }", "time_second"],
  ["limits: { time_seconds: -1 }", "limits.time_seconds"],
  ["limits: { time_seconds: .inf }", "limits.time_seconds"],
  ["limits: { memory_mb: lots }", "limits.memory_mb"],
  ["limits: [", "not valid YAML"],
])("refuses %s", (text, expected) => {
  settings(text);
  expect(() => readLimits(model)).toThrow(expected);
});
