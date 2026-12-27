// Saves every version of a design, and reads, restores, compares and rebuilds them. See "Versions" in
// docs/architecture.md for the folder layout.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Bounds, type BuildParams, type BuildResult, type InitializeResult, Parameter } from "@patina/protocol";
import { z } from "zod";
import { PatinaError } from "./worker.ts";

/** Runs one build. Passed in, so that this file doesn't depend on how a build is started or shown. */
export type RunBuild = (params: BuildParams) => Promise<{ result: BuildResult; versions: InitializeResult }>;

export type Parameters = Record<string, number>;

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

/** results.json. It never says that a version passed: `checks` stays empty until there are checks to run. */
const Results = z.object({
  format: z.literal(1),
  createdAt: z.iso.datetime(),
  note: z.string(),
  // Only a plain file name. A project may come from someone else, and restoring writes to this path.
  modelFile: z.string().regex(/^[^/\\:]+\.cs$/),
  voxelSizeMm: z.number().positive(),
  picogkVersion: z.string(),
  workerVersion: z.string(),
  dotnetVersion: z.string(),
  platform: z.string(),
  inputHash: Sha256,
  parameters: z.array(Parameter),
  volumeMm3: z.number(),
  bounds: Bounds,
  /** Of the STL. The same inputs give exactly the same surface, so this shows whether a rebuild matches. */
  surfaceSha256: Sha256,
  checks: z.array(z.unknown()),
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

export type UnreadableVersion = { number: number; problem: string };

const Values = z.record(z.string(), z.number());

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const same = (a: Buffer | undefined, b: Buffer | undefined) => (a && b ? a.equals(b) : a === b);
const failed = (message: string) => new PatinaError({ message });

async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function readIfPresent(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Everything that decides a result. Two versions with the same hash were made from the same things. */
function hashInputs(
  inputs: Pick<Results, "modelFile" | "voxelSizeMm" | "picogkVersion" | "workerVersion"> &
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
    const path = join(folder, file);
    return { file, path, text: await readFile(path) };
  }

  /** Parameter values that differ from the model's defaults, from params.json. */
  async currentParameters(): Promise<Parameters> {
    const path = join(this.folder, "params.json");
    const data = await readIfPresent(path);
    return data ? parseJson(Values, data, path) : {};
  }

  /** Builds the current model and keeps everything needed to get the same part again. */
  async save(
    options: { voxelSizeMm: number; parameters?: Parameters; note?: string },
    build: RunBuild,
  ): Promise<SavedVersion> {
    const model = await this.currentModel();
    const chosen = { ...(await this.currentParameters()), ...options.parameters };
    const requirements = await readIfPresent(join(this.folder, "requirements.yaml"));

    if (!existsSync(this.#versions)) await this.#prepareForGit();
    const saving = join(this.#versions, `.saving-${randomUUID()}`);
    try {
      const work = join(saving, "work");
      const { result, versions } = await this.#buildCopy(work, model, chosen, options.voxelSizeMm, build);
      const parameters = Object.fromEntries(result.parameters.map((it) => [it.name, it.value]));
      const inputs = {
        modelFile: model.file,
        voxelSizeMm: options.voxelSizeMm,
        picogkVersion: versions.picogkVersion,
        workerVersion: versions.workerVersion,
      };
      const results: Results = {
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
        surfaceSha256: await sha256OfFile(result.stlPath),
        checks: [],
      };
      await rename(result.vdbPath, join(saving, "part.vdb"));
      await rm(work, { recursive: true });
      // Written from memory after the build, so that nothing the model did while running can change what is kept.
      await mkdir(join(saving, "model"));
      await writeFile(join(saving, "model", model.file), model.text);
      await writeFile(join(saving, "params.json"), json(parameters));
      if (requirements) await writeFile(join(saving, "requirements.yaml"), requirements);
      await writeFile(join(saving, "results.json"), json(results));
      const number = await this.#publish(saving);
      // Keeps the project in step with what was just saved.
      if (Object.keys(options.parameters ?? {}).length) await this.#writeParameters(result.parameters);
      return await this.read(number);
    } finally {
      await rm(saving, { recursive: true, force: true });
    }
  }

  /** Every version, oldest first. One damaged version doesn't hide the rest. */
  async list(): Promise<(SavedVersion | UnreadableVersion)[]> {
    const found: (SavedVersion | UnreadableVersion)[] = [];
    for (const number of await this.#numbers()) {
      try {
        found.push(await this.read(number));
      } catch (error) {
        if (!(error instanceof PatinaError)) throw error;
        found.push({ number, problem: error.message });
      }
    }
    return found;
  }

  /** Reads a version, and refuses one whose model, parameters or requirements were changed after it was saved. */
  async read(number: number): Promise<SavedVersion> {
    const folder = this.pathOf(number);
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
    if (hashInputs({ ...results, model, parameters, requirements }) !== results.inputHash) {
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
    const version = await this.read(number);
    if (!options.discardChanges && !(await this.#isSaved())) {
      throw failed(
        "The current model or its parameters have changes that are not in any version. Save them first, or discard them.",
      );
    }
    const folder = join(this.folder, "model");
    await mkdir(folder, { recursive: true });
    const target = join(folder, version.results.modelFile);
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, version.model);
    for (const file of await this.#modelFiles()) if (file !== version.results.modelFile) await rm(join(folder, file));
    await rename(temporary, target);
    await this.#writeParameters(version.results.parameters);
    const requirements = await readIfPresent(join(this.folder, "requirements.yaml"));
    return { requirementsDiffer: !same(requirements, version.requirements) };
  }

  /**
   * Builds a version again and lists what came out differently, which should be nothing. A version cloned from Git has
   * no voxels, so an exact rebuild also puts them back.
   */
  async rebuild(number: number, build: RunBuild): Promise<string[]> {
    const version = await this.read(number);
    const saved = version.results;
    const work = join(this.#versions, `.saving-${randomUUID()}`);
    try {
      const model = { file: saved.modelFile, text: version.model };
      const { result, versions } = await this.#buildCopy(work, model, version.parameters, saved.voxelSizeMm, build);
      const differences: string[] = [];
      if ((await sha256OfFile(result.stlPath)) !== saved.surfaceSha256) differences.push("The surface is different.");
      if (result.volumeMm3 !== saved.volumeMm3)
        differences.push(`The volume is ${result.volumeMm3} mm³ instead of ${saved.volumeMm3} mm³.`);
      if (differences.length) {
        for (const [name, now, before] of [
          ["PicoGK", versions.picogkVersion, saved.picogkVersion],
          ["The worker", versions.workerVersion, saved.workerVersion],
          [".NET", versions.dotnetVersion, saved.dotnetVersion],
          ["The platform", `${process.platform}-${process.arch}`, saved.platform],
        ])
          if (now !== before) differences.push(`${name} is ${now}. The version was saved with ${before}.`);
      } else if (!version.hasVoxels) {
        await rename(result.vdbPath, join(version.folder, "part.vdb"));
      }
      return differences;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  async #modelFiles(): Promise<string[]> {
    try {
      const entries = await readdir(join(this.folder, "model"), { withFileTypes: true });
      return entries.filter((it) => it.isFile() && it.name.endsWith(".cs")).map((it) => it.name);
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

  /** Builds a copy, so that editing the model during a build can't make the saved code and part disagree. */
  async #buildCopy(
    folder: string,
    model: { file: string; text: Buffer },
    parameters: Parameters,
    voxelSizeMm: number,
    build: RunBuild,
  ) {
    await mkdir(folder, { recursive: true });
    const modelPath = join(folder, model.file);
    await writeFile(modelPath, model.text);
    return build({ modelPath, outputFolder: folder, voxelSizeMm, parameters });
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
    if (!(await this.#modelFiles()).length) return true;
    const model = await this.currentModel();
    const chosen = await this.currentParameters();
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
  async #writeParameters(parameters: Parameter[]) {
    const path = join(this.folder, "params.json");
    const changed = parameters.filter((it) => it.value !== it.default).map((it) => [it.name, it.value]);
    if (changed.length) await writeFile(path, json(Object.fromEntries(changed)));
    else await rm(path, { force: true });
  }

  /** Only done for the first version, so that later edits to these files are respected. */
  async #prepareForGit() {
    await mkdir(this.#versions, { recursive: true });
    await this.#addLines(".gitignore", [
      "# Patina: chat history, unfinished saves, and voxels, which can be rebuilt exactly",
      ".patina/",
      "versions/.saving-*",
      "versions/*/part.vdb",
    ]);
    await this.#addLines(".gitattributes", [
      "# Patina: keep files exactly as they were saved, including line endings",
      "model/** -text",
      "requirements.yaml -text",
      "versions/** -text",
    ]);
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
  ];
  return {
    modelChanged: !same(from.model, to.model),
    requirementsChanged: !same(from.requirements, to.requirements),
    parameters: names
      .map((name) => ({ name, from: from.parameters[name], to: to.parameters[name] }))
      .filter((it) => it.from !== it.to),
    volumeMm3: { from: a.volumeMm3, to: b.volumeMm3 },
    sizeMm: { from: sizeOf(a.bounds), to: sizeOf(b.bounds) },
    notComparable: settings.filter(([, x, y]) => x !== y).map(([name, x, y]) => `${name}: ${x} and ${y}`),
  };
}
