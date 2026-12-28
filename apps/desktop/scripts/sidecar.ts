// Compiles the core into one program for the desktop app to start (#50): bun run sidecar, in apps/desktop.
// Tauri wants it in src-tauri/binaries, named for the platform it runs on, such as patina-core-aarch64-apple-darwin.
// It is built to use the worker in this checkout. With --release it isn't, and looks only beside itself, where a package
// would put the worker.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const here = join(import.meta.dir, "..");
const root = join(here, "..", "..");

/** The platform as Rust names it, which is the name Tauri looks for. */
export function rustTarget(platform = process.platform, arch = process.arch): string {
  const cpu = { arm64: "aarch64", x64: "x86_64" }[arch as string];
  const system = { darwin: "apple-darwin", linux: "unknown-linux-gnu", win32: "pc-windows-msvc" }[platform as string];
  if (!cpu || !system) throw new Error(`Patina's desktop app isn't built for ${platform} on ${arch}.`);
  return `${cpu}-${system}`;
}

/** The terminal library's native parts for other systems than this one, from what the library itself names. */
export function otherTerminalParts(platform = process.platform, arch = process.arch): string[] {
  const all = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-arm64-musl", "linux-x64", "linux-x64-musl"]
    .concat(["win32-arm64", "win32-x64"])
    .map((it) => `@opentui/core-${it}`);
  return all.filter((it) => it !== `@opentui/core-${platform}-${arch}`);
}

/** The command that compiles the core. */
export function compileCommand(outfile: string, release: boolean): string[] {
  return [
    "bun",
    "build",
    "--compile",
    "--minify",
    // The compiled core runs in project folders, which can come from anyone. Bun would otherwise load a bunfig.toml or
    // .env found there, and with them code or settings that the project chose (#205).
    "--no-compile-autoload-bunfig",
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-tsconfig",
    "--no-compile-autoload-package-json",
    ...(release ? [] : ["--define", `PATINA_BUILT_FROM=${JSON.stringify(root)}`]),
    // The terminal library loads a native part for each system. Only this one's is installed, and only it is used.
    ...otherTerminalParts().flatMap((name) => ["--external", name]),
    join(root, "packages", "core", "src", "serve-cli.ts"),
    "--outfile",
    outfile,
  ];
}

if (import.meta.main) {
  const target = rustTarget();
  const folder = join(here, "src-tauri", "binaries");
  await mkdir(folder, { recursive: true });
  const outfile = join(folder, `patina-core-${target}${process.platform === "win32" ? ".exe" : ""}`);
  const built = Bun.spawnSync(compileCommand(outfile, process.argv.includes("--release")), {
    stdout: "inherit",
    stderr: "inherit",
  });
  if (built.exitCode !== 0) process.exit(built.exitCode ?? 1);
  console.log(`Built ${outfile}`);
}
