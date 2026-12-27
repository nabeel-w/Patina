// Puts the geometry worker, .NET and the sandbox launcher in one folder that runs without .NET installed.
// Needs "bun run build" first. The command and the apps are not included yet.
import { cp, exists, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { env, root, run, tools, windows } from "./tools.ts";

const TARGETS: Record<string, { name: string; natives: string[] }> = {
  "darwin-arm64": { name: "macos-arm64", natives: ["osx-arm64", "osx"] },
  "win32-x64": { name: "windows-x64", natives: ["win-x64"] },
  "linux-x64": { name: "linux-x64", natives: ["linux-x64"] },
};
const target = TARGETS[`${process.platform}-${process.arch}`];
if (!target)
  throw new Error(`PicoGK has no files for ${process.platform} on ${process.arch}, so Patina can't run on it.`);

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

// The worker, without debug files and without PicoGK for other systems.
for (const entry of await readdir(built)) {
  if (entry !== "runtimes" && !entry.endsWith(".pdb")) await copy(join(built, entry), "worker", entry);
}
for (const native of target.natives) {
  const from = join(built, "runtimes", native);
  if (await exists(from)) await copy(from, "worker", "runtimes", native);
}

// Exactly the .NET that the worker runs on. ".tools" may hold older ones as well.
const dotnet = join(tools, "dotnet");
const about = await Bun.$`${join(built, exe("patina-worker"))} --version`.env(env as Record<string, string>).text();
const version = about.match(/\.NET ([\d.]+)/)?.[1];
if (!version) throw new Error(`The worker did not say which .NET it uses: ${about}`);
for (const part of [`host/fxr/${version}`, `shared/Microsoft.NETCore.App/${version}`]) {
  await copy(join(dotnet, part), "dotnet", part);
}
await copy(launcher, exe("patina-sandbox"));

await copy(join(root, "LICENSE"), "LICENSE");
await copy(join(root, "scripts/third-party.md"), "licences", "README.md");
for (const file of ["LICENSE.txt", "ThirdPartyNotices.txt"]) await copy(join(dotnet, file), "licences", "dotnet", file);
const packages = join(tools, "nuget");
const [skia] = await readdir(join(packages, "skiasharp.nativeassets.macos"));
for (const file of ["LICENSE.txt", "THIRD-PARTY-NOTICES.txt"]) {
  await copy(join(packages, "skiasharp.nativeassets.macos", skia ?? "", file), "licences", "skiasharp", file);
}
const [roslyn] = await readdir(join(packages, "microsoft.codeanalysis.csharp"));
const notices = "ThirdPartyNotices.rtf";
await copy(join(packages, "microsoft.codeanalysis.csharp", roslyn ?? "", notices), "licences", "roslyn", notices);

// Names without a folder, because some versions of tar read "C:" as another computer.
const archive = `${name}.tar.gz`;
await run(["tar", "-czf", archive, name], join(root, "dist"));

const files = await readdir(folder, { recursive: true, withFileTypes: true });
const sizes = files.filter((it) => it.isFile()).map((it) => Bun.file(join(it.parentPath, it.name)).size);
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`;
const unpacked = sizes.reduce((sum, size) => sum + size, 0);
console.log(`\nWrote dist/${name} and dist/${archive}, with .NET ${version}.`);
console.log(`Size: ${mb(Bun.file(join(root, "dist", archive)).size)} to download, ${mb(unpacked)} unpacked.`);
