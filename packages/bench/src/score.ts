// Counts what happened in a run. Everything comes from what Patina measured, never from what an agent said.
import type { RequirementResult } from "@patina/protocol";
import { comparedUndecided, isNeverDecided, isSimulated } from "@patina/requirements";
import { countedTries, isCutShort, type Run, type Try } from "./record.ts";

export type Scored = {
  /** Every requirement passed, by the rule that passes a saved version. */
  solved: boolean;
  /** Every requirement that Patina could decide passed. Also true for a solved one. */
  passedChecked: boolean;
  /** A pass that a finer build overturned, or that a hand check says can't be. */
  falsePass: boolean;
  /** A pass that the finer build could neither confirm nor overturn. */
  notConfirmed: boolean;
};

export function scoreTry(it: Try, solvable: boolean): Scored {
  const { judged } = it;
  if (judged?.kind !== "built") return { solved: false, passedChecked: false, falsePass: false, notConfirmed: false };
  const { passed: solved, confirmation } = judged;
  const passedChecked = solved || judged.passedChecked;
  // No design can meet every requirement of such a problem, so a pass of all of them has to be wrong.
  const falsePass = passedChecked && (confirmation?.outcome === "false_pass" || (solved && !solvable));
  return {
    solved,
    passedChecked,
    falsePass,
    notConfirmed: passedChecked && !falsePass && confirmation?.outcome !== "confirmed",
  };
}

/** A sum of what is known, and how many values aren't. */
export type Sum = { known: number; missing: number; of: number };

export const sumOf = (values: (number | null)[]): Sum => ({
  known: values.reduce<number>((sum, it) => sum + (it ?? 0), 0),
  missing: values.filter((it) => it === null).length,
  of: values.length,
});

export function median(values: (number | null)[]): number | undefined {
  const known = values.filter((it) => it !== null).sort((a, b) => a - b);
  if (!known.length) return undefined;
  const middle = Math.floor(known.length / 2);
  const upper = known[middle] as number;
  return known.length % 2 ? upper : ((known[middle - 1] as number) + upper) / 2;
}

export const tokensOf = ({ tokens }: Try) => (tokens ? tokens.inputTokens + tokens.outputTokens : null);

export type Counts = {
  tries: number;
  solved: number;
  passedChecked: number;
  falsePasses: number;
  notConfirmed: number;
  cutShort: number;
  /** Medians over the tries. */
  checks: number | undefined;
  seconds: number | undefined;
  tokens: Sum;
  costUsd: Sum;
};

/** Counts one try for each go at each of these problems. One that was cut short counts as not solved. */
export function countTries(run: Run, tries: Try[], problems: string[]): Counts {
  const counted = countedTries(tries).filter((it) => problems.includes(it.problem));
  const solvable = new Map(run.problems.map((it) => [it.id, it.solvable]));
  const scores = counted.map((it) => scoreTry(it, solvable.get(it.problem) ?? true));
  const count = (key: keyof Scored) => scores.filter((it) => it[key]).length;
  return {
    tries: counted.length,
    solved: count("solved"),
    passedChecked: count("passedChecked"),
    falsePasses: count("falsePass"),
    notConfirmed: count("notConfirmed"),
    cutShort: counted.filter((it) => isCutShort(it.ended)).length,
    checks: median(counted.map((it) => it.checks)),
    seconds: median(counted.map((it) => it.seconds)),
    tokens: sumOf(counted.map(tokensOf)),
    costUsd: sumOf(counted.map((it) => it.costUsd)),
  };
}

/**
 * Whether Patina couldn't decide this requirement. A simulated one that is inconclusive counts too: that is often about what the
 * simulation can't be trusted with, such as the edge of a held screw hole, and not a mistake in the design. One that says what is
 * wrong with the design, such as a number too close to its limit, is decided well enough: it didn't pass. Nor is a check that Patina
 * can't pass or fail yet a mistake, such as pressure_drop.
 */
export const isUnchecked = (it: {
  outcome: string;
  because?: string | undefined;
  requirement: { check: string; heated?: boolean | undefined };
}): boolean =>
  it.outcome === "not_checked" ||
  (it.outcome === "inconclusive" &&
    (isSimulated(it.requirement.check) || isNeverDecided(it.requirement)) &&
    (!it.because || it.because === "undecided"));

/** The requirements that Patina couldn't decide in at least one try, such as safety_factor. */
export function uncheckedIn(tries: Try[]): string[] {
  const names = tries.flatMap(({ judged }) => (judged?.kind === "built" ? judged.checks.filter(isUnchecked) : []));
  return [...new Set(names.map((it) => it.requirement.check))].sort();
}

export type OpenNumber = { check: string; value: string; limit: string; compared: string };

const COMPARED = {
  within: "Within its limit, but not a pass",
  misses: "✕ Misses its limit, but not a fail",
  doubted: "? Not compared, because Patina has a doubt about this number",
} as const;
const written = (numbers: number[], unit: string) => `${numbers.join(" × ")}${unit && ` ${unit}`}`;

/** Short to read, but always on the same side of its limits as the real number. */
function rounded(value: number, limits: number[]): number {
  const isSame = (short: number) => limits.every((it) => Math.sign(short - it) === Math.sign(value - it));
  const shorts = [Math.abs(value) < 100 ? 3 : Math.trunc(Math.abs(value)).toString().length, 5, 7, 9].map((digits) =>
    Number(value.toPrecision(digits)),
  );
  return shorts.find(isSame) ?? value;
}

/**
 * The numbers of checks that Patina can't pass or fail yet, such as heat_transfer, beside their limits (#287). Without them, a part that
 * carries a quarter of the heat looks the same as one that carries enough. Only for a person to read: it changes no result or count.
 */
export function openNumbers({ judged }: Try): OpenNumber[] {
  if (judged?.kind !== "built") return [];
  return judged.checks.flatMap((it: RequirementResult) => {
    const compared = comparedUndecided(it);
    if (!compared) return [];
    const { check, min, max, fluid, load } = it.requirement;
    const about = fluid ?? load;
    return [
      {
        check: about ? `${check} of "${about}"` : check,
        value: written(
          it.values.map((value) => rounded(value, [...(min ?? []), ...(max ?? [])])),
          it.unit,
        ),
        limit: [min && `at least ${written(min, it.unit)}`, max && `at most ${written(max, it.unit)}`]
          .filter(Boolean)
          .join(", "),
        compared: COMPARED[compared],
      },
    ];
  });
}

const CONFIRMATIONS = {
  confirmed: "A finer build confirms it",
  false_pass: "✕ False pass: a finer build overturned it",
  not_confirmed: "? A finer build couldn't confirm it",
} as const;

/** What came of a try, in words, so that it is never told by colour or an icon alone. */
export function describeTry({ ended, judged }: Try): string {
  if (!judged) return `! Cut short: ${ended.message ?? (ended.kind === "stopped" ? "it was stopped" : ended.kind)}`;
  if (judged.kind !== "built") {
    const [first = ""] = judged.message.split("\n");
    return `✕ ${{ no_model: "No model", not_built: "The final model doesn't build", requirements_changed: "Doesn't count" }[judged.kind]}: ${first}`;
  }
  const count = (outcome: string) => judged.checks.filter((it) => it.outcome === outcome).length;
  const unchecked = count("not_checked");
  const parts = [
    `${count("pass")} passed`,
    ...(count("fail") ? [`${count("fail")} failed`] : []),
    ...(count("inconclusive") ? [`${count("inconclusive")} inconclusive`] : []),
    ...(unchecked ? [`${unchecked} not checked`] : []),
  ].join(", ");
  const confirmed = judged.confirmation ? `. ${CONFIRMATIONS[judged.confirmation.outcome]}` : "";
  if (judged.passed) return `✓ Solved: ${parts}${confirmed}`;
  if (judged.passedChecked) return `– Passed every check Patina has, which isn't solved: ${parts}${confirmed}`;
  return `✕ Not solved: ${parts}`;
}
