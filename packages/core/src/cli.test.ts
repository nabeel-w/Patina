import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { run } from "./cli.ts";

let output: ReturnType<typeof spyOn>;
let errors: ReturnType<typeof spyOn>;
beforeEach(() => {
  output = spyOn(console, "log").mockImplementation(() => {});
  errors = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  output.mockRestore();
  errors.mockRestore();
});

test("prints its version", async () => {
  expect(await run(["--version"])).toBe(0);
  expect(output).toHaveBeenCalledWith("patina 0.0.0 (protocol 10)");
});

const model = import.meta.path; // Any file that exists.
test.each([
  [["fly"], "no command"],
  [["build"], "one model file"],
  [["build", model, model], "one model file"],
  [["build", "/nowhere/Bracket.cs"], "no file at"],
  [["build", model, "--voxel", "small"], "must be a number"],
  [["build", model, "--voxel", "0"], "more than 0"],
  [["build", model, "--voxel="], "must be a number"],
  [["build", model, "--param", "Plate"], "Name=value"],
  [["build", model, "--param", "Plate="], "must be a number"],
  [["build", model, "--param", "Plate=6", "--param", "Plate=7"], "given twice"],
  [["build", model, "--out", "Bracket.cs"], "end in .stl"],
  [["build", model, "--out", "/nowhere/part.stl"], "no folder at"],
  [["build", model, "--colour", "red"], "--colour"],
])("%j is wrong usage", async (args, reason) => {
  expect(await run(args)).toBe(2);
  expect(errors.mock.calls[0]?.[0]).toContain(reason);
});
