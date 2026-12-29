import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BuildResult } from "@patina/protocol";
import { keepLastBuild, LAST_BUILD, LAST_BUILD_STRESS, readLastBuild } from "./last-build.ts";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-last-build-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

/** A build whose files all name it, so that a mix shows. Each load is one more file to copy, which takes longer. */
async function built(number: number, loads = 1): Promise<BuildResult> {
  const out = join(folder, `out-${number}`);
  await mkdir(out);
  const [stlPath, path] = [join(out, "part.stl"), join(out, "stress.bin")];
  await writeFile(stlPath, String(number));
  await writeFile(path, String(number));
  return {
    stlPath,
    voxelSizeMm: number,
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    parameters: [],
    stressFields: Array.from({ length: loads }, () => ({ load: "shelf", path, triangles: 1, highestMpa: 1 })),
  } as unknown as BuildResult;
}

test("parts that are kept at the same time are never mixed", async () => {
  const project = join(folder, "project");
  await mkdir(project);
  const results = await Promise.all([built(1, 100), built(2), built(3, 20), built(4)]);
  await Promise.all(results.map((it) => keepLastBuild(project, it, Buffer.from("model"), "check")));
  const kept = String((await readLastBuild(project))?.voxelSizeMm);
  expect(kept).toBe("4");
  expect(await readFile(join(project, LAST_BUILD), "utf8")).toBe(kept);
  expect(await readFile(join(project, LAST_BUILD_STRESS(1)), "utf8")).toBe(kept);
});

test("a part that couldn't be kept doesn't stop the next one", async () => {
  const project = join(folder, "after");
  await mkdir(project);
  const good = await built(6);
  const lost = { ...good, stlPath: join(folder, "gone.stl") };
  const first = keepLastBuild(project, lost, Buffer.from("model"), "check");
  const second = keepLastBuild(project, good, Buffer.from("model"), "check");
  await expect(first).rejects.toThrow();
  expect(await second).toBe(join(project, LAST_BUILD));
});
