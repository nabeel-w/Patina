// A small picture of each saved version, for the desktop app's versions (#235). The worker draws it from the version's
// own surface, once, and it is kept in .patina, which Git ignores. It shows the shape only and never a result.
import { randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { VIEWS } from "@patina/mcp";
import { refuseLink } from "./last-build.ts";
import type { FormulaWorker } from "./mcp.ts";
import { MOST_FILE_BYTES } from "./part-mesh.ts";
import { ProjectVersions } from "./versions.ts";
import { GeometryWorker } from "./worker.ts";

export const PICTURES = join(".patina", "pictures");
const SIZE = { widthPx: 320, heightPx: 200 };
/** Far more than a picture this small needs, so that a file put in its place can't fill a message. */
const MOST_BYTES = 1024 * 1024;
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const isPicture = (data: Uint8Array) => data.length <= MOST_BYTES && PNG.every((byte, index) => data[index] === byte);

/** Draws the pictures that are asked for, one after another, and gives each to `ready`. */
export function picturesFor(
  project: string,
  ready: (number: number, png: Buffer) => void,
  start: () => Promise<Pick<FormulaWorker, "render" | "close">> = () => GeometryWorker.start(),
) {
  const waiting = new Set<number>();
  let running: Promise<void> | undefined;
  let stopped = false;

  const one = async (number: number, worker: () => ReturnType<typeof start>) => {
    const versions = new ProjectVersions(project);
    const { results, folder } = await versions.read(number);
    const pictures = join(project, PICTURES);
    // Named after the surface too, so that a rebuilt or replaced version never shows another part's picture.
    const kept = join(pictures, `${number}-${results.surfaceSha256.slice(0, 16)}.png`);
    for (const path of [join(project, ".patina"), pictures, kept]) await refuseLink(path);
    const before = await readFile(kept).catch(() => undefined);
    if (before && isPicture(before)) return ready(number, before);

    const surface = join(folder, "part.stl");
    const info = await lstat(surface).catch(() => undefined);
    // Git doesn't keep the surface, so a cloned project has none. The version is then shown without a picture.
    if (!info?.isFile() || info.size > MOST_FILE_BYTES) return;
    const work = await mkdtemp(join(tmpdir(), "patina-"));
    try {
      const copy = join(work, "part.stl");
      await copyFile(surface, copy);
      const view = VIEWS.isometric;
      if (!view) return;
      const { images } = await (await worker()).render({ stlPath: copy, outputFolder: work, views: [view], ...SIZE })
        .result;
      const [image] = images;
      // Only a file in the folder made for this, whatever the worker says.
      if (!image || dirname(resolve(image.path)) !== resolve(work) || resolve(image.path) === resolve(copy)) return;
      const png = await readFile(image.path);
      if (!isPicture(png)) return;
      await mkdir(pictures, { recursive: true });
      const fresh = `${kept}.${randomUUID()}.tmp`;
      await writeFile(fresh, png, { flag: "wx" });
      await rename(fresh, kept).finally(() => rm(fresh, { force: true }));
      if (!stopped) ready(number, png);
    } finally {
      await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  };

  const run = async () => {
    // Started only when a picture has to be drawn, and once for all of them.
    let worker: ReturnType<typeof start> | undefined;
    const drawing = () => (worker ??= start());
    try {
      while (waiting.size && !stopped) {
        const [number] = waiting as unknown as [number];
        waiting.delete(number);
        // A picture is an extra, so a version without one is still shown, and says nothing of it.
        await one(number, drawing).catch((error) =>
          console.error(
            `Version ${number}'s picture couldn't be drawn. ${error instanceof Error ? error.message : error}`,
          ),
        );
      }
    } finally {
      await worker?.then((it) => it.close()).catch(() => {});
      running = undefined;
    }
    if (waiting.size && !stopped) running = run();
  };

  return {
    ask(numbers: readonly number[]) {
      for (const number of numbers) waiting.add(number);
      running ??= run();
    },
    stop() {
      stopped = true;
      waiting.clear();
    },
    /** For tests. */
    idle: async () => {
      while (running) await running;
    },
  };
}
