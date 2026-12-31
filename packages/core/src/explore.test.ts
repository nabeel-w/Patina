// Comparing shapes with a stand-in for the build: bars whose stiffness is their width times their thickness cubed. explore.e2e.ts
// uses the real worker.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askForShapes, WorkDone, WorkStage } from "@patina/app-protocol";
import type { FailureKind, Parameter, RequirementResult } from "@patina/protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import { readShapes, workFor } from "./app-work.ts";
import type { runBuild } from "./build.ts";
import { UsageError } from "./build.ts";
import { CONCEPTS, keepConcept, listConcepts, MOST_CONCEPTS, removeConcept } from "./concepts.ts";
import {
  describeExplored,
  EXPLORE_JOURNAL,
  type ExploreOptions,
  exploreShapes,
  PRESENT,
  PRESENT_NAME,
  parseExplore,
  shapesOf,
} from "./explore.ts";
import { keepLastBuild } from "./last-build.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";
import { PatinaError } from "./worker.ts";

let folder: string;
let project: ProjectVersions;
const REQUIREMENTS = [
  "material: pla-fdm",
  "loads: [{ name: press, region: free_end, force: [0, 0, -20], unit: N }]",
  "supports: [{ region: held_end, fixed: all }]",
  "requirements:",
  "  - { check: size, max: [100, 20, 20], unit: mm }",
  "  - { check: max_stress, max: 30, unit: MPa, load: press }",
  "  - { check: stiffness, min: 100, unit: N/mm, load: press }",
  "",
].join("\n");
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-explore-"));
  project = new ProjectVersions(folder);
  await mkdir(join(folder, "model"));
  await writeFile(join(folder, "model/Bar.cs"), "// solid\n");
  await writeFile(join(folder, "requirements.yaml"), REQUIREMENTS);
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const PARAMETERS: Parameter[] = [
  { name: "Thickness", label: "Thickness", unit: "mm", min: 4, max: 16, default: 8, value: 8 },
  { name: "Width", label: "Width", unit: "mm", min: 8, max: 18, default: 12, value: 12 },
];

interface Pretend {
  fails?: (model: string, values: number[]) => FailureKind | undefined;
  before?: (count: number) => void | Promise<void>;
}

/** By what the model's text says: solid, hollow (less mass and a little less stiff), or heavy (beaten everywhere). */
const KINDS: Record<string, { mass: number; stiff: number; least?: number }> = {
  solid: { mass: 1, stiff: 1 },
  hollow: { mass: 0.6, stiff: 0.8, least: 8 },
  heavy: { mass: 2, stiff: 0.9 },
};

function bars({ fails, before }: Pretend = {}) {
  const built: { model: string; values: number[]; voxelSizeMm: number }[] = [];
  const build: RunBuild = async (params) => {
    const model = readFileSync(params.modelPath, "utf8").replace(/[^a-z]/g, "");
    const values = PARAMETERS.map((it) => params.parameters[it.name] ?? it.default);
    built.push({ model, values, voxelSizeMm: params.voxelSizeMm });
    await before?.(built.length);
    const kind = fails?.(model, values);
    if (kind) throw new PatinaError({ message: "No part.", data: { kind } });
    const [thickness = 0, width = 0] = values;
    const { mass, stiff, least = 0 } = KINDS[model] as (typeof KINDS)[string];
    const { voxelSizeMm } = params;
    const numbers: Record<string, number[]> = {
      size: [100, width, thickness],
      max_stress: [thickness < least ? 60 : 10],
      stiffness: [(stiff * width * thickness ** 3) / 10],
    };
    const checks = (params.requirements?.list ?? []).map((requirement): RequirementResult => {
      const values = numbers[requirement.check] as number[];
      const isIn = values.every((it, k) => it <= (requirement.max?.[k] ?? 1e9) && it >= (requirement.min?.[k] ?? 0));
      return {
        requirement,
        values,
        unit: requirement.check === "stiffness" ? "N/mm" : requirement.check === "size" ? "mm" : "MPa",
        outcome: isIn ? "pass" : "fail",
        explanation: "It was measured.",
        method: "By hand",
        voxelSizeMm,
      };
    });
    const [stlPath, vdbPath] = [join(params.outputFolder, "part.stl"), join(params.outputFolder, "part.vdb")];
    await Promise.all([writeFile(stlPath, "surface"), writeFile(vdbPath, "voxels")]);
    return {
      result: {
        volumeMm3: 100 * width * thickness * mass,
        bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 100, y: width, z: thickness } },
        voxelSizeMm,
        parameters: PARAMETERS.map((it, k) => ({ ...it, value: values[k] as number })),
        vdbPath,
        stlPath,
        timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
        regions: [],
        checks,
        material: {
          id: "pla-fdm",
          name: "PLA",
          properties: [{ name: "density", value: 1.24, unit: "g/cm3", condition: "", source: "" }],
        },
        log: "",
      },
      versions: { protocolVersion: 1, workerVersion: "1", picogkVersion: "2", dotnetVersion: "10" },
    } as Awaited<ReturnType<RunBuild>>;
  };
  return { build, built };
}

/** Writes this model, builds it as an agent would, and keeps it. */
async function keep(kind: string, name = kind, values?: Record<string, number>) {
  await writeFile(join(folder, "model/Bar.cs"), `// ${kind}\n`);
  if (values) await writeFile(join(folder, "params.json"), JSON.stringify(values));
  await buildNow();
  return keepConcept(folder, { name, idea: `A ${kind} bar` });
}
async function buildNow() {
  const model = await project.currentModel();
  const outputFolder = await mkdtemp(join(folder, "out-"));
  const { result } = await bars().build({
    modelPath: model.path,
    outputFolder,
    voxelSizeMm: 0.5,
    parameters: await project.currentParameters(),
    limits: { timeSeconds: 1, memoryMb: 1 },
  });
  await keepLastBuild(folder, result, model.text, "check");
}

const run = async (
  build: RunBuild,
  options: Partial<ExploreOptions> = {},
  watching: Parameters<typeof exploreShapes>[4] = {},
  signal = new AbortController().signal,
) =>
  exploreShapes(
    project,
    {
      shapes: await shapesOf(project),
      trials: 90,
      minutes: 60,
      voxelSizeMm: 0.5,
      exactVoxelSize: false,
      again: false,
      ...options,
    },
    build,
    signal,
    watching,
  );

const files = (at = folder): string[] =>
  readdirSync(at)
    .flatMap((it) => (statSync(join(at, it)).isDirectory() ? files(join(at, it)) : [join(at, it)]))
    .filter((it) => !it.includes(EXPLORE_JOURNAL));

test("finds where each shape is better, and changes nothing in the project", async () => {
  await keep("hollow");
  await keep("heavy");
  await writeFile(join(folder, "model/Bar.cs"), "// solid\n");
  const before = files().map((it) => [it, readFileSync(it, "utf8")]);
  const { build, built } = bars();
  const found = await run(build);
  expect(files().map((it) => [it, readFileSync(it, "utf8")])).toEqual(before);
  expect(found.goal).toMatchObject({ check: "stiffness", unit: "N/mm", isMore: true, index: 2 });
  expect(found.goals.map((it) => it.check)).toEqual(["stiffness", "max_stress"]);
  expect(found.shapes.map((it) => [it.name, it.beaten])).toEqual([
    [PRESENT_NAME, false],
    ["hollow", false],
    ["heavy", true],
  ]);
  expect(found.tried.length).toBeLessThanOrEqual(90);
  // The present design is built from the project, and the others from what was kept.
  expect(new Set(built.map((it) => it.model))).toEqual(new Set(["solid", "hollow", "heavy"]));
  const best = found.best.map((number) => found.tried[number - 1] as (typeof found.tried)[number]);
  for (const [index, it] of best.entries()) {
    expect(it.good).toBe(true);
    const after = best[index + 1];
    if (after) {
      expect(after.volumeMm3).toBeGreaterThan(it.volumeMm3 as number);
      expect(after.goal).toBeGreaterThan(it.goal as number);
    }
  }
  // Only a solid bar gets as stiff as the thickest one, and only a hollow one is as light from 8 mm on.
  expect(best.at(-1)).toMatchObject({ shape: PRESENT, values: { Thickness: 16, Width: 18 } });
  expect(new Set(best.map((it) => it.shape))).toEqual(new Set([0, 1]));
  const text = describeExplored(found);
  expect(text).toContain("others beat it everywhere");
  expect(text).toContain("estimates with 0.5 mm voxels, not results");
  expect(text).not.toMatch(/\bpass(ed|es)?\b/i);
  expect(text).toMatch(/\d g {2,}/);
});

test("compares with what is asked for, and says so when nothing can be compared", async () => {
  const { build } = bars();
  const found = await run(build, { goal: { check: "max_stress" }, trials: 20 });
  expect(found.goal).toMatchObject({ check: "max_stress", isMore: false });
  await expect(run(build, { goal: { check: "deflection" } })).rejects.toThrow(
    "The requirements don't ask for deflection. They have stiffness, max_stress.",
  );
  await writeFile(
    join(folder, "requirements.yaml"),
    "requirements:\n  - { check: size, max: [100, 20, 20], unit: mm }\n",
  );
  await expect(run(build)).rejects.toThrow("no number that mass could be compared with");
});

test("goes on after a stop with the designs that it knows, and starts again when something changed", async () => {
  await keep("hollow");
  await writeFile(join(folder, "model/Bar.cs"), "// solid\n");
  const whole = await run(bars().build, { again: true });
  const controller = new AbortController();
  const first = bars({ before: (count) => (count === 30 ? controller.abort() : undefined) });
  const stopped = await run(first.build, { again: true }, {}, controller.signal);
  expect(stopped.ended).toBe("stopped");
  expect(stopped.tried.length).toBeGreaterThan(20);
  const second = bars();
  const rest = await run(second.build);
  expect(rest.tried).toEqual(whole.tried);
  // Both shapes are built again as they are, and nothing else twice.
  expect(second.built.length).toBeLessThanOrEqual(whole.tried.length - stopped.tried.length + 2);
  // Another model in the project says nothing about the shape that was kept.
  await writeFile(join(folder, "model/Bar.cs"), "// heavy\n");
  const changed = bars();
  await run(changed.build);
  const again = (model: string) => changed.built.filter((it) => it.model === model).length;
  expect(again("heavy")).toBeGreaterThan(10);
  expect(again("hollow")).toBeLessThan(10);
  // Another limit changes what is good, for all of them.
  await writeFile(join(folder, "requirements.yaml"), REQUIREMENTS.replace("min: 100", "min: 200"));
  const other = bars();
  await run(other.build);
  expect(other.built.filter((it) => it.model === "hollow").length).toBeGreaterThan(20);
});

test("stops when the requirements change while it runs", async () => {
  const { build } = bars({
    before: async (count) => {
      if (count === 5) await writeFile(join(folder, "requirements.yaml"), REQUIREMENTS.replace("min: 100", "min: 1"));
    },
  });
  await expect(run(build)).rejects.toThrow("changed during the search");
});

test("leaves out a shape that can't be built, and goes round sizes that can't", async () => {
  await keep("hollow");
  await keep("heavy");
  await writeFile(join(folder, "model/Bar.cs"), "// solid\n");
  const { build } = bars({
    fails: (model, [thickness = 0]) =>
      model === "heavy" ? "model_error" : model === "solid" && thickness > 14 ? "crashed" : undefined,
  });
  const found = await run(build);
  expect(found.shapes[2]).toMatchObject({ name: "heavy", tried: 0, problem: "No part." });
  expect(found.tried.some((it) => it.volumeMm3 === undefined && !it.good)).toBe(true);
  expect(found.best.length).toBeGreaterThan(3);
  expect(describeExplored(found)).toContain("heavy: left out, because it couldn't be built. No part.");
  await expect(run(bars({ fails: () => "model_error" }).build)).rejects.toThrow(
    "None of the shapes could be built. No part.",
  );
  // One that doesn't compile, as while an agent is writing it, or whose sizes don't fit, is no reason to leave the others.
  for (const kind of ["compile", "invalid_parameter"] as FailureKind[]) {
    const others = await run(bars({ fails: (shape) => (shape === "heavy" ? kind : undefined) }).build);
    expect(others.best.length).toBeGreaterThan(3);
    expect(describeExplored(others)).toContain("heavy: left out");
  }
  // Anything else is a real problem, not one of the sizes.
  await expect(run(bars({ fails: () => "sandbox" as FailureKind }).build)).rejects.toThrow("No part.");
});

test("says what is missing when no design is good enough", async () => {
  await writeFile(join(folder, "requirements.yaml"), REQUIREMENTS.replace("min: 100", "min: 100000"));
  const found = await run(bars().build, { trials: 20 });
  expect(found.best).toEqual([]);
  expect(describeExplored(found)).toContain('Most often it was because of stiffness for "press"');
});

test("stops early when no design of any shape has an answer", async () => {
  await keep("hollow");
  const { build, built } = bars();
  const found = await run(async (params) => {
    const it = await build(params);
    for (const check of it.result.checks)
      if (check.requirement.check === "max_stress")
        Object.assign(check, { outcome: "inconclusive", explanation: "It is beside a sharp corner." });
    return it;
  });
  expect(found.ended).toBe("unanswered");
  expect(built.length).toBeLessThan(30);
  expect(found.best).toEqual([]);
  // Their numbers are still there to look at.
  expect(found.tried.every((it) => !it.good && it.goal !== undefined)).toBe(true);
  expect(describeExplored(found)).toContain(
    'no design of any shape had an answer for max_stress for "press", so no size seems to help. For the first shape: It is beside a sharp corner.',
  );
});

test("stops when the time is over", async () => {
  let clock = 0;
  const found = await run(bars().build, { minutes: 1 }, { now: () => (clock += 5_000) });
  expect(found.ended).toBe("minutes");
  expect(found.tried.length).toBeLessThan(20);
});

test("a journal that somebody else wrote never decides more than what is tried next", async () => {
  await run(bars().build, { trials: 10 });
  const path = join(folder, EXPLORE_JOURNAL);
  const lines = (await readFile(path, "utf8")).split("\n").filter(Boolean);
  const entry = JSON.parse(lines[1] as string);
  await writeFile(path, [lines[0], JSON.stringify({ ...entry, margins: [] }), "{", '{"of":1}', ""].join("\n"));
  expect((await run(bars().build, { trials: 10 })).tried.every((it) => !it.good || it.goal !== undefined)).toBe(true);
  await rm(join(folder, ".patina/explore"), { recursive: true });
  await mkdir(join(folder, "elsewhere"));
  await symlink(join(folder, "elsewhere"), join(folder, ".patina/explore"));
  await expect(run(bars().build)).rejects.toThrow("is a link");
  expect(readdirSync(join(folder, "elsewhere"))).toEqual([]);
});

test("keeps a shape only as it was built last, and one name only once", async () => {
  const { concept } = await keep("hollow", "  Hollow\n bar ", { Width: 10 });
  expect(concept).toMatchObject({ id: 1, name: "Hollow bar", idea: "A hollow bar", modelFile: "Bar.cs" });
  expect(concept.parameters).toEqual([
    { name: "Thickness", value: 8, default: 8 },
    { name: "Width", value: 10, default: 12 },
  ]);
  await writeFile(join(folder, "params.json"), '{ "Width": 11 }');
  await expect(keepConcept(folder, { name: "other", idea: "" })).rejects.toThrow("changed since the last build");
  await writeFile(join(folder, "model/Bar.cs"), "// heavy\n");
  await expect(keepConcept(folder, { name: "other", idea: "" })).rejects.toThrow("changed since the last build");
  await expect(keepConcept(folder, { name: " \u001b[31m ", idea: "" })).rejects.toThrow();
  expect(await keep("heavy", "hollow BAR")).toMatchObject({ replaced: true, count: 1, concept: { id: 1 } });
  expect((await listConcepts(folder)).map((it) => it.model)).toEqual(["// heavy\n"]);
  for (let index = 2; index <= MOST_CONCEPTS; index++) await keep("solid", `shape ${index}`);
  await expect(keep("solid", "one more")).rejects.toThrow("which is the most");
  await removeConcept(folder, 3);
  expect((await keep("solid", "one more")).concept.id).toBe(3);
});

test("ignores shapes that are damaged, too large or links, and never writes over them", async () => {
  await mkdir(join(folder, CONCEPTS), { recursive: true });
  const good = { format: 1, name: "a", idea: "", keptAt: new Date().toISOString(), model: "", parameters: [] };
  await writeFile(join(folder, CONCEPTS, "1.json"), "{");
  await writeFile(join(folder, CONCEPTS, "2.json"), JSON.stringify({ ...good, modelFile: "../../x.cs" }));
  await writeFile(join(folder, "outside.json"), JSON.stringify({ ...good, modelFile: "Bar.cs" }));
  await symlink(join(folder, "outside.json"), join(folder, CONCEPTS, "3.json"));
  expect(await listConcepts(folder)).toEqual([]);
  expect((await keep("solid")).concept.id).toBe(4);
  expect(await readFile(join(folder, CONCEPTS, "1.json"), "utf8")).toBe("{");
  await rm(join(folder, CONCEPTS), { recursive: true });
  await symlink(folder, join(folder, CONCEPTS));
  await expect(listConcepts(folder)).rejects.toThrow("is a link");
});

test("using a shape keeps what was there, and never touches the requirements", async () => {
  const { concept } = await keep("hollow", "hollow", { Width: 10 });
  await writeFile(join(folder, "model/Bar.cs"), "// mine\n");
  await rm(join(folder, "model/Bar.cs"));
  await writeFile(join(folder, "model/Mine.cs"), "// mine\n");
  await writeFile(join(folder, "params.json"), '{ "Depth": 3 }');
  const { replacedIn } = await project.putDesign({
    ...concept,
    model: Buffer.from(concept.model),
    parameters: concept.parameters.map((it) => (it.name === "Thickness" ? { ...it, value: 9 } : it)),
  });
  expect(readdirSync(join(folder, "model"))).toEqual(["Bar.cs"]);
  expect(readFileSync(join(folder, "model/Bar.cs"), "utf8")).toBe("// hollow\n");
  expect(await project.currentParameters()).toEqual({ Thickness: 9, Width: 10 });
  expect(readFileSync(join(folder, replacedIn as string, "Mine.cs"), "utf8")).toBe("// mine\n");
  expect(readFileSync(join(folder, replacedIn as string, "params.json"), "utf8")).toBe('{ "Depth": 3 }');
  expect(readFileSync(join(folder, "requirements.yaml"), "utf8")).toBe(REQUIREMENTS);
  expect(existsSync(join(folder, "versions"))).toBe(false);
});

/** The window's work on this project, with each notice checked as the window would. */
function inWindow(build: RunBuild) {
  const stages: WorkStage[] = [];
  const ended: WorkDone[] = [];
  const work = workFor(
    folder,
    (line) => {
      const { method, params } = JSON.parse(line);
      if (method === "work.stage") stages.push(WorkStage.parse(params));
      else ended.push(WorkDone.parse(params));
    },
    build as unknown as typeof runBuild,
  );
  const done = async (id: number) => {
    for (;;) {
      const found = ended.find((it) => it.id === id);
      if (found) return found;
      await Bun.sleep(1);
    }
  };
  return { work, stages, done };
}
const approve = async () =>
  new RequirementsStore(folder).approveAsIs({
    approvedBy: "user",
    shownTextHash: hashText(await readFile(join(folder, "requirements.yaml"), "utf8")),
  });

test("in the window, a design is shown first, and only using it changes the project", async () => {
  await keep("hollow");
  await writeFile(join(folder, "model/Bar.cs"), "// solid\n");
  await writeFile(join(folder, "params.json"), '{ "Width": 13 }');
  await approve();
  const { work, stages, done } = inWindow(bars().build);
  const { shapes, about } = await readShapes(folder);
  expect(shapes).toEqual([
    { id: 0, name: PRESENT_NAME },
    { id: 1, name: "hollow", idea: "A hollow bar" },
  ]);
  const asked = { shapes: [0, 1], trials: 40, minutes: 10 };
  const found = await done(work.start("explore", {}, { explore: asked }));
  if (!found.ok || !found.explored) throw new Error(JSON.stringify(found));
  expect(found.explored.about).toBe(about);
  expect(stages.filter((it) => it.plot)).toHaveLength(1);
  const points = stages.flatMap((it) => it.point ?? []);
  expect(points.map((it) => it.number)).toEqual(points.map((_, index) => index + 1));
  for (const text of [found.text, ...stages.map((it) => it.text), ...points.map((it) => it.text)])
    expect(text).not.toMatch(/\bpass/i);

  expect(points[0]?.sizes[1]).toMatchObject({ name: "Width", label: "Width", unit: "mm" });
  const point = points.find((it) => it.shape === 1 && found.explored?.best.includes(it.number));
  if (!point) throw new Error("No hollow bar is among the best.");
  const before = files().map((it) => [it, readFileSync(it, "utf8")]);
  const shown = await done(work.start("show", {}, { point: point.number }));
  expect(shown).toMatchObject({ ok: true, text: expect.stringContaining("isn't in your project") });
  // Only the shown design's own folder is new, and the last build and check stay as they were.
  const own = join(".patina", "shown-design");
  expect(
    files()
      .filter((it) => !it.includes(own))
      .map((it) => [it, readFileSync(it, "utf8")]),
  ).toEqual(before);
  expect(existsSync(join(folder, own, ".patina", "last-build.stl"))).toBe(true);

  const used = await done(work.start("use", {}, { point: point.number }));
  expect(used.used).toBe(true);
  const said = used.ok ? used.text : used.problem;
  expect(said).toStartWith('"hollow" is in your project now.');
  expect(readFileSync(join(folder, "model/Bar.cs"), "utf8")).toBe("// hollow\n");
  const now = { Thickness: 8, Width: 12, ...(await project.currentParameters()) };
  expect(now).toEqual(Object.fromEntries(point.sizes.map((it) => [it.name, it.value])) as typeof now);
  const kept = /kept in (\S+)\.( |$)/.exec(said)?.[1] as string;
  expect(readFileSync(join(folder, kept, "Bar.cs"), "utf8")).toBe("// solid\n");
  expect(readFileSync(join(folder, kept, "params.json"), "utf8")).toBe('{ "Width": 13 }');
  expect(readFileSync(join(folder, "requirements.yaml"), "utf8")).toBe(REQUIREMENTS);

  // The design that was replaced is still one of the points, as it was.
  const old = points.find((it) => it.shape === 0);
  await done(work.start("use", {}, { point: old?.number as number }));
  expect(readFileSync(join(folder, "model/Bar.cs"), "utf8")).toBe("// solid\n");
});

test("in the window, the kept shapes stay when the present design can't be read", async () => {
  await keep("hollow");
  await writeFile(join(folder, "model/Bar.cs"), "// solid\n");
  await writeFile(join(folder, "params.json"), "{ half");
  await approve();
  const read = await readShapes(folder);
  expect(read.shapes.map((it) => it.id)).toEqual([1]);
  expect(read.problem).toContain("Your own design can't be compared.");
  const { work, done } = inWindow(bars().build);
  const explore = { shapes: [1], trials: 10, minutes: 10 };
  expect(await done(work.start("explore", {}, { explore }))).toMatchObject({ ok: true });
});

test("a file that can't be read takes no other shape's place", async () => {
  for (const name of ["a", "b", "c", "d", "e", "f", "g", "h"]) await keep("hollow", name);
  await writeFile(join(folder, ".patina/concepts/2.json"), "{ half");
  await keep("hollow", "ninth");
  expect((await readShapes(folder)).shapes.map((it) => it.name)).toContain("ninth");
});

test("in the window, other voxels are only tried once for the same shapes", async () => {
  await keep("hollow");
  await approve();
  const { build, built } = bars();
  const { work, done } = inWindow(async (params) => {
    const it = await build(params);
    // Never answered, whatever the voxels.
    for (const check of it.result.checks)
      if (check.requirement.check === "max_stress") Object.assign(check, { outcome: "inconclusive" });
    return it;
  });
  const fine = () => built.filter((it) => it.voxelSizeMm === 0.25).length;
  const explore = { shapes: [1], trials: 5, minutes: 10 };
  await done(work.start("explore", {}, { explore }));
  expect(fine()).toBe(1);
  const goal = { check: "max_stress", index: 1 };
  expect(await done(work.start("explore", {}, { explore: { ...explore, goal } }))).toMatchObject({ ok: true });
  expect(fine()).toBe(1);
  // Another limit is another comparison.
  await writeFile(join(folder, "requirements.yaml"), REQUIREMENTS.replace("min: 100", "min: 200"));
  await approve();
  await done(work.start("explore", {}, { explore }));
  expect(fine()).toBe(2);
});

test("in the window, nothing is compared, shown or used that the project no longer stands for", async () => {
  await keep("hollow");
  await writeFile(join(folder, "model/Bar.cs"), "// solid\n");
  const { work, done } = inWindow(bars().build);
  const explore = { shapes: [0, 1], trials: 10, minutes: 10 };
  expect(await done(work.start("explore", {}, { explore }))).toMatchObject({
    ok: false,
    problem: expect.stringContaining("isn't approved"),
  });
  await approve();
  expect(await done(work.start("explore", {}, { explore: { ...explore, shapes: [0, 7] } }))).toMatchObject({
    ok: false,
    problem: expect.stringContaining("isn't there any more"),
  });
  expect(await done(work.start("use", {}, { point: 1 }))).toMatchObject({ ok: false });
  expect(await done(work.start("explore", {}, { explore }))).toMatchObject({ ok: true });
  expect(await done(work.start("use", {}, { point: 999 }))).toMatchObject({ ok: false });
  await removeConcept(folder, 1);
  for (const kind of ["show", "use"] as const)
    expect(await done(work.start(kind, {}, { point: 1 }))).toMatchObject({
      ok: false,
      problem: expect.stringContaining("changed since this comparison"),
    });
  expect(readFileSync(join(folder, "model/Bar.cs"), "utf8")).toBe("// solid\n");
});

test("the present design isn't listed twice when it was kept, and moved sizes count for it", async () => {
  await keep("hollow");
  expect((await shapesOf(project)).map((it) => it.id)).toEqual([1]);
  await writeFile(join(folder, "model/Bar.cs"), "// solid\n");
  expect((await shapesOf(project, { Width: 17 }))[0]).toMatchObject({ id: PRESENT, parameters: { Width: 17 } });
});

test("asks an agent in words that name the number, the tool and the person's wishes", () => {
  const text = askForShapes(3, " No supports. ");
  for (const part of ["Make 3 shapes", "keep_concept", "What matters to me: No supports."])
    expect(text).toContain(part);
  expect(askForShapes(2, " ")).not.toContain("What matters");
});

test("reads the command, and refuses what makes no sense", () => {
  expect(parseExplore(["--project", folder, "--shape", "a", "--shape", "b", "--goal", "stiffness"])).toMatchObject({
    names: ["a", "b"],
    goal: { check: "stiffness" },
    trials: 150,
    minutes: 60,
    voxelSizeMm: 0.5,
    exactVoxelSize: false,
  });
  for (const args of [["--trials", "1"], ["--minutes", "0"], ["--voxel", "0"], ["--other"], ["--project", "/no/such"]])
    expect(() => parseExplore(["--project", folder, ...args])).toThrow(UsageError);
});
