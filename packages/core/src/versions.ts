// Saves every version of a design, and reads, restores, compares and rebuilds them. See "Versions" in
// docs/architecture.md for the folder layout.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Bounds,
  type BuildParams,
  type BuildResult,
  FluidSpace,
  HeatSimulation,
  type InitializeResult,
  MaterialUsed,
  Parameter,
  Region,
  RequirementResult,
  type Requirements,
  SimulationRun,
} from "@patina/protocol";
import { RequirementsStore } from "@patina/requirements";
import { z } from "zod";
import { BEST, BestDesign, isBetter, isSameDesign, pickBest, REPLACED } from "./best.ts";
import { keptTemperature } from "./kept-fields.ts";
import { readLimits } from "./project.ts";
import { type Again, buildUntilSure, type Refine, Untrusted } from "./refine.ts";
import { compareRegions, type RegionChange } from "./regions.ts";
import {
  answersAll,
  notCoveredBy,
  openRegionsIn,
  requirementsFrom,
  verdictOf,
  withoutSimulated,
  withSimulatedOpen,
} from "./requirements.ts";
import { simulatedOn } from "./simulations.ts";
import { PatinaError } from "./worker.ts";

/** Runs one build. Passed in, so that this file doesn't depend on how a build is started or shown. */
export type RunBuild = (params: BuildParams) => Promise<{ result: BuildResult; versions: InitializeResult }>;

/** With the largest voxels that the simulation was allowed, if they are larger than those of the build. */
type Built = Awaited<ReturnType<RunBuild>> & { largestSimulationVoxelMm?: number };

export type Parameters = Record<string, number>;

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

/** Only a plain file name. A project may come from someone else, and restoring writes to this path. */
const ModelFile = z.string().regex(/^[^/\\:]+\.cs$/i, "it must be a plain file name that ends in .cs");

/** A load's stress and movement, beside results.json. The name is made here, never from the load's. */
const SIMULATION = "simulation";
const simulationFile = (index: number) => `load-${index + 1}.vdb`;

/** As the worker gave it, with the name of its file in the simulation folder instead of a path. */
const KeptSimulation = SimulationRun.omit({ vdbPath: true }).extend({
  file: z
    .string()
    .regex(/^load-[0-9]{1,3}\.vdb$/)
    .optional(),
});

/** results.json. It has a result for each requirement, and says whether the version as a whole passed. */
const Results = z.object({
  format: z.literal(1),
  createdAt: z.iso.datetime(),
  note: z.string(),
  modelFile: ModelFile,
  voxelSizeMm: z.number().positive(),
  /**
   * The largest voxels that loads and heat could be simulated on, made from the same part. Only there if Patina built it
   * again because a check needed smaller voxels. Each result says which size it used.
   */
  largestSimulationVoxelMm: z.number().positive().optional(),
  picogkVersion: z.string(),
  workerVersion: z.string(),
  dotnetVersion: z.string(),
  platform: z.string(),
  inputHash: Sha256,
  parameters: z.array(Parameter),
  volumeMm3: z.number(),
  bounds: Bounds,
  /** What the model marked, as Patina measured it. Missing in versions saved before it did. */
  regions: z.array(Region).optional(),
  /** The same for fluids. Missing if the model marked none. */
  fluids: z.array(FluidSpace).optional(),
  /** Of the STL. The same inputs give exactly the same surface, so this shows whether a rebuild matches. */
  surfaceSha256: Sha256,
  /** Of part.vdb, without the random identifier inside it. */
  voxelsSha256: Sha256,
  /** Empty if there were no requirements, or the version was saved before Patina ran checks. */
  checks: z.array(RequirementResult),
  /** Its values and sources as they were. Missing if no material was named, or in versions saved before #66. */
  material: MaterialUsed.optional(),
  /** How each load was solved and what it did, or why it has no answer. Missing if nothing was simulated. */
  simulations: z.array(KeptSimulation).optional(),
  /** How the heat was solved and what it did, or why it has no answer. Missing if it wasn't simulated. */
  heat: HeatSimulation.optional(),
  /**
   * Whether the version passed as a whole, worked out by verdictOf when it was saved. Missing in versions saved before
   * Patina decided this, which count as not passed.
   */
  verdict: z.object({ passed: z.boolean(), reason: z.string() }).optional(),
  /** Of everything above, so that an edited measurement is noticed. */
  resultsHash: Sha256,
});
export type Results = z.infer<typeof Results>;

export type SavedVersion = {
  number: number;
  folder: string;
  results: Results;
  model: Buffer;
  parameters: Parameters;
  /** requirements.yaml as it was, or undefined if the project had none. */
  requirements: Buffer | undefined;
  hasVoxels: boolean;
};

/** What came out differently, which should be nothing, and which missing or damaged files were replaced. */
export type Rebuilt = { differences: string[]; replaced: ("voxels" | "surface")[] };

export type UnreadableVersion = { number: number; problem: string };

/** Where the results of the latest check go, for showing only. No version's verdict ever comes from this file. */
export const LAST_CHECK = join(".patina", "last-check.json");

/** With what the results belong to, so that they are never shown as the results of another part. */
const LastCheck = z.object({
  format: z.literal(1),
  checkedAt: z.iso.datetime(),
  voxelSizeMm: z.number().positive(),
  modelSha256: Sha256,
  requirementsSha256: Sha256,
  parameters: z.array(z.object({ name: z.string(), value: z.number(), default: z.number() })),
  /** The values that were only tried, as with a slider or --param, and what params.json had for each then. */
  tried: z.record(z.string(), z.object({ value: z.number(), saved: z.number().optional() })).optional(),
  checks: z.array(RequirementResult),
});
export type LastCheck = z.infer<typeof LastCheck>;

/** Whether the next build would use other values than the ones in `used`, from what params.json holds now. */
export const valuesDiffer = (used: LastCheck["parameters"], saved: Parameters) =>
  used.some((it) => (saved[it.name] ?? it.default) !== it.value) ||
  Object.keys(saved).some((name) => !used.some((it) => it.name === name));

/** The values that were tried and that params.json still doesn't have. Any that changed there since aren't among them. */
const stillTried = (tried: NonNullable<LastCheck["tried"]>, now: Parameters): Parameters =>
  Object.fromEntries(
    Object.entries(tried).flatMap(([name, { value, saved }]) =>
      now[name] === saved && now[name] !== value ? [[name, value]] : [],
    ),
  );

const Values = z.record(z.string(), z.number());

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const same = (a: Buffer | undefined, b: Buffer | undefined) => (a && b ? a.equals(b) : a === b);
/** A rebuild asks for no checks, and only a check that simulates something measures the whole area. */
const regionsText = (regions: Results["regions"]) =>
  JSON.stringify(regions?.map(({ wholeAreaMm2: _, ...rest }) => rest));
const failed = (message: string) => new PatinaError({ message });

/** Hashes a file, treating the bytes from `skip[0]` up to `skip[1]` as zeros. */
async function sha256OfFile(path: string, skip: [number, number] = [0, 0]): Promise<string> {
  const hash = createHash("sha256");
  let position = 0;
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    const [from, to] = skip.map((it) => Math.min(Math.max(it - position, 0), chunk.length)) as [number, number];
    position += chunk.length;
    hash.update(chunk.fill(0, from, to));
  }
  return hash.digest("hex");
}

/** An OpenVDB file has a new random identifier each time it is written, in the 36 characters after its 21-byte header. */
const hashOfVoxels = (path: string) => sha256OfFile(path, [21, 57]);

const holdsVoxels = async (path: string, { voxelsSha256 }: Results) =>
  existsSync(path) && (await hashOfVoxels(path)) === voxelsSha256;
const holdsSurface = async (path: string, { surfaceSha256 }: Results) =>
  existsSync(path) && (await sha256OfFile(path)) === surfaceSha256;

/** Git doesn't keep these files, so a project that was cloned has none. */
const notWhole = (number: number, what: "voxels" | "surface", isThere: boolean) =>
  failed(
    `Version ${number}'s ${what} ${what === "voxels" ? "are" : "is"} ${isThere ? "damaged" : "missing"}. Run ` +
      `"patina rebuild ${number}" to make ${what === "voxels" ? "them" : "it"} again, then try once more.`,
  );

/** The fields are always in the order of the schema, so the same results give the same hash. */
const hashResults = ({ resultsHash: _, ...rest }: Results) => sha256(JSON.stringify(rest));

/** Windows refuses for a moment while a virus scanner reads new files. */
const remove = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

/** Tries again while Windows refuses because a virus scanner is reading a new file. */
export async function pastLocks<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (attempt === 10 || !["EPERM", "EACCES", "EBUSY"].includes(code)) throw error;
      await Bun.sleep(50);
    }
  }
}

const move = (from: string, to: string) => pastLocks(() => rename(from, to));

/** Writes beside the file and then renames, so that something reading it meanwhile never gets half a file. */
export async function replaceFile(path: string, data: string | Buffer): Promise<void> {
  const fresh = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(fresh, data);
    await move(fresh, path);
  } finally {
    await remove(fresh);
  }
}

/** Copies a finished file to where the user wants it, under another name first, so that nothing ever sees half of it. */
export async function putInPlace(from: string, to: string): Promise<void> {
  const fresh = `${to}.${randomUUID()}.tmp`;
  try {
    await copyFile(from, fresh);
    await move(fresh, to);
  } catch (error) {
    throw failed(`${to} can't be written. ${messageOf(error)}`);
  } finally {
    await remove(fresh);
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** For a step after the real work is done, where a failure must not make the work look failed. */
const warn = (what: string) => (error: unknown) => console.error(`${what} ${messageOf(error)}`);

/** A project may come from someone else. A link in it could make us write to, or delete from, another folder. */
async function refuseLink(path: string) {
  const isLink = await lstat(path).then(
    (it) => it.isSymbolicLink(),
    () => false,
  );
  if (isLink) throw failed(`${path} is a link to somewhere else. Replace it with the real file or folder.`);
}

async function readIfPresent(path: string): Promise<Buffer | undefined> {
  try {
    return await pastLocks(() => readFile(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Everything that decides a result. Two versions with the same hash were made from the same things. */
function hashInputs(
  inputs: Pick<Results, "modelFile" | "voxelSizeMm" | "largestSimulationVoxelMm" | "picogkVersion" | "workerVersion"> &
    Pick<SavedVersion, "model" | "parameters" | "requirements">,
): string {
  const parameters = Object.entries(inputs.parameters).sort(([a], [b]) => (a < b ? -1 : 1));
  return sha256(
    JSON.stringify([
      1,
      inputs.modelFile,
      sha256(inputs.model),
      inputs.requirements ? sha256(inputs.requirements) : null,
      parameters,
      inputs.voxelSizeMm,
      inputs.picogkVersion,
      inputs.workerVersion,
      // Left out where there is none, so that older versions keep their hash.
      ...(inputs.largestSimulationVoxelMm === undefined ? [] : [inputs.largestSimulationVoxelMm]),
    ]),
  );
}

function parseJson<T>(schema: z.ZodType<T>, data: Buffer, path: string): T {
  let content: unknown;
  try {
    content = JSON.parse(data.toString("utf8"));
  } catch {
    throw failed(`${path} is not valid JSON. Correct it and try again.`);
  }
  const parsed = schema.safeParse(content);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw failed(`${path} has a mistake at ${issue?.path.join(".") || "the top"}: ${issue?.message}`);
}

/** Whether requirements.yaml is what the user last approved in Patina, with a clear error if that can't be told. */
export async function approvalOf(folder: string) {
  try {
    return await new RequirementsStore(folder).approvalState();
  } catch (error) {
    throw failed(`Patina can't tell whether the requirements were approved. ${messageOf(error)}`);
  }
}

export class ProjectVersions {
  readonly #versions: string;

  constructor(readonly folder: string) {
    this.#versions = join(folder, "versions");
  }

  /** Where version 5 is kept: versions/0005. */
  pathOf(number: number): string {
    return join(this.#versions, String(number).padStart(4, "0"));
  }

  /** The model being worked on. */
  async currentModel(): Promise<{ file: string; path: string; text: Buffer }> {
    const folder = join(this.folder, "model");
    const files = await this.#modelFiles();
    const [file] = files;
    if (!file) throw failed(`There is no model in ${folder}. Put one C# file there, or choose another project folder.`);
    if (files.length > 1) throw failed(`${folder} has ${files.length} C# files (${files.join(", ")}). Keep only one.`);
    if (!ModelFile.safeParse(file).success)
      throw failed(`The model can't be called "${file}". Rename it to something like Bracket.cs.`);
    const path = join(folder, file);
    return { file, path, text: await pastLocks(() => readFile(path)) };
  }

  /** Whether there is a model at all. One that can't be used counts too, because building it says why. */
  async hasModel(): Promise<boolean> {
    return (await this.#modelFiles()).length > 0;
  }

  /** Parameter values that differ from the model's defaults, from params.json. */
  async currentParameters(): Promise<Parameters> {
    const path = join(this.folder, "params.json");
    const data = await readIfPresent(path);
    return data ? parseJson(Values, data, path) : {};
  }

  /** The approved requirements, read once so that what is checked is also what is kept. */
  async #requirements(): Promise<{ text: Buffer; toCheck: Requirements | undefined } | undefined> {
    const path = join(this.folder, "requirements.yaml");
    const text = await readIfPresent(path);
    return text && { text, toCheck: requirementsFrom(text.toString("utf8"), path) };
  }

  /**
   * Builds the current model and checks it against requirements.yaml. Keeps nothing, so there are no files to point to.
   * With `refine`, the voxel size is only the first to try, and `refine` is told about every other. `keep` can copy
   * the files of the part that was checked, and gets the model it was built from. `withoutSimulation` leaves every
   * simulated check open without running it, so nothing can pass by it.
   * `isTrial` also leaves the last check as it was, because an optimiser tries many designs that nobody asked to see.
   * Without `refine` it simulates each one, even if another check needs smaller voxels.
   * `largestSimulationVoxelMm` is for a caller that builds finer than it wants to simulate (decision 69).
   * `design` is checked in place of the project's own model and params.json, against the project's requirements (#79).
   * `requirementsSha256` is of the text that was checked, so a caller can tell whether that text was approved.
   */
  async check(
    options: {
      voxelSizeMm: number;
      parameters?: Parameters;
      refine?: Refine | undefined;
      signal?: AbortSignal;
      keep?: (result: BuildResult, model: Buffer) => Promise<void>;
      withoutSimulation?: boolean;
      isTrial?: boolean;
      largestSimulationVoxelMm?: number;
      design?: { file: string; text: Buffer; parameters: Parameters };
    },
    build: RunBuild,
  ): Promise<
    Omit<BuildResult, "stlPath" | "vdbPath"> & {
      notCovered: string[] | undefined;
      /** Those that carry a load, a support or heat, and that a model may shrink or move. */
      openRegions: string[];
      modelSha256: string;
      requirementsSha256: string;
      requirements: Requirements;
      picogkVersion: string;
      workerVersion: string;
    }
  > {
    await this.#refuseLinks();
    const model = options.design ?? (await this.currentModel());
    const saved = options.design?.parameters ?? (await this.currentParameters());
    const chosen = { ...saved, ...options.parameters };
    const requirements = await this.#requirements();
    const toCheck = requirements?.toCheck;
    if (!toCheck) {
      throw failed(
        `There are no requirements in ${this.folder}, so there is nothing to check. Write them in requirements.yaml. ` +
          "packages/requirements/README.md describes the format.",
      );
    }
    return this.#buildCopy(
      model,
      chosen,
      options.voxelSizeMm,
      build,
      async ({ result, versions }) => {
        await options.keep?.(result, model.text);
        const checks = options.withoutSimulation
          ? withSimulatedOpen(toCheck, result.checks, result.voxelSizeMm)
          : result.checks;
        const tried = Object.fromEntries(
          Object.entries(options.parameters ?? {})
            .filter(([name, value]) => saved[name] !== value)
            .map(([name, value]) => [name, { value, ...(saved[name] === undefined ? {} : { saved: saved[name] }) }]),
        );
        if (!options.signal?.aborted && !options.isTrial && !options.design)
          await this.#keepLastCheck({ ...result, checks }, model.text, requirements.text, tried);
        const { stlPath: _, vdbPath: __, ...rest } = result;
        return {
          ...rest,
          checks,
          notCovered: notCoveredBy(requirements.text.toString("utf8")),
          openRegions: options.withoutSimulation ? [] : openRegionsIn(requirements.text.toString("utf8")),
          modelSha256: sha256(model.text),
          requirementsSha256: sha256(requirements.text),
          requirements: toCheck,
          picogkVersion: versions.picogkVersion,
          workerVersion: versions.workerVersion,
        };
      },
      options.withoutSimulation ? withoutSimulated(toCheck) : toCheck,
      {
        say: options.refine,
        signal: options.signal,
        alwaysSimulate: options.isTrial === true && !options.refine,
        largestSimulationVoxelMm: options.largestSimulationVoxelMm,
      },
    );
  }

  /** Builds the current model and keeps everything needed to get the same part again. `refine` is as for `check`. */
  async save(
    options: {
      voxelSizeMm: number;
      parameters?: Parameters;
      note?: string;
      signal?: AbortSignal;
      refine?: Refine | undefined;
    },
    build: RunBuild,
  ): Promise<SavedVersion> {
    await this.#refuseLinks();
    const model = await this.currentModel();
    const chosen = { ...(await this.currentParameters()), ...options.parameters };
    const approved = await this.#requirements();
    const requirements = approved?.text;
    // Approved in Patina, and exactly the text that will be checked and kept.
    const state = await approvalOf(this.folder);
    const isApproved = state.state === "approved" && requirements !== undefined && state.hash === sha256(requirements);

    if (!existsSync(this.#versions)) await this.#prepareForGit();
    const saving = join(this.#versions, `.saving-${randomUUID()}`);
    try {
      const keep = async ({ result, versions, largestSimulationVoxelMm }: Built) => {
        const parameters = Object.fromEntries(result.parameters.map((it) => [it.name, it.value]));
        const inputs = {
          modelFile: model.file,
          voxelSizeMm: result.voxelSizeMm,
          ...(largestSimulationVoxelMm === undefined ? {} : { largestSimulationVoxelMm }),
          picogkVersion: versions.picogkVersion,
          workerVersion: versions.workerVersion,
        };
        const results: Results = Results.parse({
          format: 1,
          createdAt: new Date().toISOString(),
          note: options.note ?? "",
          ...inputs,
          dotnetVersion: versions.dotnetVersion,
          platform: `${process.platform}-${process.arch}`,
          inputHash: hashInputs({ ...inputs, model: model.text, parameters, requirements }),
          parameters: result.parameters,
          volumeMm3: result.volumeMm3,
          bounds: result.bounds,
          regions: result.regions,
          ...(result.fluids ? { fluids: result.fluids } : {}),
          surfaceSha256: await sha256OfFile(result.stlPath),
          voxelsSha256: await hashOfVoxels(result.vdbPath),
          checks: result.checks,
          material: result.material,
          simulations: result.simulations?.map(({ vdbPath, ...it }, index) => ({
            ...it,
            file: vdbPath === undefined ? undefined : simulationFile(index),
          })),
          ...(result.heat ? { heat: result.heat } : {}),
          verdict: verdictOf(result.checks, result.voxelSizeMm, isApproved),
          resultsHash: sha256(""), // Replaced below.
        });
        // The model and its inputs are written from memory, so that nothing the model did can change what is kept.
        await mkdir(join(saving, "model"), { recursive: true });
        await writeFile(join(saving, "model", model.file), model.text);
        await writeFile(join(saving, "params.json"), json(parameters));
        if (requirements) await writeFile(join(saving, "requirements.yaml"), requirements);
        await copyFile(result.vdbPath, join(saving, "part.vdb"));
        // For exports and for the desktop app (#52, #67). Like the voxels, it isn't committed to Git.
        await copyFile(result.stlPath, join(saving, "part.stl"));
        // For showing the version in the desktop app (#57). They aren't committed to Git, and "patina rebuild" doesn't
        // make them again, so a copy of the project may come without them. The app then says so.
        const stress = (result.stressFields ?? []).map((it, index) => ({
          load: it.load,
          file: `stress-${index + 1}.bin`,
          triangles: it.triangles,
          highestMpa: it.highestMpa,
        }));
        for (const [index, it] of (result.stressFields ?? []).entries())
          await copyFile(it.path, join(saving, `stress-${index + 1}.bin`));
        if (stress.length) await writeFile(join(saving, "stress.json"), json(stress));
        const temperature = keptTemperature(result);
        if (temperature && result.temperatureField) {
          await copyFile(result.temperatureField.path, join(saving, temperature.file));
          await writeFile(join(saving, "temperature.json"), json(temperature));
        }
        await this.#copySimulations(result, saving);
        await writeFile(join(saving, "results.json"), json({ ...results, resultsHash: hashResults(results) }));
        // Read again, because the file may have been edited during the build.
        const current = { ...(await this.currentParameters()), ...options.parameters };
        if (options.signal?.aborted) throw failed("The save was cancelled.");
        const published = await this.#publish(saving);
        await this.#dropOldSimulations(published).catch(
          warn(`Version ${published} was saved, but large simulation files of older versions are still there.`),
        );
        if (requirements && result.checks.length) await this.#keepLastCheck(result, model.text, requirements);
        // Keeps the project in step with what was just saved.
        if (options.parameters && Object.keys(options.parameters).length)
          await this.#writeParameters(current, result.parameters).catch(
            warn(`Version ${published} was saved, but params.json could not be updated.`),
          );
        return published;
      };
      const number = await this.#buildCopy(model, chosen, options.voxelSizeMm, build, keep, approved?.toCheck, {
        say: options.refine,
        signal: options.signal,
        keepFields: true,
      });
      return await this.read(number);
    } finally {
      await remove(saving);
    }
  }

  /** They are large and can be made again, so Git never gets them, whatever the project's own .gitignore says. */
  async #copySimulations(result: BuildResult, saving: string) {
    const files = (result.simulations ?? []).map((it, index) => ({ from: it.vdbPath, to: simulationFile(index) }));
    if (!files.some((it) => it.from !== undefined)) return;
    await mkdir(join(saving, SIMULATION));
    await writeFile(join(saving, SIMULATION, ".gitignore"), "*\n");
    for (const { from, to } of files) if (from !== undefined) await copyFile(from, join(saving, SIMULATION, to));
  }

  /** Only the latest version and those that passed keep their stress and movement. The numbers stay in results.json. */
  async #dropOldSimulations(latest: number) {
    for (const number of await this.#numbers()) {
      const folder = join(this.pathOf(number), SIMULATION);
      if (number >= latest || !existsSync(folder)) continue;
      await refuseLink(this.pathOf(number));
      await refuseLink(folder);
      const version = await this.read(number).catch(() => undefined);
      // A version that can't be read may have passed.
      if (!version || version.results.verdict?.passed) continue;
      for (const { file } of version.results.simulations ?? []) if (file) await remove(join(folder, file));
    }
  }

  /** The version saved last, or undefined if there is none or it can't be read for any reason. */
  async latest(): Promise<SavedVersion | undefined> {
    try {
      const number = (await this.#numbers()).at(-1);
      return number === undefined ? undefined : await this.read(number);
    } catch {
      return undefined;
    }
  }

  /** Showing the results later is an extra, so a failure here must not make the check look failed. */
  async #keepLastCheck(
    result: BuildResult,
    model: Buffer,
    requirements: Buffer,
    tried: NonNullable<LastCheck["tried"]> = {},
  ) {
    const record: LastCheck = {
      format: 1,
      checkedAt: new Date().toISOString(),
      voxelSizeMm: result.voxelSizeMm,
      modelSha256: sha256(model),
      requirementsSha256: sha256(requirements),
      parameters: result.parameters.map(({ name, value, default: fallback }) => ({ name, value, default: fallback })),
      ...(Object.keys(tried).length ? { tried } : {}),
      checks: result.checks,
    };
    const write = async () => {
      await refuseLink(join(this.folder, ".patina"));
      await mkdir(join(this.folder, ".patina"), { recursive: true });
      await replaceFile(join(this.folder, LAST_CHECK), json(record));
    };
    await write().catch(warn("The results couldn't be kept for the terminal app."));
  }

  /**
   * The latest check, and what changed since, in words. `trying` has the values it was made with that aren't saved, as
   * after moving a slider: they are what the person looks at, so they don't make it out of date. Undefined if there is none, or its file is damaged. Throws if a
   * file can't be read just now, as when a virus scanner has it open, so that the caller can try again. Only for showing: the file sits in the project, so anything that can edit files there could change it.
   */
  async lastCheck(): Promise<(LastCheck & { changed: string[]; trying: Parameters }) | undefined> {
    try {
      await refuseLink(join(this.folder, ".patina"));
      await refuseLink(join(this.folder, LAST_CHECK));
      const data = await readIfPresent(join(this.folder, LAST_CHECK));
      if (!data) return undefined;
      const record = parseJson(LastCheck, data, LAST_CHECK);
      const model = await this.currentModel().catch(() => undefined);
      const saved = await this.currentParameters().catch(() => undefined);
      const requirements = await readIfPresent(join(this.folder, "requirements.yaml"));
      const changed: string[] = [];
      if (!model || sha256(model.text) !== record.modelSha256) changed.push("the model");
      const trying = saved ? stillTried(record.tried ?? {}, saved) : {};
      if (!saved || valuesDiffer(record.parameters, { ...saved, ...trying })) changed.push("the parameter values");
      if (!requirements || sha256(requirements) !== record.requirementsSha256) changed.push("the requirements");
      return { ...record, changed, trying };
    } catch (error) {
      if (error instanceof PatinaError) return undefined;
      throw error;
    }
  }

  /** Every version, oldest first. One damaged version doesn't hide the rest. */
  async list(): Promise<(SavedVersion | UnreadableVersion)[]> {
    const found: (SavedVersion | UnreadableVersion)[] = [];
    for (const number of await this.#numbers()) {
      try {
        found.push(await this.read(number));
      } catch (error) {
        found.push({ number, problem: messageOf(error) });
      }
    }
    return found;
  }

  /** Reads a version, and refuses one whose files were changed after it was saved. */
  async read(number: number): Promise<SavedVersion> {
    const folder = this.pathOf(number);
    await refuseLink(folder);
    if (!existsSync(folder)) throw failed(`There is no version ${number}. List the versions to see which exist.`);
    const need = async (name: string) => {
      const data = await readIfPresent(join(folder, name));
      if (!data) throw failed(`Version ${number} is incomplete: ${name} is missing. Restore it from Git or a backup.`);
      return data;
    };
    const results = parseJson(Results, await need("results.json"), join(folder, "results.json"));
    const model = await need(join("model", results.modelFile));
    const parameters = parseJson(Values, await need("params.json"), join(folder, "params.json"));
    const requirements = await readIfPresent(join(folder, "requirements.yaml"));
    if (
      hashInputs({ ...results, model, parameters, requirements }) !== results.inputHash ||
      hashResults(results) !== results.resultsHash ||
      // A pass that the results themselves don't support was written by something other than Patina.
      (results.verdict?.passed && !verdictOf(results.checks, results.voxelSizeMm, requirements !== undefined).passed)
    ) {
      throw failed(
        `Version ${number} was changed after it was saved, so its results can't be trusted. ` +
          "Restore its folder from Git or a backup.",
      );
    }
    return {
      number,
      folder,
      results,
      model,
      parameters,
      requirements,
      hasVoxels: existsSync(join(folder, "part.vdb")),
    };
  }

  /**
   * Makes a version's model and parameters current again. It never changes requirements.yaml, because only the user can
   * change a requirement. `requirementsDiffer` says when the version was made for different ones.
   */
  async restore(number: number, options: { discardChanges?: boolean } = {}): Promise<{ requirementsDiffer: boolean }> {
    await this.#refuseLinks();
    const version = await this.read(number);
    if (!options.discardChanges && !(await this.#isSaved())) {
      throw failed(
        "The current model or its parameters have changes that are not in any version. Save them first, or discard them.",
      );
    }
    await this.#putBack(version.results.modelFile, version.model, version.parameters, version.results.parameters);
    const requirements = await readIfPresent(join(this.folder, "requirements.yaml"));
    return { requirementsDiffer: !same(requirements, version.requirements) };
  }

  /** Makes this the current model, with these parameters. If a step fails, everything is as it was. */
  async #putBack(modelFile: string, model: Buffer, parameters: Parameters, definitions: BestDesign["parameters"]) {
    const folder = join(this.folder, "model");
    const parametersFile = join(this.folder, "params.json");
    const oldParameters = await readIfPresent(parametersFile);
    await mkdir(folder, { recursive: true });
    const target = join(folder, modelFile);
    const id = randomUUID();
    const fresh = join(folder, `${id}.new`);
    const aside: { path: string; keptAs: string }[] = [];
    let placed = false;
    try {
      await writeFile(fresh, model);
      // Moved aside instead of deleted, so that they can be put back if a later step fails.
      for (const file of await this.#modelFiles()) {
        const path = join(folder, file);
        const keptAs = join(folder, `${id}-${aside.length}.old`);
        await move(path, keptAs);
        aside.push({ path, keptAs });
      }
      await move(fresh, target);
      placed = true;
      await this.#writeParameters(parameters, definitions);
    } catch (error) {
      await remove(fresh);
      if (placed) await remove(target);
      for (const { path, keptAs } of aside) await move(keptAs, path);
      if (oldParameters) await replaceFile(parametersFile, oldParameters);
      else await remove(parametersFile);
      throw error;
    }
    for (const { keptAs } of aside)
      await remove(keptAs).catch(warn(`The model was put back, but ${keptAs} is left over.`));
  }

  async #readBest(): Promise<BestDesign | undefined> {
    await refuseLink(join(this.folder, ".patina"));
    await refuseLink(join(this.folder, BEST));
    const data = await readIfPresent(join(this.folder, BEST));
    if (!data) return undefined;
    try {
      const parsed = BestDesign.safeParse(JSON.parse(data.toString("utf8")));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Remembers a design that was just checked, if it is the best one so far for these requirements. Returns an earlier
   * one that did better. Undefined if there is none, or it can't be kept: the check itself must not fail for that.
   */
  async keepBest(design: Omit<BestDesign, "format" | "checkedAt" | "model"> & { model: Buffer }) {
    const model = design.model.toString("utf8");
    // Going back must give the very same file, so one that isn't UTF-8 isn't kept.
    if (!Buffer.from(model).equals(design.model)) return undefined;
    const next: BestDesign = { ...design, format: 1, checkedAt: new Date().toISOString(), model };
    try {
      const before = await this.#readBest();
      const best = pickBest(next, before);
      if (best === next) await replaceFile(join(this.folder, BEST), json(next));
      // A coarser check of the kept design does worse than its finer one, but it isn't another design to go back to.
      return !isSameDesign(best, next) && isBetter(best, next) ? best : undefined;
    } catch (error) {
      console.error(`The best design so far couldn't be kept. ${messageOf(error)}`);
      return undefined;
    }
  }

  /**
   * Makes the best design so far current again. What it replaces goes to a new folder in .patina/replaced, because the
   * user may have changed it. `replacedIn` is that folder, or undefined when the project already has the best one.
   */
  async restoreBest(): Promise<{ best: BestDesign; replacedIn?: string }> {
    await this.#refuseLinks();
    const best = await this.#readBest();
    if (!best) throw failed("No design is kept yet. Patina keeps the best one each time a part is checked.");
    const requirements = await readIfPresent(join(this.folder, "requirements.yaml"));
    if (!requirements || sha256(requirements) !== best.requirementsSha256)
      throw failed(
        "The best design so far was found for other requirements, so it may not be the best one now. Check the current design first.",
      );
    return { best, ...(await this.putDesign({ ...best, model: Buffer.from(best.model) })) };
  }

  /**
   * Makes a design that was kept the current model and parameters. What it replaces goes to a new folder in .patina/replaced, which
   * `replacedIn` names. It is undefined when the project has this design already. It never touches requirements.yaml.
   */
  async putDesign(design: {
    modelFile: string;
    model: Buffer;
    parameters: BestDesign["parameters"];
  }): Promise<{ replacedIn?: string }> {
    await this.#refuseLinks();
    const { modelFile, model, parameters } = design;
    const current = await this.currentModel().catch(() => undefined);
    const saved = await this.currentParameters().catch(() => undefined);
    if (current?.file === modelFile && current.text.equals(model) && saved && !valuesDiffer(parameters, saved))
      return {};
    const replacedIn = await this.#setAside();
    await this.#putBack(modelFile, model, Object.fromEntries(parameters.map((it) => [it.name, it.value])), parameters);
    return { replacedIn };
  }

  /** Copies the model and its parameters to a folder of their own, never over an earlier copy. Returns its path here. */
  async #setAside(): Promise<string> {
    await refuseLink(join(this.folder, REPLACED));
    await mkdir(join(this.folder, REPLACED), { recursive: true });
    const taken = (await readdir(join(this.folder, REPLACED))).map(Number).filter(Number.isInteger);
    const aside = join(REPLACED, String(Math.max(0, ...taken) + 1));
    // Not recursive, so it fails if something else just made the same one.
    await mkdir(join(this.folder, aside));
    // Every C# file, because going back moves all of them away, also when there are too many to build.
    for (const file of await this.#modelFiles())
      await copyFile(join(this.folder, "model", file), join(this.folder, aside, file));
    const parameters = await readIfPresent(join(this.folder, "params.json"));
    if (parameters) await writeFile(join(this.folder, aside, "params.json"), parameters);
    return aside;
  }

  /**
   * Builds a version again and compares it with what was saved. A version cloned from Git has no voxels, so a
   * rebuild that gives the same part also puts back voxels, or a surface, that are missing or damaged.
   */
  async rebuild(number: number, build: RunBuild): Promise<Rebuilt> {
    await this.#refuseLinks();
    const version = await this.read(number);
    const saved = version.results;
    const model = { file: saved.modelFile, text: version.model };
    return this.#buildCopy(model, version.parameters, saved.voxelSizeMm, build, async ({ result, versions }) => {
      const differences: string[] = [];
      if ((await sha256OfFile(result.stlPath)) !== saved.surfaceSha256) differences.push("The surface is different.");
      if ((await hashOfVoxels(result.vdbPath)) !== saved.voxelsSha256) differences.push("The voxels are different.");
      const samePart = !differences.length;
      if (result.volumeMm3 !== saved.volumeMm3) {
        const reason = samePart ? " The part itself is the same, so Patina now measures volume in another way." : "";
        differences.push(`The volume is ${result.volumeMm3} mm³ instead of ${saved.volumeMm3} mm³.${reason}`);
      }
      if (saved.regions && regionsText(result.regions) !== regionsText(saved.regions))
        differences.push("The regions that the model marks are different.");
      if (saved.fluids && JSON.stringify(result.fluids) !== JSON.stringify(saved.fluids))
        differences.push("The fluids that the model marks are different.");
      if (differences.length) {
        for (const [name, now, before] of [
          ["PicoGK", versions.picogkVersion, saved.picogkVersion],
          ["The worker", versions.workerVersion, saved.workerVersion],
          [".NET", versions.dotnetVersion, saved.dotnetVersion],
          ["The platform", `${process.platform}-${process.arch}`, saved.platform],
        ])
          if (now !== before) differences.push(`${name} is ${now}. The version was saved with ${before}.`);
      }
      const replaced: Rebuilt["replaced"] = [];
      if (!samePart) return { differences, replaced };
      const putBack = async (what: "voxels" | "surface", from: string, file: string) => {
        const [target, copy] = [join(version.folder, file), join(this.#versions, `.saving-${randomUUID()}`)];
        const isWhole = what === "voxels" ? holdsVoxels(target, saved) : holdsSurface(target, saved);
        if (await isWhole) return;
        // Copied under another name first, so that an interrupted copy is never mistaken for the real file.
        try {
          await copyFile(from, copy);
          await move(copy, target);
        } finally {
          await remove(copy);
        }
        replaced.push(what);
      };
      await putBack("voxels", result.vdbPath, "part.vdb");
      await putBack("surface", result.stlPath, "part.stl");
      return { differences, replaced };
    });
  }

  /** The surface that was checked, as an STL file. Refuses one that is missing or isn't the same any more. */
  async surfaceOf({ number, folder, results }: SavedVersion): Promise<Buffer> {
    const data = await readIfPresent(join(folder, "part.stl"));
    if (!data || sha256(data) !== results.surfaceSha256) throw notWhole(number, "surface", data !== undefined);
    return data;
  }

  /** Copies the voxels that were checked. Refuses ones that are missing or aren't the same any more. */
  async copyVoxels({ number, folder, results }: SavedVersion, target: string): Promise<void> {
    const voxels = join(folder, "part.vdb");
    if (!existsSync(voxels)) throw notWhole(number, "voxels", false);
    await copyFile(voxels, target);
    // The copy is compared, because that is what gets used.
    if (!(await holdsVoxels(target, results))) throw notWhole(number, "voxels", true);
  }

  /** Everything in the project that Patina writes to, or whose text it may show. */
  async #refuseLinks() {
    for (const name of ["model", "versions", "params.json", "requirements.yaml", ".gitignore", ".gitattributes"])
      await refuseLink(join(this.folder, name));
  }

  async #modelFiles(): Promise<string[]> {
    try {
      const entries = await readdir(join(this.folder, "model"), { withFileTypes: true });
      return entries.filter((it) => it.isFile() && /\.cs$/i.test(it.name)).map((it) => it.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async #numbers(): Promise<number[]> {
    if (!existsSync(this.#versions)) return [];
    const names = await readdir(this.#versions);
    return names
      .filter((name) => /^\d{4,}$/.test(name))
      .map(Number)
      .sort((a, b) => a - b);
  }

  /**
   * Builds a copy, so that editing the model during a build can't make the saved code and part disagree. It is built in
   * the system's temporary folder, because PicoGK can't write to every path on Windows. `use` must take what it needs
   * before the folder is deleted.
   */
  async #buildCopy<T>(
    model: { file: string; text: Buffer },
    parameters: Parameters,
    voxelSizeMm: number,
    build: RunBuild,
    use: (built: Built) => Promise<T>,
    requirements?: Requirements,
    {
      keepFields,
      alwaysSimulate,
      largestSimulationVoxelMm,
      ...refine
    }: {
      say?: Refine | undefined;
      signal?: AbortSignal | undefined;
      keepFields?: boolean;
      alwaysSimulate?: boolean;
      largestSimulationVoxelMm?: number | undefined;
    } = {},
  ): Promise<T> {
    // Read from the project, because its patina.yaml can't be found from the temporary folder.
    const limits = readLimits(join(this.folder, "model", model.file));
    const folder = await mkdtemp(join(tmpdir(), "patina-"));
    try {
      const once = async (size: number, timeSeconds: number, again?: Again): Promise<Built> => {
        // Its own folder and its own copy of the model, so that one build can't touch the files of another.
        const outputFolder = await mkdtemp(join(folder, "build-"));
        const modelPath = join(outputFolder, model.file);
        await writeFile(modelPath, model.text);
        const largest = again?.largestSimulationVoxelMm ?? largestSimulationVoxelMm;
        const built = await build({
          modelPath,
          outputFolder,
          voxelSizeMm: size,
          parameters,
          limits: { ...limits, timeSeconds },
          requirements,
          ...(keepFields ? { keepFields } : {}),
          ...(alwaysSimulate || again?.isLast ? { alwaysSimulate: true } : {}),
          ...(largest === undefined ? {} : { largestSimulationVoxelMm: largest }),
        });
        if (!answersAll(requirements, built.result.checks))
          throw new Untrusted({
            message:
              "Some requirements got no result, so none can be trusted. This is a mistake in Patina. Please report it.",
          });
        // Otherwise it changes nothing, and a version is the same as one that was built at this size from the start.
        return { ...built, ...(largest !== undefined && largest > size ? { largestSimulationVoxelMm: largest } : {}) };
      };
      return await use(await buildUntilSure(once, { voxelSizeMm, timeSeconds: limits.timeSeconds, ...refine }));
    } finally {
      // A locked temporary file must not turn a finished save into a failure.
      await remove(folder).catch(warn(`Could not delete the temporary folder ${folder}.`));
    }
  }

  /** Gives a finished folder the next number. If another save took it first, tries the one after. */
  async #publish(saving: string): Promise<number> {
    for (let attempt = 1; ; attempt++) {
      const number = ((await this.#numbers()).at(-1) ?? 0) + 1;
      try {
        await rename(saving, this.pathOf(number));
        return number;
      } catch (error) {
        // Windows also refuses for a moment while a virus scanner reads the new files.
        const code = (error as NodeJS.ErrnoException).code ?? "";
        if (attempt === 20 || !["EEXIST", "ENOTEMPTY", "EPERM", "EACCES", "EBUSY"].includes(code)) throw error;
        await Bun.sleep(50);
      }
    }
  }

  /** Whether the current model and parameters match a version, or there is no model to lose. */
  async #isSaved(): Promise<boolean> {
    const chosen = await this.currentParameters();
    if (!(await this.#modelFiles()).length) return !Object.keys(chosen).length;
    const model = await this.currentModel();
    return (await this.list()).some((version) => {
      if ("problem" in version || version.results.modelFile !== model.file || !version.model.equals(model.text))
        return false;
      const values: Parameters = {
        ...Object.fromEntries(version.results.parameters.map((it) => [it.name, it.default])),
        ...chosen,
      };
      return Bun.deepEquals(values, version.parameters);
    });
  }

  /** Leaves out defaults, so that a later change to a default in the model still takes effect. */
  async #writeParameters(values: Parameters, definitions: BestDesign["parameters"]) {
    const path = join(this.folder, "params.json");
    const defaults = new Map(definitions.map((it) => [it.name, it.default]));
    const changed = Object.entries(values).filter(([name, value]) => value !== defaults.get(name));
    if (changed.length) await replaceFile(path, json(Object.fromEntries(changed)));
    else await rm(path, { force: true });
  }

  /** Only done for the first version, so that later edits to these files are respected. */
  async #prepareForGit() {
    await this.#addLines(".gitignore", [
      "# Patina: chat history, unfinished saves, and voxels, which can be rebuilt exactly",
      ".patina/",
      "versions/.saving-*",
      "versions/*/part.vdb",
      "versions/*/part.stl",
      "versions/*/stress-*.bin",
      "versions/*/temperature.bin",
    ]);
    await this.#addLines(".gitattributes", [
      "# Patina: keep files exactly as they were saved, including line endings",
      "model/** -text",
      "requirements.yaml -text",
      "versions/** -text",
    ]);
    // Last, because this folder existing means that the rest is done.
    await mkdir(this.#versions, { recursive: true });
  }

  async #addLines(name: string, lines: string[]) {
    const path = join(this.folder, name);
    const text = (await readIfPresent(path))?.toString("utf8") ?? "";
    const existing = new Set(text.split(/\r?\n/));
    const missing = lines.filter((line) => !existing.has(line));
    const start = text && !text.endsWith("\n") ? `${text}\n` : text;
    if (missing.length) await writeFile(path, `${start}${missing.join("\n")}\n`);
  }
}

export type Comparison = {
  modelChanged: boolean;
  requirementsChanged: boolean;
  /** Undefined where one of the versions doesn't have the parameter. */
  parameters: { name: string; from: number | undefined; to: number | undefined }[];
  volumeMm3: { from: number; to: number };
  sizeMm: { from: number[]; to: number[] };
  /** Undefined if a version was saved before Patina measured regions. */
  regions: RegionChange[] | undefined;
  /** Why the measured numbers can't be compared fairly. Empty when they can. */
  notComparable: string[];
};

const sizeOf = ({ min, max }: Bounds) => [max.x - min.x, max.y - min.y, max.z - min.z];

export function compareVersions(from: SavedVersion, to: SavedVersion): Comparison {
  const [a, b] = [from.results, to.results];
  const names = [...new Set([...Object.keys(from.parameters), ...Object.keys(to.parameters)])];
  const settings: [string, string | number, string | number][] = [
    ["Voxel size in mm", a.voxelSizeMm, b.voxelSizeMm],
    ["PicoGK", a.picogkVersion, b.picogkVersion],
    ["Worker", a.workerVersion, b.workerVersion],
    ["Voxel size of the simulation in mm", simulatedOn(a, b) ?? "", simulatedOn(b, a) ?? ""],
  ];
  return {
    modelChanged: !same(from.model, to.model),
    requirementsChanged: !same(from.requirements, to.requirements),
    parameters: names
      .map((name) => ({ name, from: from.parameters[name], to: to.parameters[name] }))
      .filter((it) => it.from !== it.to),
    volumeMm3: { from: a.volumeMm3, to: b.volumeMm3 },
    sizeMm: { from: sizeOf(a.bounds), to: sizeOf(b.bounds) },
    regions: compareRegions(a.regions, b.regions),
    notComparable: settings.filter(([, x, y]) => x !== y).map(([name, x, y]) => `${name}: ${x} and ${y}`),
  };
}
