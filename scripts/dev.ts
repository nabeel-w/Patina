// Runs one task across TypeScript, C# and Rust: bun run build | check | test | format
// "bun run test code" runs one part of the tests. The parts are listed below.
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

// CI keeps what Cargo compiled for the desktop app. Without debug details that is much smaller, and quicker to fetch.
if (process.env.CI) Object.assign(env, { CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0" });

// Next.js reports how it is used unless told not to. Patina sends nothing that the person didn't ask for.
env.NEXT_TELEMETRY_DISABLED = "1";

/** The window's Rust needs the pages and the sidecar to exist, because Tauri checks for both when it compiles. */
async function prepareWindow() {
  await run(["bun", "x", "next", "build"], desktop);
  await run(["bun", "run", "sidecar"], desktop);
}

/**
 * The C# tests that take longest together. They have a part of their own, and "csharp" runs every class that isn't
 * named here, so a new class always runs in one of the two.
 */
const BUILD_CLASSES = ["Sandbox", "Requirement", "Region", "Fluid", "Build", "Limit", "GyroidBlock"].map(
  (it) => `*.${it}Tests`,
);

const csharpTests = (...options: string[]) =>
  run(["dotnet", "test", "--no-restore", "-c", "Release", ...options], worker);
const buildLauncher = () => run(["cargo", "build", "--locked", "--release"], sandbox);

/**
 * The parts of "bun run test", in order. Each can run by itself after "bun run setup", as in "bun run test code", so CI
 * gives them computers of their own. A test compares this list with .github/workflows/ci.yml.
 */
export const testParts: Record<string, () => Promise<void>> = {
  async code() {
    await run(["node", "--test", "scripts/changelog.test.mjs", "scripts/latest.test.mjs"]);
    const others = ["ci", "licences", "tests-listed"].map((it) => `./scripts/${it}.test.ts`);
    await run(["bun", "test", "packages", "apps", "./site/site.test.ts", ...others]);
  },
  async builds() {
    await buildLauncher(); // These tests start it.
    await csharpTests("--project", "tests/Patina.Worker.Tests", "--filter-class", ...BUILD_CLASSES);
  },
  async csharp() {
    await buildLauncher();
    await csharpTests("--solution", "Patina.slnx", "--filter-not-class", ...BUILD_CLASSES);
  },
  async app() {
    await buildLauncher();
    await run(["dotnet", "build", "--no-restore", "-c", "Release"], worker);
    await run([
      "bun",
      "test",
      "./packages/core/src/build.e2e.ts",
      "./packages/core/src/versions.e2e.ts",
      "./packages/core/src/mcp.e2e.ts",
      "./packages/core/src/agent.e2e.ts",
      "./packages/core/src/guided.e2e.ts",
      "./packages/core/src/bench.e2e.ts",
      "./packages/core/src/optimise.e2e.ts",
      "./packages/core/src/explore.e2e.ts",
    ]);
    await run(["bun", "run", "package"]);
    await run(["bun", "test", "./packages/core/src/package.e2e.ts"]);
    await run(["cargo", "test", "--locked"], sandbox);
  },
  /** The benchmark's known designs. PATINA_DESIGNS=1/2 runs the first of two shares. */
  async designs() {
    await buildLauncher();
    await run(["dotnet", "build", "--no-restore", "-c", "Release"], worker);
    await run(["bun", "test", "./packages/core/src/designs.e2e.ts"]);
    // With one of the shares, so that CI runs them once.
    if ((process.env.PATINA_DESIGNS ?? "1/1").startsWith("1/"))
      await run(["bun", "test", "./packages/core/src/examples.e2e.ts"]);
  },
  async desktop() {
    if (!canBuildWindow()) return;
    await prepareWindow();
    await run(["cargo", "clippy", "--locked", "--all-targets", "--", "-D", "warnings"], shell);
    await run(["cargo", "test", "--locked"], shell);
  },
};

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
    const asked = process.argv.slice(3);
    const unknown = asked.filter((it) => !Object.hasOwn(testParts, it));
    if (unknown.length > 0)
      throw new Error(`There is no part called "${unknown.join('", "')}". Use ${Object.keys(testParts).join(", ")}.`);
    for (const [name, part] of Object.entries(testParts)) if (asked.length === 0 || asked.includes(name)) await part();
  },
  async format() {
    await run(["bun", "x", "biome", "check", "--write"]);
    await run(["dotnet", "format", "--no-restore"], worker);
    await run(["cargo", "fmt"], sandbox);
    await run(["cargo", "fmt"], shell);
  },
};

if (import.meta.main) {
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
}
