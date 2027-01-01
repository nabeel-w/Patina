// "patina compare-scan": how a scan of a printed part differs from the saved version it was printed from (#270, row 64 in
// docs/decisions.md). Data, never a result: nothing can pass or fail by it, and it isn't kept in the version.
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { CompareScanParams, CompareScanResult, ScanDifference } from "@patina/protocol";
import { z } from "zod";
import { refuseLink, replaceWith } from "./last-build.ts";
import { readLimits } from "./project.ts";
import type { ProjectVersions, SavedVersion } from "./versions.ts";
import { GeometryWorker, PatinaError } from "./worker.ts";

/** The latest scan of each version. Git ignores this folder. */
export const SCANS = join(".patina", "scans");

/** The largest file that is copied. Ten million triangles, which is the most that Patina compares, take half of it. */
const MOST_BYTES = 1024 ** 3;

/** What is kept beside the differences, for the window to colour the part by. */
export const KeptScan = z.object({
  /** The part that it was compared with. A version's surface never changes, so another one means another version. */
  surfaceSha256: z.string(),
  triangles: z.number().int().nonnegative(),
  scaleMm: z.number().positive(),
});
export type KeptScan = z.infer<typeof KeptScan>;

/** Where a version's scan is kept: the record, and the difference on each triangle. */
export const scanFiles = (project: string, version: number) => ({
  record: join(project, SCANS, `${version}.json`),
  field: join(project, SCANS, `${version}.bin`),
});

/** Asks the worker. Passed in, so that tests need none. */
export type Compare = (params: CompareScanParams, signal: AbortSignal) => Promise<CompareScanResult>;

const ask: Compare = async (params, signal) => {
  const worker = await GeometryWorker.start();
  let cancel = () => {};
  try {
    const running = worker.compareScan(params);
    cancel = running.cancel;
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    return await running.result;
  } finally {
    signal.removeEventListener("abort", cancel);
    await worker.close();
  }
};

const SCALES_MM = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];

/**
 * How far the colours go to each side: the first round number that holds 98% of the triangles. One wrong place, such as a
 * support left on the part, would otherwise make everything else look the same.
 */
export function scaleOf(field: Buffer, triangles: number): number {
  const sizes = new Float32Array(triangles);
  let count = 0;
  for (let index = 0; index < triangles; index++) {
    const value = field.readFloatLE(index * 4);
    if (Number.isFinite(value)) sizes[count++] = Math.abs(value);
  }
  const sorted = sizes.subarray(0, count).sort();
  const most = sorted[Math.max(0, Math.ceil(count * 0.98) - 1)] ?? 0;
  return SCALES_MM.find((it) => it >= most) ?? Math.ceil(most);
}

/** What was found, and the name of the file that it was found in. */
export type ScanComparison = CompareScanResult & { scan: string };

export async function compareScan(
  project: ProjectVersions,
  version: SavedVersion,
  scan: string,
  signal: AbortSignal,
  compare: Compare = ask,
): Promise<ScanComparison> {
  const info = await stat(scan).catch(() => undefined);
  if (!info?.isFile()) throw new PatinaError({ message: `There is no file at ${scan}.` });
  if (info.size > MOST_BYTES)
    throw new PatinaError({
      message: `${scan} is larger than 1 GB. Reduce it in the scanner's program, to about a million triangles.`,
    });
  const surface = await project.surfaceOf(version);
  const folder = await mkdtemp(join(tmpdir(), "patina-"));
  try {
    const [stlPath, scanPath] = [join(folder, "part.stl"), join(folder, "scan.stl")];
    await writeFile(stlPath, surface);
    // A copy, so that the sandbox is never given a way to the person's own file. It costs no space where the disk can share it.
    await copyFile(scan, scanPath, constants.COPYFILE_FICLONE);
    if (signal.aborted) throw new PatinaError({ message: "Comparing the scan was cancelled." });
    const limits = readLimits(join(project.folder, "model", version.results.modelFile));
    const result = await compare({ stlPath, scanPath, outputFolder: folder, limits }, signal);
    await keep(project.folder, version, result);
    return { ...result, scan: basename(scan) };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function keep(project: string, version: SavedVersion, result: CompareScanResult) {
  const bytes = await readFile(result.fieldPath);
  if (bytes.length !== result.triangles * 5)
    throw new PatinaError({ message: "The differences don't fit the part, so they weren't kept. Try again." });
  const files = scanFiles(project, version.number);
  for (const path of [join(project, ".patina"), join(project, SCANS), files.record, files.field])
    await refuseLink(path);
  await mkdir(join(project, SCANS), { recursive: true });
  const record: KeptScan = {
    surfaceSha256: version.results.surfaceSha256,
    triangles: result.triangles,
    scaleMm: scaleOf(bytes, result.triangles),
  };
  // The record goes first and comes back last, so that it never stands beside another scan's differences.
  await rm(files.record, { force: true });
  await replaceWith(files.field, (temporary) => writeFile(temporary, bytes, { flag: "wx" }));
  await replaceWith(files.record, (temporary) =>
    writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" }),
  );
}

/** What the numbers can't say. */
export const SCAN_CAVEATS = [
  "Patina turned and moved the scan until it lay over the part as well as it could, and never stretched it. That spreads an error in one place over the whole part.",
  "It can't tell a bad scan from a bad print. Compare the differences with how exact your scanner is.",
];

// Rounded down, so that it says 100% only when all of it is.
const percent = (share: number) => `${Math.floor(share * 100 + 1e-9)}%`;
export const signed = (mm: number) => `${mm < 0 ? "−" : "+"}${Math.abs(mm).toFixed(2)} mm`;
const places = (found: ScanDifference[]) =>
  found.map(({ at, differenceMm }) => {
    const where = [at.x, at.y, at.z].map((it) => it.toFixed(1)).join(", ");
    return `${signed(differenceMm)} at (${where})`;
  });

/** The comparison as lines of text. */
export function describeScan(it: ScanComparison): string {
  const line = (name: string, text: string) => `${name.padEnd(10)}${text}`;
  const several = (name: string, found: ScanDifference[], none: string) =>
    found.length ? places(found).map((text, index) => line(index ? "" : name, text)) : [line(name, none)];
  const larger = Math.abs(it.meanMm) < 0.005 ? undefined : it.meanMm > 0 ? "larger" : "smaller";
  return [
    "A comparison, not a result. Nothing passes or fails by it.",
    "",
    line("Scan", `${it.scan}, ${it.scanTriangles.toLocaleString("en-GB")} triangles`),
    line("Covers", `${percent(it.covered)} of the part's surface`),
    line("Close", `${it.within.map(({ limitMm, share }) => `${percent(share)} within ${limitMm} mm`).join(", ")}`),
    line(
      "Average",
      larger ? `its surface is ${Math.abs(it.meanMm).toFixed(2)} mm ${larger} than the part's` : "as large as the part",
    ),
    ...several("More", it.outwards, "nowhere"),
    ...several("Less", it.inwards, "nowhere"),
    ...(it.doubts.length ? ["", ...it.doubts.map((doubt) => `? ${doubt}`)] : []),
    "",
    ...SCAN_CAVEATS,
  ].join("\n");
}
