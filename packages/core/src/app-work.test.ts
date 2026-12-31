// Uses a stand-in for the build, so these run without the geometry worker.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Slider, WorkDone, WorkStage } from "@patina/app-protocol";
import type { BuildResult, Parameter, Stage } from "@patina/protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import { coarseVoxelMm, MOST_SLIDERS, readSliders, whyNothing, workFor } from "./app-work.ts";
import type { runBuild } from "./build.ts";
import { readProject } from "./project-view.ts";
import { PatinaError } from "./worker.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-work-"));
  await mkdir(join(folder, "model"));
  await writeFile(join(folder, "model", "Plate.cs"), "// a plate\n");
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const engine = { protocolVersion: 12, workerVersion: "0.0.0", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" };
const DEFINED = [
  { name: "Thickness", label: "Plate thickness", unit: "mm", min: 2, max: 20, default: 5 },
  { name: "Holes", label: "Holes", default: 4 },
];

type Call = { voxelSizeMm: number; parameters: Record<string, number> };
const calls: Call[] = [];

/** A plate as thick as asked. `wait` holds the build until it is stopped, as a slow one would be. */
function standIn(options: { wait?: boolean; fail?: string } = {}): typeof runBuild {
  return async (params, signal, onStage) => {
    calls.push({ voxelSizeMm: params.voxelSizeMm, parameters: { ...params.parameters } });
    (onStage as ((stage: Stage) => void) | undefined)?.("build");
    if (options.fail) throw new PatinaError({ message: options.fail });
    if (options.wait)
      await new Promise((_, reject) => {
        const cancelled = () => reject(new PatinaError({ message: "The build was cancelled." }));
        if (signal.aborted) cancelled();
        signal.addEventListener("abort", cancelled);
      });
    const parameters: Parameter[] = DEFINED.map((it) => ({ ...it, value: params.parameters[it.name] ?? it.default }));
    const thickness = parameters[0]?.value ?? 5;
    const stlPath = join(params.outputFolder, "part.stl");
    const vdbPath = join(params.outputFolder, "part.vdb");
    await writeFile(stlPath, new Uint8Array(84));
    await writeFile(vdbPath, "voxels");
    const result: BuildResult = {
      volumeMm3: 6000 * thickness,
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 120, y: 50, z: thickness } },
      voxelSizeMm: params.voxelSizeMm,
      parameters,
      vdbPath,
      stlPath,
      timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
      regions: [],
      checks: (params.requirements?.list ?? []).map((requirement) => ({
        requirement,
        outcome: "pass",
        values: [0.1],
        unit: "kg",
        explanation: "The part is 100 g.",
        method: "Volume × density",
        voxelSizeMm: params.voxelSizeMm,
      })),
      log: "",
    };
    return { result, versions: engine };
  };
}

type Notice = { method: string; params: { id: number; kind: string; ok?: boolean; text?: string; problem?: string } };

function start(build: typeof runBuild) {
  calls.length = 0;
  const notices: Notice[] = [];
  const work = workFor(folder, (line) => void notices.push(JSON.parse(line)), build);
  /** The "work.done" for `id`, once it comes. */
  const done = async (id: number) => {
    for (let tries = 0; tries < 400; tries++) {
      const found = notices.find((it) => it.method === "work.done" && it.params.id === id);
      if (found) return found.params;
      await Bun.sleep(5);
    }
    throw new Error(`No work.done for ${id}: ${JSON.stringify(notices)}`);
  };
  return { work, notices, done };
}

async function approve() {
  const text = "material: pla-fdm\nrequirements:\n  - { check: mass, max: 1, unit: kg }\nnot_covered: []\n";
  await writeFile(join(folder, "requirements.yaml"), text);
  const result = await new RequirementsStore(folder).approveAsIs({ approvedBy: "user", shownTextHash: hashText(text) });
  if (!result.ok) throw new Error(result.problem);
}

test("the rough build uses about 80 voxels along the part, and never ones finer than a check", () => {
  expect(coarseVoxelMm(undefined)).toBe(1);
  expect(coarseVoxelMm([60, 40, 5])).toBe(1);
  expect(coarseVoxelMm([200, 40, 5])).toBe(2.5);
  expect(coarseVoxelMm([Number.NaN, 120, 5])).toBe(1.5);
});

test("there are no sliders until the part has been built", async () => {
  // Its voxel sizes come along, so that the window can offer finer ones for a first check that needs them.
  expect(await readSliders(folder)).toEqual({
    problem: expect.stringContaining("Check the part once"),
    startVoxelMm: 0.5,
    fineVoxelMm: 0.25,
  });
});

test("a rough build while a slider moves says how it goes, and the sliders then show its values", async () => {
  await writeFile(join(folder, "params.json"), JSON.stringify({ Holes: 6 }));
  const { work, notices, done } = start(standIn());
  const id = work.start("preview", { Thickness: 8 });
  expect(await done(id)).toMatchObject({
    kind: "preview",
    ok: true,
    text: expect.stringContaining("Nothing was checked"),
  });
  expect(notices[0]).toMatchObject({ method: "work.stage", params: { id, text: "Building, with 1 mm voxels…" } });
  // The values in params.json are kept, and the slider's value is used over them.
  expect(calls[0]).toEqual({ voxelSizeMm: 1, parameters: { Holes: 6, Thickness: 8 } });

  const read = await readSliders(folder);
  if ("problem" in read) throw new Error(read.problem);
  expect(read.sliders).toEqual([
    { name: "Thickness", label: "Plate thickness", unit: "mm", min: 2, max: 20, default: 5, value: 8, saved: 5 },
    { name: "Holes", label: "Holes", default: 4, value: 6, saved: 6 },
  ]);

  // The next rough build is sized from the part just built, 120 mm long.
  await done(work.start("preview", { Thickness: 9 }));
  expect(calls[1]?.voxelSizeMm).toBe(1.5);
});

test("new work stops the work before it, so only the latest values are built", async () => {
  const { work, done } = start(standIn({ wait: true }));
  const first = work.start("preview", { Thickness: 3 });
  const second = work.start("preview", { Thickness: 4 });
  expect(await done(first)).toMatchObject({ ok: false, problem: "Stopped, because newer work started." });
  work.stop();
  expect(await done(second)).toMatchObject({ ok: false, problem: "Stopped." });
});

test("a build that fails says why", async () => {
  const { work, done } = start(standIn({ fail: "The model doesn't compile. Fix line 3." }));
  expect(await done(work.start("preview", {}))).toMatchObject({
    ok: false,
    problem: expect.stringContaining("line 3"),
  });
});

test("a check needs approved requirements, as patina check does", async () => {
  await writeFile(join(folder, "requirements.yaml"), "material: pla-fdm\nrequirements: []\n");
  const { work, done } = start(standIn());
  const result = await done(work.start("check", { Thickness: 6 }));
  expect(result.ok).toBe(false);
  expect(result.problem).toContain("approve");
});

test("a refusal is worded for the person, and offers finer voxels only where they help (#240)", async () => {
  await writeFile(join(folder, "requirements.yaml"), "material: pla-fdm\nrequirements: []\n");
  let { work, done } = start(standIn());
  const refused = await done(work.start("check", {}));
  expect(refused.problem).toContain("Read it over and approve it");
  expect(refused.problem).not.toContain("the user");
  expect(refused).not.toHaveProperty("finerHelps");

  await approve();
  for (const fail of [
    "A bolt hole is too narrow. Make it wider, or use smaller voxels.",
    // As FluidProblems.cs says it.
    "Mark where the fluid is, or use a smaller voxel size if the channel is narrower than 3 voxels.",
  ]) {
    ({ work, done } = start(standIn({ fail })));
    expect(await done(work.start("check", {}))).toMatchObject({ ok: false, finerHelps: true });
  }
  ({ work, done } = start(standIn({ fail: "The model didn't finish." })));
  expect(await done(work.start("check", {}))).not.toHaveProperty("finerHelps");

  await rm(join(folder, "model", "Plate.cs"));
  for (const kind of ["check", "save"] as const) {
    const missing = await done(work.start(kind, {}));
    expect(missing.problem).toBe("There is no model to build yet. Ask the agent for one, in Chat or in Claude Code.");
  }
});

test("the window sees the project as the work left it before it hears that the work is done (#240)", async () => {
  await approve();
  const order: string[] = [];
  const say = (line: string) => {
    const { method } = JSON.parse(line);
    if (method === "work.done") order.push(method);
  };
  const work = workFor(folder, say, standIn(), async () => {
    order.push(`version ${(await readProject(folder)).versions[0]?.version}`);
  });
  work.start("save", {});
  for (let tries = 0; tries < 400 && order.length < 2; tries++) await Bun.sleep(5);
  expect(order).toEqual(["version 1", "work.done"]);
});

test("a check runs at 0.5 mm and sums up the results, without saving anything", async () => {
  await approve();
  const { work, done } = start(standIn());
  const result = await done(work.start("check", { Thickness: 6 }));
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("0.5 mm voxels") });
  expect(calls[0]).toEqual({ voxelSizeMm: 0.5, parameters: { Thickness: 6 } });
  expect(existsSync(join(folder, "versions"))).toBe(false);
});

test("saving keeps a version with the slider's values, and says whether it passed", async () => {
  await approve();
  const { work, done } = start(standIn());
  const result = await done(work.start("save", { Thickness: 7 }, "thicker"));
  expect(result).toMatchObject({ ok: true, text: expect.stringContaining("Saved version 1.") });
  expect(existsSync(join(folder, "versions", "0001"))).toBe(true);
  expect(calls.every((it) => it.parameters.Thickness === 7)).toBe(true);
});

test("a fine save starts with voxels small enough to pass, and never with larger ones than the project's", async () => {
  await approve();
  const { work, done } = start(standIn());
  await done(work.start("save", {}, undefined, true));
  expect(calls[0]?.voxelSizeMm).toBe(0.25);
  await writeFile(join(folder, "patina.yaml"), "voxel_mm: 0.2\n");
  calls.length = 0;
  await done(work.start("save", {}, undefined, true));
  expect(calls[0]?.voxelSizeMm).toBe(0.2);
});

test("the results of a value that is only tried stay in view, until something really changes", async () => {
  await approve();
  const { work, done } = start(standIn());
  await done(work.start("check", { Thickness: 8 }));
  const trying = async () => {
    const read = await readSliders(folder);
    return "problem" in read ? read.problem : read.sliders.find((it) => it.name === "Thickness")?.trying;
  };
  expect(await trying()).toBe(8);
  const view = await readProject(folder);
  expect(view.standing).toBeDefined();
  expect(view.notes.map((it) => it.text)).toContain("These results are for values that aren't saved: Thickness 8.");
  expect(view.guide[3]?.state).toBe("now");
  expect(view.part?.doubt).toBeUndefined();

  // Someone else changes that very value, so the results are about neither design.
  await writeFile(join(folder, "params.json"), '{ "Thickness": 12 }');
  expect(await trying()).toBeUndefined();
  const after = await readProject(folder);
  expect(after.standing).toBeUndefined();
  expect(after.notes.some((it) => it.text.includes("Out of date"))).toBe(true);
});

test("a slider's words from the model are made printable and short, and too many are cut to what can be shown", async () => {
  const many = Array.from({ length: MOST_SLIDERS + 5 }, (_, index) => ({
    name: `P${index}`,
    label: index === 0 ? `Plate\u001b[2J\n${"x".repeat(900)}` : `P${index}`,
    unit: index === 0 ? "m\u202em" : undefined,
    default: 1,
    value: 1,
  }));
  await mkdir(join(folder, ".patina"));
  await writeFile(join(folder, ".patina", "last-build.stl"), "solid");
  await writeFile(
    join(folder, ".patina", "last-build.json"),
    JSON.stringify({ from: "build", voxelSizeMm: 1, sizeMm: [1, 1, 1], parameters: many, modelSha256: "x" }),
  );
  const read = await readSliders(folder);
  if ("problem" in read) throw new Error(read.problem);
  expect(read.sliders).toHaveLength(MOST_SLIDERS);
  expect(read.sliders[0]?.label).toHaveLength(500);
  expect(read.sliders[0]?.label.startsWith("Plate�[2J x")).toBe(true);
  expect(read.sliders[0]?.unit).toBe("m�m");
  // What the window is sent fits the message.
  expect(Slider.array().max(500).safeParse(read.sliders).success).toBe(true);
});

const SEARCH = { limits: { Thickness: { min: 2, max: 20 } }, trials: 30, minutes: 5 };

test("looks for lighter sizes, says each design that it tried, and changes nothing (#259)", async () => {
  await approve();
  const { work, notices, done } = start(standIn());
  const found = await done(work.start("optimise", { Holes: 6 }, undefined, false, SEARCH));
  // First, because Bun's "toMatchObject" writes its matchers into what it checks.
  expect(WorkDone.safeParse(found).success).toBe(true);
  // The thinnest plate passes too, because the stand-in passes everything.
  expect(found).toMatchObject({
    ok: true,
    text: "Found sizes that make the part 60.0% lighter. They are under Sizes, and nothing has changed yet.",
    proposal: {
      confirmed: true,
      open: [],
      sizes: [{ name: "Thickness", was: 5, value: 2 }],
      volumeMm3: { was: 30_000, value: 12_000 },
      presentHolds: true,
      voxelSizeMm: 0.25,
      about: expect.any(String),
    },
  });
  // A slider that was moved counts, although params.json doesn't have it.
  expect(calls.every((it) => it.parameters.Holes === 6)).toBe(true);
  const stages = notices.filter((it) => it.method === "work.stage").map((it) => WorkStage.parse(it.params));
  const trials = stages.flatMap((it) => (it.trial ? [it.trial] : []));
  expect(trials.map((it) => it.number)).toEqual(trials.map((_, index) => index + 1));
  expect(trials[0]).toEqual({
    number: 1,
    sizes: [{ name: "Thickness", value: 5 }],
    volumeMm3: 30_000,
    good: true,
    text: "Looks good",
  });
  expect(stages.some((it) => it.text === "Building the best again, with 0.25 mm voxels…")).toBe(true);
  for (const name of ["params.json", "versions", join(".patina", "last-check.json"), join(".patina", "last-build.stl")])
    expect(existsSync(join(folder, name))).toBe(false);
});

test("doesn't look for sizes with requirements that the person didn't approve, or without knowing which (#259)", async () => {
  const { work, done } = start(standIn());
  await approve();
  expect(await done(work.start("optimise", {}))).toMatchObject({
    ok: false,
    problem: "Choose which sizes may change first.",
  });
  await writeFile(
    join(folder, "requirements.yaml"),
    "material: pla-fdm\nrequirements:\n  - { check: mass, max: 9, unit: kg }\n",
  );
  expect(await done(work.start("optimise", {}, undefined, false, SEARCH))).toMatchObject({
    ok: false,
    problem: expect.stringContaining("isn't approved as it is now"),
  });
  expect(calls).toEqual([]);
});

test("a search that is stopped, or whose limits don't fit, says so in the window's words (#259)", async () => {
  await approve();
  const slow = start(standIn({ wait: true }));
  const id = slow.work.start("optimise", {}, undefined, false, SEARCH);
  await Bun.sleep(20);
  slow.work.stop();
  expect(await slow.done(id)).toMatchObject({
    ok: false,
    problem: "Stopped. Start it again with the same limits, and it goes on from there.",
  });
  const { work, done } = start(standIn());
  for (const [name, min, max] of [
    ["Height", 1, 2],
    ["Thickness", 5, 5],
  ] as const) {
    const asked = { ...SEARCH, limits: { [name]: { min, max } } };
    const { problem } = await done(work.start("optimise", {}, undefined, false, asked));
    expect(problem).toContain("leave nothing to try, or don't fit the model any more");
  }
});

test("a proposal is about one state of the project, and any change to its files is another (#259)", async () => {
  await approve();
  const { work, done } = start(standIn());
  await done(work.start("check", {}));
  const about = async () => {
    const read = await readSliders(folder);
    return "sliders" in read ? read.about : undefined;
  };
  const found = WorkDone.parse(await done(work.start("optimise", {}, undefined, false, SEARCH)));
  const first = await about();
  expect(first).toBeDefined();
  expect(found.ok && found.proposal?.about).toBe(first);
  const seen = new Set([first]);
  for (const [name, text] of [
    ["params.json", '{ "Holes": 5 }'],
    ["requirements.yaml", "# changed"],
    [join("model", "Plate.cs"), "// another plate"],
  ] as const) {
    await writeFile(join(folder, name), text);
    seen.add(await about());
  }
  expect(seen.size).toBe(4);
});

test("a size that the form didn't name stays as it is (#259)", async () => {
  await approve();
  const { work, done } = start(standIn());
  const found = await done(
    work.start("optimise", {}, undefined, false, { ...SEARCH, limits: { Holes: { min: 2, max: 4 } } }),
  );
  expect(found.ok).toBe(true);
  expect(calls.length).toBeGreaterThan(1);
  expect(calls.every((it) => (it.parameters.Thickness ?? 5) === 5)).toBe(true);
});

test("says why a search found nothing, without a word that only the command knows (#259)", () => {
  const ended = { requirements: ["mass", "size", "min_wall", "max_stress"], timeUp: false, mayGoOn: false };
  const texts = (["unanswered", "not_lighter", "fell_short", "none_good"] as const).map((why) =>
    whyNothing({ ...ended, why }, 40),
  );
  expect(texts[0]).toContain("None of them had an answer for mass, size, min_wall and others");
  expect(texts[1]).toContain("aren't lighter");
  expect(texts[2]).toContain("didn't hold with fine voxels");
  expect(whyNothing({ ...ended, why: "fell_short", requirements: [], problem: "Too much memory." }, 9)).toContain(
    "couldn't be built with fine voxels. Too much memory.",
  );
  expect(whyNothing({ ...ended, why: "none_good", requirements: [] }, 9)).toContain("None of them could be built.");
  expect(whyNothing({ ...ended, why: "none_good", mayGoOn: true }, 9)).toContain(
    "with the same limits and more designs",
  );
  expect(whyNothing({ ...ended, why: "none_good", mayGoOn: true, timeUp: true }, 9)).toContain("The time was over.");
  for (const text of texts) expect(text).not.toContain("--");
});
