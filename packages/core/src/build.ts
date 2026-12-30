// The "patina build" command.
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { BuildParams, BuildResult, InitializeResult, Stage } from "@patina/protocol";
import { explainCompilerError } from "@patina/reference";
import { describeFluids } from "./fluids.ts";
import { readLimits } from "./project.ts";
import { describeRegions } from "./regions.ts";
import { ProjectVersions } from "./versions.ts";
import { GeometryWorker, PatinaError } from "./worker.ts";

export const BUILD_USAGE = `Usage: patina build <model.cs> [options]

  --voxel <mm>          Voxel size. Smaller is finer and slower. Default 0.5
  --param <Name=value>  Set a parameter. Repeat for more than one
  --out <file.stl>      Where to write the part. Default <model>.stl in this folder`;

/** The command itself is wrong, as opposed to the model. */
export class UsageError extends Error {}

export type BuildOptions = { modelPath: string; voxelSizeMm: number; parameters: Record<string, number>; out: string };

const STAGES: Record<Stage, string> = { compile: "Compiling", build: "Building", measure: "Measuring" };

export function parseNumber(text: string, name: string): number {
  // Number("") is 0, which would hide a missing value.
  const value = text.trim() === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(value)) throw new UsageError(`${name} must be a number, not "${text}".`);
  return value;
}

export function parseParameters(texts: string[]): Record<string, number> {
  const parameters: Record<string, number> = {};
  for (const text of texts) {
    const [, name, value] = /^([^=]+)=(.*)$/.exec(text) ?? [];
    if (!name || value === undefined) throw new UsageError(`--param needs Name=value, not "${text}".`);
    if (Object.hasOwn(parameters, name)) throw new UsageError(`--param ${name} is given twice.`);
    parameters[name] = parseNumber(value, `--param ${name}`);
  }
  return parameters;
}

export function parseBuild(args: string[]): BuildOptions {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  const [model, ...rest] = positionals;
  if (!model || rest.length) throw new UsageError("Give exactly one model file.");
  const modelPath = resolve(model);
  if (!existsSync(modelPath)) throw new UsageError(`There is no file at ${modelPath}.`);

  const voxelSizeMm = parseNumber(values.voxel, "--voxel");
  if (voxelSizeMm <= 0) throw new UsageError("--voxel must be more than 0.");

  const parameters = parseParameters(values.param);

  const out = resolve(values.out ?? `${basename(modelPath, extname(modelPath))}.stl`);
  // Also stops a slip such as "--out Bracket.cs" from replacing the model.
  if (extname(out).toLowerCase() !== ".stl") throw new UsageError("--out must end in .stl.");
  if (!existsSync(dirname(out))) throw new UsageError(`There is no folder at ${dirname(out)}.`);
  return { modelPath, voxelSizeMm, parameters, out };
}

const parse = (args: string[]) =>
  parseArgs({
    args,
    allowPositionals: true,
    options: {
      voxel: { type: "string", default: "0.5" },
      param: { type: "string", multiple: true, default: [] },
      out: { type: "string" },
    },
  });

/** Removes control characters, so that text from a model can't move the cursor or hide lines in a terminal. */
export const printable = (text: string) => text.replace(/[^\P{C}\n\t]/gu, "�");

export function describe(result: BuildResult, out: string, seconds: number): string {
  const { min, max } = result.bounds;
  const size = [max.x - min.x, max.y - min.y, max.z - min.z].map((length) => length.toFixed(1)).join(" × ");
  const { compileSeconds, buildSeconds, measureSeconds } = result.timings;
  const stages = `compile ${compileSeconds.toFixed(2)}, build ${buildSeconds.toFixed(2)}, measure ${measureSeconds.toFixed(2)}`;
  return [
    `Wrote   ${out}`,
    `Volume  ${result.volumeMm3.toFixed(1)} mm³`,
    `Size    ${size} mm`,
    `Voxels  ${result.voxelSizeMm} mm`,
    ...describeRegions(result.regions).map((region) => `Region  ${region}`),
    ...describeFluids(result.fluids).map((fluid) => `Fluid   ${fluid}`),
    `Time    ${seconds.toFixed(2)} s (${stages})`,
  ].join("\n");
}

export function explain(error: PatinaError, modelPath: string): string {
  const { diagnostics = [], log } = error.details ?? {};
  const lines = diagnostics.flatMap((it) => [
    `${modelPath}:${it.line}:${it.column}: ${it.code}: ${it.message}`,
    ...hints(it.code, it.message),
  ]);
  if (log) lines.push("The model printed:", log.trimEnd());
  return printable([error.message, ...lines].join("\n"));
}

/** Real PicoGK names for a compile error about one that doesn't exist, or real signatures for a wrong call (#29). */
function hints(code: string, message: string): string[] {
  const help = explainCompilerError(message, code);
  if (!help) return [];
  if (help.signatures.length > 0) {
    const heading = help.guess ? "  If this is a PicoGK call, PicoGK has:" : "  PicoGK has:";
    return [heading, ...help.signatures.map((signature) => `    ${signature}`)];
  }
  if (help.suggestions.length === 0) return [];
  const names = help.suggestions;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
  return [help.guess ? `  If you meant a PicoGK method, try ${list}.` : `  Did you mean ${list}?`];
}

/**
 * Runs something that Ctrl+C should stop in order. The signal is raised, and Patina keeps running until `work` has
 * cleaned up after itself.
 */
export async function interruptible<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt).on("SIGTERM", interrupt);
  try {
    return await work(controller.signal);
  } finally {
    process.off("SIGINT", interrupt).off("SIGTERM", interrupt);
  }
}

/** Starts a worker, builds one model and shows what it is doing, on the terminal unless `onStage` is given. */
export async function runBuild(
  params: BuildParams,
  signal: AbortSignal,
  onStage: (stage: Stage) => void = (stage) => console.error(`${STAGES[stage]}…`),
): Promise<{ result: BuildResult; versions: InitializeResult }> {
  let worker: GeometryWorker | undefined;
  let cancel = () => {};
  try {
    worker = await GeometryWorker.start();
    const running = worker.build(params, onStage);
    cancel = running.cancel;
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    const result = await running.result;
    if (result.log) console.error(`The model printed:\n${printable(result.log.trimEnd())}`);
    return { result, versions: worker.versions };
  } finally {
    // The worker is about to close, so it can no longer be asked to cancel.
    signal.removeEventListener("abort", cancel);
    await worker?.close();
  }
}

/** Returns the exit code: 0 when the part was written, 1 when the build failed. */
export const build = (options: BuildOptions) => interruptible((signal) => buildToStl(options, signal));

/** The project's own parameter values, when the model is in a project's model folder. */
async function projectParameters(modelPath: string): Promise<Record<string, number>> {
  const folder = dirname(modelPath);
  return basename(folder) === "model" ? new ProjectVersions(dirname(folder)).currentParameters() : {};
}

async function buildToStl(options: BuildOptions, signal: AbortSignal): Promise<number> {
  const started = performance.now();
  const folder = await mkdtemp(join(tmpdir(), "patina-"));
  try {
    const { modelPath, voxelSizeMm, out } = options;
    const fromProject = await projectParameters(modelPath);
    const parameters = { ...fromProject, ...options.parameters };
    if (Object.keys(fromProject).length) {
      const values = Object.entries(parameters).map(([name, value]) => `${name}=${value}`);
      console.error(printable(`Using params.json from the project: ${values.join(" ")}`));
    }
    const limits = readLimits(modelPath);
    const { result } = await runBuild({ modelPath, outputFolder: folder, voxelSizeMm, parameters, limits }, signal);
    if (signal.aborted) throw new PatinaError({ message: "The build was cancelled." });
    await copyFile(result.stlPath, out);
    console.log(describe(result, out, (performance.now() - started) / 1000));
    return 0;
  } catch (error) {
    if (!(error instanceof PatinaError)) throw error;
    console.error(explain(error, options.modelPath));
    return 1;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
