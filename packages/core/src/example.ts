// The example project for a first run (#59): the example bracket, with requirements to approve and check, so that a
// new user can see a checked part before connecting any AI model.
import { lstatSync, readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { keychain } from "@patina/agent";
import { DEFAULT_LIMITS } from "@patina/protocol";
import model from "../../../examples/bracket/model/Bracket.cs" with { type: "text" };
import { UsageError } from "./build.ts";
import { START_VOXEL_MM } from "./project.ts";
import { type Defaults, readDefaults } from "./settings.ts";
import { PatinaError } from "./worker.ts";

export const EXAMPLE_USAGE = `       patina example <folder>         Make a copy of the example bracket to try Patina, without an AI model`;

/** A metal that the example's limits are set for. A person's own default material is used instead, when they set one. */
export const EXAMPLE_MATERIAL = "alsi10mg-lpbf-as-built";

/** The example's requirements, which the person reads and approves in the review before anything is checked. */
export function exampleRequirements(material: string): string {
  return `# An example: a bracket that holds a small shelf. Read these, then approve them in the review.
# Each limit is made up for the example, so that you can see how a check works.
material: ${/^[a-z0-9][a-z0-9-]*$/.test(material) ? material : JSON.stringify(material)}
loads:
  - name: shelf
    region: load_face
    force: [0, 0, -30]
    unit: N
    source: "Made up for the example: about 3 kg on the shelf"
supports:
  - region: bolt_holes
    fixed: all
    source: "Made up for the example: two screws into a wall"
requirements:
  - { check: mass, max: 120, unit: g, source: "Made up for the example" }
  - { check: size, max: [60, 40, 60], unit: mm, source: "Made up for the example" }
  - { check: single_body, source: "One printed part" }
  - { check: safety_factor, min: 2, load: shelf, source: "Made up for the example" }
not_covered: []
`;
}

/** patina.yaml for a new project, with the person's own defaults where they set them. */
export function projectSettings(defaults: Defaults): string {
  return `# When to stop a build, and the voxel size that checks and saves start from.
limits:
  time_seconds: ${defaults.timeSeconds ?? DEFAULT_LIMITS.timeSeconds}
  memory_mb: ${defaults.memoryMb ?? DEFAULT_LIMITS.memoryMb}   # for each process a build starts
voxel_mm: ${defaults.voxelMm ?? START_VOXEL_MM}
`;
}

/**
 * Makes the example project in `folder`, which must be new or empty, so that nothing of the person's is replaced.
 * Returns the folder.
 */
export async function makeExample(folder: string, defaults: Defaults): Promise<string> {
  const path = resolve(folder);
  const refuse = (why: string) =>
    new PatinaError({
      message: `${path} ${why}, so Patina won't put the example there. Choose a new or empty folder.`,
    });
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found?.isSymbolicLink()) throw refuse("is a link");
  if (found && !found.isDirectory()) throw refuse("is a file");
  if (found && readdirSync(path).length) throw refuse("already has files in it");
  await mkdir(join(path, "model"), { recursive: true });
  // "wx" refuses a file that appeared meanwhile, rather than writing over it.
  const write = (name: string, text: string) => writeFile(join(path, name), text, { flag: "wx" });
  await write(join("model", "Bracket.cs"), model.replaceAll("\r\n", "\n"));
  await write("patina.yaml", projectSettings(defaults));
  await write("requirements.yaml", exampleRequirements(defaults.material ?? EXAMPLE_MATERIAL));
  return path;
}

export async function runExample(args: string[], readOwnDefaults = () => readDefaults(keychain())): Promise<number> {
  let folder: string | undefined;
  try {
    const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
    if (positionals.length !== 1) throw new Error("Name one folder.");
    folder = positionals[0];
    if (folder?.startsWith("-")) throw new Error(`"${folder}" isn't a folder.`);
  } catch (error) {
    throw new UsageError(`${error instanceof Error ? error.message : error} For example: patina example ~/parts/try`);
  }
  try {
    const made = await makeExample(folder as string, await readOwnDefaults());
    console.log(`Made the example bracket in ${made}.`);
    console.log(
      `Next: open it in Patina's desktop app and approve its requirements there, then check it with "patina check --project ${made}".`,
    );
    return 0;
  } catch (error) {
    if (!(error instanceof PatinaError)) throw error;
    console.error(error.message);
    return 1;
  }
}
