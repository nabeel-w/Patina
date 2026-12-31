// The shapes that are kept to be compared (#79), each with its model and sizes. An agent keeps them, in a conversation that the
// person started. They are files in the project, so nothing in them is trusted, and none is ever evidence that a part passed.
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { printable } from "./build.ts";
import { readLastBuild, refuseLink, sha256 } from "./last-build.ts";
import { ProjectVersions, pastLocks, replaceFile, valuesDiffer } from "./versions.ts";
import { PatinaError } from "./worker.ts";

export const CONCEPTS = join(".patina", "concepts");
/** More could hardly be told apart on one plot. */
export const MOST_CONCEPTS = 8;
/** Far more than a model has. */
const MOST_BYTES = 5_000_000;

const Concept = z.object({
  format: z.literal(1),
  name: z.string().min(1).max(60),
  idea: z.string().max(300),
  keptAt: z.iso.datetime(),
  /** Only a plain file name, because using it writes to it. */
  modelFile: z.string().regex(/^[^/\\:]+\.cs$/i),
  model: z.string(),
  parameters: z.array(z.object({ name: z.string(), value: z.number(), default: z.number() })).max(1_000),
});
export type Concept = z.infer<typeof Concept> & { id: number };

const fileOf = (id: number) => join(CONCEPTS, `${id}.json`);
const oneLine = (text: string) => printable(text).replace(/\s+/g, " ").trim();

async function refuseLinks(project: string, id?: number) {
  for (const path of [".patina", CONCEPTS, ...(id === undefined ? [] : [fileOf(id)])])
    await refuseLink(join(project, path));
}

/** Those that can be read, in the order they were first kept. */
export async function listConcepts(project: string): Promise<Concept[]> {
  await refuseLinks(project);
  const files = await readdir(join(project, CONCEPTS)).catch(() => []);
  const ids = files.flatMap((it) => /^([1-9][0-9]{0,3})\.json$/.exec(it)?.[1] ?? []).map(Number);
  const read = async (id: number): Promise<Concept[]> => {
    try {
      const path = join(project, fileOf(id));
      await refuseLink(path);
      const { size } = await stat(path);
      if (size > MOST_BYTES) return [];
      const { data } = Concept.safeParse(JSON.parse(await pastLocks(() => readFile(path, "utf8"))));
      if (!data) return [];
      return [{ ...data, id, name: oneLine(data.name) || `Shape ${id}`, idea: oneLine(data.idea) }];
    } catch {
      return [];
    }
  };
  const found: Concept[] = [];
  // One that can't be read takes nobody's place.
  for (const id of ids.sort((a, b) => a - b)) if (found.length < MOST_CONCEPTS) found.push(...(await read(id)));
  return found;
}

/** Keeps the project's present model and sizes as a shape to compare. One with the same name takes the place of the one before. */
export async function keepConcept(
  project: string,
  { name, idea }: { name: string; idea: string },
): Promise<{ concept: Concept; replaced: boolean; count: number }> {
  const named = oneLine(name).slice(0, 60).trim();
  if (!named) throw new PatinaError({ message: 'Give the shape a short name, such as "Two ribs".' });
  await refuseLinks(project);
  const versions = new ProjectVersions(project);
  const model = await versions.currentModel();
  const built = await readLastBuild(project);
  // Its parameters come from that build. A shape that doesn't build would only waste the search's time.
  if (built?.modelSha256 !== sha256(model.text) || valuesDiffer(built.parameters, await versions.currentParameters()))
    throw new PatinaError({
      message:
        "The model or its sizes changed since the last build, so nothing was kept. Check it first, then keep it.",
    });
  const text = model.text.toString("utf8");
  if (!Buffer.from(text).equals(model.text))
    throw new PatinaError({ message: "The model isn't plain UTF-8 text, so it can't be kept. Write it again." });
  const all = await listConcepts(project);
  const same = all.find((it) => it.name.toLowerCase() === named.toLowerCase());
  if (!same && all.length >= MOST_CONCEPTS)
    throw new PatinaError({
      message: `There are ${all.length} shapes already, which is the most that Patina compares. The user can remove one in Patina's desktop app.`,
    });
  // Not the place of a file that can't be read: that may be somebody's too.
  const used = (await readdir(join(project, CONCEPTS)).catch(() => [])).map((it) => Number.parseInt(it, 10));
  const free = Array.from({ length: used.length + 1 }, (_, index) => index + 1).find((it) => !used.includes(it));
  const id = same?.id ?? (free as number);
  const concept: z.infer<typeof Concept> = {
    format: 1,
    name: named,
    idea: oneLine(idea).slice(0, 300),
    keptAt: new Date().toISOString(),
    modelFile: model.file,
    model: text,
    parameters: built.parameters.map(({ name, value, default: fallback }) => ({ name, value, default: fallback })),
  };
  await refuseLinks(project, id);
  await mkdir(join(project, CONCEPTS), { recursive: true });
  await replaceFile(join(project, fileOf(id)), `${JSON.stringify(concept, null, 2)}\n`);
  return { concept: { ...concept, id }, replaced: same !== undefined, count: all.length + (same ? 0 : 1) };
}

export async function removeConcept(project: string, id: number): Promise<void> {
  await refuseLinks(project, id);
  await pastLocks(() => rm(join(project, fileOf(id)), { force: true }));
}
