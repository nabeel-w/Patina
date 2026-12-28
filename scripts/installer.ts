// Makes the installer for the system it runs on (#64), in dist/release. Needs "bun run setup" first.
//
//   bun scripts/installer.ts [version]     for example 0.1.0. Default 0.0.0
//
// Nothing here signs a download: .github/workflows/release.yml does, in a job of its own that builds nothing.
import { copyFile, cp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { rustTarget } from "../apps/desktop/scripts/sidecar.ts";
import { writeLicences } from "./licences.ts";
import { env, root, run } from "./tools.ts";

const KINDS = {
  "darwin-arm64": { name: "macos-arm64", bundle: "app", extension: "dmg" },
  "win32-x64": { name: "windows-x64", bundle: "nsis", extension: "exe" },
  "linux-x64": { name: "linux-x64", bundle: "deb", extension: "deb" },
} as const;
const kind = KINDS[`${process.platform}-${process.arch}` as keyof typeof KINDS];
if (!kind) throw new Error(`Patina has no installer for ${process.platform} on ${process.arch}.`);

const version = process.argv[2] ?? "0.0.0";
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version))
  throw new Error(`"${version}" isn't a version. Use one such as 0.1.0 or 0.1.0-beta.1.`);

const desktop = join(root, "apps/desktop");
const shell = join(desktop, "src-tauri");
const metafile = join(root, "dist/command.json");
const release = join(root, "dist/release");
env.NEXT_TELEMETRY_DISABLED = "1";

/** Debian sorts 0.1.0-beta.1 after 0.1.0, so nobody could go on to the real release. 0.1.0~beta.1 comes before it. */
async function asPreRelease(made: string) {
  const folder = join(root, "dist/deb");
  await rm(folder, { recursive: true, force: true });
  await run(["dpkg-deb", "--raw-extract", made, folder]);
  const control = join(folder, "DEBIAN/control");
  const text = await readFile(control, "utf8");
  const fixed = text.replace(`\nVersion: ${version}\n`, `\nVersion: ${version.replace("-", "~")}\n`);
  if (fixed === text) throw new Error(`The package doesn't say that it is version ${version}.`);
  await writeFile(control, fixed);
  await run(["dpkg-deb", "--root-owner-group", "-Zgzip", "--build", folder, installer]);
  await rm(folder, { recursive: true, force: true });
}

const started = performance.now();
const timed = async (what: string, work: () => Promise<unknown>) => {
  const from = performance.now();
  await work();
  console.log(`\n${what} took ${((performance.now() - from) / 1000).toFixed(0)} s.`);
};

await rm(release, { recursive: true, force: true });
await mkdir(release, { recursive: true });

// None of these needs another, so they run at once.
await timed("Building the parts", () =>
  Promise.all([
    run(
      ["dotnet", "build", "src/Patina.Worker", "--no-restore", "-c", "Release", `-p:Version=${version}`],
      join(root, "worker"),
    ),
    run(["cargo", "build", "--locked", "--release"], join(root, "sandbox")),
    run(["bun", "x", "next", "build"], desktop),
    run(["bun", "scripts/sidecar.ts", "--release", "--version", version, "--metafile", metafile], desktop),
  ]),
);
await run(["bun", "scripts/package.ts", "--installer"]);

const packaged = join(root, "dist", `patina-${kind.name}`);
const licences = join(packaged, "licences");
await writeLicences(licences, { metafile, builtIn: desktop, rustTarget: rustTarget() });
for (const file of ["bun.md", "lgpl-2.0-javascriptcore.txt", "lgpl-2.1-tinycc.txt"])
  await copyFile(join(root, "scripts/licences", file), join(licences, file));
await copyFile(join(root, "packages/core/assets/DejaVu-LICENSE.txt"), join(licences, "dejavu.txt"));

// Everything in the folder goes beside the app: in Resources on macOS, /usr/lib/patina-cad on Linux, and the program's
// own folder on Windows. "installationFor" in packages/core/src/worker.ts looks in exactly these places.
const files = await readdir(packaged, { withFileTypes: true });
const resources = Object.fromEntries(
  files.map((it) => {
    const end = it.isDirectory() ? "/" : "";
    return [`${relative(shell, join(packaged, it.name)).replaceAll("\\", "/")}${end}`, `${it.name}${end}`];
  }),
);
const bundles = join(shell, "target/release/bundle", kind.bundle === "app" ? "macos" : kind.bundle);
await rm(bundles, { recursive: true, force: true }); // An older version's installer may still be there.
// The pages are built already.
const config = { version, build: { beforeBuildCommand: "" }, bundle: { resources } };
await timed("Building the app", () =>
  run(["bun", "x", "tauri", "build", "--ci", "--bundles", kind.bundle, "--config", JSON.stringify(config)], desktop),
);

const installer = join(release, `patina-cad-${version}-${kind.name}.${kind.extension}`);
if (kind.bundle === "app") {
  // Tauri's own disk image needs Finder to arrange its window, which is slow and often fails without a screen.
  const image = join(root, "dist/image");
  await rm(image, { recursive: true, force: true });
  await mkdir(image);
  await cp(join(bundles, "Patina.app"), join(image, "Patina.app"), { recursive: true, verbatimSymlinks: true });
  // ULFO took 6 s for 99 MB. ULMO, the smallest, took 31 s for 76 MB.
  await symlink("/Applications", join(image, "Applications"));
  await timed("Making the disk image", () =>
    run(["hdiutil", "create", "-volname", "Patina", "-srcfolder", image, "-format", "ULFO", "-ov", installer]),
  );
  // What an installed copy replaces itself with (#65). Without COPYFILE_DISABLE, macOS adds files of its own, which
  // break the app's signature.
  const archive = installer.replace(/\.dmg$/, ".app.tar.gz");
  await timed("Making the update", () =>
    run(["env", "COPYFILE_DISABLE=1", "tar", "-czf", archive, "-C", bundles, "Patina.app"]),
  );
  await rm(image, { recursive: true, force: true });
} else {
  const made = (await readdir(bundles)).filter((it) => it.endsWith(`.${kind.extension}`));
  if (made.length !== 1 || !made[0]) throw new Error(`Expected one installer in ${bundles}, but found ${made.length}.`);
  if (kind.bundle === "deb" && version.includes("-")) await asPreRelease(join(bundles, made[0]));
  else await copyFile(join(bundles, made[0]), installer);
}
const size = Bun.file(installer).size / 1e6;
console.log(
  `\nWrote ${relative(root, installer)}: ${size.toFixed(0)} MB, in ${((performance.now() - started) / 1000).toFixed(0)} s.`,
);
