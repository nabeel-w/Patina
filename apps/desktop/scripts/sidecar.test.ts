import { expect, test } from "bun:test";
import { compileCommand } from "./sidecar.ts";

test("the compiled core never loads a project's bunfig.toml, .env, tsconfig.json or package.json", () => {
  // It runs in project folders, which can come from anyone (#205).
  const command = compileCommand("/out/patina-core", true);
  for (const kind of ["bunfig", "dotenv", "tsconfig", "package-json"])
    expect(command).toContain(`--no-compile-autoload-${kind}`);
  expect(command).not.toContain("--define");
  expect(compileCommand("/out/patina-core", false)).toContain("--define");
});
