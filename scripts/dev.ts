// Runs one task across TypeScript, C# and Rust: bun run build | check | test | format
import { join } from "node:path";
import { env, root, run } from "./tools.ts";

const worker = join(root, "worker");
const sandbox = join(root, "sandbox");
const desktop = join(root, "apps", "desktop");
const shell = join(desktop, "src-tauri");

/**
 * The desktop app's window needs WebKitGTK on Linux (libwebkit2gtk-4.1-dev). Elsewhere the system has a web view.
 * Without it the window is skipped, except in CI, which installs it.
 */
function canBuildWindow(): boolean {
  if (process.platform !== "linux") return true;
  if (Bun.spawnSync(["pkg-config", "--exists", "webkit2gtk-4.1"]).exitCode === 0) return true;
  const why = "WebKitGTK isn't installed (libwebkit2gtk-4.1-dev). See apps/desktop/README.md.";
  if (process.env.CI) throw new Error(`The desktop app's window can't be built, because ${why}`);
  console.log(`\nSkipping the desktop app's window, because ${why}`);
  return false;
}

// Next.js reports how it is used unless told not to. Patina sends nothing that the person didn't ask for.
env.NEXT_TELEMETRY_DISABLED = "1";

/** The window's Rust needs the pages and the sidecar to exist, because Tauri checks for both when it compiles. */
async function prepareWindow() {
  await run(["bun", "x", "next", "build"], desktop);
  await run(["bun", "run", "sidecar"], desktop);
}

const tasks: Record<string, () => Promise<void>> = {
  async build() {
    await run(["bun", "x", "tsc"]);
    await run(["dotnet", "build", "--no-restore", "-c", "Release"], worker);
    await run(["cargo", "build", "--locked", "--release"], sandbox);
    await run(["bun", "x", "next", "build"], desktop);
  },
  async check() {
    await run(["bun", "x", "biome", "ci"]);
    await run(["bun", "x", "tsc"]);
    await run(["bun", "x", "tsc", "-p", "apps/desktop"]);
    await run(["bun", "run", "generate", "--check"]);
    await run(["dotnet", "format", "--no-restore", "--verify-no-changes"], worker);
    await run(["cargo", "fmt", "--check"], sandbox);
    await run(["cargo", "clippy", "--locked", "--all-targets", "--", "-D", "warnings"], sandbox);
    await run(["cargo", "fmt", "--check"], shell);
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
    if (canBuildWindow()) {
      await prepareWindow();
      await run(["cargo", "clippy", "--locked", "--all-targets", "--", "-D", "warnings"], shell);
      await run(["cargo", "test", "--locked"], shell);
    }
  },
  async format() {
    await run(["bun", "x", "biome", "check", "--write"]);
    await run(["dotnet", "format", "--no-restore"], worker);
    await run(["cargo", "fmt"], sandbox);
    await run(["cargo", "fmt"], shell);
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
