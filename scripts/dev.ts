// Runs one task across TypeScript, C# and Rust: bun run build | check | test | format
import { join } from "node:path";
import { root, run } from "./tools.ts";

const worker = join(root, "worker");
const sandbox = join(root, "sandbox");

const tasks: Record<string, () => Promise<void>> = {
  async build() {
    await run(["bun", "x", "tsc"]);
    await run(["dotnet", "build", "--no-restore", "-c", "Release"], worker);
    await run(["cargo", "build", "--locked", "--release"], sandbox);
  },
  async check() {
    await run(["bun", "x", "biome", "ci"]);
    await run(["bun", "x", "tsc"]);
    await run(["bun", "run", "generate", "--check"]);
    await run(["dotnet", "format", "--no-restore", "--verify-no-changes"], worker);
    await run(["cargo", "fmt", "--check"], sandbox);
    await run(["cargo", "clippy", "--locked", "--all-targets", "--", "-D", "warnings"], sandbox);
    await run(["node", "scripts/changelog.mjs", "check"]);
    await run(["node", "scripts/check-links.mjs"]);
  },
  async test() {
    await run(["node", "--test", "scripts/changelog.test.mjs"]);
    await run(["bun", "test", "packages", "apps"]);
    await run(["cargo", "build", "--locked", "--release"], sandbox); // The C# tests start it.
    await run(["dotnet", "test", "--no-restore", "-c", "Release"], worker); // Also builds what the next line uses.
    await run([
      "bun",
      "test",
      "./packages/core/src/build.e2e.ts",
      "./packages/core/src/versions.e2e.ts",
      "./packages/core/src/mcp.e2e.ts",
      "./packages/core/src/agent.e2e.ts",
      "./packages/core/src/bench.e2e.ts",
    ]);
    await run(["bun", "run", "package"]);
    await run(["bun", "test", "./packages/core/src/package.e2e.ts"]);
    await run(["cargo", "test", "--locked"], sandbox);
  },
  async format() {
    await run(["bun", "x", "biome", "check", "--write"]);
    await run(["dotnet", "format", "--no-restore"], worker);
    await run(["cargo", "fmt"], sandbox);
  },
};

const task = tasks[process.argv[2] ?? ""];
if (!task) {
  console.error(`Usage: bun run ${Object.keys(tasks).join(" | ")}`);
  process.exit(2);
}
try {
  await task();
} catch (error) {
  console.error(`\n${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
