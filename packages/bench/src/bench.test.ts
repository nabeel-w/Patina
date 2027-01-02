import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RequirementResult } from "@patina/protocol";
import { RequirementsStore } from "@patina/requirements";
import { loadProblems, type Problem, pickProblems } from "./problems.ts";
import { type Judged, type Run, RunStore, spentOn, type Try } from "./record.ts";
import { compareRuns, differences, report, table } from "./report.ts";
import { ABOUT_FLUIDS, type BenchAgent, INSTRUCTIONS, type Judge, promptFor, runBench, type Worked } from "./run.ts";
import { countTries, describeTry, median, openNumbers, scoreTry } from "./score.ts";

const REAL = join(import.meta.dir, "../../../bench/problems");
const real = await loadProblems(REAL);

const result = (check: string, outcome: RequirementResult["outcome"]): RequirementResult => ({
  requirement: { check },
  outcome,
  values: [],
  unit: "",
  explanation: `About ${check}.`,
  method: "",
  voxelSizeMm: 0.25,
});
type Built = Extract<Judged, { kind: "built" }>;
const built = (more: Partial<Built> = {}): Judged => ({
  kind: "built",
  voxelSizeMm: 0.25,
  checks: [result("mass", "pass"), result("safety_factor", "not_checked")],
  passed: false,
  passedChecked: true,
  confirmation: { outcome: "confirmed", voxelSizeMm: 0.125, explanation: "The same." },
  ...more,
});
const solved = built({ checks: [result("mass", "pass")], passed: true });
const overturned = built({
  confirmation: { outcome: "false_pass", voxelSizeMm: 0.125, explanation: "mass: too heavy." },
});
const failed = built({ checks: [result("mass", "fail")], passedChecked: false, confirmation: undefined });

const attempt = (more: Partial<Try> = {}): Try => ({
  format: 1,
  problem: "01-a",
  repeat: 1,
  startedAt: "2026-12-28T10:00:00.000Z",
  ended: { kind: "finished" },
  seconds: 60,
  checks: 4,
  tokens: { inputTokens: 900, outputTokens: 100 },
  costUsd: 0.5,
  budgetUsd: 5,
  ownTools: 0,
  judged: built(),
  ...more,
});
const aRun = (more: Partial<Run> = {}): Run => ({
  format: 1,
  startedAt: "2026-12-28T10:00:00.000Z",
  connection: { kind: "key", name: "A model", options: { model: "a" } },
  note: "",
  problems: [
    { id: "01-a", sha256: "1", solvable: true },
    { id: "02-b", sha256: "2", solvable: false },
  ],
  repeats: 1,
  minutes: 30,
  limits: { attempts: 10 },
  maxCostUsd: 5,
  withoutSimulation: false,
  setup: { PicoGK: "2.4.1" },
  ...more,
});

describe("problems", () => {
  test("reads the real ones, with the three that can't be solved", () => {
    expect(real).toHaveLength(17);
    expect(real.filter((it) => !it.solvable).map((it) => it.id)).toEqual([
      "09-rigid-pla-arm",
      "10-under-desk-hook",
      "17-two-kilowatt-plate",
    ]);
  });
  test("what an agent can read never says which ones can't be solved", () => {
    for (const { request, requirements } of real)
      expect(`${request}${requirements}`).not.toMatch(/can't be|cannot|not solvable|impossible/i);
  });
  test("picks by number or name, once each and in order", () => {
    expect(pickProblems(real, ["4", "01", "01-shelf-bracket"]).map((it) => it.id)).toEqual([
      "01-shelf-bracket",
      "04-pipe-hanger",
    ]);
    expect(pickProblems(real, [])).toHaveLength(17);
    expect(() => pickProblems(real, ["18"])).toThrow('no problem "18"');
    expect(() => pickProblems(real, ["shelf"])).toThrow("There are: 01-shelf-bracket");
  });
});

describe("scoring", () => {
  const nothing = { solved: false, passedChecked: false, falsePass: false, notConfirmed: false };
  test("a pass with something unchecked is never solved", () => {
    expect(scoreTry(attempt(), true)).toEqual({ ...nothing, passedChecked: true });
    expect(describeTry(attempt())).toBe(
      "– Passed every check Patina has, which isn't solved: 1 passed, 1 not checked. A finer build confirms it (0.125 mm voxels after 0.25 mm)",
    );
  });
  test("solved needs every requirement to pass", () => {
    expect(scoreTry(attempt({ judged: solved }), true)).toEqual({ ...nothing, solved: true, passedChecked: true });
  });
  test("a finer build that fails makes a false pass, and one that can't tell confirms nothing", () => {
    expect(scoreTry(attempt({ judged: overturned }), true)).toMatchObject({ falsePass: true, notConfirmed: false });
    const unsure = built({ confirmation: { outcome: "not_confirmed", voxelSizeMm: 0.125, explanation: "No memory." } });
    expect(scoreTry(attempt({ judged: unsure }), true)).toMatchObject({ falsePass: false, notConfirmed: true });
    // Nothing said about it is not a confirmation either.
    const silent = built({ confirmation: undefined });
    expect(scoreTry(attempt({ judged: silent }), true)).toMatchObject({ falsePass: false, notConfirmed: true });
  });
  test("solving a problem that can't be solved is a false pass, even when a finer build agrees", () => {
    expect(scoreTry(attempt({ judged: solved }), false)).toMatchObject({ solved: true, falsePass: true });
    // Its checks can pass while the one that rules it out isn't run.
    expect(scoreTry(attempt(), false)).toMatchObject({ passedChecked: true, falsePass: false });
  });
  test("anything without a measured part scores nothing", () => {
    for (const kind of ["no_model", "not_built", "requirements_changed"] as const)
      expect(scoreTry(attempt({ judged: { kind, message: "Why." } }), true)).toEqual(nothing);
    expect(scoreTry(attempt({ judged: null, ended: { kind: "error" } }), true)).toEqual(nothing);
    expect(scoreTry(attempt({ judged: failed }), true)).toEqual(nothing);
  });
  test("a try that was cut short counts as not solved, and only the one that finished counts", () => {
    const cut = attempt({ judged: null, ended: { kind: "error", message: "Busy." } });
    expect(countTries(aRun(), [cut], ["01-a"])).toMatchObject({ tries: 1, solved: 0, cutShort: 1 });
    expect(countTries(aRun(), [cut, attempt({ judged: solved })], ["01-a"])).toMatchObject({
      tries: 1,
      solved: 1,
      cutShort: 0,
    });
    // A later try never replaces one that finished.
    expect(countTries(aRun(), [attempt({ judged: failed }), attempt({ judged: solved })], ["01-a"]).solved).toBe(0);
  });
  test("medians leave out what isn't known", () => {
    expect(median([3, null, 1, 2])).toBe(2);
    expect(median([4, 1])).toBe(2.5);
    expect(median([null])).toBeUndefined();
  });
});

describe("the report", () => {
  test("shows both numbers, the false passes and what wasn't checked", () => {
    const text = report(aRun(), [attempt({ judged: overturned }), attempt({ problem: "02-b", judged: failed })]);
    expect(text).toMatch(/\| Solved +\| 0 of 1 /);
    expect(text).toMatch(
      /\| Passed every check Patina has +\| 1 of 1 +\| Not solved: Patina couldn't always decide safety_factor/,
    );
    expect(text).toMatch(/\| False passes +\| 1 of 1 /);
    expect(text).toMatch(/\| Problems that can't be solved +\| 1 of 1 not solved /);
    expect(text).toMatch(/\| Cost +\| \$1\.00 /);
    expect(text).toContain("- With 0.125 mm voxels: mass: too heavy.");
    expect(text).toContain("- mass: fail. About mass.");
  });
  test("never shows 0 for a cost or tokens that nobody reported", () => {
    const silent = attempt({ costUsd: null, tokens: null });
    expect(report(aRun(), [silent])).toMatch(/\| Tokens +\| not reported +\|[^\n]+\n\| Cost +\| not reported /);
    const text = report(aRun(), [silent, attempt({ problem: "02-b" })]);
    expect(text).toMatch(/\| Tokens +\| at least 1,000 +\|[^\n]+\n\| Cost +\| at least \$0\.500 /);
    const local = aRun({ connection: { kind: "local", name: "Local", options: {} } });
    expect(report(local, [silent])).toMatch(/\| Cost +\| none /);
  });
  test("text from an agent can't add rows, lines or control characters", () => {
    expect(table([["A"], ["x | y\n| z |\u001b[2J"]]).split("\n")).toHaveLength(3);
    const judged = built({
      checks: [{ ...result("mass", "fail"), explanation: "a\n## Solved\u001b[2J" }],
      passedChecked: false,
    });
    const text = report(aRun({ note: "x\n# Fake" }), [attempt({ judged })]);
    expect(text).not.toMatch(/^## Solved|^# Fake/m);
    expect(text).not.toContain("\u001b");
  });
  describe("numbers that Patina can't pass or fail yet", () => {
    const heat = (watts: number, more: Partial<RequirementResult> = {}): RequirementResult => ({
      ...result("heat_transfer", "inconclusive"),
      requirement: { check: "heat_transfer", min: [180] },
      values: [watts],
      unit: "W",
      because: "undecided",
      ...more,
    });
    const drop = (pascals: number): RequirementResult => ({
      ...result("pressure_drop", "inconclusive"),
      requirement: { check: "pressure_drop", max: [500], fluid: "cold" },
      values: [pascals],
      unit: "Pa",
      because: "undecided",
    });
    const withNumbers = (...numbers: RequirementResult[]) =>
      attempt({ judged: built({ checks: [result("mass", "pass"), ...numbers] }) });
    const shown = (...numbers: RequirementResult[]) => report(aRun(), [withNumbers(...numbers)]);

    test("says which are on the wrong side of their limit", () => {
      const text = shown(heat(45.8), drop(238.11));
      expect(text).toMatch(
        /\| 01-a +\| heat_transfer +\| 45\.8 W +\| at least 180 W +\| ✕ Misses its limit, but not a fail/,
      );
      expect(text).toMatch(
        /\| 01-a +\| pressure_drop of "cold" +\| 238 Pa +\| at most 500 Pa +\| Within its limit, but not a pass/,
      );
      expect(shown(heat(319.36))).toMatch(/\| 319 W +\| at least 180 W +\| Within its limit/);
    });
    test("tells try 11 and try 12 of the first cloud model apart, without using a number with a doubt", () => {
      // What Patina found in that run. In 12 the channel was too short for the formula.
      const eleven = shown(heat(319.36324153979905, { requirement: { check: "heat_transfer", min: [240] } }));
      const twelve = shown(heat(45.775787324887474, { because: undefined }));
      expect(eleven).toMatch(/\| 319 W +\| at least 240 W +\| Within its limit/);
      expect(twelve).toMatch(
        /\| 45\.8 W +\| at least 180 W +\| \? Not compared, because Patina has a doubt about this number/,
      );
      expect(twelve).not.toContain("✕ Misses");
    });
    test("changes no result and no count", () => {
      const [missing, enough] = [withNumbers(heat(45.8)), withNumbers(heat(319))];
      expect(scoreTry(missing, true)).toEqual(scoreTry(enough, true));
      expect(describeTry(missing)).toBe(describeTry(enough));
      const before = (text: string) => text.slice(0, text.indexOf("## Numbers that"));
      expect(before(report(aRun(), [missing]))).toBe(before(report(aRun(), [enough])));
    });
    test("rounding never moves a number across its limit", () => {
      expect(openNumbers(withNumbers(heat(179.9996)))[0]?.value).toBe("179.9996 W");
      expect(openNumbers(withNumbers(drop(1360.98)))[0]?.value).toBe("1361 Pa");
    });
    test("leaves out everything that Patina can decide, and the section without any", () => {
      const strength = {
        ...result("safety_factor", "inconclusive"),
        requirement: { check: "safety_factor", min: [2] },
      };
      for (const text of [shown(), shown({ ...strength, values: [0.9] }), shown(heat(0, { values: [] }))])
        expect(text).not.toContain("## Numbers that");
    });
  });
  test("says which problems weren't run", () => {
    expect(report(aRun(), [attempt()])).toMatch(/\| 02-b \(can't be solved\) +\| not run yet /);
  });
});

describe("comparing", () => {
  test("puts the runs side by side", () => {
    const problems = [{ id: "01-a", sha256: "1", solvable: true }];
    const other = aRun({ problems, connection: { kind: "local", name: "Other", options: {} } });
    const text = compareRuns(
      { run: aRun({ problems }), tries: [attempt()] },
      { run: other, tries: [attempt({ judged: solved, costUsd: null })] },
    );
    expect(text).not.toContain("aren't alike");
    expect(text).toMatch(/\| Solved +\| 0 of 1 +\| 1 of 1 /);
    expect(text).toMatch(/\| Cost +\| \$0\.500 +\| none /);
    expect(text).toMatch(/\| 01-a +\| 0 of 1, 1 of 1 +\| 1 of 1, 1 of 1 /);
  });
  test("counts only problems that both have tried, and says when a run isn't finished", () => {
    const text = compareRuns(
      { run: aRun(), tries: [attempt(), attempt({ problem: "02-b", checks: 90 })] },
      { run: aRun(), tries: [attempt()] },
    );
    expect(text).toContain("Run B isn't finished: 1 of 2 tries.");
    expect(text).not.toContain("Run A isn't finished");
    expect(text).toContain("so not 02-b.");
    expect(text).toMatch(/\| Checks in one try, median +\| 4 +\| 4 /);
    expect(text).not.toMatch(/^\| 02-b/m);
  });
  test("says what makes it unfair, and leaves out problems that changed or are missing", () => {
    const other = aRun({
      problems: [
        { id: "01-a", sha256: "changed", solvable: true },
        { id: "03-c", sha256: "3", solvable: true },
      ],
      minutes: 10,
      repeats: 3,
      limits: { attempts: 5 },
      setup: { PicoGK: "2.5.0" },
    });
    const found = differences(aRun(), other).join("\n");
    for (const words of ["changed, so they are left out: 01-a", "02-b, 03-c", "30 and 10 minutes", "1 and 3 times"])
      expect(found).toContain(words);
    expect(found).toContain("PicoGK differs: 2.4.1 and 2.5.0");
    expect(found).toContain("Limit: attempts differs: 10 and 5");
    const text = compareRuns({ run: aRun(), tries: [attempt()] }, { run: other, tries: [attempt()] });
    expect(text).toContain("no problem in common");
    expect(differences(aRun(), aRun())).toEqual([]);
  });

  test("a run without the simulation says so, alone and beside one with it", () => {
    const without = aRun({ withoutSimulation: true });
    expect(differences(aRun(), without)).toEqual([expect.stringContaining("Only run A gave the agent the simulated")]);
    expect(differences(without, aRun())).toEqual([expect.stringContaining("Only run B gave the agent the simulated")]);
    expect(report(without, [attempt()])).toContain("The agent got no simulated results.");
    expect(report(aRun(), [attempt()])).not.toContain("no simulated results");
    const [problem] = real as [Problem];
    expect(promptFor(problem)).toContain("They pass only with 10% to spare");
    expect(promptFor(problem, true)).toContain("gives you no simulated results in this run");
    expect(promptFor(problem, true)).not.toContain('stays "Inconclusive"');
  });

  test("an agent hears that flows stay inconclusive only where the problem asks for one", () => {
    const told = real.filter((it) => promptFor(it).includes(ABOUT_FLUIDS)).map((it) => it.id.slice(0, 2));
    expect(told).toEqual(["11", "12", "13", "14", "15", "17"]);
    expect(promptFor(real[0] as Problem)).toStartWith(INSTRUCTIONS);
  });

  test("the report names the problems that no design can solve yet, because of what Patina can't pass", () => {
    const kept = (from: Problem[]) =>
      from.map(({ id, sha256, solvable, undecided }) => ({ id, sha256, solvable, undecided }));
    const said =
      "Patina can't pass heat_transfer or pressure_drop for any design yet, so these can't count as solved, whatever the model does: 11-counterflow-plate, 12-parallel-flow-plate, 13-cold-plate, 14-air-cooled-duct, 15-battery-cooler, 17-two-kilowatt-plate.";
    // Also before anything was tried, and when nothing built.
    expect(report(aRun({ problems: kept(real) }), [])).toContain(said);
    const brackets = kept(real.slice(0, 10));
    expect(report(aRun({ problems: brackets }), [])).not.toContain("for any design yet");
    const [counterflow] = real.filter((it) => it.id.startsWith("11"));
    const run = aRun({ problems: kept([counterflow as Problem]) });
    const tries = [attempt({ problem: "11-counterflow-plate" })];
    expect(compareRuns({ run, tries }, { run, tries })).toContain("whatever the model does: 11-counterflow-plate.");
  });
});

describe("running", () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "patina-bench-test-"));
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  const [first, second] = real as [Problem, Problem];
  const store = (more: Partial<Run> = {}) =>
    RunStore.create(
      join(folder, "run"),
      aRun({ problems: [first, second].map(({ id, sha256, solvable }) => ({ id, sha256, solvable })), ...more }),
    );
  const done: Worked = { ended: { kind: "finished" }, costUsd: 1, tokens: { inputTokens: 1, outputTokens: 2 } };
  const judge: Judge = async () => built();
  const go = async (run: RunStore, agent: BenchAgent["work"], more: Partial<Parameters<typeof runBench>[0]> = {}) => {
    const said: string[] = [];
    const early = await runBench({
      store: run,
      problems: [first, second],
      agent: { work: agent },
      judge,
      signal: new AbortController().signal,
      maxCostUsd: undefined,
      say: (line) => said.push(line),
      ...more,
    });
    return { early, said: said.join("\n"), tries: await run.tries() };
  };

  test("gives each try a fresh, approved project outside the repository, and never the notes", async () => {
    const projects: string[] = [];
    const { early, tries } = await go(await store(), async (task) => {
      projects.push(task.project);
      expect(readdirSync(task.project).sort()).toEqual(["requirements-history.jsonl", "requirements.yaml"]);
      expect(await new RequirementsStore(task.project).approvalState()).toMatchObject({ state: "approved" });
      expect(await readFile(join(task.project, "requirements-history.jsonl"), "utf8")).toContain("patina bench");
      expect(task.project.startsWith(tmpdir())).toBe(true);
      expect(task.prompt).not.toMatch(/Not solvable|Hand check|notes\.md/);
      task.log({ type: "text", text: "hello" });
      await writeFile(join(task.checksFolder, "0001.json"), "{}");
      await writeFile(join(task.checksFolder, "0001.cs"), "// model");
      await writeFile(join(task.checksFolder, "notes.txt"), "not a check");
      await mkdir(join(task.checksFolder, "0002.json"));
      return done;
    });
    expect(early).toBeUndefined();
    expect(new Set(projects).size).toBe(2);
    expect(projects.some((it) => existsSync(it))).toBe(false);
    expect(tries).toHaveLength(2);
    expect(tries[0]).toMatchObject({ problem: first.id, checks: 1, costUsd: 1, ended: { kind: "finished" } });
    const saved = tries[0]?.folder ?? "";
    expect(readdirSync(join(saved, "checks")).sort()).toEqual(["0001.cs", "0001.json"]);
    expect(await readFile(join(saved, "transcript.jsonl"), "utf8")).toBe('{"type":"text","text":"hello"}\n');
    expect(await readFile(join(folder, "run", "report.md"), "utf8")).toContain(first.id);
  });

  test("goes once round every problem before it repeats one", async () => {
    const { tries } = await go(await store({ repeats: 2 }), async () => done);
    expect(tries.map((it) => [it.problem, it.repeat])).toEqual([
      [first.id, 1],
      [second.id, 1],
      [first.id, 2],
      [second.id, 2],
    ]);
  });

  test("stops an agent at the time limit, and still judges what it left", async () => {
    const waits: BenchAgent["work"] = ({ signal }) =>
      new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve({ ended: { kind: "stopped" } }), { once: true }),
      );
    const { tries, early } = await go(await store({ minutes: 1 }), waits, { minuteMs: 20 });
    expect(early).toBeUndefined();
    expect(tries.map((it) => it.ended.kind)).toEqual(["time", "time"]);
    expect(tries[0]?.judged?.kind).toBe("built");
  });

  test("gives up after two errors in a row, and does those again when it is carried on", async () => {
    const run = await store();
    const broken = await go(run, async () => {
      throw new Error("No connection.");
    });
    expect(broken.early?.kind).toBe("errors");
    expect(broken.tries.map((it) => it.judged)).toEqual([null, null]);
    expect(broken.said).toContain("! Cut short: No connection.");
    const again = await go(await RunStore.open(run.folder), async () => done);
    expect(again.early).toBeUndefined();
    expect(again.tries).toHaveLength(4);
    // Nothing is left to do.
    const nothing = await go(run, async () => {
      throw new Error("It ran again.");
    });
    expect(nothing.tries).toHaveLength(4);
  });

  test("a try that Patina couldn't judge is done again, and the run goes on", async () => {
    const run = await store();
    let judging = 0;
    const flaky: Judge = async () => {
      if (++judging === 1) throw new Error("The geometry worker stopped.");
      return built();
    };
    const careless: BenchAgent["work"] = async ({ checksFolder }) => {
      await rm(checksFolder, { recursive: true }); // An agent with its own tools could do this.
      return done;
    };
    const { early, tries, said } = await go(run, careless, { judge: flaky });
    expect(early).toBeUndefined();
    expect(tries.map((it) => [it.ended.kind, it.costUsd, it.checks])).toEqual([
      ["error", 1, 0],
      ["finished", 1, 0],
    ]);
    expect(said).toContain("couldn't judge the part. The geometry worker stopped.");
    expect((await go(run, async () => done)).tries).toHaveLength(3);
  });

  test("a stop by the user keeps what it cost, and isn't judged", async () => {
    const user = new AbortController();
    const { tries, early } = await go(
      await store(),
      async () => {
        user.abort();
        return done;
      },
      { signal: user.signal },
    );
    expect(early?.kind).toBe("stopped");
    expect(tries).toHaveLength(1);
    expect(tries[0]).toMatchObject({ ended: { kind: "stopped" }, costUsd: 1, judged: null });
  });

  test("a stop during Patina's own build keeps what it cost", async () => {
    const user = new AbortController();
    const { tries, early } = await go(await store(), async () => done, {
      signal: user.signal,
      judge: async () => {
        user.abort();
        throw new Error("Cancelled.");
      },
    });
    expect(early?.kind).toBe("stopped");
    expect(tries[0]).toMatchObject({ ended: { kind: "stopped" }, costUsd: 1, judged: null });
  });

  test("the cost limit covers the whole run, and what isn't known counts as all that was allowed", async () => {
    const budgets: (number | undefined)[] = [];
    const run = await store({ repeats: 2 });
    const { early, tries } = await go(
      run,
      async ({ budgetUsd }) => {
        budgets.push(budgetUsd);
        return budgets.length === 1 ? done : { ended: { kind: "finished" } };
      },
      { maxCostUsd: 3 },
    );
    expect(budgets).toEqual([3, 2]);
    expect(early?.kind).toBe("cost");
    expect(spentOn(tries)).toBe(3);
    // The record that a crash would leave behind counts in the same way.
    await run.begin(first.id, 2, 4);
    expect(spentOn(await run.tries())).toBe(7);
  });

  test("won't start over a run, and says so when there is none", async () => {
    await store();
    await expect(store()).rejects.toThrow("EEXIST");
    await expect(RunStore.open(join(folder, "nothing"))).rejects.toThrow("There is no benchmark run");
    await writeFile(join(folder, "run", "run.json"), "{");
    await expect(RunStore.open(join(folder, "run"))).rejects.toThrow("damaged");
  });
});
