import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PICTURES, picturesFor } from "./pictures.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-pictures-"));
  await mkdir(join(folder, "model"));
  await writeFile(join(folder, "model", "Part.cs"), "// part\n");
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const build: RunBuild = async (params) => {
  const [stlPath, vdbPath] = [join(params.outputFolder, "part.stl"), join(params.outputFolder, "part.vdb")];
  await writeFile(stlPath, "solid");
  await writeFile(vdbPath, "v".repeat(100));
  return {
    result: {
      volumeMm3: 1,
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      voxelSizeMm: params.voxelSizeMm,
      parameters: [],
      vdbPath,
      stlPath,
      timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
      regions: [],
      checks: [],
      log: "",
    },
    versions: { protocolVersion: 3, workerVersion: "0", dotnetVersion: "10", picogkVersion: "2.4.1" },
  };
};

function drawing(answer = (folder: string) => join(folder, "isometric.png")) {
  const drawn: string[] = [];
  let started = 0;
  const start = async () => {
    started++;
    return {
      render: (params: { stlPath: string; outputFolder: string; views: unknown[] }) => {
        drawn.push(params.stlPath);
        const path = answer(params.outputFolder);
        const result = writeFile(path, PNG).then(() => ({ images: [{ path, view: params.views[0], mmPerPixel: 1 }] }));
        return { result, cancel: async () => {} };
      },
      close: async () => {},
    } as never;
  };
  return { drawn, start, started: () => started };
}

test("each version is drawn once, from a copy of its own surface, and kept", async () => {
  const versions = new ProjectVersions(folder);
  await versions.save({ voxelSizeMm: 0.5 }, build);
  const { drawn, start, started } = drawing();
  const ready: [number, Buffer][] = [];
  const pictures = picturesFor(folder, (...it) => void ready.push(it), start);
  // A version that isn't there is passed over.
  pictures.ask([1, 1, 7]);
  await pictures.idle();
  expect(ready).toEqual([[1, PNG]]);
  expect(drawn[0]).not.toStartWith(folder);
  pictures.ask([1]);
  await pictures.idle();
  expect(ready).toHaveLength(2);
  expect([drawn.length, started()]).toEqual([1, 1]);
  expect(await readdir(join(folder, PICTURES))).toHaveLength(1);
});

test("nothing is read or written through a link, and only a file the drawing made is sent", async () => {
  await new ProjectVersions(folder).save({ voxelSizeMm: 0.5 }, build);
  const elsewhere = await mkdtemp(join(tmpdir(), "patina-elsewhere-"));
  const ready: number[] = [];
  try {
    const outside = drawing(() => join(elsewhere, "other.png"));
    const first = picturesFor(folder, (number) => void ready.push(number), outside.start);
    first.ask([1]);
    await first.idle();
    expect(outside.drawn).toHaveLength(1);

    await mkdir(join(folder, ".patina"), { recursive: true });
    await symlink(elsewhere, join(folder, PICTURES), "junction");
    const linked = drawing();
    const second = picturesFor(folder, (number) => void ready.push(number), linked.start);
    second.ask([1]);
    await second.idle();
    expect(linked.drawn).toHaveLength(0);
    expect(ready).toEqual([]);
  } finally {
    await rm(elsewhere, { recursive: true, force: true });
  }
});
