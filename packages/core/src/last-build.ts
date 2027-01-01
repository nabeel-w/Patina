// The last part built, kept in the project's own .patina folder with what it was built from (#30, #52). Only for showing:
// no result is ever read from it.
import { createHash, randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BuildResult } from "@patina/protocol";
import { z } from "zod";
import { KeptTemperature, keptTemperature } from "./kept-fields.ts";
import { pastLocks } from "./versions.ts";
import { PatinaError } from "./worker.ts";

/** A project may come from someone else, so a link could point anywhere. */
export async function refuseLink(path: string) {
  try {
    if ((await lstat(path)).isSymbolicLink())
      throw new PatinaError({ message: `${path} is a link. Replace it with an ordinary file or folder.` });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Where the latest build's part goes, inside the project's own folder that isn't committed. */
export const LAST_BUILD = join(".patina", "last-build.stl");
/** What that part was built from, so that render can say which part it shows. */
export const LAST_BUILD_INFO = join(".patina", "last-build.json");
/** A load's stress on the last part built, for the desktop app. */
export const LAST_BUILD_STRESS = (number: number) => join(".patina", `last-build-stress-${number}.bin`);
/** The temperature on the last part built, for the desktop app. */
export const LAST_BUILD_TEMPERATURE = join(".patina", "last-build-temperature.bin");

/** A load's stress on each triangle of a kept part, for the desktop app to colour (#57). Never a result. */
export const KeptStress = z.object({
  load: z.string(),
  file: z.string().regex(/^stress-[0-9]{1,3}\.bin$/),
  triangles: z.number().int().nonnegative(),
  highestMpa: z.number(),
});
export type KeptStress = z.infer<typeof KeptStress>;

const LastBuild = z.object({
  from: z.enum(["build", "check"]),
  /** When it was built. Records from before #235 have none, and count as older than any version. */
  builtAt: z.iso.datetime().optional(),
  voxelSizeMm: z.number(),
  sizeMm: z.array(z.number()).length(3),
  /** With each slider's label, unit and limits, for the desktop app. Records from before these had only the numbers. */
  parameters: z.array(
    z.object({
      name: z.string(),
      value: z.number(),
      default: z.number(),
      label: z.string().optional(),
      unit: z.string().optional(),
      min: z.number().optional(),
      max: z.number().optional(),
    }),
  ),
  modelSha256: z.string(),
  /** Beside last-build.stl in .patina, named last-build-stress-1.bin and so on. Missing if no load was simulated. */
  stress: z.array(KeptStress).optional(),
  /** Beside last-build.stl in .patina, named last-build-temperature.bin. Missing if the heat wasn't simulated. */
  temperature: KeptTemperature.optional(),
});
export type LastBuild = z.infer<typeof LastBuild>;

/** What a model file is recorded and compared by. */
export const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** Copied beside the target and renamed, so that a hard link or a link made meanwhile is replaced, not written through. */
export async function replaceWith(target: string, write: (temporary: string) => Promise<void>) {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await write(temporary);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** The keeping that is under way in each project. The window's own work and its chat can both finish a part at once. */
const keeping = new Map<string, Promise<unknown>>();

/**
 * Keeps the part from a build or a check, with what it was built from, for the agent's images and for both apps. One at
 * a time, so that the files of two parts are never mixed.
 */
export async function keepLastBuild(...asked: Parameters<typeof keep>): Promise<string> {
  const [project] = asked;
  const mine = (keeping.get(project) ?? Promise.resolve()).then(() => keep(...asked));
  const settled = mine.catch(() => {});
  keeping.set(project, settled);
  try {
    return await mine;
  } finally {
    if (keeping.get(project) === settled) keeping.delete(project);
  }
}

async function keep(project: string, result: BuildResult, modelText: Buffer, from: LastBuild["from"]) {
  const [stl, info] = [join(project, LAST_BUILD), join(project, LAST_BUILD_INFO)];
  for (const path of [join(project, ".patina"), stl, info]) await refuseLink(path);
  await mkdir(join(project, ".patina"), { recursive: true });
  const { min, max } = result.bounds;
  const stress = (result.stressFields ?? []).map((it, index) => ({
    load: it.load,
    file: `stress-${index + 1}.bin`,
    triangles: it.triangles,
    highestMpa: it.highestMpa,
  }));
  const temperature = keptTemperature(result);
  const record: LastBuild = {
    from,
    builtAt: new Date().toISOString(),
    voxelSizeMm: result.voxelSizeMm,
    sizeMm: [max.x - min.x, max.y - min.y, max.z - min.z],
    parameters: result.parameters.map(({ name, value, default: fallback, label, unit, min, max }) => ({
      name,
      value,
      default: fallback,
      label,
      ...(unit === undefined ? {} : { unit }),
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
    })),
    modelSha256: sha256(modelText),
    ...(stress.length ? { stress } : {}),
    ...(temperature ? { temperature } : {}),
  };
  // The record goes first, so that a part never sits beside a record of another one.
  await rm(info, { force: true });
  await replaceWith(stl, (temporary) => copyFile(result.stlPath, temporary));
  for (const name of await readdir(join(project, ".patina")))
    if (/^last-build-(stress-[0-9]+|temperature)\.bin$/.test(name))
      await rm(join(project, ".patina", name), { force: true });
  for (const [index, it] of (result.stressFields ?? []).entries()) {
    const target = join(project, LAST_BUILD_STRESS(index + 1));
    await refuseLink(target);
    await replaceWith(target, (temporary) => copyFile(it.path, temporary));
  }
  if (result.temperatureField) {
    const target = join(project, LAST_BUILD_TEMPERATURE);
    await refuseLink(target);
    const from = result.temperatureField.path;
    await replaceWith(target, (temporary) => copyFile(from, temporary));
  }
  await replaceWith(info, (temporary) => writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" }));
  return stl;
}

/** The record of the last build, or undefined when there is none or it can't be trusted. */
export async function readLastBuild(project: string): Promise<LastBuild | undefined> {
  const path = join(project, LAST_BUILD_INFO);
  try {
    await refuseLink(path);
    const parsed = LastBuild.safeParse(JSON.parse(await pastLocks(() => readFile(path, "utf8"))));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
