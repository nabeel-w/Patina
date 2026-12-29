// Puts the geometry worker, .NET and the sandbox launcher in one folder that runs without .NET installed.
// Needs "bun run build" first. scripts/installer.ts adds the command and the desktop app, and makes an installer.
//
//   bun scripts/package.ts [--installer]
//
// With --installer it leaves out the archive, and stops if a file that an installer needs is missing.
import { copyFile, cp, exists, mkdir, readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { env, root, run, tools, windows } from "./tools.ts";

const TARGETS: Record<string, { name: string; natives: string[] }> = {
  "darwin-arm64": { name: "macos-arm64", natives: ["osx-arm64", "osx"] },
  "win32-x64": { name: "windows-x64", natives: ["win-x64"] },
  "linux-x64": { name: "linux-x64", natives: ["linux-x64"] },
};
const target = TARGETS[`${process.platform}-${process.arch}`];
if (!target)
  throw new Error(`PicoGK has no files for ${process.platform} on ${process.arch}, so Patina can't run on it.`);

const forInstaller = process.argv.includes("--installer");
const exe = (name: string) => (windows ? `${name}.exe` : name);
const built = join(root, "worker/src/Patina.Worker/bin/Release/net10.0");
const launcher = join(root, "sandbox/target/release", exe("patina-sandbox"));
for (const file of [join(built, exe("patina-worker")), launcher]) {
  if (!(await exists(file))) throw new Error(`${file} is missing. Run "bun run build" first.`);
}

const name = `patina-${target.name}`;
const folder = join(root, "dist", name);
await rm(folder, { recursive: true, force: true });

/** Copies a file or folder, keeping its permissions. */
async function copy(from: string, ...to: string[]) {
  const destination = join(folder, ...to);
  await mkdir(dirname(destination), { recursive: true });
  await cp(from, destination, { recursive: true });
}

// Only what the two programs say they use. The build folder may still hold files from an older build.
type Dependencies = { runtime?: Record<string, object>; runtimeTargets?: Record<string, { rid: string }> };
const versions: Record<string, string> = {};
const wanted = new Set(["refs"]);
for (const program of ["patina-worker", "patina-runner"]) {
  for (const file of [exe(program), `${program}.deps.json`, `${program}.runtimeconfig.json`]) wanted.add(file);
  const { targets } = await Bun.file(join(built, `${program}.deps.json`)).json();
  for (const [id, uses] of Object.entries(Object.values(targets)[0] as Record<string, Dependencies>)) {
    const [library = "", version = ""] = id.split("/");
    versions[library] = version;
    for (const file of Object.keys(uses.runtime ?? {})) wanted.add(basename(file));
    for (const [file, { rid }] of Object.entries(uses.runtimeTargets ?? {})) {
      if (target.natives.includes(rid)) wanted.add(file);
    }
  }
}
for (const file of wanted) await copy(join(built, file), "worker", file);

// Exactly the .NET that the worker runs on. ".tools" may hold older ones as well.
const dotnet = join(tools, "dotnet");
const about = await Bun.$`${join(built, exe("patina-worker"))} --version`.env(env as Record<string, string>).text();
const version = about.match(/\.NET ([\d.]+)/)?.[1];
if (!version) throw new Error(`The worker did not say which .NET it uses: ${about}`);
for (const part of [`host/fxr/${version}`, `shared/Microsoft.NETCore.App/${version}`]) {
  await copy(join(dotnet, part), "dotnet", part);
}
await copy(launcher, exe("patina-sandbox"));
if (process.platform === "linux") await copy(join(root, "sandbox/allow-on-ubuntu.sh"), "allow-on-ubuntu.sh");

/**
 * The Visual C++ runtime, which PicoGK needs and Windows doesn't always have. Microsoft lets a program keep its own copy
 * beside itself, which needs no administrator, unlike its installer.
 */
if (windows) {
  const places = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter((it) => it !== undefined);
  const pattern = new Bun.Glob("*/*/VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT/msvcp140.dll");
  const copies: string[] = [];
  for (const place of places) {
    const studio = join(place, "Microsoft Visual Studio");
    if (await exists(studio)) copies.push(...(await Array.fromAsync(pattern.scan({ cwd: studio, absolute: true }))));
  }
  // The newest, because an older one can't stand in for it.
  const versionOf = (path: string) => /MSVC[\\/]([\d.]+)/.exec(path)?.[1] ?? "";
  const found = copies.sort((a, b) => versionOf(a).localeCompare(versionOf(b), "en", { numeric: true })).at(-1);
  if (found) {
    // .NET loads PicoGK so that Windows looks for what it needs beside it, and not beside the worker.
    for (const file of ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"]) {
      await copyFile(join(dirname(found), file), join(folder, "worker/runtimes/win-x64/native", file));
    }
    await copyFile(join(dirname(found), "vcruntime140.dll"), join(folder, "vcruntime140.dll")); // For the launcher.
  } else {
    const missing =
      "Visual Studio's copy of the Visual C++ runtime wasn't found. Add \"C++ Redistributable Update\" to the Visual " +
      "Studio Build Tools.";
    if (forInstaller) throw new Error(missing);
    console.warn(`${missing} Without it, this folder works only on computers that already have the runtime.`);
  }
}

await copy(join(root, "LICENSE"), "LICENSE");
await copy(join(root, "scripts/licences/third-party.md"), "licences", "README.md");
for (const file of ["LICENSE.txt", "ThirdPartyNotices.txt"]) await copy(join(dotnet, file), "licences", "dotnet", file);
/** A file from exactly the version of a C# package that the worker uses. */
const fromPackage = (library: string, file: string) =>
  join(tools, "nuget", library.toLowerCase(), versions[library] ?? "missing", file);
for (const file of ["LICENSE.txt", "THIRD-PARTY-NOTICES.txt"]) {
  await copy(fromPackage("SkiaSharp.NativeAssets.macOS", file), "licences", "skiasharp", file);
}
const notices = "ThirdPartyNotices.rtf";
await copy(fromPackage("Microsoft.CodeAnalysis.CSharp", notices), "licences", "roslyn", notices);
// Its package names the licence but doesn't include the text.
await copy(join(root, "scripts/licences/yamldotnet.txt"), "licences", "yamldotnet.txt");
const rustc = Bun.which("rustc", { PATH: join(tools, "cargo", "bin") }) ?? "rustc";
const rust = (
  await Bun.$`${rustc} --print sysroot`
    .cwd(root)
    .env(env as Record<string, string>)
    .text()
).trim();
await copy(join(rust, "share/doc/rust/COPYRIGHT-library.html"), "licences", "rust", "COPYRIGHT-library.html");

// Names without a folder, because some versions of tar read "C:" as another computer.
const archive = `${name}.tar.gz`;
if (!forInstaller) await run(["tar", "-czf", archive, name], join(root, "dist"));

const files = await readdir(folder, { recursive: true, withFileTypes: true });
const sizes = files.filter((it) => it.isFile()).map((it) => Bun.file(join(it.parentPath, it.name)).size);
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`;
const unpacked = sizes.reduce((sum, size) => sum + size, 0);
console.log(`\nWrote dist/${name}${forInstaller ? "" : ` and dist/${archive}`}, with .NET ${version}.`);
const download = forInstaller ? "" : `${mb(Bun.file(join(root, "dist", archive)).size)} to download, `;
console.log(`Size: ${download}${mb(unpacked)} unpacked.`);
