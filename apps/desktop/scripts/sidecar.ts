// Compiles the "patina" command into one program (#50): bun run sidecar, in apps/desktop. The desktop app starts it as
// "patina serve", and an installed Patina offers it in the terminal, where requirements are approved.
// Tauri wants it in src-tauri/binaries, named for the platform it runs on, such as patina-aarch64-apple-darwin.
// It is built to use the worker in this checkout. With --release it isn't, and looks only beside itself, where a package
// would put the worker. scripts/installer.ts also passes the version, and a file to write the parts of the program to:
//
//   bun scripts/sidecar.ts [--release [--version 0.1.0] [--metafile <file>]]
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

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

/** The command that compiles the core. `metafile` is where to list everything that was built in, for the licences. */
export function compileCommand(
  outfile: string,
  { release, version, metafile }: { release?: boolean; version?: string; metafile?: string } = {},
): string[] {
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
    ...(version ? ["--define", `PATINA_VERSION=${JSON.stringify(version)}`] : []),
    ...(metafile ? [`--metafile=${metafile}`] : []),
    join(root, "packages", "core", "src", "cli.ts"),
    "--outfile",
    outfile,
  ];
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { release: { type: "boolean" }, version: { type: "string" }, metafile: { type: "string" } },
  });
  const target = rustTarget();
  const folder = join(here, "src-tauri", "binaries");
  await mkdir(folder, { recursive: true });
  const outfile = join(folder, `patina-${target}${process.platform === "win32" ? ".exe" : ""}`);
  const built = Bun.spawnSync(compileCommand(outfile, values), { stdout: "inherit", stderr: "inherit" });
  if (built.exitCode !== 0) process.exit(built.exitCode ?? 1);
  console.log(`Built ${outfile}`);
}
