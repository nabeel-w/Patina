// "patina export": writes a saved version's part for a slicer or another program, with what Patina found where the
// format has room for it. It only repeats recorded results, and never decides one.
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import type { AnnotateParams, AnnotateResult } from "@patina/protocol";
import manifest from "../package.json" with { type: "json" };
import { printable, UsageError } from "./build.ts";
import { readLimits } from "./project.ts";
import { describeNotCovered, describeResults, notCoveredBy, summarise, type Verdict } from "./requirements.ts";
import { MAX_TRIANGLES, readStl, StlError } from "./stl.ts";
import { write3mf } from "./three-mf.ts";
import { type ProjectVersions, putInPlace, type SavedVersion } from "./versions.ts";
import { GeometryWorker, PatinaError } from "./worker.ts";

export const FORMATS = ["3mf", "vdb", "stl"] as const;
export type Format = (typeof FORMATS)[number];

/** Writes voxels again with text beside them. Passed in, so that tests need no worker. */
export type Annotate = (params: AnnotateParams, signal: AbortSignal) => Promise<AnnotateResult>;

export const annotate: Annotate = async (params, signal) => {
  const worker = await GeometryWorker.start();
  let cancel = () => {};
  try {
    const running = worker.annotate(params);
    cancel = running.cancel;
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    return await running.result;
  } finally {
    signal.removeEventListener("abort", cancel);
    await worker.close();
  }
};

/** A version saved before Patina decided this has no verdict, which counts as not passed. */
export const verdictOfVersion = ({ results }: SavedVersion): Verdict =>
  results.verdict ?? { passed: false, reason: "It was saved before Patina decided whether a version passes." };

export const describeVerdict = ({ passed, reason }: Verdict) => `${passed ? "✓ Passed." : "Not passed."} ${reason}`;

/** What Patina recorded about a version, by name. Names and texts from a model lose anything that isn't plain text. */
export function factsOf(version: SavedVersion): [string, string][] {
  const { results, requirements, number } = version;
  const notCovered = results.checks.length
    ? describeNotCovered(notCoveredBy(requirements?.toString("utf8") ?? ""))
    : undefined;
  const facts: [string, string | undefined][] = [
    ["version", String(number)],
    ["verdict", describeVerdict(verdictOfVersion(version))],
    ["results", results.checks.length ? describeResults(results.checks) : summarise(results.checks)],
    ["not_covered", notCovered],
    ["voxel_size_mm", String(results.voxelSizeMm)],
    ["saved_at", results.createdAt],
    ["picogk_version", results.picogkVersion],
    ["worker_version", results.workerVersion],
    ["input_hash", results.inputHash],
  ];
  return facts.flatMap(([name, text]) => (text ? [[name, printable(text)] as [string, string]] : []));
}

/** "Bracket-v3", for file names and titles. */
export const nameOf = ({ results, number }: SavedVersion) => `${basename(results.modelFile, ".cs")}-v${number}`;

/** Where to write, checked before any work is done. */
export function exportPath(
  project: ProjectVersions,
  version: SavedVersion,
  format: string,
  out?: string,
  name = nameOf(version),
): string {
  const path = resolve(out ?? `${name}.${format}`);
  if (extname(path).toLowerCase() !== `.${format}`) throw new UsageError(`--out must end in .${format}.`);
  if (!existsSync(dirname(path))) throw new UsageError(`There is no folder at ${dirname(path)}.`);
  // A slip here could replace the very files that show what a version was.
  const versions = realpathSync(dirname(project.pathOf(version.number)));
  if (`${realpathSync(dirname(path))}${sep}`.startsWith(`${versions}${sep}`))
    throw new UsageError("--out can't be inside the project's versions folder. Choose another folder.");
  return path;
}

/** Returns what the file couldn't hold, in words, or undefined if it holds everything. */
export async function exportVersion(
  project: ProjectVersions,
  version: SavedVersion,
  { format, path, platform = process.platform }: { format: Format; path: string; platform?: NodeJS.Platform },
  signal: AbortSignal,
  write: Annotate = annotate,
): Promise<string | undefined> {
  const folder = await mkdtemp(join(tmpdir(), "patina-"));
  const fresh = join(folder, `fresh.${format}`);
  let missing: string | undefined;
  const stop = () => {
    if (signal.aborted) throw new PatinaError({ message: "The export was cancelled." });
  };
  try {
    if (format === "vdb") {
      const voxels = join(folder, "saved.vdb");
      await project.copyVoxels(version, voxels);
      stop();
      const params: AnnotateParams = {
        vdbPath: voxels,
        outputFolder: folder,
        voxelSizeMm: version.results.voxelSizeMm,
        notes: Object.fromEntries(factsOf(version).map(([name, text]) => [`patina_${name}`, text])),
        limits: readLimits(join(project.folder, "model", version.results.modelFile)),
      };
      const from = await write(params, signal).then(
        (it) => it.vdbPath,
        (error) => {
          // Only the text needs the worker to open the file, and the voxels are the same without it. macOS has a sandbox,
          // so there it is broken, and the error says how to repair it.
          const isPlanned = error instanceof PatinaError && error.details?.kind === "sandbox_unavailable";
          if (!isPlanned || platform === "darwin") throw error;
          missing =
            "Adding the version and its results needs a sandbox, which this system doesn't have yet, so this is a plain " +
            "copy of the voxels. Any text in it came from the model, not from Patina.";
          return voxels;
        },
      );
      stop();
      await putInPlace(from, path);
      return missing;
    }
    const surface = await project.surfaceOf(version);
    if (format === "stl") {
      await writeFile(fresh, surface);
      missing = "An STL file has no room for its unit, the version or the results. Its sizes are in mm.";
    } else {
      await write3mf(fresh, readMesh(surface), {
        title: printable(`${basename(version.results.modelFile, ".cs")}, version ${version.number}`),
        description: printable(
          `${describeVerdict(verdictOfVersion(version))} Built by Patina with ${version.results.voxelSizeMm} mm voxels.`,
        ),
        application: `Patina ${manifest.version}`,
        createdAt: new Date(version.results.createdAt),
        own: factsOf(version),
      });
    }
    stop();
    await putInPlace(fresh, path);
    return missing;
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
  }
}

function readMesh(surface: Buffer) {
  // 84 bytes, then 50 for each triangle.
  const triangles = Math.floor((surface.length - 84) / 50);
  if (triangles > MAX_TRIANGLES)
    throw new PatinaError({
      message:
        `The part has ${triangles.toLocaleString("en-GB")} triangles, and Patina can write a 3MF file with at most ` +
        `${MAX_TRIANGLES.toLocaleString("en-GB")}. Export it as STL or VDB, or save it again with larger voxels.`,
    });
  try {
    return readStl(surface);
  } catch (error) {
    throw error instanceof StlError ? new PatinaError({ message: error.message }) : error;
  }
}
