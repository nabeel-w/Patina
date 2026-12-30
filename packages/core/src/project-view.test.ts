import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectView } from "@patina/app-protocol";
import type { RequirementResult } from "@patina/protocol";
import { hashText, RequirementsStore } from "@patina/requirements";

import { UsageError } from "./build.ts";
import { compareInApp, readProject, versionDetail, watcherOf, watchProject } from "./project-view.ts";
import { APPROVE_IN_WINDOW, CHANGED_OUTSIDE, planApproval, reviewInApp, reviewInWindow } from "./review.ts";
import { checkAndKeep } from "./version-commands.ts";
import { LAST_CHECK, ProjectVersions, type RunBuild } from "./versions.ts";
import { parseWatch } from "./watch.ts";

const FILE = `material: pla-fdm
requirements:
  - { check: mass, max: 30, unit: g }
  - { check: size, max: [70, 50, 70], unit: mm }
not_covered: [Two screw holes]
`;
let folder: string;
const at = (...names: string[]) => join(folder, ...names);

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-view-"));
  await mkdir(at("model"));
  await writeFile(at("model", "Part.cs"), "// part\n");
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

async function approve(text: string) {
  await writeFile(at("requirements.yaml"), text);
  const result = await new RequirementsStore(folder).approveAsIs({ approvedBy: "user", shownTextHash: hashText(text) });
  if (!result.ok) throw new Error(result.problem);
}

/** A worker's answer, with the mass passing or failing, or open until the voxels are `finer`. */
const build =
  (outcome: RequirementResult["outcome"] = "pass", finer?: number): RunBuild =>
  async (params) => {
    const [stlPath, vdbPath] = [join(params.outputFolder, "part.stl"), join(params.outputFolder, "part.vdb")];
    await writeFile(stlPath, "solid");
    await writeFile(vdbPath, "v".repeat(100));
    const checks = (params.requirements?.list ?? []).map(
      (requirement): RequirementResult => ({
        requirement,
        ...(requirement.check === "mass"
          ? { outcome, values: [0.0247], unit: "kg" }
          : { outcome: "pass", values: [60, 40, 5], unit: "mm" }),
        explanation: "What was found.",
        method: "Measured",
        voxelSizeMm: params.voxelSizeMm,
        ...(requirement.check === "mass" && finer ? { finerVoxelSizeMm: finer } : {}),
      }),
    );
    return {
      result: {
        volumeMm3: 1200,
        bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 60, y: 40, z: 5 } },
        voxelSizeMm: params.voxelSizeMm,
        parameters: [{ name: "Plate", label: "Plate", default: 4, value: params.parameters.Plate ?? 4 }],
        vdbPath,
        stlPath,
        timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
        regions: [],
        checks,
        log: "",
      },
      versions: { protocolVersion: 3, workerVersion: "0", dotnetVersion: "10", picogkVersion: "2.4.1" },
    };
  };
const check = (outcome?: RequirementResult["outcome"], voxelSizeMm = 0.5, finer?: number) =>
  new ProjectVersions(folder).check({ voxelSizeMm }, build(outcome, finer));
const notes = ({ notes }: ProjectView) => notes.map((it) => it.text).join("\n");
/** The rows as the terminal app draws them. */
const withoutShort = (rows: ProjectView["requirements"]) => rows.map(({ short: _, ...it }) => it);
const passes = (view: ProjectView) => view.requirements.filter((it) => it.mark === "pass" || /pass/i.test(it.label));

test("an empty project says so", async () => {
  const view = await readProject(folder);
  expect(view).toMatchObject({ waiting: 0, requirements: [], versions: [] });
  expect(notes(view)).toContain("There are no requirements yet.");
});

test("requirements without a check are listed as not checked", async () => {
  await approve(FILE);
  const view = await readProject(folder);
  expect(notes(view)).toBe("You approved these requirements.\nThe part hasn't been checked yet.");
  expect(withoutShort(view.requirements)).toEqual([
    { mark: "none", label: "– Not checked", text: "mass: at most 30 g" },
    { mark: "none", label: "– Not checked", text: "size: at most 70 × 50 × 70 mm" },
    { mark: "none", label: "– No check", text: "Two screw holes (look at it yourself)" },
  ]);
});

test("a simulated pass still says what it doesn't cover", async () => {
  await approve(
    "material: ti-6al-4v-lpbf-as-built\nrequirements:\n  - { check: size, max: [70, 50, 70], unit: mm }\n" +
      "  - { check: deflection, max: 1, unit: mm, load: shelf }\n" +
      "loads:\n  - { name: shelf, region: top, force: [0, 0, -30], unit: N }\nsupports:\n  - { region: root, fixed: all }\n",
  );
  await check("pass");
  const view = await readProject(folder);
  const [size, deflection] = view.requirements;
  expect(notes(view)).toContain("? The requirements don't hold top, root in place");
  expect(size).not.toHaveProperty("detail");
  expect(deflection).toMatchObject({ mark: "pass", detail: "What was found." });
});

test("the latest check shows each value beside its limit, and what its voxel size is worth", async () => {
  await approve(FILE);
  await check("fail");
  const view = await readProject(folder);
  expect(withoutShort(view.requirements.slice(0, 2))).toEqual([
    {
      mark: "fail",
      label: "✕ Fail",
      text: "mass: 24.7 g, at most 30 g",
      detail: "What was found.",
      facts: { method: "Measured", voxelSizeMm: 0.5 },
    },
    {
      mark: "pass",
      label: "✓ Pass",
      text: "size: 60 × 40 × 5 mm, at most 70 × 50 × 70 mm",
      facts: { method: "Measured", voxelSizeMm: 0.5 },
    },
  ]);
  expect(notes(view)).toContain("Latest check, not a saved version: 0.5 mm voxels");
  expect(notes(view)).toContain("A version needs 0.25 mm or finer to pass.");
  await check("pass", 0.25);
  expect(notes(await readProject(folder))).not.toContain("or finer to pass");
});

test("a number of holes is shown beside the number and size that are needed", async () => {
  await approve(
    "requirements:\n  - { check: through_holes, count: 4, min: 3.9, max: 4.3, unit: mm }\nnot_covered: []\n",
  );
  await new ProjectVersions(folder).check({ voxelSizeMm: 0.25 }, async (params) => {
    const built = await build()(params);
    const checks = built.result.checks.map((it) => ({ ...it, values: [4], unit: "" }));
    return { ...built, result: { ...built.result, checks } };
  });
  expect(withoutShort((await readProject(folder)).requirements)).toEqual([
    {
      mark: "pass",
      label: "✓ Pass",
      text: "through_holes: 4, at least 4, from 3.9 mm to 4.3 mm",
      facts: { method: "Measured", voxelSizeMm: 0.25 },
    },
  ]);
});

test("each result says how it was found and where its limit came from, as the file says", async () => {
  await approve(
    "requirements:\n  - { check: mass, max: 30, unit: g, source: 'Shelf limit,\n    rounded down' }\n  - { check: size, max: [70, 50, 70], unit: mm }\nnot_covered: []\n",
  );
  await check("pass", 0.25);
  const [mass, size] = (await readProject(folder)).requirements;
  expect(mass?.facts).toEqual({ method: "Measured", voxelSizeMm: 0.25, source: "Shelf limit, rounded down" });
  expect(size?.facts).toEqual({ method: "Measured", voxelSizeMm: 0.25 });
});

test("a result says where on the part its problem is, when the check knows", async () => {
  await approve(FILE);
  await new ProjectVersions(folder).check({ voxelSizeMm: 0.25 }, async (params) => {
    const built = await build("fail")(params);
    const checks = built.result.checks.map((it) =>
      it.requirement.check === "mass" ? it : { ...it, places: [{ atMm: { x: 1, y: 2, z: 3 }, radiusMm: 0.5 }] },
    );
    return { ...built, result: { ...built.result, checks } };
  });
  const [mass, size] = (await readProject(folder)).requirements;
  expect(mass?.places).toBeUndefined();
  expect(size?.places).toEqual([{ atMm: [1, 2, 3], radiusMm: 0.5 }]);
});

test("a result with no method has no facts, because nothing was checked", async () => {
  await approve(FILE);
  await new ProjectVersions(folder).check({ voxelSizeMm: 0.25 }, async (params) => {
    const built = await build()(params);
    const checks = built.result.checks.map((it) => ({
      ...it,
      outcome: "not_checked" as const,
      method: "",
      values: [],
    }));
    return { ...built, result: { ...built.result, checks } };
  });
  expect((await readProject(folder)).requirements.map((it) => it.facts)).toEqual([undefined, undefined, undefined]);
});

test.each([
  ["the model", () => writeFile(at("model", "Part.cs"), "// another part\n")],
  ["the parameter values", () => writeFile(at("params.json"), '{ "Plate": 6 }')],
  ["the requirements", () => writeFile(at("requirements.yaml"), FILE.replace("30", "20"))],
])("a check no longer counts after a change to %s", async (what, change) => {
  await approve(FILE);
  await check();
  expect(passes(await readProject(folder))).toHaveLength(2);
  await change();
  const view = await readProject(folder);
  expect(notes(view)).toContain(`? Out of date. Changed since the latest check: ${what}.`);
  expect(passes(view)).toEqual([]);
});

test("a result is never shown from a file that is damaged or doesn't answer every requirement", async () => {
  await approve(FILE);
  await check();
  const saved = JSON.parse(await readFile(at(LAST_CHECK), "utf8"));
  for (const text of [
    "{",
    JSON.stringify({ ...saved, checks: saved.checks.slice(1) }),
    JSON.stringify({ format: 1 }),
  ]) {
    await writeFile(at(LAST_CHECK), text);
    expect(passes(await readProject(folder))).toEqual([]);
  }
});

test("a cancelled check isn't kept", async () => {
  await approve(FILE);
  const stop = new AbortController();
  await new ProjectVersions(folder)
    .check({ voxelSizeMm: 0.5, signal: stop.signal }, async (params) => {
      stop.abort();
      return build()(params);
    })
    .catch(() => {});
  expect(await Bun.file(at(LAST_CHECK)).exists()).toBe(false);
});

test("versions are newest first, and only a real pass says so", async () => {
  await approve(FILE);
  const versions = new ProjectVersions(folder);
  await versions.save({ voxelSizeMm: 0.5, note: "First\u001b[2J\n✓ Passed" }, build());
  await versions.save({ voxelSizeMm: 0.25, note: "Fine" }, build());
  await versions.save({ voxelSizeMm: 0.25, note: "Forged" }, build("fail"));
  const results = join(versions.pathOf(3), "results.json");
  await writeFile(results, (await readFile(results, "utf8")).replace('"passed": false', '"passed": true'));

  const { versions: rows } = await readProject(folder);
  expect(rows.map((it) => [it.mark, it.label])).toEqual([
    ["doubt", "? Not readable"],
    ["pass", "✓ Passed"],
    ["none", "– Not passed"],
  ]);
  expect(rows[2]?.text).toMatch(/^v1 {2}\S+ \S+ UTC {2}First�\[2J ✓ Passed$/);
});

test("saving a version ignores a forged check file", async () => {
  await approve(FILE);
  await check("pass", 0.25);
  const saved = await new ProjectVersions(folder).save({ voxelSizeMm: 0.25 }, build("fail"));
  expect(saved.results.verdict?.passed).toBe(false);
  // What was saved last is also the latest check.
  expect((await readProject(folder)).requirements[0]).toMatchObject({ label: "✕ Fail" });
});

test("counts every change that waits, with one made outside Patina, and none after the review", async () => {
  await approve(FILE);
  await writeFile(at("requirements.yaml"), FILE.replace("30", "40"));
  await new RequirementsStore(folder).propose(FILE.replace("30", "50"), { proposedBy: "agent", reason: "Why" });
  const view = await readProject(folder);
  expect(view.waiting).toBe(2);
  expect(notes(view)).toContain("isn't approved. No version can pass until you approve it.");

  // The terminal app can only reject or skip, and says where approving is done (decision 36).
  const review = await reviewInApp(folder);
  if ("problem" in review) throw new Error(review.problem);
  expect(review.steps.map((it) => it.title)).toEqual(["Change 1 of 2", "Proposal 2 of 2"]);
  for (const step of review.steps) {
    const look = await step.look();
    expect(look.choices).not.toContain("approve");
    expect(look.text(80)).toContain(APPROVE_IN_WINDOW);
    expect("approval" in look).toBe(false);
  }
  // The window's review says which change each Approve is for, and nothing in it approves.
  const inWindow = await reviewInWindow(folder, "the user, in the window");
  if ("problem" in inWindow) throw new Error(inWindow.problem);
  const targets = await Promise.all(inWindow.steps.map(async (it) => (await it.look()).approval?.target));
  expect(targets[0]).toBe(CHANGED_OUTSIDE);
  expect((await readProject(folder)).waiting).toBe(2);
});

test("an approval is only worked out, never written, and only for the text that was shown", async () => {
  const store = new RequirementsStore(folder);
  const proposed = await store.propose(FILE, { proposedBy: "agent", reason: "Why" });
  if (!proposed.ok) throw new Error(proposed.problem);
  const review = await reviewInWindow(folder, "the user, in the window");
  if ("problem" in review) throw new Error(review.problem);
  const approval = (await review.steps[0]?.look())?.approval;
  if (!approval) throw new Error("The proposal can't be approved.");
  expect(approval).toEqual({ target: proposed.proposal.id, textHash: hashText(FILE) });

  const plan = await planApproval(folder, approval.target, approval.textHash, "the user, in the window");
  expect(plan).toMatchObject({
    ok: true,
    requirements: FILE,
    proposal: proposed.proposal.id,
    currentHash: hashText(""),
  });
  if (!plan.ok) throw new Error(plan.problem);
  expect(JSON.parse(plan.history)).toMatchObject({ decision: "approved", decidedBy: "the user, in the window" });
  // Nothing was written: the window does that.
  expect(await Bun.file(at("requirements.yaml")).exists()).toBe(false);
  expect(await Bun.file(at("requirements-history.jsonl")).exists()).toBe(false);
  expect((await readProject(folder)).waiting).toBe(1);

  const path = at(".patina/proposals", `${proposed.proposal.id}.json`);
  await writeFile(path, (await readFile(path, "utf8")).replaceAll("max: 30", "max: 9000"));
  expect(await planApproval(folder, approval.target, approval.textHash, "the user")).toMatchObject({ ok: false });
  expect(await planApproval(folder, "not-a-proposal", approval.textHash, "the user")).toMatchObject({ ok: false });
});

test("never goes through a link, and says so", async () => {
  await mkdir(at("elsewhere"));
  await symlink(at("elsewhere"), at(".patina"), "junction"); // Windows needs no special rights for this kind.
  await writeFile(at("requirements.yaml"), FILE);
  const view = await readProject(folder);
  expect(notes(view)).toContain("is a link");
  expect(view.requirements).toEqual([]);
  expect(await reviewInApp(folder)).toMatchObject({ problem: expect.stringContaining("is a link") });
  await check();
  expect(await Bun.file(at("elsewhere", "last-check.json")).exists()).toBe(false);
});

test("a mistake in the requirements is shown with its line, and the versions stay", async () => {
  await approve(FILE);
  await new ProjectVersions(folder).save({ voxelSizeMm: 0.5 }, build());
  await writeFile(at("requirements.yaml"), "requirements:\n  - { check: mass, max: 30, unit: parsec }\n");
  const view = await readProject(folder);
  expect(notes(view)).toContain("The requirements have a mistake");
  // The review lists this change too, so the panel has to say that it waits.
  expect(view.waiting).toBe(1);
  expect(notes(view)).toContain("requirements.yaml isn't approved.");
  expect(view.versions).toHaveLength(1);
});

test("watching shows the project at once, then again only after a change", async () => {
  await approve(FILE);
  const seen: ProjectView[] = [];
  const stop = watchProject(folder, (view) => seen.push(view), 20);
  const until = async (count: number) => {
    for (const end = Date.now() + 10_000; seen.length < count && Date.now() < end; ) await Bun.sleep(10);
    expect(seen).toHaveLength(count);
  };
  try {
    await until(1);
    await Bun.sleep(150);
    expect(seen).toHaveLength(1);
    await check();
    for (const end = Date.now() + 10_000; !passes(seen.at(-1) as ProjectView).length && Date.now() < end; )
      await Bun.sleep(10);
    expect(passes(seen.at(-1) as ProjectView)).toHaveLength(2);
  } finally {
    stop();
  }
  await Bun.sleep(60);
  const count = seen.length;
  await writeFile(at("params.json"), "{}");
  await Bun.sleep(100);
  expect(seen).toHaveLength(count);
});

test("a check file that can't be read is said so once, and is read again, although nothing changed", async () => {
  await approve(FILE);
  await check();
  const { lastCheck } = ProjectVersions.prototype;
  let failures = 8; // The first look tries 6 times before it says so.
  ProjectVersions.prototype.lastCheck = async function () {
    if (failures-- > 0) throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
    return lastCheck.call(this);
  };
  const seen: ProjectView[] = [];
  const stop = watchProject(folder, (view) => seen.push(view), 20);
  try {
    for (const end = Date.now() + 10_000; seen.length < 2 && Date.now() < end; ) await Bun.sleep(10);
    await Bun.sleep(100);
  } finally {
    stop();
    ProjectVersions.prototype.lastCheck = lastCheck;
  }
  // The same trouble twice is shown once.
  expect(seen).toHaveLength(2);
  expect(notes(seen[0] as ProjectView)).toContain("The latest check can't be read. EBUSY");
  expect(passes(seen[0] as ProjectView)).toEqual([]);
  expect(passes(seen[1] as ProjectView)).toHaveLength(2);
});

test("patina watch refuses a wrong command", () => {
  expect(parseWatch(["--project", folder, "--colours", "16"])).toEqual({ project: folder, colours: "16" });
  expect(() => parseWatch(["--project", at("nowhere")])).toThrow("There is no folder");
  expect(() => parseWatch(["--colours", "blue"])).toThrow(UsageError);
  expect(() => parseWatch(["extra"])).toThrow(UsageError);
});

test("a version's rows can be opened, and only rows of versions that can be read", async () => {
  await approve(FILE);
  const versions = new ProjectVersions(folder);
  await versions.save({ voxelSizeMm: 0.5 }, build());
  await versions.save({ voxelSizeMm: 0.5 }, build());
  await writeFile(join(versions.pathOf(2), "results.json"), "not json");
  const { versions: rows } = await readProject(folder);
  expect(rows.map((it) => it.version)).toEqual([undefined, 1]);
});

test("a version opens with its results and what changed from the one before", async () => {
  await approve(FILE);
  const versions = new ProjectVersions(folder);
  await versions.save({ voxelSizeMm: 0.25, note: "First" }, build("fail"));
  await versions.save({ voxelSizeMm: 0.25, note: "Thicker\u001b[2J", parameters: { Plate: 6 } }, build());
  const first = await versionDetail(folder, 1);
  expect(first.title).toBe("Version 1");
  expect(first.text).toContain("– Not passed.");
  expect(first.text).toContain("Results: ");
  expect(first.text).toContain("What was found.");
  expect(first.text).toContain("It is the first version, so there is nothing to compare it with.");
  const second = await versionDetail(folder, 2);
  expect(second.text).toContain("✓ Passed.");
  expect(second.text).toContain("What changed from version 1:");
  expect(second.text).toContain("Parameter     Plate: 4 → 6");
  expect(second.text).not.toContain("\u001b");
  // The same as data, for the window.
  expect(first).toMatchObject({ version: { mark: "none", label: "– Not passed" }, voxelSizeMm: 0.25 });
  expect(first.results.map((it) => it.mark)).toContain("fail");
  expect(first.before).toBeUndefined();
  expect(first.since).toBe("This is the first version.");
  expect(second.version).toMatchObject({ mark: "pass", label: "✓ Passed" });
  expect(second.sizes).toContainEqual({ name: "Plate", value: 6, was: 4 });
  expect(second.before).toBe(1);
  expect(second.since).toBe("Since version 1: The model is the same. It takes as much material.");
  expect(JSON.stringify(second)).not.toContain("\\u001b");
  await expect(versionDetail(folder, 9)).rejects.toThrow("There is no version 9.");
});

test("a version says when the one before it can't be read", async () => {
  await approve(FILE);
  const versions = new ProjectVersions(folder);
  await versions.save({ voxelSizeMm: 0.25 }, build());
  await versions.save({ voxelSizeMm: 0.25 }, build());
  await writeFile(join(versions.pathOf(1), "results.json"), "not json");
  const detail = await versionDetail(folder, 2);
  expect(detail.text).toContain("Version 1, the one before it, can't be read:");
  expect(detail.since).toBe("Version 1, the one before it, can't be read.");
  expect(detail.before).toBeUndefined();
});

test("two versions side by side show each result, the values and the model's changed lines", async () => {
  await approve(FILE);
  const versions = new ProjectVersions(folder);
  await versions.save({ voxelSizeMm: 0.25, note: "First" }, build("fail"));
  await writeFile(at("model", "Part.cs"), "// part\n// thicker\n");
  await versions.save({ voxelSizeMm: 0.25, note: "Thicker", parameters: { Plate: 6 } }, build());

  const compared = await compareInApp(folder, 1, 2);
  if ("problem" in compared) throw new Error(compared.problem);
  // Only the version where every requirement passed shows a pass.
  expect(compared.versions.map((it) => it.label)).toEqual(["– Not passed", "✓ Passed"]);
  const mass = compared.results.find((it) => it.requirement.startsWith("mass"));
  expect([mass?.from?.label, mass?.to?.label]).toEqual(["✕ Fail", "✓ Pass"]);
  expect(compared.parameters).toEqual([{ name: "Plate", from: 4, to: 6 }]);
  expect(compared.code).toEqual({
    changed: true,
    lines: [
      { kind: "same", text: "// part" },
      { kind: "added", text: "// thicker" },
    ],
  });
  expect(compared.notes[0]).toBe("Volume 1200.0 mm³ in v1, 1200.0 mm³ in v2.");

  const same = await compareInApp(folder, 2, 2);
  expect("problem" in same ? undefined : same.code).toEqual({ changed: false });
  expect(await compareInApp(folder, 1, 9)).toEqual({ problem: expect.stringContaining("There is no version 9.") });
});

test("a requirement whose limit changed shows as two, so that a result never seems to move between limits", async () => {
  await approve(FILE);
  const versions = new ProjectVersions(folder);
  await versions.save({ voxelSizeMm: 0.25 }, build());
  await approve(FILE.replace("max: 30", "max: 25"));
  await versions.save({ voxelSizeMm: 0.25 }, build());
  const compared = await compareInApp(folder, 1, 2);
  if ("problem" in compared) throw new Error(compared.problem);
  const masses = compared.results.filter((it) => it.requirement.startsWith("mass"));
  expect(masses.map((it) => [Boolean(it.from), Boolean(it.to)])).toEqual([
    [true, false],
    [false, true],
  ]);
  expect(compared.notes).toContain(
    "requirements.yaml is different in each, so their results answer different questions.",
  );
});

test("a model that only changed its line endings says so, and its text is shown printable", async () => {
  await approve(FILE);
  const versions = new ProjectVersions(folder);
  await writeFile(at("model", "Part.cs"), "// part\u202e\n");
  await versions.save({ voxelSizeMm: 0.25 }, build());
  await writeFile(at("model", "Part.cs"), "// part\u202e\r\n");
  await versions.save({ voxelSizeMm: 0.25 }, build());
  await writeFile(at("model", "Part.cs"), "// part\u202e\r\n// more\r\n");
  await versions.save({ voxelSizeMm: 0.25 }, build());
  const endings = await compareInApp(folder, 1, 2);
  if ("problem" in endings) throw new Error(endings.problem);
  expect(endings.notes).toContain("Only the model's line endings, or its last line break, changed.");
  const more = await compareInApp(folder, 2, 3);
  if ("problem" in more) throw new Error(more.problem);
  expect(more.code.lines).toEqual([
    { kind: "same", text: "// part�" },
    { kind: "added", text: "// more" },
  ]);
});

const stateOf = (view: ProjectView) => view.guide.map((it) => `${it.step} ${it.state}`);
const save = (outcome?: RequirementResult["outcome"], voxelSizeMm = 0.25) =>
  new ProjectVersions(folder).save({ voxelSizeMm }, build(outcome));

test("the guide goes from an idea to a saved version, one step at a time", async () => {
  const steps = async () => stateOf(await readProject(folder));
  expect(await steps()).toEqual(["describe now", "approve later", "check later", "save later"]);
  await writeFile(at("requirements.yaml"), FILE);
  expect(await steps()).toEqual(["describe done", "approve now", "check later", "save later"]);
  await approve(FILE);
  expect(await steps()).toEqual(["describe done", "approve done", "check now", "save later"]);
  await check("pass");
  expect(await steps()).toEqual(["describe done", "approve done", "check done", "save now"]);
  await save();
  expect(await steps()).toEqual(["describe done", "approve done", "check done", "save done"]);
  // A change starts the last two again, and results that no longer count aren't shown as standing.
  await writeFile(at("params.json"), '{ "Plate": 6 }');
  const view = await readProject(folder);
  expect(stateOf(view)).toEqual(["describe done", "approve done", "check now", "save later"]);
  expect(view.standing).toBeUndefined();
});

test("the guide tells a suggested change from requirements that were never approved", async () => {
  await writeFile(at("requirements.yaml"), FILE);
  expect((await readProject(folder)).guide[1]?.text).toBe("Read the requirements and approve them.");
  await approve(FILE);
  const store = new RequirementsStore(folder);
  await store.propose(FILE.replace("30", "50"), { proposedBy: "agent over MCP", reason: "Why" });
  expect((await readProject(folder)).guide[1]).toEqual({
    step: "approve",
    state: "now",
    text: "A change to your requirements was suggested. Read it, then approve or reject it.",
  });
});

test("the guide says when a check found a failure, and never calls it passed", async () => {
  await approve(FILE);
  await check("fail");
  const view = await readProject(folder);
  expect(view.guide[2]).toMatchObject({ state: "done", text: expect.stringContaining("not everything passed") });
  expect(view.guide[3]?.text).toContain("Change the part and check it again");
  expect(view.standing).toMatchObject({ mark: "fail", text: "1 of 2 passed", voxelSizeMm: 0.5 });
  await check("inconclusive");
  expect((await readProject(folder)).standing).toMatchObject({ mark: "doubt", text: "1 of 2 passed" });
});

test("the guide suggests a finer save when nothing failed and the voxels were too large to pass", async () => {
  await approve(FILE);
  for (const [outcome, found, finer] of [
    ["inconclusive", "Nothing failed.", 0.25],
    ["pass", "Everything passed.", undefined],
  ] as const) {
    await check(outcome, 0.5, finer);
    expect((await readProject(folder)).guide[3]?.text).toBe(
      `${found} Save it with 0.25 mm voxels, which a version needs to pass.`,
    );
  }
  await check("fail");
  expect((await readProject(folder)).guide[3]?.text).toContain("Change the part");
});

test("the guide never says that 0.25 mm is enough when a result may need more than that (#240)", async () => {
  await approve(FILE);
  // One that asks for finer voxels still, one that says only in words what it needs, and one already checked finely.
  for (const [voxelSizeMm, finer] of [
    [0.5, 0.2],
    [0.5, undefined],
    [0.25, 0.15],
  ] as const) {
    await check("inconclusive", voxelSizeMm, finer);
    const text = (await readProject(folder)).guide[3]?.text;
    expect(text).toStartWith("Nothing failed, but 1 result is inconclusive. Open it to see what would settle it.");
    expect(text).not.toContain("0.25");
  }
});

test("without a model, the next step is to ask the agent for one (#240)", async () => {
  await approve(FILE);
  expect((await readProject(folder)).noModel).toBeUndefined();
  await rm(at("model", "Part.cs"));
  const view = await readProject(folder);
  expect(view.noModel).toBe(true);
  expect(view.guide.find((it) => it.state === "now")).toMatchObject({
    step: "check",
    text: "Ask the agent to make the part. It has no model yet.",
  });
  expect(await reviewInWindow(folder, "test")).toMatchObject({ afterApproval: "Now ask the agent to make the part." });
});

test("a problem with the model never keeps the review shut (#240)", async () => {
  await approve(FILE);
  await rm(at("model"), { recursive: true });
  await writeFile(at("model"), "not a folder");
  expect(await reviewInWindow(folder, "test")).toMatchObject({ steps: [], afterApproval: expect.any(String) });
});

test("a file that can't be read for a moment isn't shown as a change, and one that stays so is (#240)", async () => {
  await approve(FILE);
  const seen: ProjectView[] = [];
  const watcher = watcherOf(folder, (view) => seen.push(view), 60_000);
  try {
    await watcher.look();
    expect(seen.map((it) => it.approved ?? false)).toEqual([true]);
    // A folder in the file's place can't be read on any system.
    await rm(at("requirements.yaml"));
    await mkdir(at("requirements.yaml"));
    const looked = watcher.look();
    await Bun.sleep(120);
    await rm(at("requirements.yaml"), { recursive: true });
    await writeFile(at("requirements.yaml"), FILE);
    await looked;
    expect(seen.map((it) => it.approved ?? false)).toEqual([true]);

    await rm(at("requirements.yaml"));
    await mkdir(at("requirements.yaml"));
    await watcher.look();
    expect(seen.length).toBe(2);
    expect(seen[1]?.approved).toBeUndefined();
  } finally {
    watcher.stop();
  }
});

test("requirements that wait are never called missing (#240)", async () => {
  const store = new RequirementsStore(folder);
  expect(notes(await readProject(folder))).toContain("There are no requirements yet.");
  await store.propose(FILE, { proposedBy: "agent over MCP", reason: "Why" });
  expect(notes(await readProject(folder))).toBe("No requirements are approved yet. A proposal waits for you to read.");
});

test("a saved version is the part shown, until another is built after it", async () => {
  await approve(FILE);
  expect((await readProject(folder)).part).toBeUndefined();
  const { number } = await save();
  const saved = (await readProject(folder)).part;
  expect(saved).toMatchObject({ version: number, label: "Version 1", voxelSizeMm: 0.25 });
  expect(saved?.doubt).toBeUndefined();

  await Bun.sleep(5);
  await checkAndKeep(new ProjectVersions(folder), { voxelSizeMm: 0.5, parameters: { Plate: 9 } }, build());
  const checked = (await readProject(folder)).part;
  expect(checked).toMatchObject({ label: "Latest check, not saved", voxelSizeMm: 0.5 });
  expect(checked?.version).toBeUndefined();
  expect(checked?.key).not.toBe(saved?.key);
  // Tried with a value that isn't saved. The results are about the same part, so nothing is in doubt.
  expect(checked?.doubt).toBeUndefined();
  await writeFile(at("params.json"), '{ "Plate": 7 }');
  expect((await readProject(folder)).part?.doubt).toContain("other sizes than the ones that are saved");
  await rm(at("params.json"));
  await writeFile(at("model", "Part.cs"), "// another part\n");
  expect((await readProject(folder)).part?.doubt).toContain("The model has changed since");
});

test("a part that the results aren't about says so", async () => {
  await approve(FILE);
  await checkAndKeep(new ProjectVersions(folder), { voxelSizeMm: 0.5 }, build());
  expect((await readProject(folder)).part?.doubt).toBeUndefined();
  // As an agent's own check keeps its results without its part.
  await new ProjectVersions(folder).check({ voxelSizeMm: 0.5, parameters: { Plate: 9 } }, build());
  expect((await readProject(folder)).part?.doubt).toContain("The results are about another build");
});
