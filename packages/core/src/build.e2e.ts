// Runs the real command against the real worker, so it needs "bun run build" first. See "test" in scripts/dev.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listenToCtrlC, pressCtrlC } from "./press-ctrl-c.ts";
import { hasSandbox } from "./sandbox.ts";

const root = join(import.meta.dir, "../../..");
const bracket = join(root, "examples/bracket/model/Bracket.cs");
const ENDLESS =
  "[MaxSize(9, 9, 9)] public class Endless : IDesign { public Voxels Build(Library lib) { while (true) { } } }";
let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-e2e-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

function start(...args: string[]) {
  // Its own temporary folder, so we can see that nothing is left in it.
  const env = { ...process.env, TMPDIR: folder, TEMP: folder, TMP: folder };
  const cli = join(import.meta.dir, "cli.ts");
  return Bun.spawn([process.execPath, cli, "build", ...args], {
    cwd: folder,
    env,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
}

async function finish(command: ReturnType<typeof start>) {
  const [output, errors, code] = await Promise.all([
    new Response(command.stdout).text(),
    new Response(command.stderr).text(),
    command.exited,
  ]);
  expect(readdirSync(folder).filter((name) => name.startsWith("patina-"))).toEqual([]);
  return { output, errors, code };
}

/** Volume and size from the triangles, so the file is checked without using PicoGK. */
async function readStl(path: string) {
  const data = new DataView(await Bun.file(path).arrayBuffer());
  const count = data.getUint32(80, true);
  expect(data.byteLength).toBe(84 + count * 50);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let volume = 0;
  for (let triangle = 0; triangle < count; triangle++) {
    const [a, b, c] = [0, 1, 2].map((corner) =>
      [0, 1, 2].map((axis) => {
        const value = data.getFloat32(84 + triangle * 50 + 12 + corner * 12 + axis * 4, true);
        min[axis] = Math.min(min[axis] as number, value);
        max[axis] = Math.max(max[axis] as number, value);
        return value;
      }),
    ) as [number[], number[], number[]];
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [...a, ...b, ...c] as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return { volume, size: max.map((value, axis) => value - (min[axis] as number)) };
}

// Without a sandbox, nothing may run.
const inSandbox = test.if(hasSandbox());

test.skipIf(hasSandbox())("refuses to build without a sandbox", async () => {
  const { output, errors, code } = await finish(start(bracket));

  expect(code).toBe(1);
  expect(output).toBe("");
  expect(errors).toContain("nothing was run");
  expect(existsSync(join(folder, "Bracket.stl"))).toBe(false);
});

inSandbox("builds the example bracket to an STL that matches the printed numbers", async () => {
  const { output, code } = await finish(start(bracket, "--voxel", "0.5", "--param", "Plate=6"));

  expect(code).toBe(0);
  expect(output).toContain("Size    60.0 × 40.0 × 60.0 mm");
  expect(output).toMatch(/Time {4}[\d.]+ s/);
  const printed = Number(/Volume {2}([\d.]+) mm³/.exec(output)?.[1]);
  const { volume, size } = await readStl(join(folder, "Bracket.stl"));
  expect(Math.abs(volume / printed - 1)).toBeLessThan(0.01);
  expect(size.map((length) => Math.round(length))).toEqual([60, 40, 60]);
});

inSandbox("a broken model exits with 1, says where, and writes nothing", async () => {
  const model = join(folder, "Broken.cs");
  await Bun.write(
    model,
    (await Bun.file(bracket).text()).replace("part.BoolAdd(wallPlate", "part.BoolUnion(wallPlate"),
  );

  const { errors, output, code } = await finish(start(model));

  expect(code).toBe(1);
  expect(output).toBe("");
  expect(errors).toMatch(/Broken\.cs:\d+:\d+: CS1061: .*BoolUnion/);
  expect(existsSync(join(folder, "Broken.stl"))).toBe(false);
});

inSandbox("an unknown parameter exits with 1 and lists the real ones", async () => {
  const { errors, code } = await finish(start(bracket, "--param", "Thickness=6"));

  expect(code).toBe(1);
  expect(errors).toContain("Plate, Hole, Cell, Wall");
});

inSandbox("a project's own time limit stops an endless loop with exit code 1", async () => {
  await Bun.write(join(folder, "slow", "patina.yaml"), "limits: { time_seconds: 3 }\n");
  const model = join(folder, "slow", "model", "Endless.cs");
  await Bun.write(model, ENDLESS);

  const { errors, code } = await finish(start(model));

  expect(code).toBe(1);
  expect(errors).toContain("longer than 3 s");
});

inSandbox("a voxel size that is far too small is refused with one that fits", async () => {
  const { errors, code } = await finish(start(bracket, "--voxel", "0.01"));

  expect(code).toBe(1);
  const suggested = /voxel size of ([\d.]+) mm or more/.exec(errors)?.[1];
  expect(Number(suggested)).toBeGreaterThan(0.01);
});

inSandbox("Ctrl+C stops the build and cleans up", async () => {
  const model = join(folder, "Endless.cs");
  await Bun.write(model, ENDLESS);
  if (process.platform === "win32") listenToCtrlC();
  const command = start(model);
  setTimeout(() => (process.platform === "win32" ? pressCtrlC(command.pid) : command.kill("SIGINT")), 3000);

  const { errors, code } = await finish(command);

  expect(code).toBe(1);
  expect(errors).toContain("cancelled");
});
