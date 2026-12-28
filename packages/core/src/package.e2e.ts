// Runs the packaged worker as a new computer would see it. Needs "bun run package" first. See "test" in scripts/dev.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasSandbox } from "./sandbox.ts";
import { GeometryWorker, type Installation, packaged } from "./worker.ts";

const root = join(import.meta.dir, "../../..");
const mac = process.platform === "darwin";
const names: Record<string, string> = { darwin: "macos-arm64", win32: "windows-x64", linux: "linux-x64" };
// Copying 138 MB and starting .NET for the first time can be slow. Bun allows 5 seconds by default.
const patience = 180_000;
const limits = { timeSeconds: 120, memoryMb: 4096 };
let temporary: string;
let folder: string;
let output: string;

beforeAll(async () => {
  temporary = await realpath(await mkdtemp(join(tmpdir(), "patina-package-")));
  folder = join(temporary, "Patina with a space");
  output = join(temporary, "version");
  await mkdir(output);
  await cp(join(root, "dist", `patina-${names[process.platform]}`), folder, { recursive: true });
}, patience);
afterAll(() => rm(temporary, { recursive: true, force: true }));

async function build(installation: Installation, modelPath: string) {
  const worker = await GeometryWorker.start(installation);
  try {
    return await worker.build({ modelPath, outputFolder: output, voxelSizeMm: 0.5, parameters: {}, limits }).result;
  } finally {
    await worker.close();
  }
}

/** The packaged files, run by the test worker, which has no sandbox and no screening. It ignores the launcher. */
async function unprotected(): Promise<Installation> {
  const from = join(root, "worker/tests/Patina.UnprotectedWorker/bin/Release/net10.0");
  const name = "patina-unprotected-worker";
  for (const file of await readdir(from)) {
    if (file.startsWith(name)) await cp(join(from, file), join(folder, "worker", file));
  }
  const installation = packaged(folder);
  return { ...installation, program: installation.program.replace("patina-worker", name) };
}

test.if(hasSandbox())(
  "compiles and builds the bracket in the sandbox",
  async () => {
    const result = await build(packaged(folder), join(root, "examples/bracket/model/Bracket.cs"));

    expect(result.volumeMm3).toBeGreaterThan(39_000);
    expect(result.volumeMm3).toBeLessThan(40_000);
    expect(result.regions.map((it) => it.name)).toEqual(["bolt_holes", "load_face"]);
    expect(existsSync(result.stlPath)).toBe(true);
  },
  patience,
);

test.skipIf(hasSandbox())(
  "refuses to build without a sandbox",
  async () => {
    const result = build(packaged(folder), join(root, "examples/bracket/model/Bracket.cs"));

    await expect(result).rejects.toThrow("nothing was run");
  },
  patience,
);

test("says what to do when the folder is incomplete", async () => {
  const start = GeometryWorker.start(packaged(join(temporary, "nowhere")));

  await expect(start).rejects.toThrow("Replace it with a new copy");
});

// This is the only test of where .NET comes from. The sandbox allows whichever .NET the worker itself runs on.
test(
  "uses only the packaged .NET and PicoGK",
  async () => {
    const model = join(temporary, "Where.cs");
    await Bun.write(
      model,
      `[MaxSize(20, 20, 20)] public class Where : IDesign {
      public Voxels Build(Library lib) {
        Console.WriteLine(typeof(object).Assembly.Location + "\\n" + typeof(Library).Assembly.Location);
        // Also shows native files, but on macOS only the program itself.
        foreach (System.Diagnostics.ProcessModule it in System.Diagnostics.Process.GetCurrentProcess().Modules) Console.WriteLine(it.FileName);
        return Voxels.voxSphere(lib, Vector3.Zero, 5);
      }
    }`,
    );

    const { log } = await build(await unprotected(), model);

    const loaded = log
      .split(/\r?\n/)
      .filter((path) => /coreclr|System\.Private\.CoreLib|hostfxr|picogk|tbb/i.test(path));
    expect(loaded.length).toBeGreaterThanOrEqual(mac ? 2 : 5);
    for (const path of loaded) expect(path.toLowerCase()).toStartWith(folder.toLowerCase());
  },
  patience,
);
