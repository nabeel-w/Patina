// The commands that work on a project: checking it, and saving, listing, restoring, comparing and rebuilding versions.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { FluidSpace, Region } from "@patina/protocol";
import { hashText } from "@patina/requirements";
import { explain, interruptible, parseNumber, parseParameters, printable, runBuild, UsageError } from "./build.ts";
import { compareScan, describeScan } from "./compare-scan.ts";
import { describeVerdict, exportPath, exportVersion, FORMATS, nameOf, verdictOfVersion } from "./export.ts";
import { describeFluids } from "./fluids.ts";
import { keepLastBuild } from "./last-build.ts";
import { describeEstimate, estimatePrint } from "./print-estimate.ts";
import { readStartVoxel } from "./project.ts";
import { describeRegionChange, describeRegions } from "./regions.ts";
import { REPORT_FORMATS, writeReport } from "./report.ts";
import {
  allPassed,
  describeNotCovered,
  describeOpenRegions,
  describeResults,
  notCoveredBy,
  openRegionsIn,
  summarise,
} from "./requirements.ts";
import { openInSlicer, SLICERS } from "./slicers.ts";
import {
  approvalOf,
  type Comparison,
  compareVersions,
  ProjectVersions,
  type RunBuild,
  type SavedVersion,
} from "./versions.ts";
import { PatinaError } from "./worker.ts";

export const VERSION_USAGE = `       patina check [--voxel <mm> [--finer]] [--param <Name=value>]
                                       Build the model and check it against requirements.yaml
       patina save [--voxel <mm> [--finer]] [--param <Name=value>] [--note <text>]
       patina versions                 List the saved versions
       patina compare <from> <to>      Show what changed between two versions
       patina restore <n> [--discard]  Go back to a version. --discard gives up unsaved changes
       patina rebuild <n>              Build a version again and check that it is identical
       patina export <n> [--format 3mf|vdb|stl] [--out <file>]
                                       Write a version's part, with its results where the format has room
       patina report <n> [--format md|pdf] [--out <file>]
                                       Write what was required, what was found and how, for another engineer
       patina slice <n> [--with prusaslicer|orcaslicer|bambustudio]
                                       Open a version in a slicer that you installed
       patina print-estimate <n> [--copies <n>]
                                       Estimate the supports, time and cost in a metal powder bed printer, with the
                                       numbers in the project's printer.yaml
       patina compare-scan <n> <scan.stl>
                                       Show where a scan of a printed part, in mm, differs from a version

  These work on the project in this folder. Use --project <folder> for another.
  check and save start with 0.5 mm voxels, and use smaller ones if a check needs them to be sure. With --voxel, they
  use exactly that size, or start there with --finer too`;

const COMMANDS = [
  "check",
  "save",
  "versions",
  "compare",
  "restore",
  "rebuild",
  "export",
  "report",
  "print-estimate",
  "slice",
  "compare-scan",
] as const;
type Command = (typeof COMMANDS)[number];

export const isVersionCommand = (name: string | undefined): name is Command => COMMANDS.includes(name as Command);

const sizeText = (size: number[]) => `${size.map((length) => length.toFixed(1)).join(" × ")} mm`;
const oneLine = (text: string) => printable(text).replace(/\s+/g, " ").trim();

export function describeVersion({ number, results, parameters }: SavedVersion): string {
  const values = Object.entries(parameters).map(([name, value]) => `${name}=${value}`);
  const when = `${results.createdAt.slice(0, 16).replace("T", " ")} UTC`;
  const parts = [
    `${number}`.padStart(4),
    when,
    `${results.volumeMm3.toFixed(1)} mm³`,
    `${results.voxelSizeMm} mm voxels`,
    // Never by colour alone, and only when Patina decided it.
    results.verdict?.passed ? "✓ passed" : "",
  ];
  return oneLineEach([...parts, values.join(" "), results.note]);
}

const oneLineEach = (parts: string[]) =>
  parts
    .map((part, index) => (index ? oneLine(part) : part))
    .filter(Boolean)
    .join("  ");

const change = (from: number, to: number) => {
  const percent = from ? ` (${to >= from ? "+" : ""}${((to / from - 1) * 100).toFixed(1)}%)` : "";
  return `${from.toFixed(1)} → ${to.toFixed(1)} mm³${percent}`;
};

export function describeComparison(it: Comparison): string {
  const [from, to] = [sizeText(it.sizeMm.from), sizeText(it.sizeMm.to)];
  const lines = [
    `Model         ${it.modelChanged ? "changed" : "same"}`,
    `Requirements  ${it.requirementsChanged ? "changed" : "same"}`,
    ...(it.parameters.length
      ? it.parameters.map((p) => `Parameter     ${oneLine(p.name)}: ${p.from ?? "none"} → ${p.to ?? "none"}`)
      : ["Parameters    same"]),
    `Volume        ${change(it.volumeMm3.from, it.volumeMm3.to)}`,
    `Size          ${from === to ? from : `${from} → ${to}`}`,
    ...(it.regions
      ? it.regions.map((region) => `Region        ${oneLine(describeRegionChange(region))}`)
      : ["Regions       not known, because one of these was saved before Patina measured them"]),
  ];
  if (it.notComparable.length) {
    lines.push("", "Don't read much into small differences. These settings were not the same:");
    lines.push(...it.notComparable.map((reason) => `  ${oneLine(reason)}`));
  }
  return lines.join("\n");
}

function showMarked({ regions, fluids }: { regions?: Region[] | undefined; fluids?: FluidSpace[] | undefined }) {
  for (const region of describeRegions(regions ?? [])) console.log(printable(`Region  ${region}`));
  for (const fluid of describeFluids(fluids)) console.log(printable(`Fluid   ${fluid}`));
}

function parse(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        project: { type: "string", default: "." },
        voxel: { type: "string" },
        finer: { type: "boolean" },
        param: { type: "string", multiple: true },
        note: { type: "string" },
        discard: { type: "boolean" },
        format: { type: "string" },
        out: { type: "string" },
        copies: { type: "string" },
        with: { type: "string" },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

const ALLOWED: Record<Command, { numbers: number; options: string[]; file?: string }> = {
  check: { numbers: 0, options: ["voxel", "finer", "param"] },
  save: { numbers: 0, options: ["voxel", "finer", "param", "note"] },
  versions: { numbers: 0, options: [] },
  compare: { numbers: 2, options: [] },
  restore: { numbers: 1, options: ["discard"] },
  rebuild: { numbers: 1, options: [] },
  export: { numbers: 1, options: ["format", "out"] },
  report: { numbers: 1, options: ["format", "out"] },
  "print-estimate": { numbers: 1, options: ["copies"] },
  slice: { numbers: 1, options: ["with"] },
  "compare-scan": { numbers: 1, options: [], file: "a scan as an STL file" },
};

export function parseVersionCommand(command: Command, args: string[]) {
  const { values, positionals } = parse(args);
  const { numbers, options, file } = ALLOWED[command];
  const extra = Object.keys(values).find((name) => name !== "project" && !options.includes(name));
  if (extra) throw new UsageError(`"patina ${command}" has no option --${extra}.`);
  if (positionals.length !== numbers + (file ? 1 : 0)) {
    const wanted = ["no version numbers", "one version number", "two version numbers"][numbers];
    throw new UsageError(`"patina ${command}" takes ${wanted}${file ? ` and ${file}` : ""}.`);
  }
  const versions = positionals.slice(0, numbers).map((text) => {
    if (!/^0*[1-9]\d{0,8}$/.test(text)) throw new UsageError(`A version is a number such as 3, not "${text}".`);
    return Number(text);
  });
  const project = resolve(values.project);
  if (!existsSync(project)) throw new UsageError(`There is no folder at ${project}.`);
  const voxelSizeMm = values.voxel === undefined ? readStartVoxel(project) : parseNumber(values.voxel, "--voxel");
  if (voxelSizeMm <= 0) throw new UsageError("--voxel must be more than 0.");
  const wanted = values.format?.toLowerCase();
  const format = FORMATS.find((it) => it === (wanted ?? "3mf"));
  const reportFormat = REPORT_FORMATS.find((it) => it === (wanted ?? "md"));
  if (!(command === "report" ? reportFormat : format) && wanted !== undefined)
    throw new UsageError(
      `--format must be ${(command === "report" ? REPORT_FORMATS : FORMATS).join(", ")}, not "${values.format}".`,
    );
  if (values.copies !== undefined && !/^0*[1-9]\d{0,3}$/.test(values.copies))
    throw new UsageError(`--copies must be a whole number from 1 to 9999, not "${values.copies}".`);
  if (values.with !== undefined && !SLICERS.some((it) => it.id === values.with))
    throw new UsageError(`--with must be ${SLICERS.map((it) => it.id).join(", ")}, not "${values.with}".`);
  return {
    project,
    versions,
    slicer: values.with,
    /** From where the command was run, not from the project. */
    file: file ? resolve(positionals[numbers] ?? "") : "",
    copies: Number(values.copies ?? 1),
    voxelSizeMm,
    /** A size that the user chose is used as it is, unless they let it go finer. */
    exactVoxelSize: values.voxel !== undefined && !values.finer,
    parameters: parseParameters(values.param ?? []),
    note: values.note ?? "",
    discardChanges: values.discard ?? false,
    format: format ?? "3mf",
    reportFormat: reportFormat ?? "md",
    out: values.out,
  };
}

/**
 * Checks the project, and keeps the part that was checked, as a check in the apps does. Without this, both apps showed
 * the part before it beside the new results (#235). Not keeping it must not make the check look failed.
 */
export const checkAndKeep = (
  project: ProjectVersions,
  options: Omit<Parameters<ProjectVersions["check"]>[0], "keep">,
  build: RunBuild,
) =>
  project.check(
    {
      ...options,
      keep: async (part, model) => {
        if (options.signal?.aborted) return;
        await keepLastBuild(project.folder, part, model, "check").catch((error) =>
          console.error(
            `The part couldn't be kept for the apps to show. ${error instanceof Error ? error.message : error}`,
          ),
        );
      },
    },
    build,
  );

/** Returns the exit code: 0 when it worked, 1 when it didn't, including a rebuild that came out differently
 * and a check where any requirement didn't pass or the requirements weren't approved. */
export async function runVersionCommand(command: Command, args: string[]): Promise<number> {
  const options = parseVersionCommand(command, args);
  const project = new ProjectVersions(options.project);
  const [first = 0, second = 0] = options.versions;
  let modelPath = "The model";
  const refine = options.exactVoxelSize ? undefined : (message: string) => console.error(printable(message));
  try {
    switch (command) {
      case "check": {
        modelPath = (await project.currentModel()).path;
        const { checks, regions, fluids, openRegions, voxelSizeMm, notCovered, requirementsSha256 } =
          await interruptible((signal) =>
            checkAndKeep(project, { ...options, signal, refine }, (params) => runBuild(params, signal)),
          );
        console.log(printable(describeResults(checks)));
        showMarked({ regions, fluids });
        console.log(`\n${summarise(checks)} This is about the part built with ${voxelSizeMm} mm voxels, and no other.`);
        for (const reminder of [describeOpenRegions(openRegions), describeNotCovered(notCovered)])
          if (reminder) console.log(`\n${printable(reminder)}`);
        // A pass against requirements nobody approved here is doubtful, so it isn't reported as a success.
        // Of the very text that was checked, so a file swapped during the build can't count as approved.
        const state = await approvalOf(options.project);
        const unapproved = state.state !== "approved" || state.hash !== requirementsSha256;
        if (unapproved)
          console.log(
            "\nrequirements.yaml has changed since it was last approved in Patina, or was never approved, so no " +
              'version can pass with it. Approve it in Patina\'s desktop app. "patina review" shows it.',
          );
        return allPassed(checks) && !unapproved ? 0 : 1;
      }
      case "save": {
        modelPath = (await project.currentModel()).path;
        const saved = await interruptible((signal) =>
          project.save({ ...options, signal, refine }, (params) => runBuild(params, signal)),
        );
        console.log(`Saved   version ${saved.number} in ${saved.folder}`);
        console.log(describeVersion(saved).trim());
        console.log(`Checks  ${summarise(saved.results.checks)}`);
        showMarked(saved.results);
        if (saved.results.checks.length) {
          console.log(printable(describeResults(saved.results.checks)));
          const text = saved.requirements?.toString("utf8") ?? "";
          for (const reminder of [describeOpenRegions(openRegionsIn(text)), describeNotCovered(notCoveredBy(text))])
            if (reminder) console.log(printable(reminder));
        }
        if (saved.results.verdict)
          console.log(
            `\n${saved.results.verdict.passed ? "✓ Version passed." : "Not passed."} ${printable(saved.results.verdict.reason)}`,
          );
        return 0;
      }
      case "versions": {
        const all = await project.list();
        if (!all.length) console.log('There are no versions yet. Run "patina save" to make one.');
        for (const it of all)
          console.log(
            "problem" in it ? `${`${it.number}`.padStart(4)}  ? ${oneLine(it.problem)}` : describeVersion(it),
          );
        return 0;
      }
      case "compare":
        console.log(describeComparison(compareVersions(await project.read(first), await project.read(second))));
        return 0;
      case "restore": {
        const { requirementsDiffer } = await project.restore(first, options);
        console.log(`Restored the model and parameters of version ${first}.`);
        if (requirementsDiffer) {
          console.log(
            `It was made for different requirements. requirements.yaml was left alone, because only you can change it.\n` +
              `Compare it with ${project.pathOf(first)}.`,
          );
        }
        return 0;
      }
      case "rebuild": {
        modelPath = `version ${first}`;
        const { differences, replaced } = await interruptible((signal) =>
          project.rebuild(first, (params) => runBuild(params, signal)),
        );
        if (differences.length)
          console.error([`Version ${first} did not come out the same.`, ...differences.map(oneLine)].join("\n"));
        else console.log(`Version ${first} was rebuilt, and is identical.`);
        if (replaced.length) console.log(`Replaced, because missing or damaged: its saved ${replaced.join(" and ")}.`);
        return differences.length ? 1 : 0;
      }
      case "export": {
        const { format, out } = options;
        const version = await project.read(first);
        const path = exportPath(project, version, format, out);
        const missing = await interruptible((signal) => exportVersion(project, version, { format, path }, signal));
        console.log(printable(`Wrote   ${path}`));
        console.log(`Version ${first}, built with ${version.results.voxelSizeMm} mm voxels`);
        console.log(printable(`Checks  ${summarise(version.results.checks)}`));
        console.log(printable(`\n${describeVerdict(verdictOfVersion(version))}`));
        if (missing) console.log(missing);
        return 0;
      }
      case "slice": {
        const version = await project.read(first);
        const { slicer, path } = await interruptible((signal) =>
          openInSlicer(project, version, options.slicer, signal),
        );
        console.log(printable(`Wrote   ${path}`));
        console.log(`Opened  in ${slicer.name}, which knows your printer's settings, supports and time.`);
        console.log(printable(`\n${describeVerdict(verdictOfVersion(version))}`));
        return 0;
      }
      case "compare-scan": {
        modelPath = `version ${first}`;
        const version = await project.read(first);
        const found = await interruptible((signal) => compareScan(project, version, options.file, signal));
        console.log(printable(describeScan(found)));
        return 0;
      }
      case "print-estimate": {
        modelPath = `version ${first}`;
        const version = await project.read(first);
        const estimate = await interruptible((signal) => estimatePrint(project, version, options.copies, signal));
        console.log(printable(describeEstimate(estimate)));
        return 0;
      }
      case "report": {
        const { reportFormat, out } = options;
        const version = await project.read(first);
        const path = exportPath(project, version, reportFormat, out, `${nameOf(version)}-report`);
        // The version keeps its own verdict, so a damaged history doesn't stop a report. It says that it can't tell.
        const state = await approvalOf(options.project).catch((error) => {
          if (!(error instanceof PatinaError)) throw error;
          console.error(printable(error.message));
          return undefined;
        });
        const approvedNow =
          state &&
          state.state === "approved" &&
          version.requirements !== undefined &&
          state.hash === hashText(version.requirements.toString("utf8"));
        const written = await interruptible((signal) =>
          writeReport(project, version, { format: reportFormat, path, approvedNow }, signal),
        );
        for (const file of written) console.log(printable(`Wrote   ${file}`));
        console.log(printable(`\n${describeVerdict(verdictOfVersion(version))}`));
        return 0;
      }
    }
  } catch (error) {
    if (!(error instanceof PatinaError)) throw error;
    console.error(explain(error, modelPath));
    return 1;
  }
}
