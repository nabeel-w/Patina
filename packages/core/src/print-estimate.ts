// "patina print-estimate": how much space supports would fill under a saved version, and how long and how much a metal
// powder bed printer would need for it (row 63 in docs/decisions.md). An estimate, never a result: nothing here is
// saved, and no requirement can use it. Every number about the printer comes from the user's printer.yaml.
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materialIds } from "@patina/mcp";
import type { PrintEstimateParams, PrintEstimateResult } from "@patina/protocol";
import {
  describeDirection,
  didYouMean,
  FLAT_STRIP_DEFAULTS,
  parseRequirements,
  upOf,
  type Vector,
} from "@patina/requirements";
import { z } from "zod";
import { readLimits } from "./project.ts";
import type { ProjectVersions, SavedVersion } from "./versions.ts";
import { GeometryWorker, PatinaError } from "./worker.ts";

export const PRINTER_FILE = "printer.yaml";

/** Undersides flatter than this need supports, if the requirements don't name an angle. */
const DEFAULT_DEGREES = 45;

/** What each number in printer.yaml is, with the units it can have and what one is in Patina's own unit. */
const ENTRIES = {
  layer_height: { units: { mm: 1, um: 1e-3, µm: 1e-3, μm: 1e-3 }, example: "0.04, unit: mm", above: 0 },
  time_between_layers: { units: { s: 1, min: 60 }, example: "12, unit: s" },
  scan_rate: { units: { "mm3/s": 1, "cm3/h": 1000 / 3600 }, example: "7.5, unit: mm3/s", above: 0 },
  fixed_time: { units: { s: 1, min: 60, h: 3600 }, example: "45, unit: min" },
  support_density: { units: { "%": 0.01 }, example: '30, unit: "%"', most: 100 },
  price_per_hour: { units: undefined, example: "60" },
  powder_price: { units: { "per kg": 1 }, example: "80, unit: per kg" },
  powder_lost: { units: { "%": 0.01 }, example: '10, unit: "%"' },
  fixed_cost: { units: undefined, example: "25" },
} as const satisfies Record<
  string,
  { units: Record<string, number> | undefined; example: string; above?: number; most?: number }
>;
type Entry = keyof typeof ENTRIES;
const NAMES = Object.keys(ENTRIES) as Entry[];

const SPEED = ["layer_height", "time_between_layers", "scan_rate", "fixed_time"] as const;
const PRICES = ["price_per_hour", "powder_price", "powder_lost", "fixed_cost"] as const;

/** What the user says about their printer, in Patina's own units. */
export interface Printer {
  /** What they call it. */
  name?: string;
  currency?: string;
  values: Partial<Record<Entry, { value: number; source: string }>>;
}

const Value = z.strictObject({ value: z.number(), unit: z.string().optional(), source: z.string().optional() });

/** Reads printer.yaml as strictly as requirements.yaml, so that a spelling mistake can't silently leave a number out. */
export function parsePrinter(text: string, path: string = PRINTER_FILE): Printer {
  const wrong = (problems: string[]) =>
    new PatinaError({ message: `${path} has a mistake. Correct it and try again.\n${problems.join("\n")}` });
  let content: unknown;
  try {
    content = Bun.YAML.parse(text);
  } catch (error) {
    throw new PatinaError({
      message: `${path} is not valid YAML. ${error instanceof Error ? error.message : error} Correct it and try again.`,
    });
  }
  if (content === null || content === undefined) return { values: {} };
  if (typeof content !== "object" || Array.isArray(content)) throw wrong(["It needs names with values, as in a list."]);

  const problems: string[] = [];
  const printer: Printer = { values: {} };
  for (const [name, entry] of Object.entries(content)) {
    if (name === "name" || name === "currency") {
      const longest = name === "name" ? 100 : 10;
      if (typeof entry === "string" && entry.trim() && entry.length <= longest) printer[name] = entry.trim();
      else problems.push(`${name}: write a short text, such as ${name === "name" ? "EOS M 290" : "EUR"}.`);
      continue;
    }
    if (!NAMES.includes(name as Entry)) {
      const meant = didYouMean(name, [...NAMES, "name", "currency"]);
      problems.push(`${name}: there is no such entry. ${meant || `Use ${NAMES.join(", ")}.`}`);
      continue;
    }
    const known: { units: Record<string, number> | undefined; example: string; above?: number; most?: number } =
      ENTRIES[name as Entry];
    const example = `${name}: { value: ${known.example}, source: where it is from }`;
    const read = Value.safeParse(entry);
    if (!read.success) {
      problems.push(`${name}: write it as ${example}.`);
      continue;
    }
    const { value, unit, source } = read.data;
    const factor = known.units ? (unit === undefined ? undefined : known.units[unit]) : 1;
    if (known.units ? factor === undefined : unit !== undefined)
      problems.push(
        known.units
          ? `${name}: the unit must be ${Object.keys(known.units).join(" or ")}.`
          : `${name}: leave out the unit. "currency" at the top says which money it is.`,
      );
    else if (!Number.isFinite(value) || value < 0 || value > 1e9 || (known.above === 0 && value === 0))
      problems.push(`${name}: ${value} can't be used. It must be ${known.above === 0 ? "more than 0" : "0 or more"}.`);
    else if (known.most !== undefined && value > known.most) problems.push(`${name}: it can be ${known.most} at most.`);
    else if (!source?.trim())
      problems.push(`${name}: it needs a source, which says where the number is from, as in ${example}.`);
    else printer.values[name as Entry] = { value: value * (factor ?? 1), source: source.trim() };
  }
  if (problems.length) throw wrong(problems);
  return printer;
}

/** The project's own printer.yaml, or undefined if it has none. */
export function readPrinter(folder: string): Printer | undefined {
  const path = join(folder, PRINTER_FILE);
  return existsSync(path) ? parsePrinter(readFileSync(path, "utf8"), path) : undefined;
}

/** Asks the worker. Passed in, so that tests need none. */
export type Estimate = (params: PrintEstimateParams, signal: AbortSignal) => Promise<PrintEstimateResult>;

const ask: Estimate = async (params, signal) => {
  const worker = await GeometryWorker.start();
  let cancel = () => {};
  try {
    const running = worker.printEstimate(params);
    cancel = running.cancel;
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    return await running.result;
  } finally {
    signal.removeEventListener("abort", cancel);
    await worker.close();
  }
};

/** What was estimated, and what it was worked out from. */
export interface PrintEstimate extends PrintEstimateResult {
  copies: number;
  up: Vector;
  /** The limits for what needs supports, and whether they are the requirements' own. */
  overhang: { degrees: number; stripMm: number; bridgeMm: number; own: boolean };
  printer: Printer | undefined;
  /** What the time and the cost would need, which nobody has said. */
  missing: { time: string[]; cost: string[] };
}

export async function estimatePrint(
  project: ProjectVersions,
  version: SavedVersion,
  copies: number,
  signal: AbortSignal,
  estimate: Estimate = ask,
): Promise<PrintEstimate> {
  // A mistake in the file is said before anything is measured.
  const printer = readPrinter(project.folder);
  const text = version.requirements?.toString("utf8") ?? "";
  const parsed = parseRequirements(text, { materials: materialIds() });
  // Without requirements, a part is measured as it was modelled, with Patina's default limits.
  if (text.trim() && !parsed.ok)
    throw new PatinaError({
      message: `The requirements of version ${version.number} can't be read, so Patina doesn't know how it is printed. Save a new version with the requirements corrected.`,
    });
  const asked = parsed.ok ? parsed.value : undefined;
  const material = asked?.material;
  if (material && !material.includes("-lpbf"))
    throw new PatinaError({
      message: `This version is for ${material}, and the estimate is only for metal powder bed printers. For plastic, a slicer knows the time and the supports better. "patina export" writes a file for one.`,
    });

  const limit = asked?.requirements.find((it) => it.check === "overhang_angle");
  const overhang = {
    degrees: limit?.min ? ([limit.min.working].flat()[0] ?? DEFAULT_DEGREES) : DEFAULT_DEGREES,
    stripMm: limit?.stripMm ?? FLAT_STRIP_DEFAULTS.stripMm,
    bridgeMm: limit?.bridgeMm ?? FLAT_STRIP_DEFAULTS.bridgeMm,
    own: limit !== undefined,
  };
  const up = upOf({ buildDirection: asked?.buildDirection });
  const values = printer?.values ?? {};
  const all = <K extends Entry>(names: readonly K[]) =>
    names.every((name) => values[name]) ? (name: K) => (values[name] as { value: number }).value : undefined;
  const [speed, prices] = [all(SPEED), all(PRICES)];

  const folder = await mkdtemp(join(tmpdir(), "patina-"));
  try {
    const voxels = join(folder, "saved.vdb");
    await project.copyVoxels(version, voxels);
    if (signal.aborted) throw new PatinaError({ message: "The print estimate was cancelled." });
    const result = await estimate(
      {
        vdbPath: voxels,
        outputFolder: folder,
        voxelSizeMm: version.results.voxelSizeMm,
        buildDirection: { x: up[0], y: up[1], z: up[2] },
        overhangDegrees: overhang.degrees,
        stripMm: overhang.stripMm,
        bridgeMm: overhang.bridgeMm,
        copies,
        ...(material ? { material } : {}),
        ...(values.support_density ? { supportDensity: values.support_density.value } : {}),
        ...(speed
          ? {
              speed: {
                layerMm: speed("layer_height"),
                secondsPerLayer: speed("time_between_layers"),
                scanRateMm3PerS: speed("scan_rate"),
                fixedSeconds: speed("fixed_time"),
              },
            }
          : {}),
        ...(prices
          ? {
              prices: {
                perHour: prices("price_per_hour"),
                powderPerKg: prices("powder_price"),
                powderLost: prices("powder_lost"),
                fixed: prices("fixed_cost"),
              },
            }
          : {}),
        limits: readLimits(join(project.folder, "model", version.results.modelFile)),
      },
      signal,
    );
    const needed = result.supports.volumeMm3 > 0 ? [...SPEED, "support_density" as const] : SPEED;
    const time = needed.filter((name) => !values[name]);
    const cost: string[] = PRICES.filter((name) => !values[name]);
    if (result.densityKgPerMm3 === undefined) cost.push("the material in requirements.yaml");
    // As the user wrote it, rather than with a length of 1.
    return { ...result, copies, up: asked?.buildDirection ?? up, overhang, printer, missing: { time, cost } };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const number = (value: number, digits = 0) =>
  value.toLocaleString("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function describeDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "under 1 min";
  const hours = Math.floor(minutes / 60);
  return hours ? `${number(hours)} h ${minutes % 60} min` : `${minutes} min`;
}

/** What the formula leaves out, and how far off it was. docs/verification.md has the same numbers. */
export const PRINT_CAVEATS = [
  "Expect it to take longer. In five jobs that were timed and published, this formula was 2% to 27% too low. It leaves out the slower lines around the edges and the laser's jumps.",
  "Patina doesn't know whether the copies fit on your printer's plate, or what happens after printing, such as heat treatment and removing supports.",
];

/** The estimate in pieces, for the window and the command. */
export interface EstimateParts {
  lines: { name: string; text: string; more?: string }[];
  /** What is missing, and what the estimate leaves out. */
  notes: string[];
  /** Where each of the person's own numbers is from. */
  sources: { name: string; source: string }[];
}

/** What was measured, the time and the cost in words, and what they don't say. */
export function estimateParts(it: PrintEstimate): EstimateParts {
  const { supports, time, cost, copies, overhang, printer, missing } = it;
  const limits = `flatter than ${overhang.degrees}°, wider than ${overhang.stripMm} mm and bridges longer than ${overhang.bridgeMm} mm`;
  const each = (total: number, show: (value: number) => string) =>
    copies > 1 ? `, or ${show(total / copies)} for each of ${number(copies)}` : "";
  const money = (value: number) => `${number(value, 2)}${printer?.currency ? ` ${printer.currency}` : ""}`;
  const lines: EstimateParts["lines"] = [
    {
      name: "Part",
      text: `${number(it.volumeMm3)} mm³, ${number(it.heightMm, 1)} mm tall with ${describeDirection(it.up)} up`,
    },
    {
      name: "Supports",
      text: supports.places
        ? `up to ${number(supports.volumeMm3)} mm³ of space below ${supports.places} ${supports.places === 1 ? "underside" : "undersides"}, ${number(supports.areaMm2)} mm² seen from below`
        : "none needed",
      more: `For undersides ${limits}, ${overhang.own ? "as the requirements say" : "Patina's defaults"}.`,
    },
  ];
  if (time) {
    const parts = [
      `${describeDuration(time.partsSeconds)} melting the ${copies > 1 ? "parts" : "part"}`,
      time.supportsSeconds > 0 ? `${describeDuration(time.supportsSeconds)} melting supports` : "",
      `${describeDuration(time.betweenLayersSeconds)} between ${number(time.layers)} layers`,
      `${describeDuration(time.fixedSeconds)} fixed`,
    ];
    lines.push({
      name: "Time",
      text: `about ${describeDuration(time.totalSeconds)}${each(time.totalSeconds, describeDuration)}`,
      more: `${parts.filter(Boolean).join(", ")}.`,
    });
  }
  if (cost)
    lines.push({
      name: "Cost",
      text: `${money(cost.total)}${each(cost.total, money)}`,
      more: `${money(cost.machine)} machine, ${money(cost.powder)} powder, ${money(cost.fixed)} fixed.`,
    });
  const without = (what: string, names: string[]) => `Without a ${what}, because this is missing: ${names.join(", ")}.`;
  const notes = time
    ? [...(cost ? [] : [without("cost", missing.cost)]), ...PRINT_CAVEATS]
    : [`${without("time or a cost", missing.time)} Write it in ${PRINTER_FILE}. docs/guide.md shows how.`];
  const sources = NAMES.flatMap((name) => {
    const value = printer?.values[name];
    return value && time ? [{ name, source: value.source }] : [];
  });
  return { lines, notes, sources };
}

/** The estimate as lines of text. */
export function describeEstimate(it: PrintEstimate): string {
  const { lines, notes, sources } = estimateParts(it);
  const name = it.printer?.name ? ` for ${it.printer.name}` : "";
  return [
    "An estimate, not a result. Nothing passes or fails by it.",
    "",
    ...lines.flatMap(({ name, text, more }) => [
      `${name.padEnd(10)}${text}`,
      ...(more ? [`${"".padEnd(10)}${more}`] : []),
    ]),
    ...(sources.length
      ? ["", `Your numbers${name} are from:`, ...sources.map((it) => `  ${it.name}: ${it.source}`)]
      : []),
    "",
    ...notes,
  ].join("\n");
}
