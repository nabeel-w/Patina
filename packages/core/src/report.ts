// "patina report": a record of a saved version that another engineer can follow and repeat (#66). It only repeats what
// was recorded when the version was saved, and never decides a result. The contents are made once, as plain blocks, and
// report-md.ts and report-pdf.ts only draw them, so that the two can't disagree.
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { materialIds, VIEWS } from "@patina/mcp";
import { type RenderParams, type RenderResult, type RequirementResult, VERSION } from "@patina/protocol";
import { describeDirection, hashText, isSimulated, parseRequirements } from "@patina/requirements";
import { printable } from "./build.ts";
import { describeVerdict, verdictOfVersion } from "./export.ts";
import { describeFlow, describeFluids } from "./fluids.ts";
import { describeRegions } from "./regions.ts";
import { linkTo, markdownOf } from "./report-md.ts";
import {
  approvedAtVerdict,
  describeLimit,
  describeOpenRegions,
  describeValues,
  LABELS,
  notCoveredBy,
  openRegionsIn,
  sourcesOf,
  summarise,
} from "./requirements.ts";
import { type ProjectVersions, putInPlace, type SavedVersion } from "./versions.ts";
import { GeometryWorker, PatinaError } from "./worker.ts";

export const REPORT_FORMATS = ["md", "pdf"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

/** Every text is plain, on one line, and may come from a model or a file, so whatever draws it has to escape it. */
export type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "text"; text: string; strong?: boolean }
  | { kind: "list"; items: string[] }
  /** `widths` are shares of the page. Without a `head`, the first column names what is in the second. */
  | { kind: "table"; head?: string[]; rows: string[][]; widths: number[] }
  | { kind: "image"; png: Uint8Array; text: string };

export type Report = { title: string; createdAt: Date; blocks: Block[] };

/** Draws the part. Passed in, so that tests need no worker. */
export type Draw = (params: RenderParams, signal: AbortSignal) => Promise<RenderResult>;

export const draw: Draw = async (params, signal) => {
  const worker = await GeometryWorker.start();
  let cancel = () => {};
  try {
    const running = worker.render(params);
    cancel = running.cancel;
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    return await running.result;
  } finally {
    signal.removeEventListener("abort", cancel);
    await worker.close();
  }
};

const plain = (text: string) => printable(text).replace(/\s+/g, " ").trim();
const requirementOf = ({ requirement }: RequirementResult) =>
  [requirement.check, describeLimit(requirement)].filter(Boolean).join(": ");

const heading = (level: 1 | 2 | 3, text: string): Block => ({ kind: "heading", level, text: plain(text) });
const paragraph = (text: string, strong = false): Block => ({ kind: "text", text: plain(text), strong });
const list = (items: string[]): Block => ({ kind: "list", items: items.map(plain) });
const facts = (rows: [string, string | undefined][]): Block => ({
  kind: "table",
  rows: rows.flatMap(([name, text]) => (text ? [[name, plain(text)]] : [])),
  widths: [0.24, 0.76],
});
const table = (head: string[], widths: number[], rows: string[][]): Block => ({
  kind: "table",
  head,
  rows: rows.map((row) => row.map(plain)),
  widths,
});

/** What every result takes for granted. Only what applies to the checks that ran. */
function assumptionsOf(checks: RequirementResult[], voxelSizeMm: number): string[] {
  const ran = (...names: string[]) => checks.some((it) => it.method && names.includes(it.requirement.check));
  const warm = checks.filter((it) => it.method && it.requirement.heated);
  // Without a number, such as for a material without a thermal expansion, nothing was included.
  const warmed = warm.some((it) => it.values.length > 0);
  const heated = warmed || ran("max_temperature");
  const stressed = checks.some(
    (it) =>
      it.method &&
      isSimulated(it.requirement.check) &&
      !["max_temperature", "min_frequency"].includes(it.requirement.check),
  );
  const shakes = ran("min_frequency");
  /** What no check of this part looked at. */
  const [buckling, fatigue] = [ran("buckling_factor") ? "" : "buckling, ", ran("fatigue_factor") ? "" : "fatigue, "];
  return [
    `Every result is about the exported part, built with ${voxelSizeMm} mm voxels. A detail that is too small for the voxels is missing from the part, so no check can find it.`,
    "The part is printed exactly as exported. Shrinkage, warping, surface roughness and printing faults are not included.",
    ...(ran("mass") ? ["The material is solid and has the same density everywhere, without pores."] : []),
    ...(ran("overhang_angle", "trapped_powder") ? ["The part is printed with z upwards."] : []),
    ...(stressed
      ? [
          "The simulation of stress is linear: the material doesn't yield, and movements are small.",
          "The material is equally stiff and strong in every direction, with the values listed under Material.",
          "Each load acts alone, together with every support, and doesn't change over time.",
          `Contact, bolt preload, ${buckling}vibration, ${fatigue}impact and stress left from printing are not included in the stress and the movement.`,
          warmed
            ? "Stress from temperature is included only for the loads that say when the part has no stress. The material grows equally in every direction, and is as stiff and strong hot as cold, with the values listed under Material."
            : warm.length
              ? "Stress from temperature was asked for, but no load that counts it has a number. The results say why."
              : "Stress from temperature is not included.",
        ]
      : []),
    ...(shakes
      ? [
          "For the lowest frequency, what holds the part is rigid and no load presses on it. Screws and walls that give a little make the real frequency lower.",
          "Something heavy on the part is one mass at the place that the requirements give. Its own size is not included.",
        ]
      : []),
    ...(ran("buckling_factor")
      ? ["For buckling, the part is perfectly straight and its material doesn't yield. A real part buckles earlier."]
      : []),
    ...(ran("fatigue_factor")
      ? [
          "For a load that repeats, the fatigue strength is the one that the requirements give. How long the part lasts is not included.",
        ]
      : []),
    ...(heated
      ? [
          "The temperatures are the ones that no longer change. How long that takes, and hotter moments before it, are not included.",
          "The material conducts heat equally well in every direction and at every temperature, with the value listed under Material.",
          "A surface that isn't in the heat list lets no heat through. Heat that the part radiates, or that air inside it carries, is not included.",
        ]
      : []),
  ];
}

export type ReportOptions = {
  /** Isometric, or undefined with the reason in `noImage`. */
  image?: { png: Uint8Array; mmPerPixel: number };
  noImage?: string;
  /** Whether these requirements are the ones approved in the project now, or undefined if that can't be told. */
  approvedNow?: boolean;
};

export function reportOf(version: SavedVersion, { image, noImage, approvedNow }: ReportOptions = {}): Report {
  const { results, number } = version;
  const { checks, voxelSizeMm, material } = results;
  const name = basename(results.modelFile, ".cs");
  const text = version.requirements?.toString("utf8") ?? "";
  const parsed = parseRequirements(text, { materials: materialIds() });
  const asked = parsed.ok ? parsed.value : undefined;
  const sources = sourcesOf(text);
  /** The list of materials or the format may have changed since. Then nothing here may claim what the file says. */
  const unread =
    checks.length && !parsed.ok
      ? `This version of Patina can't read the version's own requirements. See requirements.yaml in the version's folder. ${plain(parsed.errors[0]?.problem ?? "")}`.trim()
      : undefined;
  const { min, max } = results.bounds;
  const title = plain(`${name}, version ${number}`);
  const verdict = verdictOfVersion(version);

  const open = checks.filter((it) => it.outcome !== "pass");
  const blocks: Block[] = [heading(1, `Design report: ${title}`), paragraph(describeVerdict(verdict), true)];
  if (!verdict.reason.includes(summarise(checks))) blocks.push(paragraph(summarise(checks)));
  blocks.push(
    paragraph(
      "Patina's code made these results, and this report only repeats them. They are engineering estimates, not certification. Have a qualified engineer review and physically test any part whose failure could hurt someone.",
    ),
  );
  if (image)
    blocks.push({
      kind: "image",
      png: image.png,
      text: `The part, seen from above at an angle. ${image.mmPerPixel.toPrecision(3)} mm per pixel. The image shows the shape only, not whether it passes.`,
    });
  else if (noImage) blocks.push(paragraph(`There is no picture of the part. ${noImage}`));

  // Before anything that passed, so that nobody has to look for what is still open.
  if (open.length) {
    blocks.push(heading(2, "Not met, or not certain"));
    for (const outcome of ["fail", "inconclusive", "not_checked"] as const) {
      const those = open.filter((it) => it.outcome === outcome);
      if (those.length)
        blocks.push(
          paragraph(`${LABELS[outcome]} (${those.length})`, true),
          list(those.map((it) => `${requirementOf(it)}. ${it.explanation}`)),
        );
    }
  }
  if (checks.length) {
    const needs = notCoveredBy(text);
    blocks.push(heading(2, "What no check covers"));
    if (needs?.length) blocks.push(paragraph("Look at the part yourself for these:"), list(needs));
    else
      blocks.push(
        paragraph(
          needs
            ? "The requirements say that nothing else is needed."
            : (unread ??
                "The requirements don't say what no check covers, such as where the holes are. Look at the part yourself."),
        ),
      );
  }

  blocks.push(heading(2, "Requirements and results"));
  if (!checks.length) blocks.push(paragraph("There were no requirements, so nothing was checked."));
  checks.forEach((it, index) => {
    blocks.push(
      heading(3, `${index + 1}. ${LABELS[it.outcome]}: ${it.requirement.check}`),
      facts([
        ["Required", describeLimit(it.requirement) || "No limit. It passes or fails on its own."],
        ["Measured", describeValues(it) || "No value"],
        ["Result", it.explanation],
        ["Method", it.method || "Nothing was measured"],
        ["Voxel size", `${it.voxelSizeMm} mm`],
        ["Limit comes from", sources[index] ?? (unread ? "Can't be read" : "The requirements don't say")],
      ]),
    );
  });

  if (unread) blocks.push(heading(2, "Loads and supports"), paragraph(unread));
  if (asked && (asked.loads.length || asked.supports.length)) {
    blocks.push(heading(2, "Loads and supports"));
    if (asked.loads.length)
      blocks.push(
        table(
          ["Load", "Region", "Size", "Comes from"],
          [0.2, 0.2, 0.3, 0.3],
          asked.loads.map((it) => [
            it.name,
            it.region ?? "The whole part",
            [
              it.kind === "force" && `(${it.force.working.join(", ")}) N in x, y and z, in total`,
              it.kind === "pressure" && `${it.pressure.working} MPa into the surface`,
              it.stressFree && `The heat below, without stress at ${it.stressFree.working} degC`,
            ]
              .filter(Boolean)
              .join(". "),
            it.source ?? "Not stated",
          ]),
        ),
      );
    if (asked.supports.length)
      blocks.push(
        table(
          ["Support", "Can't move in", "Comes from"],
          [0.3, 0.3, 0.4],
          asked.supports.map((it) => [it.region, it.fixed.join(", "), it.source ?? "Not stated"]),
        ),
      );
  }

  if (asked?.carries)
    blocks.push(
      heading(2, "What the part carries"),
      asked.carries.length
        ? table(
            ["Region", "Mass", "Its middle, from the middle of the region", "Comes from"],
            [0.2, 0.15, 0.35, 0.3],
            asked.carries.map((it) => [
              it.region,
              `${it.mass.working} kg`,
              `(${it.offsetMm.join(", ")}) mm`,
              it.source ?? "Not stated",
            ]),
          )
        : paragraph("Nothing, as the requirements say."),
    );
  if (asked?.fatigue)
    blocks.push(
      heading(2, "Fatigue strength"),
      table(
        ["Stress, as far one way as the other", "How many times", "Comes from"],
        [0.35, 0.2, 0.45],
        [[`${asked.fatigue.strength.working} MPa`, asked.fatigue.cycles.toLocaleString("en-GB"), asked.fatigue.source]],
      ),
    );

  if (asked?.buildDirection)
    blocks.push(
      heading(2, "Build direction"),
      paragraph(`The part is printed with ${describeDirection(asked.buildDirection)} up, along its own x, y and z.`),
    );

  const loose = openRegionsIn(text);
  if (asked && (asked.regions.length || loose.length)) {
    blocks.push(heading(2, "Regions that can't shrink or move"));
    if (asked.regions.length)
      blocks.push(
        table(
          ["Region", "Least area", "Stays between", "Comes from"],
          [0.2, 0.15, 0.4, 0.25],
          asked.regions.map((it) => [
            it.region,
            `${it.minAreaMm2} mm²`,
            `(${it.withinMm.min.join(", ")}) and (${it.withinMm.max.join(", ")}) mm`,
            it.source ?? "Not stated",
          ]),
        ),
      );
    if (loose.length) blocks.push(paragraph(describeOpenRegions(loose)));
  }

  if (asked?.heat.length)
    blocks.push(
      heading(2, "Heat"),
      table(
        ["Region", "What happens there", "Comes from"],
        [0.25, 0.45, 0.3],
        asked.heat.map((it) => [
          it.region,
          it.kind === "temperature"
            ? `Kept at ${it.temperature.working} °C`
            : it.kind === "heat_flow"
              ? `${Math.abs(it.heatFlow.working)} W of heat goes ${it.heatFlow.working < 0 ? "out" : "in"}`
              : `A fluid at ${it.fluid.working} °C flows past, ${it.coefficient.working} W/(m² K)`,
          it.source ?? "Not stated",
        ]),
      ),
    );

  if (asked?.fluids.length)
    blocks.push(
      heading(2, "Fluids"),
      table(
        ["Fluid", "Enters at", "Leaves at", "What flows", "Comes from"],
        [0.14, 0.16, 0.16, 0.32, 0.22],
        asked.fluids.map((it) => [it.name, it.inlet, it.outlet, describeFlow(it), it.source ?? "Not stated"]),
      ),
      paragraph(
        "Patina found both openings in the space of each fluid. Only separate_fluids checks that they lead through the part and that no fluid leaks. Patina doesn't check yet how the fluids flow.",
      ),
    );

  if (checks.length) blocks.push(heading(2, "Assumptions"), list(assumptionsOf(checks, voxelSizeMm)));

  blocks.push(heading(2, "Material"));
  if (material)
    blocks.push(
      paragraph(
        `${material.name} (${material.id}). The values are as the material list had them when the version was saved.`,
      ),
      table(
        ["Property", "Value", "Tested as", "Source"],
        [0.18, 0.14, 0.32, 0.36],
        material.properties.map((it) => [
          it.name.replaceAll("_", " "),
          `${it.value} ${it.unit}`,
          it.condition,
          [it.source, it.url].filter(Boolean).join(" "),
        ]),
      ),
      paragraph(
        "A property that isn't listed has no source that Patina trusts, and a check that needs it is inconclusive.",
      ),
    );
  else if (asked?.material)
    blocks.push(
      paragraph(
        `${asked.material}. Its values were not recorded, because the version was saved before Patina kept them. Save it again to record them.`,
      ),
    );
  else blocks.push(paragraph(unread ?? "The requirements name no material."));

  blocks.push(
    heading(2, "The part"),
    facts([
      ["Volume", `${results.volumeMm3.toFixed(1)} mm³`],
      ["Size", `${[max.x - min.x, max.y - min.y, max.z - min.z].map((it) => it.toFixed(1)).join(" × ")} mm`],
      ["Voxel size", `${voxelSizeMm} mm`],
    ]),
  );
  if (results.parameters.length)
    blocks.push(
      paragraph("Parameters, with the names and units that the model gives them:"),
      table(
        ["Parameter", "Value", "Default", "Unit"],
        [0.4, 0.2, 0.2, 0.2],
        results.parameters.map((it) => [it.name, String(it.value), String(it.default), (it.unit ?? "").slice(0, 20)]),
      ),
    );
  if (results.regions?.length)
    blocks.push(
      paragraph("Regions that the model marks, as Patina measured them:"),
      list(describeRegions(results.regions)),
    );
  if (results.fluids?.length)
    blocks.push(
      paragraph("Fluids that the model marks, as Patina measured the space for each:"),
      list(describeFluids(results.fluids)),
    );

  const approved = approvedAtVerdict(results.verdict, checks);
  blocks.push(
    heading(2, "How to repeat this"),
    paragraph(
      `Run "patina rebuild ${number}" in the project. It builds the saved model again and says whether the part is identical. Everything it needs is in versions/${basename(version.folder)}.`,
    ),
    facts([
      ["Saved", results.createdAt],
      [
        "Requirements",
        version.requirements
          ? approved === undefined
            ? "Not recorded whether they were approved"
            : approved
              ? "Approved in Patina when the version was saved"
              : "Not approved in Patina when the version was saved"
          : "None",
      ],
      [
        "Requirements now",
        version.requirements && approvedNow !== undefined
          ? approvedNow
            ? "They are the ones approved in the project when this report was made"
            : "They are not the ones approved in the project when this report was made"
          : undefined,
      ],
      ["PicoGK", results.picogkVersion],
      ["Geometry worker", results.workerVersion],
      [".NET", results.dotnetVersion],
      ["Platform", results.platform],
      ["Report made by", `Patina ${VERSION}`],
    ]),
    paragraph("SHA-256 of the files, to tell whether you have the same ones:"),
    facts([
      ["Model", hashText(version.model.toString("utf8"))],
      ["Requirements", version.requirements && hashText(text)],
      ["Surface (STL)", results.surfaceSha256],
      ["Voxels", `${results.voxelsSha256} (without the random identifier in bytes 22 to 57 of the file)`],
      ["All inputs", results.inputHash],
    ]),
  );
  return { title, createdAt: new Date(results.createdAt), blocks };
}

/** An image of the version's own surface, or why there is none. A report is still useful without one. */
async function pictureOf(
  project: ProjectVersions,
  version: SavedVersion,
  folder: string,
  signal: AbortSignal,
  by: Draw,
) {
  try {
    const stlPath = join(folder, "part.stl");
    await writeFile(stlPath, await project.surfaceOf(version));
    const view = VIEWS.isometric;
    if (!view) return { noImage: "Patina has no such view." };
    const { images } = await by({ stlPath, outputFolder: folder, views: [view], widthPx: 1200, heightPx: 900 }, signal);
    const [image] = images;
    // Only a file in the folder made for this, whatever the worker says.
    if (!image || dirname(resolve(image.path)) !== resolve(folder)) return { noImage: "The worker drew none." };
    return { image: { png: await readFile(image.path), mmPerPixel: image.mmPerPixel } };
  } catch (error) {
    if (!(error instanceof PatinaError) || signal.aborted) throw error;
    return { noImage: error.message };
  }
}

/** Returns every file it wrote: a Markdown report has its picture in a file of its own. */
export async function writeReport(
  project: ProjectVersions,
  version: SavedVersion,
  { format, path, approvedNow }: { format: ReportFormat; path: string; approvedNow?: boolean },
  signal: AbortSignal,
  by: Draw = draw,
): Promise<string[]> {
  const folder = await mkdtemp(join(tmpdir(), "patina-"));
  try {
    const picture = await pictureOf(project, version, folder, signal, by);
    const report = reportOf(version, { ...picture, ...(approvedNow === undefined ? {} : { approvedNow }) });
    const [fresh, written] = [join(folder, "report"), [path]];
    if (format === "pdf") {
      // Only loaded when needed, because it is large.
      const { pdfOf } = await import("./report-pdf.ts");
      await writeFile(fresh, await pdfOf(report));
    } else {
      const png = `${path.replace(/\.md$/i, "")}-part.png`;
      const link = `](<${linkTo(basename(png))}>)`;
      // Nobody asked for this name, so only the picture of the report that is being replaced may be written over.
      if (picture.image && existsSync(png) && !(await readFile(path, "utf8").catch(() => "")).includes(link))
        throw new PatinaError({
          message: `${png} already exists, and the report's picture would replace it. Choose another name with --out.`,
        });
      await writeFile(fresh, markdownOf(report, basename(png)));
      if (picture.image) {
        const image = join(folder, "report.png");
        await writeFile(image, picture.image.png);
        if (signal.aborted) throw new PatinaError({ message: "The report was cancelled." });
        await putInPlace(image, png);
        written.push(png);
      }
    }
    if (signal.aborted) throw new PatinaError({ message: "The report was cancelled." });
    await putInPlace(fresh, path);
    return written;
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
  }
}
