import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Computer, commandFor, findSlicer, openInSlicer, SLICERS } from "./slicers.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-test-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const [PRUSA, ORCA] = SLICERS as [(typeof SLICERS)[number], (typeof SLICERS)[number]];
const computer = (platform: string, has: string[]): Computer => ({
  platform,
  home: "/home/ann",
  programFiles: "/Program Files",
  exists: (path) => has.includes(path.replaceAll("\\", "/")),
  onPath: (name) => has.find((it) => it.endsWith(`/${name}`)) ?? null,
});

test("looks only in the usual places of each system", () => {
  const mac = computer("darwin", ["/home/ann/Applications/OrcaSlicer.app"]);
  expect(commandFor(PRUSA, mac)).toBeUndefined();
  expect(commandFor(ORCA, mac)).toEqual(["/usr/bin/open", "-a", join("/home/ann/Applications/OrcaSlicer.app")]);
  const windows = computer("win32", ["/Program Files/Prusa3D/PrusaSlicer/prusa-slicer.exe"]);
  expect(commandFor(PRUSA, windows)).toHaveLength(1);
  expect(commandFor(ORCA, windows)).toBeUndefined();
  expect(commandFor(PRUSA, { ...windows, programFiles: undefined })).toBeUndefined();
  // A relative one would mean the current folder, which can be somebody else's project.
  expect(commandFor(PRUSA, { ...windows, programFiles: ".", exists: () => true })).toBeUndefined();
  expect(commandFor(PRUSA, computer("linux", ["/usr/bin/PrusaSlicer"]))).toEqual(["/usr/bin/PrusaSlicer"]);
});

test("takes the first that is installed, or the one that was asked for", () => {
  const both = computer("darwin", ["/Applications/PrusaSlicer.app", "/Applications/BambuStudio.app"]);
  expect(findSlicer(undefined, both)[0].id).toBe("prusaslicer");
  expect(findSlicer("bambustudio", both)[0].id).toBe("bambustudio");
  expect(() => findSlicer("orcaslicer", both)).toThrow(
    "no slicer in the Applications folder. It looked for OrcaSlicer.",
  );
  expect(() => findSlicer(undefined, computer("linux", []))).toThrow("PrusaSlicer, OrcaSlicer, Bambu Studio");
});

// The project's own folder is never searched, nor used as the current folder of the program.
test.skipIf(process.platform === "win32")("a program in the project isn't started", async () => {
  await writeFile(join(folder, "prusa-slicer"), "#!/bin/sh\n");
  await chmod(join(folder, "prusa-slicer"), 0o755);
  const before = [process.cwd(), process.env.PATH] as const;
  try {
    process.chdir(folder);
    process.env.PATH = ".::";
    const { findProgram } = await import("@patina/acp");
    expect(() => findSlicer("prusaslicer", { ...computer("linux", []), onPath: findProgram })).toThrow("no slicer");
  } finally {
    process.chdir(before[0]);
    process.env.PATH = before[1];
  }
});

const build: RunBuild = async ({ outputFolder, voxelSizeMm }) => {
  const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
  const stl = Buffer.alloc(84 + 50);
  stl.writeUInt32LE(1, 80);
  for (const [index, value] of [0, 0, 0, 1, 0, 0, 0, 1, 0].entries()) stl.writeFloatLE(value, 96 + index * 4);
  await writeFile(stlPath, stl);
  await writeFile(vdbPath, "voxels");
  const corner = { x: 0, y: 0, z: 0 };
  return {
    result: {
      volumeMm3: 1,
      bounds: { min: corner, max: corner },
      voxelSizeMm,
      parameters: [],
      vdbPath,
      stlPath,
      timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
      regions: [],
      checks: [],
      log: "",
    },
    versions: { protocolVersion: 1, workerVersion: "0.0.1", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" },
  };
};

async function saved() {
  const project = new ProjectVersions(folder);
  await mkdir(join(folder, "model"));
  await writeFile(join(folder, "model/Part.cs"), "// a part\n");
  const { number } = await project.save({ voxelSizeMm: 0.25, note: "" }, build);
  return { project, version: await project.read(number) };
}
const signal = new AbortController().signal;
const on = computer("linux", ["/usr/bin/orca-slicer"]);

test("writes the version in the project's own folder and starts the slicer with that one file", async () => {
  const { project, version } = await saved();
  const started: [string[], string][] = [];
  const begin = async (command: string[], file: string) => {
    expect((await readFile(file)).subarray(0, 2).toString()).toBe("PK");
    started.push([command, file]);
  };
  const { slicer, path } = await openInSlicer(project, version, undefined, signal, { on, begin });
  expect(slicer.id).toBe("orcaslicer");
  expect(path).toBe(join(project.folder, ".patina", "slicer", "Part-v1.3mf"));
  expect(started).toEqual([[["/usr/bin/orca-slicer"], path]]);
});

test("writes nothing without a slicer, or through a link", async () => {
  const { project, version } = await saved();
  const begin = async () => {
    throw new Error("Nothing may be started.");
  };
  await expect(openInSlicer(project, version, undefined, signal, { on: computer("linux", []), begin })).rejects.toThrow(
    "no slicer",
  );
  expect(existsSync(join(folder, ".patina/slicer"))).toBe(false);
  await mkdir(join(folder, "elsewhere"));
  await rm(join(folder, ".patina"), { recursive: true, force: true });
  await symlink(join(folder, "elsewhere"), join(folder, ".patina"), "junction");
  await expect(openInSlicer(project, version, undefined, signal, { on, begin })).rejects.toThrow("is a link");
});

test.skipIf(process.platform === "win32")("really starts a program, and says when it can't", async () => {
  const { project, version } = await saved();
  const program = join(folder, "slicer with a space.sh");
  const note = join(folder, "started.txt");
  await writeFile(
    program,
    `#!/bin/sh\npwd > "${note}.part"\necho "$1" >> "${note}.part"\nmv "${note}.part" "${note}"\n`,
  );
  await chmod(program, 0o755);
  const { path } = await openInSlicer(project, version, undefined, signal, { on: { ...on, onPath: () => program } });
  for (let tries = 0; !existsSync(note) && tries < 200; tries++) await Bun.sleep(20);
  const [started, file] = (await readFile(note, "utf8")).split("\n");
  expect(file).toBe(path);
  expect(started).not.toContain("patina-test-");
  await expect(
    openInSlicer(project, version, undefined, signal, { on: { ...on, onPath: () => join(folder, "none") } }),
  ).rejects.toThrow("couldn't be started");
});
