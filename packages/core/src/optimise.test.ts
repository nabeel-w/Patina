// The optimiser with a stand-in for the build, a strip whose lightest sizes can be worked out by trying them all.
// optimise.e2e.ts uses the real worker.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FailureKind, Parameter, RequirementResult } from "@patina/protocol";
import { UsageError } from "./build.ts";
import {
  describeOptimised,
  holds,
  JOURNAL,
  marginOf,
  type OptimiseOptions,
  optimise,
  parseOptimise,
  quoted,
  spaceOf,
} from "./optimise.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";
import { PatinaError } from "./worker.ts";

let folder: string;
let project: ProjectVersions;
let said: string[];
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-optimise-"));
  project = new ProjectVersions(folder);
  said = [];
  await mkdir(join(folder, "model"));
  await writeFile(join(folder, "model/Strip.cs"), "// strip\n");
  await writeFile(
    join(folder, "requirements.yaml"),
    [
      "material: pla-fdm",
      "loads: [{ name: press, region: free_end, force: [0, 0, -20], unit: N }]",
      "supports: [{ region: held_end, fixed: all }]",
      "requirements:",
      "  - { check: deflection, max: 1, unit: mm, load: press, region: free_end }",
      "  - { check: size, max: [100, 14, 7], unit: mm }",
      "",
    ].join("\n"),
  );
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const PARAMETERS: Parameter[] = [
  { name: "Thickness", label: "Thickness", unit: "mm", min: 3, max: 8, default: 6, value: 6 },
  { name: "Width", label: "Width", unit: "mm", min: 8, max: 20, default: 12, value: 12 },
];
/** How far the end moves. */
const movement = (thickness: number, width: number) => 1200 / (width * thickness ** 3);

interface Pretend {
  parameters?: Parameter[];
  /** By how much larger voxels make the movement look smaller. */
  flattery?: number;
  /** Changes the results of a build. */
  change?: (checks: RequirementResult[], voxelSizeMm: number, values: number[]) => RequirementResult[];
  fails?: (values: number[]) => FailureKind | undefined;
  /** Before each build, with its number. */
  before?: (count: number) => void | Promise<void>;
}

/** Like the worker: a movement within 10% of its limit is inconclusive, and one with large voxels asks for smaller ones. */
function strip({ parameters = PARAMETERS, flattery = 1, change = (it) => it, fails, before }: Pretend = {}) {
  const built: { values: number[]; voxelSizeMm: number }[] = [];
  const build: RunBuild = async (params) => {
    const values = parameters.map((it) => params.parameters[it.name] ?? it.default);
    built.push({ values, voxelSizeMm: params.voxelSizeMm });
    await before?.(built.length);
    const kind = fails?.(values);
    if (kind) throw new PatinaError({ message: "No part.", data: { kind } });
    const [thickness = 0, width = 0] = values;
    const { voxelSizeMm } = params;
    const moves = movement(thickness, width) * (voxelSizeMm > 0.25 ? flattery : 1);
    const checks = (params.requirements?.list ?? []).map((requirement): RequirementResult => {
      const common = { requirement, unit: "mm", explanation: "It was measured.", method: "By hand", voxelSizeMm };
      if (requirement.check === "size") {
        const sizes = [100, width, thickness];
        return {
          ...common,
          values: sizes,
          outcome: sizes.every((it, k) => it <= (requirement.max?.[k] ?? 0)) ? "pass" : "fail",
        };
      }
      const outcome =
        moves > 1.1 ? "fail" : moves > 1 / 1.1 ? "inconclusive" : voxelSizeMm > 0.25 ? "inconclusive" : "pass";
      return {
        ...common,
        values: [moves],
        outcome,
        ...(outcome === "inconclusive" && moves > 1 / 1.1 ? { because: "close" as const } : {}),
        ...(outcome === "inconclusive" && moves <= 1 / 1.1 ? { finerVoxelSizeMm: 0.25 } : {}),
      };
    });
    const [stlPath, vdbPath] = [join(params.outputFolder, "part.stl"), join(params.outputFolder, "part.vdb")];
    await Promise.all([writeFile(stlPath, "surface"), writeFile(vdbPath, "voxels")]);
    return {
      result: {
        volumeMm3: 100 * width * thickness,
        bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 100, y: width, z: thickness } },
        voxelSizeMm,
        parameters: parameters.map((it, k) => ({ ...it, value: values[k] as number })),
        vdbPath,
        stlPath,
        timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
        regions: ["held_end", "free_end"].map((name) => ({
          name,
          areaMm2: width * thickness,
          bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 100, y: width, z: thickness } },
        })),
        checks: change(checks, voxelSizeMm, values),
        log: "",
      },
      versions: { protocolVersion: 1, workerVersion: "0.0.0", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" },
    };
  };
  return { build, built };
}

const OPTIONS: OptimiseOptions = {
  trials: 80,
  minutes: 60,
  limits: {},
  voxelSizeMm: 0.5,
  exactVoxelSize: false,
  again: false,
};
const run = (
  build: RunBuild,
  options: Partial<OptimiseOptions> = {},
  signal = new AbortController().signal,
  now?: () => number,
) => optimise(project, { ...OPTIONS, ...options }, build, (line) => said.push(line), signal, now ? { now } : {});

/** The volume of the lightest that passes, from trying all of the 275 designs. */
function lightest(isGood = (thickness: number, width: number) => movement(thickness, width) <= 1 / 1.1): number {
  let best = Number.POSITIVE_INFINITY;
  for (let thickness = 3; thickness <= 7; thickness += 0.5)
    for (let width = 8; width <= 14; width += 0.5)
      if (isGood(thickness, width)) best = Math.min(best, 100 * thickness * width);
  return best;
}

test("finds the lightest strip that keeps to its limits, and confirms it with fine voxels", async () => {
  const { build, built } = strip();
  const found = await run(build);
  expect(found.kind).toBe("confirmed");
  expect(found.volumeMm3).toEqual({ from: 7200, to: lightest() });
  expect(found.present).toEqual({ Thickness: 6, Width: 12 });
  expect(found.voxelSizeMm).toBe(0.25);
  expect(found.checks?.every((it) => it.outcome === "pass" && it.voxelSizeMm === 0.25)).toBe(true);
  // What it proposes was built in this run, with fine voxels.
  expect(built).toContainEqual({ values: Object.values(found.values ?? {}), voxelSizeMm: 0.25 });
  expect(built.filter((it) => it.voxelSizeMm === 0.5).length).toBeLessThanOrEqual(81);
});

test("writes nothing in the project but its own journal", async () => {
  await writeFile(join(folder, "params.json"), '{ "Width": 13 }\n');
  const files = () =>
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((it) => statSync(join(folder, it)).isFile())
      .map((it) => [it.replaceAll("\\", "/"), readFileSync(join(folder, it), "utf8")] as const);
  const before = files();
  expect((await run(strip().build)).kind).toBe("confirmed");
  expect(files().filter(([name]) => name !== JOURNAL.replaceAll("\\", "/"))).toEqual(before);
});

test("searches on when fine voxels show that larger ones flattered the design", async () => {
  const { build, built } = strip({ flattery: 0.9 });
  const found = await run(build);
  expect(found.kind).toBe("confirmed");
  const { Thickness = 0, Width = 0 } = found.values ?? {};
  expect(movement(Thickness, Width)).toBeLessThanOrEqual(1 / 1.1);
  expect(found.volumeMm3?.to).toBeLessThanOrEqual(lightest() * 1.05);
  // 3 designs in each of 3 rounds at most, and the present one.
  expect(built.filter((it) => it.voxelSizeMm === 0.25).length).toBeLessThanOrEqual(10);
});

test("proposes nothing when no design holds with fine voxels", async () => {
  const { build, built } = strip({ flattery: 0.1 });
  const found = await run(build, { limits: { Thickness: { min: 3, max: 4 } } });
  expect(found.kind).toBe("nothing");
  expect(found.values).toBeUndefined();
  expect(built.filter((it) => it.voxelSizeMm === 0.25).length).toBeLessThanOrEqual(10);
  expect(describeOptimised(found, folder)).toContain("Nothing lighter found");
});

test("says that nothing is lighter when the design is already the lightest", async () => {
  const [Thickness, Width] = [5.5, 8];
  expect(100 * Thickness * Width).toBe(lightest());
  await writeFile(join(folder, "params.json"), JSON.stringify({ Thickness, Width }));
  expect((await run(strip().build)).kind).toBe("nothing");
});

/** What the worker says of a check that no part can pass yet, when nobody doubts its number. */
const undecided = (checks: RequirementResult[]): RequirementResult[] =>
  checks.map((it) =>
    it.requirement.heated ? { ...it, outcome: "inconclusive", because: "undecided", finerVoxelSizeMm: undefined } : it,
  ) as RequirementResult[];

test("calls a design a candidate, never confirmed, while a requirement can't pass yet", async () => {
  const file = join(folder, "requirements.yaml");
  const heated = readFileSync(file, "utf8")
    .replace("unit: N }", "unit: N, stress_free: 20, stress_free_unit: degC }")
    .replace("requirements:", "heat: [{ region: held_end, temperature: 25, unit: degC }]\nrequirements:")
    .replace("pla-fdm", "alsi10mg-lpbf-as-built");
  await writeFile(file, heated);
  const { build } = strip({ change: undecided });
  const found = await run(build);
  expect(found.kind).toBe("candidate");
  // How much to spare isn't decided for these, so the limit itself counts.
  expect(found.volumeMm3?.to).toBe(lightest((thickness, width) => movement(thickness, width) <= 1));
  const text = describeOptimised(found, folder);
  expect(text).toContain("A candidate, not confirmed.");
  expect(text).toContain('can\'t pass or fail these for any part yet: deflection for "press"');
  expect(text).not.toContain("Confirmed");
});

test("keeps the lowest frequency up, also where larger voxels can't decide it", async () => {
  const file = join(folder, "requirements.yaml");
  const asked = readFileSync(file, "utf8")
    .replace(/loads: .*\n/, "carries: none\n")
    .replace(/ {2}- \{ check: deflection.*\n/, "  - { check: min_frequency, min: 100, unit: Hz }\n");
  await writeFile(file, asked);
  // A strip shakes faster the thicker it is, whatever its width.
  const hz = (thickness: number) => 21 * thickness;
  const change = (checks: RequirementResult[], voxelSizeMm: number, [thickness = 0]: number[]) =>
    checks.map((it): RequirementResult => {
      if (it.requirement.check !== "min_frequency") return it;
      const found = hz(thickness);
      const common = { requirement: it.requirement, unit: "Hz", explanation: "", method: "By hand", voxelSizeMm };
      if (voxelSizeMm > 0.25) return { ...common, values: [found], outcome: "inconclusive", dependsOnVoxels: true };
      return { ...common, values: [found], outcome: found >= 110 ? "pass" : found <= 90 ? "fail" : "inconclusive" };
    });
  const found = await run(strip({ change }).build);
  expect(found.kind).toBe("confirmed");
  expect(found.volumeMm3?.to).toBe(lightest((thickness) => hz(thickness) >= 110));
});

test("a run that was stopped goes on to the same answer, without building again what it knows", async () => {
  const whole = strip();
  const expected = await run(whole.build);
  for (const stopAt of [1, 2, 9, 30, whole.built.length]) {
    await rm(join(folder, ".patina"), { recursive: true, force: true });
    const controller = new AbortController();
    const first = strip({ before: (count) => (count === stopAt ? controller.abort() : undefined) });
    expect((await run(first.build, {}, controller.signal)).kind).toBe("stopped");
    const second = strip();
    const found = await run(second.build);
    expect({ stopAt, ...found }).toEqual({ stopAt, ...expected });
    const coarse = (it: typeof whole) => it.built.filter(({ voxelSizeMm }) => voxelSizeMm === 0.5).length;
    // The present design is built both times, and so is the one that was stopped.
    if (stopAt < coarse(whole)) expect(coarse(first) + coarse(second)).toBeLessThanOrEqual(coarse(whole) + 2);
  }
});

test("a line that was cut off is tried again", async () => {
  const expected = await run(strip().build);
  const path = join(folder, JOURNAL);
  await writeFile(path, readFileSync(path, "utf8").slice(0, 700));
  expect(await run(strip().build)).toEqual(expected);
});

test("nothing in a forged journal can be proposed without a fine build in the same run", async () => {
  await run(strip().build, { trials: 5 });
  const path = join(folder, JOURNAL);
  const [header] = readFileSync(path, "utf8").split("\n");
  const forged: string[] = [];
  for (let thickness = 3; thickness < 5; thickness += 0.5)
    for (let width = 8; width <= 10; width += 0.5)
      forged.push(JSON.stringify({ values: [thickness, width], objective: 1, margins: [-1, -1], outcome: "pass" }));
  await writeFile(path, `${[header, ...forged, "{}", '{"values":[4,8],"objective":-5,"margins":[]}'].join("\n")}\n`);
  const { build, built } = strip();
  const found = await run(build);
  if (found.values) {
    const { Thickness = 0, Width = 0 } = found.values;
    expect(movement(Thickness, Width)).toBeLessThanOrEqual(1 / 1.1);
    expect(built).toContainEqual({ values: [Thickness, Width], voxelSizeMm: 0.25 });
    // Nor may a volume come from it.
    expect(found.volumeMm3).toEqual({ from: 7200, to: 100 * Thickness * Width });
  }
  // Those that the journal called good were built, and didn't hold.
  expect(built.some((it) => it.voxelSizeMm === 0.25 && (it.values[0] ?? 9) < 5)).toBe(true);
});

test("a heavier design that a forged journal calls lighter isn't proposed", async () => {
  await run(strip().build, { trials: 2 });
  const path = join(folder, JOURNAL);
  const [header] = readFileSync(path, "utf8").split("\n");
  await writeFile(path, `${header}\n${JSON.stringify({ values: [6, 13], objective: 1, margins: [-1, -1] })}\n`);
  const found = await run(strip().build, { trials: 40 });
  expect(found.volumeMm3?.to ?? 0).toBeLessThan(7200);
});

test("proposes a heavier design when the present one isn't good enough, and says so", async () => {
  await writeFile(join(folder, "params.json"), '{ "Thickness": 4, "Width": 9 }\n');
  const found = await run(strip().build);
  expect(found).toMatchObject({ kind: "confirmed", presentHolds: false, volumeMm3: { from: 3600, to: lightest() } });
  const text = describeOptimised(found, folder);
  expect(text).toContain("3.60 → 4.40 cm³ (+22.2%)");
  expect(text).toContain("isn't good enough itself");
});

test("the present design is judged with fine voxels too, as good or as bad", async () => {
  const [thickness, width] = [5.5, 8];
  await writeFile(join(folder, "params.json"), JSON.stringify({ Thickness: thickness, Width: width }));
  const isIt = (values: number[]) => values[0] === thickness && values[1] === width;
  const doubt = (checks: RequirementResult[]) =>
    checks.map((it) =>
      it.requirement.check === "deflection"
        ? { ...it, outcome: "inconclusive" as const, because: "close" as const, values: [0.95] }
        : it,
    );
  // It only looked too weak with large voxels, so nothing heavier may be proposed.
  const good = strip({ change: (checks, size, values) => (size > 0.25 && isIt(values) ? doubt(checks) : checks) });
  expect((await run(good.build)).kind).toBe("nothing");
  // It only looked good with large ones, so a heavier one is.
  const bad = strip({ change: (checks, size, values) => (size <= 0.25 && isIt(values) ? doubt(checks) : checks) });
  const found = await run(bad.build, { again: true });
  expect(found).toMatchObject({ kind: "confirmed", presentHolds: false, volumeMm3: { from: 4400 } });
  expect(found.volumeMm3?.to).toBeGreaterThan(4400);
});

test("a present design that can't be built with fine voxels doesn't lose what was found", async () => {
  const { build } = strip();
  const tooLarge: RunBuild = (params) => {
    if (
      params.voxelSizeMm <= 0.25 &&
      (params.parameters.Thickness ?? 6) === 6 &&
      (params.parameters.Width ?? 12) === 12
    )
      throw new PatinaError({ message: "Too much memory.", data: { kind: "out_of_memory" } });
    return build(params);
  };
  const found = await run(tooLarge);
  expect(found).toMatchObject({ kind: "confirmed", volumeMm3: { from: 7200, to: lightest() } });
  // That says nothing against it.
  expect(found.presentHolds).toBeUndefined();
  expect(describeOptimised(found, folder)).toContain("it isn't known whether it is good enough itself");
  expect(describeOptimised(found, folder)).not.toContain("may be heavier");
});

test("nothing heavier is proposed because the present design couldn't be built with fine voxels", async () => {
  // Every lighter one is too weak, and heavier ones hold.
  const { build } = strip({
    change: (checks, _, [thickness = 0, width = 0]) =>
      thickness * width < 72
        ? checks.map((it) =>
            it.requirement.check === "deflection" ? { ...it, outcome: "fail" as const, values: [1.5] } : it,
          )
        : checks,
  });
  const tooLarge: RunBuild = (params) => {
    if (params.voxelSizeMm <= 0.25 && params.parameters.Thickness === 6 && params.parameters.Width === 12)
      throw new PatinaError({ message: "Too much memory.", data: { kind: "out_of_memory" } });
    return build(params);
  };
  const found = await run(tooLarge);
  expect(found.kind).toBe("nothing");
});

test("a present design that fine voxels turn down no longer counts as the best, even alone", async () => {
  await writeFile(join(folder, "params.json"), JSON.stringify({ Thickness: 5.5, Width: 8 }));
  // The only one that looks good with large voxels is the present one, and only until it is built with fine ones.
  const { build } = strip({
    change: (checks, size, [thickness = 0, width = 0]) =>
      checks.map((it) =>
        it.requirement.check !== "deflection" || (size > 0.25 && thickness === 5.5 && width === 8)
          ? it
          : { ...it, outcome: "fail" as const, values: [1.5] },
      ),
  });
  const found = await run(build, { trials: 40 });
  expect(found).toMatchObject({ kind: "nothing", ended: { why: "fell_short" } });
  expect(found.ended?.requirements.join()).toContain("deflection");
  expect(said.join("\n")).not.toContain("aren't lighter than the design as it is now");
});

test("says why nothing could be built with fine voxels", async () => {
  const { build } = strip();
  const tooLarge: RunBuild = (params) => {
    if (params.voxelSizeMm <= 0.25)
      throw new PatinaError({ message: "Too much memory.", data: { kind: "out_of_memory" } });
    return build(params);
  };
  expect((await run(tooLarge)).ended).toMatchObject({
    why: "fell_short",
    requirements: [],
    problem: "Too much memory.",
  });
});

test("a size that wasn't named stays when only those may change", async () => {
  const found = await run(strip().build, { onlyNamed: true, limits: { Width: { min: 8, max: 20 } } });
  expect(found.kind).toBe("confirmed");
  expect(found.values?.Thickness).toBe(6);
  expect(said.join("\n")).toContain("Thickness stays 6, because nobody said that it may change.");
});

test("a doubt that only fine voxels show in some designs doesn't rule out others with the same number", async () => {
  // Such as a stress beside a corner. Only the narrowest strips have it here.
  const { build } = strip({
    change: (checks, size, [, width]) =>
      size <= 0.25 && width === 8
        ? (checks.map((it) =>
            it.requirement.check === "deflection" ? { ...it, outcome: "inconclusive", because: undefined } : it,
          ) as RequirementResult[])
        : checks,
  });
  const found = await run(build);
  expect(found.kind).toBe("confirmed");
  expect(found.volumeMm3?.to).toBe(lightest((thickness, width) => width > 8 && movement(thickness, width) <= 1 / 1.1));
});

test("says that a design held but wasn't lighter, instead of blaming a requirement", async () => {
  // Lighter only with large voxels.
  const { build } = strip();
  const same: RunBuild = async (params) => {
    const built = await build(params);
    return params.voxelSizeMm > 0.25 ? built : { ...built, result: { ...built.result, volumeMm3: 7200 } };
  };
  expect((await run(same)).kind).toBe("nothing");
  expect(said.join("\n")).toContain("aren't lighter than the design as it is now");
  expect(said.join("\n")).not.toContain("None of the designs that looked good held");
});

test("limits that leave the present design out give the lightest inside them", async () => {
  const found = await run(strip().build, { limits: { Width: { min: 13, max: 14 }, Thickness: { min: 6.5, max: 7 } } });
  expect(found).toMatchObject({ kind: "confirmed", presentHolds: true, volumeMm3: { from: 7200, to: 8450 } });
  expect(describeOptimised(found, folder)).not.toContain("isn't good enough itself");
});

test("starts again after the model, the requirements or a limit changed, and with --again", async () => {
  await run(strip().build, { trials: 10 });
  const count = async (options: Partial<OptimiseOptions> = {}) => {
    const it = strip();
    await run(it.build, { trials: 10, ...options });
    return it.built.filter(({ voxelSizeMm }) => voxelSizeMm === 0.5).length;
  };
  expect(await count()).toBe(1);
  expect(await count({ again: true })).toBeGreaterThan(5);
  expect(await count({ limits: { Width: { min: 9, max: 12 } } })).toBeGreaterThan(5);
  // One that ran out of time may not any more.
  await writeFile(join(folder, "patina.yaml"), "limits: { time_seconds: 300 }\n");
  expect(await count({ limits: { Width: { min: 9, max: 12 } } })).toBeGreaterThan(5);
  await writeFile(join(folder, "model/Strip.cs"), "// another strip\n");
  expect(await count({ limits: { Width: { min: 9, max: 12 } } })).toBeGreaterThan(5);
  expect(said.some((it) => it.includes("changed since the last search"))).toBe(true);
});

test("stops when the model changes during the search", async () => {
  const { build } = strip({
    before: async (count) => {
      if (count === 4) await writeFile(join(folder, "model/Strip.cs"), "// changed\n");
    },
  });
  await expect(run(build)).rejects.toThrow("changed during the search");
});

test("goes round designs that can't be built, but stops at an error that no size can cause", async () => {
  const thin = strip({ fails: ([thickness = 0]) => (thickness < 5.5 ? "crashed" : undefined) });
  const found = await run(thin.build);
  expect(found.kind).toBe("confirmed");
  expect(found.values?.Thickness).toBeGreaterThanOrEqual(5.5);

  const broken = strip({ fails: ([thickness]) => (thickness === 6 ? undefined : "sandbox_unavailable") });
  await expect(run(broken.build, { again: true })).rejects.toThrow("No part.");
});

test("stops early when no design has an answer to a requirement, and says which", async () => {
  const { build, built } = strip({
    change: (checks) =>
      checks.map((it) =>
        it.requirement.check === "deflection"
          ? { ...it, outcome: "inconclusive", values: [0.1], because: undefined, finerVoxelSizeMm: undefined }
          : it,
      ) as RequirementResult[],
  });
  expect((await run(build)).kind).toBe("nothing");
  expect(built.length).toBeLessThan(25);
  expect(said.join("\n")).toContain('had an answer for deflection for "press" on free_end');
});

test("searches with fine voxels when the present design has no number with larger ones", async () => {
  const { build, built } = strip({
    change: (checks, voxelSizeMm) =>
      voxelSizeMm > 0.25
        ? (checks.map((it) =>
            it.requirement.check === "deflection"
              ? { ...it, outcome: "inconclusive", values: [], because: undefined, finerVoxelSizeMm: undefined }
              : it,
          ) as RequirementResult[])
        : checks,
  });
  expect((await run(build)).volumeMm3?.to).toBe(lightest());
  expect(built.filter((it) => it.voxelSizeMm === 0.5)).toHaveLength(1);
});

test("ends when the time is over, and says how to go on", async () => {
  let minutes = 0;
  const { build, built } = strip({
    before: () => {
      minutes++;
    },
  });
  await run(build, { minutes: 12 }, undefined, () => minutes * 60_000);
  expect(built.filter((it) => it.voxelSizeMm === 0.5).length).toBeLessThan(15);
});

test("refuses a journal that is a link", async () => {
  await mkdir(join(folder, ".patina/optimise"), { recursive: true });
  const other = join(folder, "precious.txt");
  await writeFile(other, "keep\n");
  await symlink(other, join(folder, JOURNAL));
  await expect(run(strip().build)).rejects.toThrow("is a link");
  expect(readFileSync(other, "utf8")).toBe("keep\n");
});

test("leaves a parameter without limits alone, unless the run gives them", () => {
  const free: Parameter = { name: "Ribs", label: "Ribs", default: 3, value: 3, whole: true };
  const only = spaceOf([...PARAMETERS, free], {}, 0.5);
  expect(only.names).toEqual(["Thickness", "Width"]);
  expect(only.fixed).toEqual([
    "Ribs stays 3, because the model gives it no limits. To search over it: --limit Ribs=<from>..<to>",
  ]);
  expect(spaceOf([free], { Ribs: { min: 1.5, max: 6.5 } }, 0.5).space).toEqual([{ min: 2, max: 6, start: 3, step: 1 }]);
  // Narrower limits for one run, which the present value may lie outside of.
  expect(spaceOf(PARAMETERS, { Width: { min: 14, max: 16 } }, 0.25).space[1]).toEqual({
    min: 14,
    max: 16,
    start: 14,
    step: 0.25,
  });
  expect(() => spaceOf(PARAMETERS, { Width: { min: 14, max: 30 } }, 0.5)).toThrow(UsageError);
  expect(() => spaceOf(PARAMETERS, { Height: { min: 1, max: 3 } }, 0.5)).toThrow("no parameter called");
  expect(spaceOf(PARAMETERS, { Width: { min: 12, max: 12 } }, 0.5)).toMatchObject({
    names: ["Thickness"],
    fixed: ["Width stays 12, because its limits leave no other value."],
  });
  expect(() => spaceOf(PARAMETERS, { Width: { min: 10, max: 10 } }, 0.5)).toThrow("use 12..12");
  // Only one whole number, and it isn't the present one, or none at all.
  expect(() => spaceOf([free], { Ribs: { min: 3.5, max: 4.5 } }, 0.5)).toThrow("use 3..3");
  expect(() => spaceOf([free], { Ribs: { min: 3.2, max: 3.8 } }, 0.5)).toThrow("use 3..3");
  // The smallest whole number above 3.2 is the present one, but it isn't inside the limits either.
  expect(() => spaceOf([{ ...free, value: 4 }], { Ribs: { min: 3.2, max: 3.8 } }, 0.5)).toThrow("use 4..4");
  // An angle has no voxels to go by.
  expect(
    spaceOf([{ name: "Lean", label: "Lean", unit: "deg", min: 0, max: 45, default: 10, value: 10 }], {}, 0.5).space[0]
      ?.step,
  ).toBe(0.5);
});

test("says so when there is nothing to search over", async () => {
  const { build } = strip({ parameters: PARAMETERS.map(({ min: _, max: __, ...it }) => it) });
  await expect(run(build)).rejects.toThrow("nothing to search over");
});

const RESULT: RequirementResult = {
  requirement: { check: "deflection", max: [1], load: "press" },
  outcome: "pass",
  values: [0.5],
  unit: "mm",
  explanation: "",
  method: "",
  voxelSizeMm: 0.25,
};
const result = (changes: Partial<RequirementResult>): RequirementResult => ({ ...RESULT, ...changes });

test("a result is good enough to try with fine voxels only if they could make it hold", () => {
  expect(marginOf(RESULT)).toBeCloseTo(0.5 - 1 / 1.1, 9);
  expect(marginOf(result({ values: [] }))).toBeLessThan(0);
  expect(marginOf(result({ outcome: "fail", values: [1.5] }))).toBeGreaterThan(0.4);
  expect(marginOf(result({ outcome: "fail", values: [] }))).toBe(1);
  expect(marginOf(result({ outcome: "not_checked", values: [] }))).toBe(2);
  expect(marginOf(result({ outcome: "inconclusive" }))).toBe(2);
  expect(marginOf(result({ outcome: "inconclusive", dependsOnVoxels: true }))).toBeLessThan(0);
  expect(marginOf(result({ outcome: "inconclusive", dependsOnVoxels: true, values: [1.2] }))).toBeGreaterThan(0.2);
  expect(marginOf(result({ outcome: "inconclusive", dependsOnVoxels: true, values: [] }))).toBe(2);
  expect(marginOf(result({ outcome: "inconclusive", because: "close", values: [0.95] }))).toBeGreaterThan(0);
  expect(marginOf(result({ outcome: "inconclusive", finerVoxelSizeMm: 0.1 }))).toBeLessThan(0);
  expect(marginOf(result({ outcome: "inconclusive", finerVoxelSizeMm: 0.1, values: [] }))).toBe(0);
  // The angle of strips that are narrow enough to print, which smaller voxels can show.
  const overhang = { check: "overhang_angle", min: [45] };
  expect(marginOf(result({ outcome: "inconclusive", finerVoxelSizeMm: 0.1, values: [9], requirement: overhang }))).toBe(
    0,
  );
  expect(marginOf(result({ outcome: "inconclusive", finerVoxelSizeMm: 0.1, values: [2] }))).toBeGreaterThan(1);
});

test("only passes, and numbers that can't pass for any part, hold", () => {
  expect(holds([])).toBe(false);
  expect(holds([RESULT])).toBe(true);
  expect(holds([result({ voxelSizeMm: 0.5 })])).toBe(false);
  expect(holds([result({ outcome: "inconclusive", dependsOnVoxels: true })])).toBe(false);
  for (const outcome of ["fail", "inconclusive", "not_checked"] as const)
    expect(holds([RESULT, result({ outcome })])).toBe(false);
  const open = { outcome: "inconclusive", because: "undecided" } as const;
  const heated = { ...RESULT.requirement, heated: true };
  expect(holds([result({ ...open, requirement: heated })])).toBe(true);
  // The same words on a requirement that can pass, a number over the limit, no number, and a number with a doubt.
  expect(holds([result(open)])).toBe(false);
  expect(holds([result({ ...open, requirement: heated, values: [1.01] })])).toBe(false);
  expect(holds([result({ ...open, requirement: heated, values: [] })])).toBe(false);
  expect(holds([result({ outcome: "inconclusive", requirement: heated })])).toBe(false);
});

test("reads the command", () => {
  const read = (...args: string[]) => parseOptimise([...args, "--project", folder]);
  expect(read()).toEqual({ ...OPTIONS, project: folder, trials: 100 });
  expect(
    read(
      "--trials",
      "30",
      "--minutes",
      "0.5",
      "--voxel",
      "0.25",
      "--again",
      "--limit",
      "Lean=-10..5.5",
      "--limit",
      "Width=8..12",
    ),
  ).toEqual({
    project: folder,
    trials: 30,
    minutes: 0.5,
    voxelSizeMm: 0.25,
    exactVoxelSize: true,
    again: true,
    limits: { Lean: { min: -10, max: 5.5 }, Width: { min: 8, max: 12 } },
  });
  for (const wrong of [
    ["--trials", "1"],
    ["--trials", "2.5"],
    ["--minutes", "0"],
    ["--voxel", "0"],
    ["--limit", "Width"],
    ["--limit", "Width=10"],
    ["--limit", "Width=a..b"],
    ["--limit", "Width=9..8"],
    ["--limit", "Width=1..2", "--limit", "Width=1..3"],
    ["--what"],
    ["more"],
  ])
    expect(() => read(...wrong)).toThrow(UsageError);
});

test("a project's folder can't add anything to the command that is pasted", () => {
  expect(quoted("/work/it's $(rm -rf x) `y`", false)).toBe("'/work/it'\\''s $(rm -rf x) `y`'");
  expect(quoted("C:\\work\\my part & more's", true)).toBe('"C:\\work\\my part & more\'s"');
  // PowerShell reads these inside double quotes too, and the older command line reads %…% and knows no single quotes.
  for (const name of ["$(calc)", "`calc", "%PATH%", "a\u201d; calc", "!x!", "\\"])
    expect(quoted(`C:\\work\\${name}`, true)).toBeUndefined();
});

test("gives the command that saves what it found, with only the values that change", async () => {
  await writeFile(join(folder, "params.json"), '{ "Thickness": 5.5 }\n');
  const found = await run(strip().build);
  const text = describeOptimised(found, folder);
  expect(text).toContain("Confirmed with 0.25 mm voxels. It isn't a result until you save it:");
  expect(text).toContain(`patina save --voxel 0.25 --param Width=8 --project ${quoted(folder)}`);
  expect(text).toMatch(/Width +12 → 8/);
  expect(text).not.toMatch(/Thickness +5/);
  expect(existsSync(join(folder, "versions"))).toBe(false);
});
