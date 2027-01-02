// Turns requirements.yaml into what the worker checks, and its results into text. See docs/verification.md.
import { materialIds } from "@patina/mcp";
import type { Fluid, Outcome, Requirement, RequirementResult, Requirements } from "@patina/protocol";
import {
  type Fluid as AskedFluid,
  checks,
  FINE_VOXEL_MM,
  formatErrors,
  isSimulated,
  openRegions,
  parseRequirements,
  workingUnits,
} from "@patina/requirements";
import { PatinaError } from "./worker.ts";

/** What the worker has to check, in Patina's working units. Undefined if the file says nothing, not even a mistake. */
export function requirementsFrom(text: string, path: string): Requirements | undefined {
  if (text.split(/\r?\n/).every((line) => /^\s*(#.*)?$/.test(line))) return undefined;
  const parsed = parseRequirements(text, { materials: materialIds() });
  if (!parsed.ok) {
    throw new PatinaError({
      message: `The requirements have a mistake, so nothing was checked. Correct it and try again.\n${formatErrors(parsed.errors, path)}`,
    });
  }
  const {
    material,
    requirements,
    loads,
    supports,
    carries,
    fatigue,
    buildDirection,
    heat,
    fluids,
    regions: limited,
  } = parsed.value;
  const list = requirements.map(
    ({ check, count, min, max, stripMm, bridgeMm, load, heated, repeats, region, from, along, fluid }): Requirement => {
      const limit = (it: typeof min) => (it ? [it.working].flat() : undefined);
      return {
        check,
        count,
        min: limit(min),
        max: limit(max),
        stripMm,
        bridgeMm,
        load,
        heated,
        repeats,
        region,
        from,
        along,
        fluid,
      };
    },
  );
  // The build fails if the model doesn't mark one of these, because a load on a place that isn't there means nothing.
  const regions = [
    ...[...loads, ...supports, ...(carries ?? []), ...heat, ...requirements].flatMap((it) => it.region ?? []),
    ...requirements.flatMap((it) => it.from ?? []),
  ];
  return {
    material,
    list,
    loads: loads.map((it) => ({
      name: it.name,
      ...(it.kind === "force"
        ? { region: it.region, forceN: it.force.working }
        : it.kind === "pressure"
          ? { region: it.region, pressureMpa: it.pressure.working }
          : {}),
      ...(it.stressFree ? { stressFreeCelsius: it.stressFree.working } : {}),
    })),
    supports: supports.map(({ region, fixed }) => ({ region, fixed })),
    // An empty list says that the part carries nothing, which is not the same as not saying it.
    ...(carries
      ? {
          carries: carries.map(({ region, mass, offsetMm: [x, y, z] }) => ({
            region,
            kg: mass.working,
            offsetMm: { x, y, z },
          })),
        }
      : {}),
    ...(fatigue
      ? { fatigue: { strengthMpa: fatigue.strength.working, cycles: fatigue.cycles, source: fatigue.source } }
      : {}),
    ...(buildDirection ? { buildDirection: { x: buildDirection[0], y: buildDirection[1], z: buildDirection[2] } } : {}),
    ...(heat.length
      ? {
          heat: heat.map((it) =>
            it.kind === "temperature"
              ? { region: it.region, celsius: it.temperature.working }
              : it.kind === "heat_flow"
                ? { region: it.region, watts: it.heatFlow.working }
                : {
                    region: it.region,
                    convection: { wattsPerM2K: it.coefficient.working, fluidCelsius: it.fluid.working },
                  },
          ),
        }
      : {}),
    ...(fluids.length ? { fluids: fluids.map(fluidFrom) } : {}),
    regions: [...new Set(regions)],
    ...(limited.length
      ? {
          locks: limited.map(({ region, minAreaMm2, withinMm: { min, max } }) => ({
            region,
            minAreaMm2,
            minMm: { x: min[0], y: min[1], z: min[2] },
            maxMm: { x: max[0], y: max[1], z: max[2] },
          })),
        }
      : {}),
  };
}

function fluidFrom({ name, inlet, outlet, fluid, flow, inletTemperature }: AskedFluid): Fluid {
  return {
    name,
    inlet,
    outlet,
    ...(fluid === "water" ? { known: fluid } : fluid ? { properties: fluid } : {}),
    ...(flow ? { [flow.kind === "mass" ? "massFlowKgPerS" : "volumeFlowM3PerS"]: flow.working } : {}),
    ...(inletTemperature ? { inletCelsius: inletTemperature.working } : {}),
  };
}

/** Where each requirement's limit came from, as the file says, in its order. Empty if it can't be read. */
export function sourcesOf(text: string): (string | undefined)[] {
  const parsed = parseRequirements(text, { materials: materialIds() });
  return parsed.ok ? parsed.value.requirements.map((it) => it.source) : [];
}

/** What the file says the part needs that no check looks at. Undefined when it doesn't say, or can't be read. */
export function notCoveredBy(text: string): string[] | undefined {
  const parsed = parseRequirements(text, { materials: materialIds() });
  return parsed.ok ? parsed.value.notCovered : undefined;
}

/** For the terminal. It is about the part, not a result, so it never says that something passed or failed. */
export function describeNotCovered(needs: string[] | undefined): string {
  if (!needs)
    return 'requirements.yaml doesn\'t say what no check covers, such as where the holes are. Look at the part yourself, and list them under "not_covered".';
  if (!needs.length) return "";
  return ["No check covers these, so look at the part yourself:", ...needs.map((need) => `  - ${need}`)].join("\n");
}

/** The regions with a load, a support or heat on them that the file lets a model shrink or move. Empty if it can't be read. */
export function openRegionsIn(text: string): string[] {
  const parsed = parseRequirements(text, { materials: materialIds() });
  return parsed.ok ? openRegions(parsed.value) : [];
}

/** For people. It is about the requirements, not a result, so it never says that something passed or failed. */
export const describeOpenRegions = (names: string[]): string =>
  names.length
    ? `The requirements don't hold ${names.join(", ")} in place. A model could get a better result by shrinking or moving a place that carries a load or a support. Ask your agent to propose limits for them under "regions", and look at their areas and positions yourself until then.`
    : "";

/** Which requirements a check leaves out, and why, in words for whoever reads the results. */
export type LeftOut = { is: (requirement: Requirement, index: number) => boolean; why: string };

/** For a benchmark run that keeps the simulation from the agent (#89). */
export const SIMULATED: LeftOut = {
  is: (it) => isSimulated(it.check),
  why: "This run keeps the simulation from you, so there is no result for it.",
};

export const without = (asked: Requirements, leftOut: LeftOut): Requirements => ({
  ...asked,
  list: asked.list.filter((it, index) => !leftOut.is(it, index)),
});

/** Puts back what `without` left out, as not checked, so that nothing can pass by being left out. */
export function withLeftOut(asked: Requirements, results: RequirementResult[], leftOut: LeftOut, voxelSizeMm: number) {
  const rest = [...results];
  return asked.list.map((requirement, index): RequirementResult => {
    const found = leftOut.is(requirement, index) ? undefined : rest.shift();
    if (found) return found;
    return {
      requirement,
      outcome: "not_checked",
      values: [],
      unit: "",
      explanation: leftOut.why,
      method: "",
      voxelSizeMm,
    };
  });
}

/** Whether a version passed as a whole, and why. Only code decides this, from the results themselves (#31). */
export type Verdict = { passed: boolean; reason: string };

/** Saved in every version, so reports look for it. What to do about it may change, and has. */
const NOT_APPROVED = "requirements.yaml wasn't approved in Patina, so the version can't pass.";
const APPROVE_IT = 'Approve it in Patina\'s desktop app, where "patina review" only shows it.';

/** Whether the requirements were approved when a verdict was made, or undefined if it doesn't say. */
export const approvedAtVerdict = (verdict: Verdict | undefined, results: RequirementResult[]): boolean | undefined =>
  verdict && results.length ? !verdict.reason.startsWith(NOT_APPROVED) : undefined;

/**
 * A version passes only when there are requirements, the user approved them in Patina, every one of them passed, and
 * the check ran at the fine voxel size or finer. Anything less, an inconclusive result included, is not a pass.
 */
export function verdictOf(results: RequirementResult[], voxelSizeMm: number, approved: boolean): Verdict {
  if (!results.length) return { passed: false, reason: "There are no requirements, so nothing can pass." };
  if (!approved) return { passed: false, reason: `${NOT_APPROVED} ${APPROVE_IT}` };
  if (!allPassed(results)) return { passed: false, reason: `It didn't pass. ${summarise(results)}` };
  // Each result's own voxel size counts too, so a result from a coarser build can't stand in for a fine one.
  if (!(voxelSizeMm <= FINE_VOXEL_MM) || results.some((it) => !(it.voxelSizeMm <= FINE_VOXEL_MM)))
    return {
      passed: false,
      reason:
        `Every requirement passed at ${voxelSizeMm} mm voxels, but only a check at ${FINE_VOXEL_MM} mm or finer ` +
        "can pass a version. Save it again with --voxel 0.25.",
    };
  return { passed: true, reason: `Every requirement passed at ${voxelSizeMm} mm voxels.` };
}

/** Whether there is exactly one result for each requirement, so that one that was skipped can't go unnoticed. */
export function answersAll(asked: Requirements | undefined, results: RequirementResult[]): boolean {
  const list = asked?.list ?? [];
  return list.length === results.length && list.every((it, index) => Bun.deepEquals(it, results[index]?.requirement));
}

// Never by colour alone. See docs/design.md.
export const LABELS: Record<Outcome, string> = {
  pass: "✓ Pass",
  fail: "✕ Fail",
  inconclusive: "? Inconclusive",
  not_checked: "– Not checked",
};

export const plain = (value: number, digits = 6) => Number(value.toPrecision(digits)).toString();

/** What a requirement asks for, without its name. Empty for a check without a limit, such as single_body. */
export function describeLimit(asked: Requirement): string {
  const { check, count, min, max, stripMm, bridgeMm, load, repeats, region, from, along, fluid } = asked;
  const dimension = checks[check]?.dimension;
  const grams = dimension === "mass";
  const unit = grams ? "g" : dimension ? workingUnits[dimension] : "";
  const limit = (word: string, values: number[] | undefined) =>
    values && `${word} ${values.map((it) => plain(grams ? it * 1000 : it)).join(" × ")}${unit && ` ${unit}`}`;
  const limits =
    count === undefined
      ? [limit("at least", min), limit("at most", max)]
      : [`at least ${count}`, `${limit("from", min)} ${limit("to", max)}`];
  const allowed = (what: string, widthMm: number | undefined) =>
    widthMm !== undefined && (widthMm > 0 ? `${what} up to ${plain(widthMm)} mm wide` : `no ${what}`);
  const parts = [
    ...limits,
    allowed("flat strips", stripMm),
    allowed("bridges", bridgeMm),
    load && `under "${load}"${repeats ? `, ${repeats} each time` : ""}`,
    region && (from ? `from ${from} to ${region} along ${along}` : `in ${region}`),
    fluid && `for "${fluid}"`,
  ];
  return parts.filter(Boolean).join(", ");
}

const describeRequirement = (it: Requirement) => [it.check, describeLimit(it)].filter(Boolean).join(": ");

/** What was measured, in the units of its limit. Empty if there is no answer. */
export function describeValues({ values, unit }: RequirementResult): string {
  const grams = unit === "kg";
  const text = values.map((it) => plain(grams ? it * 1000 : it)).join(" × ");
  return [text, text && (grams ? "g" : unit)].filter(Boolean).join(" ");
}

/**
 * An overhang can pass although its flattest place is far below the limit, because narrow flat strips are allowed. Its
 * number beside the limit would then read like a failure, so the words say why it passed instead (#235).
 */
export const passesByStrips = ({ requirement, outcome, values }: RequirementResult): boolean => {
  const [flattest, least] = [values[0], requirement.min?.[0]];
  return (
    requirement.check === "overhang_angle" &&
    outcome === "pass" &&
    flattest !== undefined &&
    least !== undefined &&
    flattest < least
  );
};

/** The value and its limit on one line, such as "24.7 g, at most 30 g". */
export function describeMeasured(result: RequirementResult): string {
  const [value, limit] = [describeValues(result), describeLimit(result.requirement)];
  if (passesByStrips(result)) return `${limit}. Only narrow flat strips are flatter, and they are allowed`;
  return [value, limit].filter(Boolean).join(", ");
}

/**
 * What was measured, rounded to read at a glance (#235). It keeps as many digits as it needs to be on the same side of
 * its limit as the real number, so that rounding never makes a failure look like it met the limit, or the other way.
 */
export function shortValue(result: RequirementResult): string {
  const { values, unit, requirement } = result;
  if (passesByStrips(result)) return "";
  if (requirement.check === "single_body" && values.length === 1)
    return values[0] === 1 ? "1 piece" : `${values[0]} pieces`;
  const scale = unit === "kg" ? 1000 : 1;
  const side = (value: number, limit: number | undefined) => (limit === undefined ? 0 : Math.sign(value - limit));
  const text = values.map((value, index) => {
    // A count is held against the count, not against the two sizes.
    const limits =
      requirement.count === undefined
        ? [requirement.min, requirement.max].map((it) => it?.[index] ?? (it?.length === 1 ? it[0] : undefined))
        : [requirement.count];
    const digits = [3, 4, 5].find((some) => {
      const rounded = Number((value * scale).toPrecision(some)) / scale;
      return limits.every((limit) => side(rounded, limit) === side(value, limit));
    });
    return Number((value * scale).toPrecision(digits ?? 6)).toString();
  });
  const shown = unit === "kg" ? "g" : unit === "deg" ? "°" : unit === "mm3" ? "mm³" : unit;
  return text.length ? `${text.join(" × ")}${shown === "°" || !shown ? shown : ` ${shown}`}` : "";
}

const countOf = (results: RequirementResult[], outcome: Outcome) =>
  results.filter((it) => it.outcome === outcome).length;

/** One line that never says more than the results do. */
export function summarise(results: RequirementResult[]): string {
  const total = results.length;
  if (!total) return "There are no requirements, so nothing was checked.";
  const passed = countOf(results, "pass");
  if (passed === total) return total === 1 ? "The only requirement passed." : `All ${total} requirements passed.`;
  const rest = [
    [countOf(results, "fail"), "failed"],
    [countOf(results, "inconclusive"), "inconclusive"],
    [countOf(results, "not_checked"), "not checked"],
  ] as const;
  const others = rest.filter(([number]) => number).map(([number, what]) => `${number} ${what}`);
  return `${passed} of ${total} requirements passed: ${others.join(", ")}.`;
}

export function describeResults(results: RequirementResult[]): string {
  return results
    .map(
      (it) =>
        `${LABELS[it.outcome].padEnd(16)}${describeRequirement(it.requirement)}\n${" ".repeat(16)}${it.explanation}`,
    )
    .join("\n");
}

/** Only when every requirement was checked and passed. No requirements is not a pass. */
export const allPassed = (results: RequirementResult[]) =>
  results.length > 0 && results.every((it) => it.outcome === "pass");
