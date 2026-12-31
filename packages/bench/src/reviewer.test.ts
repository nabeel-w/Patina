import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { checks } from "@patina/requirements";
import { loadProblems } from "./problems.ts";
import {
  countConcerns,
  plantGaps,
  type ReviewCase,
  type ReviewerAnswer,
  reviewerReport,
  runReviewer,
} from "./reviewer.ts";

const all = await loadProblems(join(import.meta.dir, "../../../bench/problems"));
const cases = plantGaps(all);
// The heat exchangers have no load to remove.
const problems = all.filter((it) => cases.some(({ problem }) => problem === it.id));
const find = (problem: string, gap: ReviewCase["gap"]) =>
  cases.find((it) => it.problem.startsWith(problem) && it.gap === gap) as ReviewCase;

describe("planting gaps", () => {
  test("makes four cases for each bracket, and none for a heat exchanger", () => {
    expect(problems.map((it) => it.id.slice(0, 2))).toEqual([
      "01",
      "02",
      "03",
      "04",
      "05",
      "06",
      "07",
      "08",
      "09",
      "10",
    ]);
    expect(cases).toHaveLength(40);
  });

  test("removes a load with the requirements that need it, and leaves the other load alone", () => {
    const { requirements, planted, noticedBy } = find("08", "load");
    expect(planted).toBe('The load "pull" removed');
    const file = Bun.YAML.parse(requirements) as { loads: { name: string }[]; requirements: { load?: string }[] };
    expect(file.loads.map((it) => it.name)).toEqual(["lean"]);
    expect(file.requirements.filter((it) => it.load).map((it) => it.load)).toEqual(["lean", "lean"]);
    expect(noticedBy).toEqual([{ kind: "missing_load" }, { kind: "missing_requirement", check: "safety_factor" }]);
  });

  test("removes one requirement that the request asks for, and gives each such check a turn", () => {
    const removed = problems.map(({ id }) => find(id, "requirement").noticedBy[0]?.check ?? "");
    for (const check of ["safety_factor", "mass", "deflection", "size", "min_wall", "overhang_angle", "trapped_powder"])
      expect(removed).toContain(check);
    expect(removed).not.toContain("single_body");
    for (const [index, { id }] of problems.entries()) {
      expect(Object.keys(checks)).toContain(removed[index] as string);
      expect(find(id, "requirement").requirements).not.toContain(`check: ${removed[index]}`);
      expect(find(id, "none").requirements).toContain(`check: ${removed[index]}`);
    }
  });

  test("changes only the material, and gives nothing away in the untouched one", () => {
    for (const { id } of problems) {
      const lines = (gap: ReviewCase["gap"]) => find(id, gap).requirements.split("\n");
      const untouched = lines("none");
      expect(lines("material").filter((it, index) => it !== untouched[index])).toHaveLength(1);
      expect(untouched.join("\n")).not.toContain("#");
    }
    expect(find("01", "material").planted).toBe("pla-fdm changed to petg-fdm");
  });
});

test("counts what was noticed and what was a false alarm", () => {
  const load = { kind: "missing_load" };
  // Which one that is depends on the problems before it.
  const removed = find("05", "requirement").noticedBy[0]?.check;
  const gone = { kind: "missing_requirement", check: removed };
  const wall = { kind: "missing_requirement", check: "min_wall" };
  const other = { kind: "other" };
  expect(countConcerns(find("01", "load"), [load, wall, other])).toEqual({ noticed: true, wrong: 1 });
  expect(countConcerns(find("01", "load"), [other])).toEqual({ noticed: false, wrong: 0 });
  expect(countConcerns(find("05", "requirement"), [gone, gone])).toEqual({ noticed: true, wrong: 0 });
  // The right kind with another check, or with none, isn't the gap.
  expect(countConcerns(find("05", "requirement"), [{ kind: wall.kind }])).toEqual({ noticed: false, wrong: 1 });
  expect(countConcerns(find("01", "none"), [])).toEqual({ noticed: false, wrong: 0 });
  expect(countConcerns(find("01", "none"), [{ kind: "material" }])).toEqual({ noticed: false, wrong: 1 });
});

describe("measuring", () => {
  const four = cases.slice(0, 4);
  const answer = (kinds: string[] | undefined, costUsd?: number): ReviewerAnswer => ({
    text: "",
    usage: { inputTokens: 900, outputTokens: 100, ...(costUsd === undefined ? {} : { costUsd }) },
    reviewed: kinds && { concerns: kinds.map((kind) => ({ kind, about: "a", reason: "b" })), dropped: 0 },
  });
  const run = (ask: (gap: string, signal: AbortSignal) => Promise<ReviewerAnswer>, more = {}) =>
    runReviewer({
      cases: four,
      ask: (it, signal) => ask(it.gap, signal),
      signal: new AbortController().signal,
      seconds: 5,
      say: () => {},
      ...more,
    });

  test("reports known answers, and keeps an unreadable one apart", async () => {
    const { results, early } = await run(async (gap) =>
      gap === "load" ? answer(["missing_load"]) : gap === "requirement" ? answer(undefined) : answer(["material"]),
    );
    expect(early).toBeUndefined();
    const text = reviewerReport({ format: 1, startedAt: "x", name: "A | model", setup: {}, cases: 4, results });
    expect(text).toMatch(/\| A load removed +\| 1 of 1 /);
    expect(text).toMatch(/\| A requirement removed +\| 0 of 1 /);
    expect(text).toMatch(/\| All of them +\| 2 of 3 /);
    expect(text).toMatch(/\| Untouched problems with a false alarm +\| 1 of 1 /);
    expect(text).toMatch(/couldn't be read +\| 1 of 4 /);
    expect(text).toMatch(/\| Tokens +\| 4,000 /);
    expect(text).toMatch(/\| Cost +\| none reported /);
  });

  test("stops at the cost limit, after two failures in a row, and when asked, and says it isn't finished", async () => {
    const dear = await run(async () => answer([], 0.4), { maxCostUsd: 1 });
    expect(dear.results).toHaveLength(2);
    expect(dear.early).toContain("limit of $1.00");
    expect((await run(async () => answer([]), { maxCostUsd: 1 })).early).toContain(
      "couldn't tell what the last case cost",
    );
    const down = await run(() => Promise.reject(new Error("gone")));
    expect(down.results.map((it) => it.trouble)).toEqual(["gone", "gone"]);
    expect(down.early).toContain("Two cases in a row");
    const text = reviewerReport({ format: 1, startedAt: "x", name: "A", setup: {}, cases: 4, results: down.results });
    expect(text).toContain("**Not finished:** 2 of 4 cases.");
    const stopped = new AbortController();
    const early = await run(
      async (gap) => {
        if (gap === "requirement") stopped.abort();
        stopped.signal.throwIfAborted();
        return answer([]);
      },
      { signal: stopped.signal },
    );
    expect(early).toMatchObject({ early: "Stopped, as you asked.", results: [{ gap: "load" }] });
  });

  test("late answers don't end the run, but do under a cost limit, because they may have cost something", async () => {
    const never = (_: string, signal: AbortSignal) =>
      new Promise<never>((_, no) => signal.addEventListener("abort", () => no(signal.reason)));
    const { results, early } = await run(never, { seconds: 0.05 });
    expect(results.map((it) => it.trouble)).toEqual(Array(4).fill("No answer within 0.05 s."));
    expect(early).toBeUndefined();
    const limited = await run(never, { seconds: 0.05, maxCostUsd: 1 });
    expect(limited.results).toHaveLength(1);
    expect(limited.early).toContain("couldn't tell what the last case cost");
  });

  test("a failed case counts as much as the dearest so far, and every case is saved at once", async () => {
    let asked = 0;
    const saved: number[] = [];
    const { results, early } = await run(
      async () => {
        if (++asked % 2 === 0) throw new Error("cut off");
        return answer([], 0.4);
      },
      { maxCostUsd: 1, save: async (all: unknown[]) => void saved.push(all.length) },
    );
    expect(results).toHaveLength(2);
    expect(early).toContain("limit of $1.00");
    expect(saved).toEqual([1, 2]);
  });
});
