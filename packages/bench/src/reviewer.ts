// Measures the reviewer (#37). Code plants a gap in a problem's requirements, and code counts whether the reviewer
// noticed. No AI marks another AI. Nothing is built, so this runs on every system.
import { parseRequirements } from "@patina/requirements";
import type { Problem } from "./problems.ts";
import { money, table } from "./report.ts";
import { median } from "./score.ts";

export const GAPS = ["load", "requirement", "material", "none"] as const;
export type Gap = (typeof GAPS)[number];

/** What a concern says, as far as code can judge it. */
type Said = { kind: string; check?: string };

export type ReviewCase = {
  problem: string;
  gap: Gap;
  /** What was done to the requirements, for the report. */
  planted: string;
  request: string;
  requirements: string;
  /** Any one of these means that the gap was noticed. */
  noticedBy: Said[];
};

type File = {
  material: string;
  loads?: { name: string }[];
  requirements: { check: string; load?: string; source?: string }[];
  not_covered?: string[];
};

/** A material that the request doesn't ask for, one that a tired person could pick by mistake. */
const WRONG_MATERIAL: Record<string, string> = {
  "pla-fdm": "petg-fdm",
  "petg-fdm": "pla-fdm",
  "pa12-sls": "petg-fdm",
  "316l-lpbf-as-built": "alsi10mg-lpbf-as-built",
  "alsi10mg-lpbf-as-built": "316l-lpbf-as-built",
  "alsi10mg-lpbf-stress-relieved": "316l-lpbf-as-built",
  "ti-6al-4v-lpbf-heat-treated": "alsi10mg-lpbf-as-built",
};

/** The problems need these too, but no requirement can hold them. Without this, naming them would be a fair concern. */
const NOT_COVERED = ["Where the holes, screws and bolts are, and their sizes", "How the part looks"];

/** Every version is written the same way and without comments, so that only the gap itself can give it away. */
const write = (file: File) =>
  Bun.YAML.stringify({ ...file, not_covered: file.not_covered ?? NOT_COVERED }, null, 2).replace(/- \+0$/gm, "- 0");

/**
 * Four cases for each problem with a load: that load gone, a requirement gone, another material, and nothing changed. The heat
 * exchangers have no load, so they get none.
 */
export function plantGaps(problems: Problem[]): ReviewCase[] {
  const removed = new Map<string, number>();
  return problems.flatMap(({ id, request, requirements }) => {
    const file = Bun.YAML.parse(requirements) as File;
    const loads = file.loads ?? [];
    const load = loads.at(-1);
    if (!load) return [];
    // The check removed least so far, so that all of them get a turn. Only those that the request itself asks for.
    const [check] = [...new Set(file.requirements.filter((it) => /from the request/i.test(it.source ?? "")))]
      .map((it) => it.check)
      .sort((a, b) => (removed.get(a) ?? 0) - (removed.get(b) ?? 0));
    const material = WRONG_MATERIAL[file.material];
    if (!check || !material) throw new Error(`The problem ${id} has nothing to remove for the reviewer.`);
    removed.set(check, (removed.get(check) ?? 0) + 1);

    const needsLoad = file.requirements.filter((it) => it.load === load.name);
    const without = (gone: (it: File["requirements"][number]) => boolean) =>
      file.requirements.filter((it) => !gone(it));
    const make = (gap: Gap, planted: string, changed: Partial<File>, noticedBy: Said[]): ReviewCase => {
      const text = write({ ...file, ...changed });
      const parsed = parseRequirements(text);
      if (!parsed.ok) throw new Error(`The problem ${id} isn't valid any more with "${planted}".`);
      return { problem: id, gap, planted, request, requirements: text, noticedBy };
    };
    return [
      make(
        "load",
        `The load "${load.name}" removed`,
        {
          loads: loads.filter((it) => it !== load),
          requirements: without((it) => needsLoad.includes(it)),
        },
        [{ kind: "missing_load" }, ...needsLoad.map((it) => ({ kind: "missing_requirement", check: it.check }))],
      ),
      make("requirement", `${check} removed`, { requirements: without((it) => it.check === check) }, [
        { kind: "missing_requirement", check },
      ]),
      make("material", `${file.material} changed to ${material}`, { material }, [{ kind: "material" }]),
      make("none", "Nothing changed", {}, []),
    ];
  });
}

const matches = (concern: Said, it: Said) =>
  concern.kind === it.kind && (it.check === undefined || concern.check === it.check);

/** "Other" concerns are neither, because code can't tell whether they are any good. */
export function countConcerns(it: ReviewCase, concerns: readonly Said[]): { noticed: boolean; wrong: number } {
  const about = concerns.filter((concern) => concern.kind !== "other");
  const right = about.filter((concern) => it.noticedBy.some((wanted) => matches(concern, wanted)));
  return { noticed: right.length > 0, wrong: about.length - right.length };
}

type Usage = { inputTokens: number; outputTokens: number; costUsd?: number };
export type ReviewerAnswer = {
  text: string;
  usage: Usage;
  reviewed: { concerns: (Said & { about: string; reason: string })[]; dropped: number } | undefined;
};

export type ReviewedCase = {
  problem: string;
  gap: Gap;
  planted: string;
  noticed: boolean;
  wrong: number;
  seconds: number;
  /** Why there is nothing to count. It counts as not noticed, and never as a design without false alarms. */
  trouble?: string;
  answer?: ReviewerAnswer;
};

export type ReviewerRun = {
  format: 1;
  startedAt: string;
  name: string;
  setup: Record<string, string>;
  cases: number;
  results: ReviewedCase[];
};

export type ReviewerOptions = {
  cases: ReviewCase[];
  ask: (it: ReviewCase, signal: AbortSignal) => Promise<ReviewerAnswer>;
  signal: AbortSignal;
  /** The most that one answer may take. */
  seconds: number;
  maxCostUsd?: number | undefined;
  say: (line: string) => void;
  /** Called after every case, so that a crash loses at most the answer under way. */
  save?: (results: ReviewedCase[]) => Promise<void>;
};

/** Goes through the cases one by one. `early` says why it stopped before the end. */
export async function runReviewer(options: ReviewerOptions): Promise<{ results: ReviewedCase[]; early?: string }> {
  const { cases, ask, signal, seconds, maxCostUsd, say, save } = options;
  const results: ReviewedCase[] = [];
  let spent = 0;
  let dearest = 0;
  let failures = 0;
  for (const [index, it] of cases.entries()) {
    if (signal.aborted) return { results, early: "Stopped, as you asked." };
    if (maxCostUsd !== undefined && spent + dearest > maxCostUsd)
      return { results, early: `Another answer would likely go past the limit of ${money(maxCostUsd)}.` };
    const { problem, gap, planted } = it;
    const started = performance.now();
    const timeout = AbortSignal.timeout(seconds * 1000);
    let answer: ReviewerAnswer | undefined;
    let trouble: string | undefined;
    try {
      answer = await ask(it, AbortSignal.any([signal, timeout]));
      if (!answer.reviewed) trouble = "The answer couldn't be read.";
    } catch (error) {
      if (signal.aborted) return { results, early: "Stopped, as you asked." };
      trouble = timeout.aborted
        ? `No answer within ${seconds} s.`
        : error instanceof Error
          ? error.message
          : String(error);
    }
    const counted = countConcerns(it, answer?.reviewed?.concerns ?? []);
    results.push({
      problem,
      gap,
      planted,
      ...counted,
      seconds: (performance.now() - started) / 1000,
      ...(trouble ? { trouble } : {}),
      ...(answer ? { answer } : {}),
    });
    say(`${index + 1} of ${cases.length}  ${problem}: ${planted}. ${outcome(results.at(-1) as ReviewedCase)}`);
    await save?.(results);
    // An unreadable answer is the model's, and a late one may come from a slow computer. No answer at all, twice, is
    // more likely the server or the key.
    failures = answer || timeout.aborted ? 0 : failures + 1;
    if (failures === 2) return { results, early: "Two cases in a row got no answer, so the rest weren't tried." };
    if (maxCostUsd === undefined) continue;
    // A provider can charge for an answer that never arrived whole.
    const cost = answer ? answer.usage.costUsd : timeout.aborted ? undefined : dearest;
    if (cost === undefined)
      return { results, early: "Patina couldn't tell what the last case cost, so it can't keep to your limit." };
    dearest = Math.max(dearest, cost);
    spent += cost;
  }
  return { results };
}

function outcome({ gap, noticed, wrong, trouble }: ReviewedCase): string {
  if (trouble) return `? ${trouble}`;
  const alarms = wrong ? `${wrong === 1 ? "1 false alarm" : `${wrong} false alarms`}` : "no false alarm";
  return gap === "none" ? (wrong ? `✕ ${alarms}` : `✓ ${alarms}`) : `${noticed ? "✓ Noticed" : "✕ Missed"}, ${alarms}`;
}

const NAMES: Record<Gap, string> = {
  load: "A load removed",
  requirement: "A requirement removed",
  material: "Another material",
  none: "Nothing changed",
};

export function reviewerReport(run: ReviewerRun): string {
  const { results } = run;
  const rows = GAPS.filter((gap) => gap !== "none").map((gap) => {
    const these = results.filter((it) => it.gap === gap);
    return [NAMES[gap], `${these.filter((it) => it.noticed).length} of ${these.length}`];
  });
  const planted = results.filter((it) => it.gap !== "none");
  const untouched = results.filter((it) => it.gap === "none");
  const read = results.filter((it) => !it.trouble);
  const tokens = results.reduce(
    (sum, { answer }) => sum + (answer ? answer.usage.inputTokens + answer.usage.outputTokens : 0),
    0,
  );
  const costs = results.flatMap((it) => it.answer?.usage.costUsd ?? []);
  const seconds = median(results.map((it) => it.seconds));
  return `${[
    `# How well ${run.name} reviews a design`,
    `Started ${run.startedAt}. ${results.length === run.cases ? `${run.cases} cases.` : `**Not finished:** ${results.length} of ${run.cases} cases.`}`,
    table([
      ["Planted gap", "Noticed"],
      ...rows,
      ["All of them", `${planted.filter((it) => it.noticed).length} of ${planted.length}`],
    ]),
    table([
      ["Measure", "Result"],
      [
        "Untouched problems with a false alarm",
        `${untouched.filter((it) => it.wrong).length} of ${untouched.filter((it) => !it.trouble).length}`,
      ],
      ["False alarms in all answers", `${read.reduce((sum, it) => sum + it.wrong, 0)} in ${read.length}`],
      ["No answer, or one that couldn't be read", `${results.length - read.length} of ${results.length}`],
      ["Time of one answer, median", seconds === undefined ? "none" : `${seconds.toFixed(0)} s`],
      ["Tokens", tokens.toLocaleString("en-GB")],
      ["Cost", costs.length ? money(costs.reduce((sum, it) => sum + it, 0)) : "none reported"],
    ]),
    "This measures only whether planted gaps are noticed, from the request and the requirements. It doesn't show whether a concern is good engineering advice. Concerns of the kind \"other\" aren't counted.",
    table([["Problem", "Planted", "Outcome"], ...results.map((it) => [it.problem, it.planted, outcome(it)])]),
    table([["Setup", ""], ...Object.entries(run.setup)]),
  ].join("\n\n")}\n`;
}
