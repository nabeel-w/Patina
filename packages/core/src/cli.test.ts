import { expect, test } from "bun:test";
import { run } from "./cli.ts";

test("prints its version", () => {
  expect(run(["--version"])).toEqual({ output: "patina 0.0.0 (protocol 1)", exitCode: 0 });
});

test("rejects unknown commands", () => {
  expect(run(["fly"]).exitCode).toBe(2);
});
