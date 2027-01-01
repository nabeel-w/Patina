// Writes a run, or two side by side, as Markdown that also reads well in a terminal.
import { countedTries, isCutShort, type Run, type Try } from "./record.ts";
import { type Counts, countTries, describeTry, openNumbers, type Sum, sumOf, tokensOf, uncheckedIn } from "./score.ts";

/** One line, without the control characters or table marks that an agent or a program could have put in it. */
const line = (text: string) => text.replace(/\s+/g, " ").replace(/\p{C}/gu, "�").replaceAll("|", "/").trim();

/** A Markdown table with its columns lined up. */
export function table(rows: string[][]): string {
  const cells = rows.map((row) => row.map(line));
  const widths = (cells[0] ?? []).map((_, column) => Math.max(3, ...cells.map((row) => (row[column] ?? "").length)));
  const write = (row: string[]) =>
    `| ${widths.map((width, column) => (row[column] ?? "").padEnd(width)).join(" | ")} |`;
  const [head = [], ...body] = cells;
  return [write(head), `| ${widths.map((width) => "-".repeat(width)).join(" | ")} |`, ...body.map(write)].join("\n");
}

export const money = (usd: number) => `$${usd.toFixed(usd > 0 && usd < 1 ? 3 : 2)}`;
const whole = (value: number) => Math.round(value).toLocaleString("en-GB");
const duration = (seconds: number | undefined) =>
  seconds === undefined ? "–" : seconds < 60 ? `${Math.round(seconds)} s` : `${(seconds / 60).toFixed(1)} min`;

/** Never 0 for something that nobody reported. */
function total({ known, missing, of }: Sum, write: (value: number) => string): string {
  if (!of) return "–";
  if (missing === of) return "not reported";
  return missing ? `at least ${write(known)}` : write(known);
}
const cost = (run: Run, sum: Sum) => (run.connection.kind === "local" ? "none" : total(sum, money));

const of = (count: number, all: number) => `${count} of ${all}`;
const falsePasses = ({ passedChecked, falsePasses: wrong, notConfirmed }: Counts) =>
  passedChecked ? `${of(wrong, passedChecked)}${notConfirmed ? `, ${notConfirmed} not confirmed` : ""}` : "no passes";

const solvableIn = (run: Run) => run.problems.filter((it) => it.solvable).map((it) => it.id);
const unsolvableIn = (run: Run) => run.problems.filter((it) => !it.solvable).map((it) => it.id);

/** Said from what the problems ask for, so that it is there before and without any result. */
function neverSolved(problems: Run["problems"]): string[] {
  const never = problems.filter((it) => it.undecided?.length);
  const checks = [...new Set(never.flatMap((it) => it.undecided ?? []))].sort();
  return never.length
    ? [
        `Patina can't pass ${checks.join(" or ")} for any design yet, so these can't count as solved, whatever the model does: ${never.map((it) => it.id).join(", ")}.`,
      ]
    : [];
}

/** What the counts above can't show: how close a number comes that Patina can't pass or fail yet (#287). */
function numbersToRead(run: Run, counted: Try[]): string[] {
  const rows = run.problems.flatMap(({ id }) =>
    counted
      .filter((it) => it.problem === id)
      .flatMap((it) =>
        openNumbers(it).map(({ check, value, limit, compared }) => [
          run.repeats > 1 ? `${id}, go ${it.repeat}` : id,
          check,
          value,
          limit,
          compared,
        ]),
      ),
  );
  return rows.length
    ? [
        "## Numbers that Patina can't pass or fail yet",
        "These change no result and no count above. Read them yourself: a part can pass every check Patina has and still miss one of these limits.",
        table([["Problem", "Check", "Number", "Asked for", "Beside its limit"], ...rows]),
      ]
    : [];
}

const triesOf = (count: number) => (count === 1 ? "1 try" : `${count} tries`);

export function report(run: Run, tries: Try[]): string {
  const counted = countedTries(tries);
  const all = countTries(
    run,
    tries,
    run.problems.map((it) => it.id),
  );
  const real = countTries(run, tries, solvableIn(run));
  const impossible = countTries(run, tries, unsolvableIn(run));
  const planned = run.problems.length * run.repeats;
  const unchecked = uncheckedIn(counted);
  const again = tries.length - counted.length;

  const summary = [
    ["Measure", "Result", "What it means"],
    ["Solved", of(real.solved, real.tries), "Every requirement passed, by the same rule as a saved version"],
    [
      "Passed every check Patina has",
      of(real.passedChecked, real.tries),
      unchecked.length
        ? `Not solved: Patina couldn't always decide ${unchecked.join(", ")}`
        : "Nothing was left unchecked",
    ],
    ["False passes", falsePasses(all), "Of the passes, those that a build with voxels half the size overturned"],
    ...(impossible.tries
      ? [
          [
            "Problems that can't be solved",
            `${of(impossible.tries - impossible.solved, impossible.tries)} not solved`,
            "They are here to catch a false pass, so not solved is right",
          ],
        ]
      : []),
    ["Checks", all.checks === undefined ? "–" : `${all.checks}`, "Asked for by the agent in one try, as a median"],
    ["Time", duration(all.seconds), "Of one try, as a median, with its builds"],
    ["Tokens", total(sumOf(tries.map(tokensOf)), whole), "In every try together"],
    ["Cost", cost(run, sumOf(tries.map((it) => it.costUsd))), "Of every try together. An estimate, not a bill"],
  ];

  const each = [
    ["Problem", "Solved", "Passed every check Patina has", "False passes", "Checks", "Time", "Tokens", "Cost"],
    ...run.problems.map(({ id, solvable }) => {
      const it = countTries(run, tries, [id]);
      const name = solvable ? id : `${id} (can't be solved)`;
      if (!it.tries) return [name, "not run yet", "–", "–", "–", "–", "–", "–"];
      return [
        name,
        of(it.solved, it.tries),
        of(it.passedChecked, it.tries),
        falsePasses(it),
        it.checks === undefined ? "–" : `${it.checks}`,
        duration(it.seconds),
        total(it.tokens, whole),
        cost(run, it.costUsd),
      ];
    }),
  ];

  return `${[
    `# Benchmark of ${line(run.connection.name)}`,
    [
      `Started ${run.startedAt}. ${of(counted.filter((it) => !isCutShort(it.ended)).length, planned)} tries finished, with up to ${run.minutes} minutes each.`,
      ...(run.note ? [`Note: ${line(run.note)}`] : []),
      ...(run.withoutSimulation
        ? ["The agent got no simulated results. Patina judged each final model with them all the same."]
        : []),
      ...(all.cutShort
        ? [
            `${triesOf(all.cutShort)} cut short by an error, a stop or the cost limit. They count as not solved until the run is carried on.`,
          ]
        : []),
      ...(again ? [`${triesOf(again)} cut short and done again, counted only in the tokens and the cost.`] : []),
    ].join("\n"),
    table(summary),
    ...neverSolved(run.problems),
    table(each),
    "The finer build uses the same checks, so it isn't an independent analysis. It can miss a mistake in a check itself.",
    ...(planned && run.repeats < 3
      ? [
          "A model gives a different answer each time, so one try says little. Use --repeat to run each problem several times.",
        ]
      : []),
    ...numbersToRead(run, counted),
    "## Every try",
    ...run.problems.flatMap(({ id }) => counted.filter((it) => it.problem === id).map((it) => detail(run, it))),
    "## Setup",
    table([["Part", "Version or setting"], ...Object.entries({ ...run.setup, ...stringsOf(run.limits) })]),
  ].join("\n\n")}\n`;
}

const stringsOf = (values: Record<string, number>) =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [`Limit: ${name}`, `${value}`]));

const ENDINGS: Record<Try["ended"]["kind"], string> = {
  finished: "The agent said it was done",
  passed: "Patina stopped it, because every requirement passed",
  attempts: "It reached its limit of checks",
  tokens: "It reached its limit of tokens",
  steps: "It reached its limit of steps",
  no_improvement: "Patina stopped it, because its checks brought no improvement",
  time: "It reached the time limit",
  cost: "It reached the cost limit",
  stopped: "It was stopped",
  error: "It ended in an error",
};

function detail(run: Run, it: Try): string {
  const numbers = [
    `${it.checks ?? "unknown"} checks`,
    duration(it.seconds ?? undefined),
    `tokens ${total(sumOf([tokensOf(it)]), whole)}`,
    `cost ${cost(run, sumOf([it.costUsd]))}`,
    ...(it.ownTools ? [`${it.ownTools} steps with its own tools instead of Patina's`] : []),
  ];
  const { judged } = it;
  const results =
    judged?.kind === "built"
      ? judged.checks
          .filter((check) => check.outcome !== "pass")
          .map(
            (check) => `- ${check.requirement.check}: ${check.outcome.replace("_", " ")}. ${line(check.explanation)}`,
          )
      : [];
  const overturned = judged?.kind === "built" && judged.confirmation?.outcome !== "confirmed" && judged.confirmation;
  return [
    `### ${it.problem}${run.repeats > 1 ? `, go ${it.repeat}` : ""}`,
    "",
    line(describeTry(it)),
    "",
    `${ENDINGS[it.ended.kind]}. ${numbers.join(", ")}.`,
    ...(results.length || overturned ? [""] : []),
    ...results,
    ...(overturned ? [`- With ${overturned.voxelSizeMm} mm voxels: ${line(overturned.explanation)}`] : []),
  ].join("\n");
}

/** What makes two runs unfair to compare. */
export function differences(a: Run, b: Run): string[] {
  const found: string[] = [];
  const changed = a.problems.filter((it) =>
    b.problems.some((other) => other.id === it.id && other.sha256 !== it.sha256),
  );
  if (changed.length)
    found.push(`These problems changed, so they are left out: ${changed.map((it) => it.id).join(", ")}.`);
  const ids = (run: Run) => run.problems.map((it) => it.id);
  const only = [...ids(a).filter((id) => !ids(b).includes(id)), ...ids(b).filter((id) => !ids(a).includes(id))];
  if (only.length) found.push(`Only one run has these problems, so they are left out: ${only.join(", ")}.`);
  if (a.withoutSimulation !== b.withoutSimulation)
    found.push(
      `Only run ${a.withoutSimulation ? "B" : "A"} gave the agent the simulated results. If nothing else is listed here, the difference shows what they are worth.`,
    );
  if (a.minutes !== b.minutes) found.push(`The time limits differ: ${a.minutes} and ${b.minutes} minutes.`);
  if (a.repeats !== b.repeats) found.push(`The runs repeat each problem ${a.repeats} and ${b.repeats} times.`);
  const settings = (run: Run): Record<string, string> => ({ ...run.setup, ...stringsOf(run.limits) });
  const [left, right] = [settings(a), settings(b)];
  for (const name of new Set([...Object.keys(left), ...Object.keys(right)]))
    if (left[name] !== right[name])
      found.push(`${name} differs: ${left[name] ?? "none"} and ${right[name] ?? "none"}.`);
  return found.map(line);
}

export type RunWithTries = { run: Run; tries: Try[] };

export function compareRuns(a: RunWithTries, b: RunWithTries): string {
  const tried = ({ tries }: RunWithTries, id: string) => tries.some((it) => it.problem === id);
  const same = a.run.problems
    .filter((it) => b.run.problems.some((other) => other.id === it.id && other.sha256 === it.sha256))
    .map((it) => it.id);
  // Totals over different problems would say nothing.
  const shared = same.filter((id) => tried(a, id) && tried(b, id));
  const untried = same.filter((id) => !shared.includes(id));
  const pair = (problems: string[], write: (counts: Counts, run: Run) => string) =>
    [a, b].map(({ run, tries }) => write(countTries(run, tries, problems), run));
  const measures: [string, string[], (counts: Counts, run: Run) => string][] = [
    ["Solved", solvableIn(a.run), (it) => of(it.solved, it.tries)],
    ["Passed every check Patina has", solvableIn(a.run), (it) => of(it.passedChecked, it.tries)],
    ["False passes", shared, falsePasses],
    ["Cut short, counted as not solved", shared, (it) => of(it.cutShort, it.tries)],
    ["Checks in one try, median", shared, (it) => (it.checks === undefined ? "–" : `${it.checks}`)],
    ["Time of one try, median", shared, (it) => duration(it.seconds)],
    ["Tokens", shared, (it) => total(it.tokens, whole)],
    ["Cost", shared, (it, run) => cost(run, it.costUsd)],
  ];
  const warnings = [
    ...differences(a.run, b.run),
    ...[a, b].flatMap(({ run, tries }, index) => {
      const planned = run.problems.length * run.repeats;
      const done = countedTries(tries).filter((it) => !isCutShort(it.ended)).length;
      return done < planned ? [`Run ${"AB"[index]} isn't finished: ${of(done, planned)} tries.`] : [];
    }),
    ...(untried.length ? [`Only problems that both runs have tried are counted, so not ${untried.join(", ")}.`] : []),
  ];
  const names = [a, b].map(({ run }, index) => `${"AB"[index]}: ${line(run.connection.name)}`);
  const solvable = new Set(solvableIn(a.run));
  const both = (it: Counts) =>
    it.tries ? `${of(it.solved, it.tries)}, ${of(it.passedChecked, it.tries)}` : "not run yet";
  return `${[
    "# Two benchmark runs",
    [a, b]
      .map(
        ({ run }, index) => `${names[index]}, started ${run.startedAt}${run.note ? `. Note: ${line(run.note)}` : ""}`,
      )
      .join("\n"),
    ...(warnings.length
      ? [["Read this first. The runs aren't alike:", ...warnings.map((it) => `- ${it}`)].join("\n")]
      : []),
    ...(shared.length
      ? [
          table([
            ["Measure", ...names],
            ...measures.map(([name, problems, write]) => [
              name,
              ...pair(
                problems.filter((it) => shared.includes(it)),
                write,
              ),
            ]),
          ]),
          ...neverSolved(a.run.problems.filter((it) => shared.includes(it.id))),
          "For each problem: solved, then passed every check Patina has.",
          table([
            ["Problem", ...names],
            ...shared.map((id) => [solvable.has(id) ? id : `${id} (can't be solved)`, ...pair([id], both)]),
          ]),
          "A model gives a different answer each time, so a difference of one or two tries can be luck.",
        ]
      : ["The runs have tried no problem in common, so there is nothing to compare."]),
  ].join("\n\n")}\n`;
}
