import { expect, test } from "bun:test";
import type { BuildResult, FailureKind, Outcome, RequirementResult } from "@patina/protocol";
import { type Again, buildUntilSure, MOST_REBUILDS, nextVoxelSize, Untrusted } from "./refine.ts";
import { PatinaError } from "./worker.ts";

const found = (outcome: Outcome, finerVoxelSizeMm?: number, check = "min_wall"): RequirementResult => ({
  requirement: { check },
  outcome,
  values: [],
  unit: "mm",
  explanation: "",
  method: "measured",
  voxelSizeMm: 0.5,
  ...(finerVoxelSizeMm === undefined ? {} : { finerVoxelSizeMm }),
});

/** Runs the builds with these checks for each voxel size. Each build takes `seconds` on a clock that only they move. */
async function run(
  checksAt: (size: number) => RequirementResult[],
  { seconds = 10, limit = 120, refine = true, from = 0.5 } = {},
) {
  let clock = 0;
  const builds: { size: number; time: number; again?: Again | undefined }[] = [];
  const said: string[] = [];
  const result = await buildUntilSure(
    async (size, time, again) => {
      builds.push({ size, time, again });
      clock += seconds;
      return { result: { voxelSizeMm: size, checks: checksAt(size) } as BuildResult };
    },
    { voxelSizeMm: from, timeSeconds: limit, say: refine ? (message) => void said.push(message) : undefined },
    () => clock,
  );
  return { builds, said, size: result.result.voxelSizeMm, sizes: builds.map((it) => it.size) };
}

test.each([
  ["everything passed", [found("pass")]],
  ["nothing was checked", []],
  ["smaller voxels wouldn't help, as for a sharp edge", [found("inconclusive"), found("pass")]],
  ["there is no check", [found("not_checked")]],
  ["something failed, so the design has to change", [found("inconclusive", 0.25), found("fail")]],
  ["the suggested size isn't smaller", [found("inconclusive", 0.5), found("inconclusive", 0)]],
  ["it isn't inconclusive", [found("pass", 0.25)]],
])("builds once when %s", async (_, checks) => {
  expect(nextVoxelSize(checks, 0.5)).toBeUndefined();
  expect(await run(() => checks)).toMatchObject({ sizes: [0.5], said: [] });
});

test("chooses a size that settles the most without going too far at once", () => {
  const next = (...sizes: number[]) =>
    nextVoxelSize(
      sizes.map((size) => found("inconclusive", size)),
      0.5,
    );
  expect(next(0.466, 0.25)).toBe(0.25); // 0.466 mm would use up a rebuild for almost nothing.
  expect(next(0.25, 0.033)).toBe(0.25); // 0.033 mm may never fit, and must not keep the other from an answer.
  expect(next(0.2, 0.033)).toBe(0.2);
  expect(next(0.333, 0.2)).toBe(0.2); // A 1 mm wall and an overhang. After 0.333 mm, no rebuild would reach 0.1 mm.
  expect(next(0.25, 0.166)).toBe(0.25);
});

test("a finer part that can't be measured doesn't replace one that could", async () => {
  const damaged = { ...found("inconclusive"), method: "", explanation: "The surface has holes." };
  const { size, said } = await run((voxels) =>
    voxels > 0.25 ? [found("inconclusive", 0.25), found("pass")] : [damaged, damaged],
  );
  expect(size).toBe(0.5);
  expect(said.at(-1)).toContain(
    "so these are for 0.5 mm voxels. Nothing could be measured on that part. The surface has holes.",
  );
});

test("tries nearer sizes first, and stops when the checks are sure", async () => {
  const needs = (smaller: number) => (voxels: number) => [
    voxels > 0.25 ? found("inconclusive", 0.25) : found("pass"),
    voxels > smaller ? found("inconclusive", smaller) : found("pass"),
    found("inconclusive"),
  ];
  const { size, sizes, said } = await run(needs(0.15));
  expect(sizes).toEqual([0.5, 0.25, 0.15]);
  expect(size).toBe(0.15);
  expect(said).toEqual([
    "Building again with 0.25 mm voxels, because 0.5 mm is too large to be sure of min_wall.",
    "Building again with 0.15 mm voxels, because 0.25 mm is too large to be sure of min_wall.",
  ]);
  // 0.2 mm is near enough to settle both at once.
  expect((await run(needs(0.2))).sizes).toEqual([0.5, 0.2]);
});

test("says which checks need smaller voxels, and where", async () => {
  const at = (x: number, y: number, z: number) => ({ places: [{ atMm: { x, y, z }, radiusMm: 1 }] });
  const told = async (...checks: RequirementResult[]) =>
    (await run((voxels) => (voxels > 0.25 ? checks : [found("pass")]))).said[0];
  const unsure = (check: string) => found("inconclusive", 0.25, check);

  expect(
    await told({ ...unsure("overhang_angle"), ...at(2.4001, 10, -0.001) }, found("inconclusive", undefined, "mass")),
  ).toBe(
    "Building again with 0.25 mm voxels, because 0.5 mm is too large to be sure of overhang_angle, near (2.4, 10, 0) mm.",
  );
  expect(await told(unsure("min_wall"), { ...unsure("min_gap"), ...at(1, 2, 3) }, unsure("min_wall"))).toBe(
    "Building again with 0.25 mm voxels, because 0.5 mm is too large to be sure of min_wall and min_gap. For min_gap that is near (1, 2, 3) mm.",
  );
});

test("the simulation never gets finer than what was asked for, or than what a version needs to pass", async () => {
  const unsure = (voxels: number) => [found("inconclusive", voxels / 2)];
  const again = async (from: number) => (await run(unsure, { from })).builds.map((it) => it.again);
  // Only the last build can be told to simulate whatever the other checks need.
  const told = (largestSimulationVoxelMm: number) => [
    undefined,
    { largestSimulationVoxelMm, isLast: false },
    { largestSimulationVoxelMm, isLast: true },
  ];
  expect(await again(0.5)).toEqual(told(0.25));
  expect(await again(0.25)).toEqual(told(0.25));
  expect(await again(0.125)).toEqual(told(0.125));
});

test("a failure found with smaller voxels stands", async () => {
  const { size, sizes } = await run((voxels) => (voxels > 0.25 ? [found("inconclusive", 0.25)] : [found("fail", 0.1)]));
  expect(sizes).toEqual([0.5, 0.25]);
  expect(size).toBe(0.25);
});

test("gives up after a few builds, and says so", async () => {
  const { size, sizes, said } = await run((voxels) => [found("inconclusive", voxels / 2)]);
  expect(sizes).toEqual([0.5, 0.25, 0.125]);
  expect(sizes).toHaveLength(MOST_REBUILDS + 1);
  expect(size).toBe(0.125);
  expect(said.at(-1)).toContain("already built the part 3 times");
});

test("all builds share the time limit", async () => {
  const unsure = (voxels: number) => [found("inconclusive", voxels / 2)];
  const { builds } = await run(unsure, { seconds: 50 });
  expect(builds.map((it) => it.time)).toEqual([120, 70, 20]);

  const short = await run(unsure, { seconds: 119.5 });
  expect(short.sizes).toEqual([0.5]);
  expect(short.said).toHaveLength(1);
  expect(short.said[0]).toContain("time limit");
});

test("builds only once when nobody is told about it", async () => {
  expect((await run(() => [found("inconclusive", 0.25)], { refine: false })).sizes).toEqual([0.5]);
});

const failing = (kind: FailureKind, said: string[] = [], log?: string) =>
  buildUntilSure(
    async (size) => {
      if (size < 0.5) throw new PatinaError({ message: "It stopped.", data: { kind, ...(log ? { log } : {}) } });
      return { result: { voxelSizeMm: size, checks: [found("inconclusive", 0.25)] } as BuildResult };
    },
    { voxelSizeMm: 0.5, timeSeconds: 120, say: (message) => void said.push(message) },
  );

test.each([
  ["timed_out", "time limit"],
  ["out_of_memory", "more memory"],
  ["crashed", "It stopped."],
  ["model_error", "It stopped."],
] as const)("keeps the last finished part when a finer build ends with %s", async (kind, why) => {
  const said: string[] = [];
  const { result } = await failing(kind, said);
  expect(result).toMatchObject({ voxelSizeMm: 0.5, checks: [{ outcome: "inconclusive" }] });
  expect(said.at(-1)).toContain(why);
  expect(said.at(-1)).toContain("so these are for 0.5 mm voxels");
});

test("keeps the last finished part when the worker dies or the disk is full, and passes on what it says about size", async () => {
  const stops = async (error: PatinaError, signal?: AbortSignal) => {
    const said: string[] = [];
    const build = async (size: number) => {
      if (size < 0.5) throw error;
      return { result: { voxelSizeMm: size, checks: [found("inconclusive", 0.25)] } as BuildResult };
    };
    const { result } = await buildUntilSure(build, {
      voxelSizeMm: 0.5,
      timeSeconds: 120,
      say: (message) => void said.push(message),
      signal,
    });
    expect(result.voxelSizeMm).toBe(0.5);
    return said.at(-1);
  };
  const died = new PatinaError({ message: "The geometry worker stopped (exit code 137)." });
  expect(await stops(died)).toContain("exit code 137");
  const message = "The part is larger than the [MaxSize].";
  expect(await stops(new PatinaError({ message, data: { kind: "too_large" } }))).toContain(message);

  // Ctrl+C can end the worker too.
  await expect(stops(died, AbortSignal.abort())).rejects.toThrow("exit code 137");
  // Such as a requirement without a result, which means that none can be trusted.
  await expect(stops(new Untrusted({ message: "A mistake in Patina." }))).rejects.toThrow("A mistake");
});

test("a simulation that waited for a build which then failed is caught up on, with the last part", async () => {
  const strength = { ...found("inconclusive", undefined, "safety_factor"), method: "" };
  const overhang = (size: number) => found("inconclusive", size / 2, "overhang_angle");
  const tried = async (
    { again, seconds = 10, wall = "pass" }: { again?: FailureKind | undefined; seconds?: number; wall?: Outcome } = {},
    waits = strength,
  ) => {
    let clock = 0;
    const builds: [number, boolean][] = [];
    const said: string[] = [];
    // As an agent's check keeps it: only the last one counts.
    let stopped: unknown;
    const build = async (size: number, _: number, it?: Again) => {
      clock += seconds;
      builds.push([size, it?.isLast ?? false]);
      if (size < 0.125) throw new PatinaError({ message: "It stopped.", data: { kind: "out_of_memory" } });
      if (it?.isLast && again) throw new PatinaError({ message: "It stopped.", data: { kind: again } });
      const answer = it?.isLast ? { ...strength, method: "simulated", values: [3] } : waits;
      return {
        result: {
          voxelSizeMm: size,
          checks: [overhang(size), answer, found(it?.isLast ? wall : "pass")],
        } as BuildResult,
      };
    };
    const say = (message: string, why?: unknown) => {
      said.push(message);
      stopped = why;
    };
    const { result } = await buildUntilSure(build, { voxelSizeMm: 0.25, timeSeconds: 120, say }, () => clock);
    return { builds, said, stopped, size: result.voxelSizeMm, values: result.checks[1]?.values };
  };
  const first: [number, boolean][] = [
    [0.25, false],
    [0.125, false],
    [0.0625, true],
  ];
  const it = await tried();
  expect(it).toMatchObject({ builds: [...first, [0.125, true]], size: 0.125, values: [3] });
  expect(it.said.at(-1)).toBe("Building again with 0.125 mm voxels, because the simulation had waited for that build.");
  // An agent still hears that the smaller voxels didn't work.
  expect(it.stopped).toEqual({ why: "memory", voxelSizeMm: 0.0625 });

  // Without an answer, the part from before stays.
  const late = await tried({ again: "timed_out" });
  expect(late).toMatchObject({ size: 0.125, values: [], stopped: { why: "memory", voxelSizeMm: 0.0625 } });
  expect(late.said.at(-1)).toContain("these are from before it, without a simulation. All the builds of a check share");
  // So does it if another check had an answer, and has none in the time that was left. A failure stands.
  expect(await tried({ wall: "inconclusive" })).toMatchObject({ size: 0.125, values: [] });
  expect(await tried({ wall: "fail" })).toMatchObject({ size: 0.125, values: [3] });
  await expect(tried({ again: "cancelled" })).rejects.toThrow("It stopped.");
  // No time is left, or the simulation had its turn already.
  expect((await tried({ seconds: 40 })).builds).toEqual(first);
  expect((await tried({}, { ...strength, method: "simulated" })).builds).toEqual(first);
});

test("says why it stopped in a form that code can use", async () => {
  const stops = async (kind: FailureKind | undefined, limit = 120) => {
    let clock = 0;
    let stopped: unknown;
    const build = async (size: number) => {
      clock += 10;
      if (kind && size < 0.5) throw new PatinaError({ message: "It stopped.", data: { kind } });
      return { result: { voxelSizeMm: size, checks: [found("inconclusive", size / 2)] } as BuildResult };
    };
    const say = (_: string, why?: unknown) => {
      stopped = why;
    };
    await buildUntilSure(build, { voxelSizeMm: 0.5, timeSeconds: limit, say }, () => clock);
    return stopped;
  };
  expect(await stops(undefined)).toEqual({ why: "rebuilds", voxelSizeMm: 0.0625 });
  expect(await stops(undefined, 10)).toEqual({ why: "time", voxelSizeMm: 0.25 });
  expect(await stops("timed_out")).toEqual({ why: "time", voxelSizeMm: 0.25 });
  expect(await stops("out_of_memory")).toEqual({ why: "memory", voxelSizeMm: 0.25 });
  // The worker's message says whether it is the memory limit or [MaxSize].
  expect(await stops("too_large")).toEqual({ why: "failed", voxelSizeMm: 0.25 });
  expect(await stops("crashed")).toEqual({ why: "failed", voxelSizeMm: 0.25 });
});

test("passes on what the model printed in the build that failed", async () => {
  const said: string[] = [];
  await failing("model_error", said, "Cell is too small\n");
  expect(said.at(-1)).toEndWith("In the build that failed, the model printed:\nCell is too small");
});

test("cancelling, or a problem with Patina itself, is never hidden", async () => {
  await expect(failing("cancelled")).rejects.toThrow("It stopped.");
  await expect(failing("sandbox_unavailable")).rejects.toThrow("It stopped.");
});

test("a first build that fails is an ordinary failure", async () => {
  const broken = async () => {
    throw new PatinaError({ message: "Too slow.", data: { kind: "timed_out" } });
  };
  await expect(buildUntilSure(broken, { voxelSizeMm: 0.5, timeSeconds: 1, say: () => {} })).rejects.toThrow(
    "Too slow.",
  );
});
