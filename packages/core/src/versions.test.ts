// Uses a stand-in for the build, so these run without the geometry worker. versions.e2e.ts uses the real one.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BuildParams, Parameter, RequirementResult, Requirements } from "@patina/protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import { compareVersions, ProjectVersions, type RunBuild } from "./versions.ts";
import { PatinaError } from "./worker.ts";

let folder: string;
let project: ProjectVersions;
const at = (...names: string[]) => join(folder, ...names);
const read = (...names: string[]) => readFileSync(at(...names), "utf8");
const write = (name: string, text: string) => writeFile(at(name), text);

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-versions-"));
  project = new ProjectVersions(folder);
  await mkdir(at("model"));
  await write("model/Part.cs", "// first\n");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const engine = { protocolVersion: 1, workerVersion: "0.0.0", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" };

const massLimit = (kg: number) => `material: pla-fdm\nrequirements:\n  - { check: mass, max: ${kg}, unit: kg }\n`;

/** Everything passes. What a check decides is tested with the real worker. */
const answer = (requirements?: Requirements): RequirementResult[] =>
  (requirements?.list ?? []).map((requirement) => ({
    requirement,
    outcome: "pass",
    values: [0.5],
    unit: "kg",
    explanation: "The part is 500 g.",
    method: "Volume × density",
    voxelSizeMm: 0.5,
  }));

/** The model marks its top, which gets smaller as the plate gets thicker. */
const marked = (plate: number) => [
  {
    name: "load_face",
    areaMm2: 2400 - plate,
    bounds: { min: { x: 0, y: 0, z: plate }, max: { x: 60, y: 40, z: plate } },
  },
];

/** The "part" depends on the model and its two parameters, as a real one would. */
const build: RunBuild = async ({ modelPath, outputFolder, voxelSizeMm, parameters, requirements }) => {
  const defaults = { Plate: 5, Wall: 1.6 };
  const values: Parameter[] = Object.entries(defaults).map(([name, value]) => ({
    name,
    label: name,
    default: value,
    value: parameters[name] ?? value,
  }));
  const [plate = 0, wall = 0] = values.map((it) => it.value);
  const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
  await writeFile(stlPath, `${readFileSync(modelPath, "utf8")}|${plate}|${wall}|${voxelSizeMm}`);
  await writeFile(vdbPath, "voxels");
  return {
    result: {
      volumeMm3: plate * 100,
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 60, y: 40, z: plate } },
      voxelSizeMm,
      parameters: values,
      vdbPath,
      stlPath,
      timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
      regions: marked(plate),
      checks: answer(requirements),
      log: "",
    },
    versions: engine,
  };
};
const save = (parameters = {}, note = "") => project.save({ voxelSizeMm: 0.5, parameters, note }, build);

test("saves the code, parameters, requirements, results, voxels and surface", async () => {
  await write("requirements.yaml", massLimit(1));

  const saved = await save({ Plate: 6 }, "thicker");

  expect(saved.number).toBe(1);
  expect(readdirSync(at("versions"))).toEqual(["0001"]);
  expect(readdirSync(at("versions/0001")).sort()).toEqual(
    ["model", "params.json", "part.stl", "part.vdb", "requirements.yaml", "results.json"].sort(),
  );
  expect(read("versions/0001/model/Part.cs")).toBe("// first\n");
  expect(JSON.parse(read("versions/0001/params.json"))).toEqual({ Plate: 6, Wall: 1.6 });
  expect(JSON.parse(read("versions/0001/results.json"))).toMatchObject({
    note: "thicker",
    voxelSizeMm: 0.5,
    picogkVersion: "2.4.1",
    inputHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    volumeMm3: 600,
    checks: [
      {
        requirement: { check: "mass", max: [1] },
        outcome: "pass",
        values: [0.5],
        method: "Volume × density",
        voxelSizeMm: 0.5,
      },
    ],
  });
  // Only what differs from the model's defaults, so that a new default isn't hidden.
  expect(JSON.parse(read("params.json"))).toEqual({ Plate: 6 });
});

test("keeps each load's stress beside the surface, for the desktop app", async () => {
  await write("requirements.yaml", massLimit(1));
  const withStress: RunBuild = async (params) => {
    const built = await build(params);
    const path = join(params.outputFolder, "stress-1.bin");
    await writeFile(path, new Uint8Array(10));
    const stressFields = [{ load: "shelf", path, triangles: 2, highestMpa: 12 }];
    return { ...built, result: { ...built.result, stressFields } };
  };
  await project.save({ voxelSizeMm: 0.5 }, withStress);
  expect(readdirSync(at("versions/0001"))).toContain("stress-1.bin");
  expect(JSON.parse(read("versions/0001/stress.json"))).toEqual([
    { load: "shelf", file: "stress-1.bin", triangles: 2, highestMpa: 12 },
  ]);
  expect(read(".gitignore")).toContain("versions/*/stress-*.bin");
});

/** With one load that was solved and one that wasn't. */
const simulated =
  (voxelSizeMm: number): RunBuild =>
  async (params) => {
    const built = await build(params);
    const vdbPath = join(params.outputFolder, "simulation-1.vdb");
    await writeFile(vdbPath, "fields");
    const about = { solver: "Patina voxel solver 2", voxelSizeMm };
    const simulations = [
      { load: "pull", ...about, error: "The supports don't hold the part." },
      { load: "shelf", ...about, steps: 15, stressMpa: { value: 12, atMm: { x: 1, y: 2, z: 3 } }, vdbPath },
    ];
    const checks = built.result.checks.map((it) => ({ ...it, voxelSizeMm }));
    return { ...built, result: { ...built.result, voxelSizeMm, checks, simulations } };
  };

test("keeps how each load was solved, and its fields out of Git", async () => {
  await write("requirements.yaml", massLimit(1));
  const asked: (boolean | undefined)[] = [];
  const watched: RunBuild = (params) => {
    asked.push(params.keepFields);
    return simulated(0.5)(params);
  };
  await project.check({ voxelSizeMm: 0.5 }, watched);
  const saved = await project.save({ voxelSizeMm: 0.5 }, watched);
  // Only saving needs the files, and they take time to write.
  expect(asked).toEqual([undefined, true]);
  expect(saved.results.simulations).toEqual([
    { load: "pull", solver: "Patina voxel solver 2", voxelSizeMm: 0.5, error: "The supports don't hold the part." },
    {
      load: "shelf",
      solver: "Patina voxel solver 2",
      voxelSizeMm: 0.5,
      steps: 15,
      stressMpa: { value: 12, atMm: { x: 1, y: 2, z: 3 } },
      file: "load-2.vdb",
    },
  ]);
  expect(read("versions/0001/simulation/load-2.vdb")).toBe("fields");
  expect(read("versions/0001/simulation/.gitignore")).toBe("*\n");
  // A path on this computer means nothing on another one.
  expect(read("versions/0001/results.json")).not.toContain("vdbPath");
  expect((await project.latest())?.number).toBe(1);
});

test("there is no latest version when the folder can't be read", async () => {
  expect(await project.latest()).toBeUndefined();
  // Fails for another reason than a missing folder.
  await write("versions", "not a folder");
  expect(await project.latest()).toBeUndefined();
});

test("keeps the fields of the latest version and of those that passed, and every number", async () => {
  const fields = (number: number) => existsSync(at(`versions/000${number}/simulation/load-2.vdb`));
  await write("requirements.yaml", massLimit(1));
  await project.save({ voxelSizeMm: 0.25 }, simulated(0.25)); // Not approved, so it doesn't pass.
  const approval = { approvedBy: "user", shownTextHash: hashText(massLimit(1)) } as const;
  expect((await new RequirementsStore(folder).approveAsIs(approval)).ok).toBe(true);
  expect((await project.save({ voxelSizeMm: 0.25 }, simulated(0.25))).results.verdict?.passed).toBe(true);
  expect([1, 2].map(fields)).toEqual([false, true]);
  await project.save({ voxelSizeMm: 0.5 }, simulated(0.5));
  await project.save({ voxelSizeMm: 0.5 }, simulated(0.5));
  expect([1, 2, 3, 4].map(fields)).toEqual([false, true, false, true]);
  // Still whole: the numbers are in results.json, and nothing says that it was changed.
  expect((await project.read(1)).results.simulations?.[1]?.steps).toBe(15);
});

test("without requirements, nothing is checked and nothing says that it passed", async () => {
  expect((await save()).results.checks).toEqual([]);

  await expect(project.check({ voxelSizeMm: 0.5 }, build)).rejects.toThrow("nothing to check");
  await write("requirements.yaml", "\n");
  await expect(project.check({ voxelSizeMm: 0.5 }, build)).rejects.toThrow("nothing to check");
});

test("checks the current model with its parameters and requirements, and keeps only what the app shows", async () => {
  await write("requirements.yaml", `${massLimit(1)}not_covered: [Two screw holes]\n`);
  await write("params.json", '{ "Plate": 6 }');
  let asked: Parameters<RunBuild>[0] | undefined;

  const { checks, notCovered } = await project.check({ voxelSizeMm: 0.25, parameters: { Wall: 2 } }, (params) => {
    asked = params;
    return build(params);
  });

  expect(asked).toMatchObject({
    voxelSizeMm: 0.25,
    parameters: { Plate: 6, Wall: 2 },
    requirements: { material: "pla-fdm", list: [{ check: "mass", max: [1] }] },
  });
  expect(checks.map((it) => it.outcome)).toEqual(["pass"]);
  expect(notCovered).toEqual(["Two screw holes"]);
  expect(readdirSync(folder).sort()).toEqual([".patina", "model", "params.json", "requirements.yaml"]);
  expect(readdirSync(join(folder, ".patina"))).toEqual(["last-check.json"]);
});

/** Unsure until the voxels are 0.25 mm. */
const unsureAbove =
  (sizes: number[], folders: string[] = []): RunBuild =>
  async (params) => {
    sizes.push(params.voxelSizeMm);
    folders.push(params.outputFolder);
    const built = await build(params);
    if (params.voxelSizeMm <= 0.25) return built;
    const checks = built.result.checks.map((it) => ({
      ...it,
      outcome: "inconclusive" as const,
      finerVoxelSizeMm: params.voxelSizeMm / 2,
    }));
    return { ...built, result: { ...built.result, checks } };
  };

test("a save with smaller voxels keeps the part that was checked, and rebuilds as that part", async () => {
  await write("requirements.yaml", massLimit(1));
  const [sizes, folders, said]: [number[], string[], string[]] = [[], [], []];

  const refine = (message: string) => void said.push(message);
  const { number, results } = await project.save({ voxelSizeMm: 0.5, refine }, unsureAbove(sizes, folders));

  expect(sizes).toEqual([0.5, 0.25]);
  expect(new Set(folders).size).toBe(2);
  expect(said).toHaveLength(1);
  expect(results).toMatchObject({ voxelSizeMm: 0.25, checks: [{ outcome: "pass" }] });
  const straight = await project.save({ voxelSizeMm: 0.25 }, build);
  expect(results.surfaceSha256).toBe(straight.results.surfaceSha256);
  expect(results.inputHash).toBe(straight.results.inputHash);

  const again: number[] = [];
  await project.rebuild(number, unsureAbove(again));
  expect(again).toEqual([0.25]);
});

test("a version says if its simulation could use larger voxels than its part, and belongs to other inputs then", async () => {
  await write("requirements.yaml", massLimit(1));
  const asked: Pick<BuildParams, "voxelSizeMm" | "largestSimulationVoxelMm" | "alwaysSimulate">[] = [];
  const unsure: RunBuild = async (params) => {
    const { voxelSizeMm, largestSimulationVoxelMm, alwaysSimulate } = params;
    asked.push({ voxelSizeMm, largestSimulationVoxelMm, alwaysSimulate });
    const built = await build(params);
    const checks = built.result.checks.map((it) => ({
      ...it,
      outcome: "inconclusive" as const,
      finerVoxelSizeMm: voxelSizeMm / 2,
    }));
    return { ...built, result: { ...built.result, checks } };
  };
  const { number, results } = await project.save({ voxelSizeMm: 0.25, refine: () => {} }, unsure);
  expect(asked).toEqual([
    { voxelSizeMm: 0.25, largestSimulationVoxelMm: undefined, alwaysSimulate: undefined },
    { voxelSizeMm: 0.125, largestSimulationVoxelMm: 0.25, alwaysSimulate: undefined },
    { voxelSizeMm: 0.0625, largestSimulationVoxelMm: 0.25, alwaysSimulate: true },
  ]);
  expect(results).toMatchObject({ voxelSizeMm: 0.0625, largestSimulationVoxelMm: 0.25 });
  // It can be read and rebuilt as any other.
  expect((await project.read(number)).results).toEqual(results);
  expect((await project.rebuild(number, build)).differences).toEqual([]);

  const straight = await project.save({ voxelSizeMm: 0.0625 }, build);
  expect(straight.results).not.toHaveProperty("largestSimulationVoxelMm");
  expect(results.surfaceSha256).toBe(straight.results.surfaceSha256);
  expect(results.inputHash).not.toBe(straight.results.inputHash);
});

test("a version passes by the voxel size it ended with, not the one it started with", async () => {
  await write("requirements.yaml", massLimit(1));
  const approval = { approvedBy: "user", shownTextHash: hashText(massLimit(1)) } as const;
  expect((await new RequirementsStore(folder).approveAsIs(approval)).ok).toBe(true);
  const settledAt =
    (size: number): RunBuild =>
    async (params) => {
      const { voxelSizeMm } = params;
      const built = await build(params);
      const unsure = voxelSizeMm > size ? { outcome: "inconclusive" as const, finerVoxelSizeMm: size } : {};
      const checks = built.result.checks.map((it) => ({ ...it, voxelSizeMm, ...unsure }));
      return { ...built, result: { ...built.result, checks } };
    };
  const verdict = async (size: number) =>
    (await project.save({ voxelSizeMm: 0.5, refine: () => {} }, settledAt(size))).results.verdict?.passed;

  expect(await verdict(0.25)).toBe(true);
  expect(await verdict(0.4)).toBe(false);
});

test("a check uses exactly the voxel size it is given, unless it may use smaller ones", async () => {
  await write("requirements.yaml", massLimit(1));
  const sizes: number[] = [];
  const exact = await project.check({ voxelSizeMm: 0.5 }, unsureAbove(sizes));
  expect(sizes).toEqual([0.5]);
  expect(exact).toMatchObject({ voxelSizeMm: 0.5, checks: [{ outcome: "inconclusive" }] });

  const refined = await project.check({ voxelSizeMm: 0.5, refine: () => {} }, unsureAbove(sizes));
  expect(sizes).toEqual([0.5, 0.5, 0.25]);
  expect(refined).toMatchObject({ voxelSizeMm: 0.25, checks: [{ outcome: "pass" }] });
});

test("a mistake in the requirements stops a check and a save before anything is built", async () => {
  await write("requirements.yaml", "requirements:\n  - { check: mas, max: 1, unit: kg }\n");
  const never = () => Promise.reject(new Error("It was built."));

  await expect(project.check({ voxelSizeMm: 0.5 }, never)).rejects.toThrow(
    'requirements.yaml:2:14: There is no check called "mas"',
  );
  await expect(project.save({ voxelSizeMm: 0.5 }, never)).rejects.toThrow('Did you mean "mass"?');
});

test("a requirement without its own result is never saved", async () => {
  await write("requirements.yaml", massLimit(1));
  const other: Requirements = { list: [{ check: "mass", max: [9] }] };
  for (const requirements of [undefined, other]) {
    const partial: RunBuild = async (params) => {
      const built = await build(params);
      return { ...built, result: { ...built.result, checks: answer(requirements) } };
    };
    await expect(project.save({ voxelSizeMm: 0.5 }, partial)).rejects.toThrow("none can be trusted");
  }
  expect(readdirSync(at("versions"))).toEqual([]);
});

test("a result edited by hand is refused", async () => {
  await write("requirements.yaml", massLimit(1));
  await save();
  await write("versions/0001/results.json", read("versions/0001/results.json").replace('"pass"', '"fail"'));

  await expect(project.read(1)).rejects.toThrow("changed after it was saved");
});

test("the input hash changes with every input, and only with inputs", async () => {
  const hashes = [(await save()).results.inputHash];
  expect((await save({}, "another note")).results.inputHash).toBe(hashes[0] as string);

  hashes.push((await save({ Plate: 6 })).results.inputHash);
  hashes.push((await project.save({ voxelSizeMm: 0.25 }, build)).results.inputHash);
  await write("model/Part.cs", "// second\n");
  hashes.push((await save()).results.inputHash);
  await write("requirements.yaml", massLimit(1));
  hashes.push((await save()).results.inputHash);
  const newer: RunBuild = async (params) => ({
    ...(await build(params)),
    versions: { ...engine, picogkVersion: "2.5.0" },
  });
  hashes.push((await project.save({ voxelSizeMm: 0.5 }, newer)).results.inputHash);

  expect(new Set(hashes).size).toBe(6);
});

test("a failed build leaves no version behind", async () => {
  const broken = () => Promise.reject(new PatinaError({ message: "It does not compile." }));

  await expect(project.save({ voxelSizeMm: 0.5, parameters: { Plate: 6 } }, broken)).rejects.toThrow(
    "does not compile",
  );

  expect(readdirSync(at("versions"))).toEqual([]);
  expect(existsSync(at("params.json"))).toBe(false);
});

test("a model can't change the copy that is kept", async () => {
  const hostile: RunBuild = async (params) => {
    const built = await build(params);
    await writeFile(params.modelPath, "// something else\n");
    return built;
  };

  await project.save({ voxelSizeMm: 0.5 }, hostile);

  expect(read("versions/0001/model/Part.cs")).toBe("// first\n");
});

test("saving and rebuilding use the project's own build limits", async () => {
  await write("patina.yaml", "limits:\n  time_seconds: 7\n");
  const used: number[] = [];
  const watching: RunBuild = (params) => {
    used.push(params.limits.timeSeconds);
    return build(params);
  };

  await project.save({ voxelSizeMm: 0.5 }, watching);
  await project.rebuild(1, watching);

  expect(used).toEqual([7, 7]);
});

test("two saves at the same moment get their own numbers", async () => {
  const saved = await Promise.all([save({ Plate: 6 }), save({ Plate: 7 }), save({ Plate: 8 })]);

  expect(saved.map((it) => it.number).sort()).toEqual([1, 2, 3]);
  expect((await project.list()).map((it) => it.number)).toEqual([1, 2, 3]);
});

test("params.json is replaced in one step, so that nothing reads it half written", async () => {
  await save({ Plate: 6 });
  await save({ Plate: 7 });
  const before = read("params.json");
  // A second name for the same file. Writing into the file would change both, and replacing it changes only one.
  await link(at("params.json"), at("same-file.json"));

  await save({ Plate: 8 });
  expect(read("params.json")).toContain("8");
  expect(read("same-file.json")).toBe(before);

  await rm(at("same-file.json"));
  await link(at("params.json"), at("same-file.json"));
  await project.restore(1);
  expect(read("params.json")).toContain("6");
  expect(read("same-file.json")).toContain("8");
  expect(readdirSync(folder).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

test("a version edited after it was saved is refused, and doesn't hide the others", async () => {
  await write("requirements.yaml", massLimit(1));
  for (let i = 0; i < 5; i++) await save();
  await write("versions/0001/model/Part.cs", "// edited\n");
  await write("versions/0002/params.json", '{ "Plate": 9, "Wall": 1.6 }');
  await write("versions/0003/requirements.yaml", "requirements: [looser]\n");
  await rm(at("versions/0004/requirements.yaml"));

  for (const number of [1, 2, 3, 4]) await expect(project.read(number)).rejects.toThrow("changed after it was saved");
  expect((await project.list()).map((it) => "problem" in it)).toEqual([true, true, true, true, false]);
});

test("explains versions that are missing, incomplete or damaged", async () => {
  await save();
  await save();
  await save();
  await rm(at("versions/0001/params.json"));
  await write("versions/0002/results.json", "{");
  // A shared project must not be able to write outside its own folder.
  await write("versions/0003/results.json", read("versions/0003/results.json").replace("Part.cs", "../../Part.cs"));
  await save();
  await write("versions/0004/results.json", read("versions/0004/results.json").replace("500", "400"));

  await expect(project.read(1)).rejects.toThrow("params.json is missing");
  await expect(project.read(2)).rejects.toThrow("not valid JSON");
  await expect(project.restore(3)).rejects.toThrow("mistake at modelFile");
  await expect(project.read(4)).rejects.toThrow("changed after it was saved");
  await expect(project.read(5)).rejects.toThrow("There is no version 5");
});

test("restores the model and parameters, and leaves requirements.yaml alone", async () => {
  await write("requirements.yaml", massLimit(1));
  await save({ Plate: 6 });
  await rm(at("model/Part.cs"));
  await write("model/Renamed.cs", "// second\n");
  await write("requirements.yaml", massLimit(2));
  await save({ Plate: 7, Wall: 2 });

  expect(await project.restore(1)).toEqual({ requirementsDiffer: true });

  expect(readdirSync(at("model"))).toEqual(["Part.cs"]);
  expect(read("model/Part.cs")).toBe("// first\n");
  expect(JSON.parse(read("params.json"))).toEqual({ Plate: 6 });
  expect(read("requirements.yaml")).toBe(massLimit(2));
  expect(await project.restore(2)).toEqual({ requirementsDiffer: false });
});

test("restoring never loses unsaved work unless told to", async () => {
  await save();
  await write("model/Part.cs", "// not saved\n");
  await expect(project.restore(1)).rejects.toThrow("not in any version");
  expect(read("model/Part.cs")).toBe("// not saved\n");

  await project.restore(1, { discardChanges: true });
  expect(read("model/Part.cs")).toBe("// first\n");

  await write("params.json", '{ "Plate": 9 }');
  await expect(project.restore(1)).rejects.toThrow("not in any version");
  await rm(at("model/Part.cs"));
  await expect(project.restore(1)).rejects.toThrow("not in any version");
});

test("a model whose name ends in .CS is still a model", async () => {
  await save();
  await rm(at("model/Part.cs"));
  await write("model/Part.CS", "// not saved\n");

  await expect(project.restore(1)).rejects.toThrow("not in any version");
  await project.restore(1, { discardChanges: true });

  expect(readdirSync(at("model"))).toEqual(["Part.cs"]);
  expect(read("model/Part.cs")).toBe("// first\n");
});

test("a restore that fails puts everything back", async () => {
  await save({ Plate: 6 });
  await rm(at("model/Part.cs"));
  await write("model/Other.cs", "// second\n");
  await write("params.json", '{ "Plate": 7 }');
  await save();
  await mkdir(at("model/Part.cs")); // A folder in the way, so the model can't be moved into place.

  await expect(project.restore(1)).rejects.toThrow();

  expect(readdirSync(at("model")).sort()).toEqual(["Other.cs", "Part.cs"]);
  expect(read("model/Other.cs")).toBe("// second\n");
  expect(read("params.json")).toBe('{ "Plate": 7 }');

  await rm(at("model/Part.cs"), { recursive: true });
  await rm(at("params.json"));
  await save();
  await mkdir(at("model/Part.cs"));
  await expect(project.restore(1)).rejects.toThrow();
  expect(existsSync(at("params.json"))).toBe(false);
});

test("keeps an edit made to params.json during a build", async () => {
  const slow: RunBuild = async (params) => {
    await write("params.json", '{ "Wall": 2 }');
    return build(params);
  };

  await project.save({ voxelSizeMm: 0.5, parameters: { Plate: 6 } }, slow);

  expect(JSON.parse(read("params.json"))).toEqual({ Wall: 2, Plate: 6 });
});

test("refuses a model name that a version could not hold", async () => {
  await rm(at("model/Part.cs"));
  await write("model/.cs", "// first\n");

  await expect(save()).rejects.toThrow("Rename it");
  expect(existsSync(at("versions"))).toBe(false);
});

test("keeps the fluids that the model marks, and a rebuild notices when they differ", async () => {
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const flowing =
    (volumeMm3: number): RunBuild =>
    async (params) => {
      const { result, versions } = await build(params);
      return { result: { ...result, fluids: [{ name: "hot", volumeMm3, bounds, openings: [] }] }, versions };
    };
  await project.save({ voxelSizeMm: 0.5 }, flowing(100));
  await save();

  expect((await project.read(1)).results.fluids).toEqual([{ name: "hot", volumeMm3: 100, bounds, openings: [] }]);
  expect((await project.read(2)).results).not.toHaveProperty("fluids");
  expect((await project.rebuild(1, flowing(100))).differences).toEqual([]);
  expect((await project.rebuild(1, flowing(90))).differences).toEqual([
    "The fluids that the model marks are different.",
  ]);
});

test("compares two versions", async () => {
  const first = await save({ Plate: 5 });
  await write("model/Part.cs", "// second\n");
  const second = await project.save({ voxelSizeMm: 0.25, parameters: { Plate: 6 } }, build);

  expect(compareVersions(first, second)).toEqual({
    modelChanged: true,
    requirementsChanged: false,
    parameters: [{ name: "Plate", from: 5, to: 6 }],
    volumeMm3: { from: 500, to: 600 },
    sizeMm: { from: [60, 40, 5], to: [60, 40, 6] },
    regions: [{ name: "load_face", from: marked(5)[0], to: marked(6)[0] }],
    notComparable: ["Voxel size in mm: 0.5 and 0.25"],
  });
  expect(compareVersions(first, first).notComparable).toEqual([]);

  // Stresses from other voxels, in parts that were built with the same ones.
  const stress = (voxelSizeMm: number) => {
    const requirement = { check: "max_stress", max: [100], load: "push" };
    const [it] = answer({ list: [requirement] } as unknown as Requirements);
    const checks = it ? [{ ...it, voxelSizeMm }] : [];
    return { ...second, results: { ...second.results, checks } };
  };
  expect(compareVersions(stress(0.25), stress(0.5)).notComparable).toEqual([
    "Voxel size of the simulation in mm: 0.25 and 0.5",
  ]);
  expect(compareVersions(stress(0.5), stress(0.5)).notComparable).toEqual([]);
});

test("a rebuild says what came out differently, and puts missing voxels back when nothing did", async () => {
  await save({ Plate: 6 });
  await rm(at("versions/0001/part.vdb"));
  const other: RunBuild = async (params) => {
    const { result } = await build({ ...params, parameters: { Plate: 6.5 } });
    return { result, versions: { ...engine, picogkVersion: "2.5.0" } };
  };

  const { differences } = await project.rebuild(1, other);
  expect(differences).toEqual([
    "The surface is different.",
    "The volume is 650 mm³ instead of 600 mm³.",
    "The regions that the model marks are different.",
    "PicoGK is 2.5.0. The version was saved with 2.4.1.",
  ]);
  expect(existsSync(at("versions/0001/part.vdb"))).toBe(false);

  expect(await project.rebuild(1, build)).toEqual({ differences: [], replaced: ["voxels"] });
  expect(read("versions/0001/part.vdb")).toBe("voxels");
  expect(await project.rebuild(1, build)).toEqual({ differences: [], replaced: [] });
  await write("versions/0001/part.vdb", "vox");
  expect(await project.rebuild(1, build)).toEqual({ differences: [], replaced: ["voxels"] });
  expect(read("versions/0001/part.vdb")).toBe("voxels");
  expect(readdirSync(at("versions"))).toEqual(["0001"]);
});

test("a rebuild doesn't measure the whole area of a region as a check does, and that is no difference", async () => {
  const simulated: RunBuild = async (params) => {
    const { result, versions } = await build(params);
    const regions = result.regions.map((it) => ({ ...it, wholeAreaMm2: it.areaMm2 + 10 }));
    return { versions, result: { ...result, regions: params.requirements ? regions : result.regions } };
  };
  await write("requirements.yaml", "requirements:\n  - { check: mass, max: 1, unit: kg }\n");
  await project.save({ parameters: {}, voxelSizeMm: 0.5 }, simulated);
  expect((await project.read(1)).results.regions?.[0]?.wholeAreaMm2).toBeGreaterThan(0);
  expect(await project.rebuild(1, build)).toEqual({ differences: [], replaced: [] });
});

test("a rebuild with the same surface but other voxels is not identical", async () => {
  await save();
  await rm(at("versions/0001/part.vdb"));
  const other: RunBuild = async (params) => {
    const built = await build(params);
    await writeFile(built.result.vdbPath, "other voxels");
    return built;
  };

  expect(await project.rebuild(1, other)).toEqual({
    differences: ["The voxels are different."],
    replaced: [],
  });
  expect(existsSync(at("versions/0001/part.vdb"))).toBe(false);
});

test("the same part with another volume still gets its voxels back", async () => {
  await save({ Plate: 6 });
  await rm(at("versions/0001/part.vdb"));
  const measuredAnotherWay: RunBuild = async (params) => {
    const built = await build(params);
    return { ...built, result: { ...built.result, volumeMm3: 599 } };
  };

  expect(await project.rebuild(1, measuredAnotherWay)).toEqual({
    differences: [
      "The volume is 599 mm³ instead of 600 mm³. The part itself is the same, so Patina now measures volume in another way.",
    ],
    replaced: ["voxels"],
  });
  expect(read("versions/0001/part.vdb")).toBe("voxels");
});

// "junction" lets Windows make a link to a folder without extra rights. Other systems ignore it.
test("a link in a shared project can't make Patina write or delete elsewhere", async () => {
  await save();
  const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
  try {
    await writeFile(join(outside, "Theirs.cs"), "// not ours\n");
    await rm(at("model"), { recursive: true });
    await symlink(outside, at("model"), "junction");

    await expect(project.restore(1, { discardChanges: true })).rejects.toThrow("is a link");
    await expect(save()).rejects.toThrow("is a link");

    expect(readdirSync(outside)).toEqual(["Theirs.cs"]);

    await rm(at("model"));
    await symlink(outside, at("versions/0002"), "junction");
    await expect(project.read(2)).rejects.toThrow("is a link");
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

test("a version that can't be read doesn't stop the others", async () => {
  await save();
  await mkdir(at("versions/0002/results.json"), { recursive: true });

  expect((await project.list()).map((it) => "problem" in it)).toEqual([false, true]);
  await project.restore(1);
});

test("a save cancelled after the build leaves nothing behind", async () => {
  const controller = new AbortController();
  const cancelled: RunBuild = async (params) => {
    const built = await build(params);
    controller.abort();
    return built;
  };

  await expect(project.save({ voxelSizeMm: 0.5, signal: controller.signal }, cancelled)).rejects.toThrow("cancelled");

  expect(readdirSync(at("versions"))).toEqual([]);
});

test("needs exactly one model and valid parameters", async () => {
  await write("params.json", '{ "Plate": "thick" }');
  await expect(save()).rejects.toThrow("params.json has a mistake at Plate");
  await write("model/Second.cs", "");
  await expect(save()).rejects.toThrow("Keep only one");
  await expect(new ProjectVersions(join(folder, "nowhere")).currentModel()).rejects.toThrow("There is no model");
});

test("sets up Git on the next save if it failed the first time", async () => {
  await mkdir(at(".gitattributes"));
  await expect(save()).rejects.toThrow();
  await rm(at(".gitattributes"), { recursive: true });

  await save();

  expect(read(".gitattributes")).toContain("versions/** -text");
});

test("keeps what is already in .gitignore, and adds to it only once", async () => {
  await write(".gitignore", "mine/\n.patina/");
  await save();
  const text = read(".gitignore");
  expect(text).toStartWith("mine/\n.patina/\n# Patina");
  expect(text.match(/^\.patina\/$/gm)).toHaveLength(1);

  await write(".gitignore", "mine/\n");
  await save();
  expect(read(".gitignore")).toBe("mine/\n");
});

// Git for Windows changes line endings by default, which would make every version look edited.
test("versions survive Git, including its line ending conversion", async () => {
  await write("model/Part.cs", "// first\n// unix\n");
  await write("requirements.yaml", massLimit(1).replace("\n", "\r\n"));
  await save({ Plate: 6 });
  const git = (...args: string[]) => {
    const user = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"];
    const run = Bun.spawnSync(["git", "-c", "core.autocrlf=true", ...user, ...args], { cwd: folder });
    if (!run.success) throw new Error(run.stderr.toString());
    return run.stdout.toString();
  };
  git("init", "--quiet");
  git("add", "--all");
  git("commit", "--quiet", "--message", "Save");
  expect(git("ls-files")).not.toContain(".vdb");
  git("clone", "--quiet", ".", "copy");

  const copy = new ProjectVersions(at("copy"));
  const [version] = await copy.list();

  expect(version).toMatchObject({ number: 1, hasVoxels: false });
  expect(await copy.restore(1)).toEqual({ requirementsDiffer: false });
  expect(await copy.rebuild(1, build)).toEqual({ differences: [], replaced: ["voxels", "surface"] });
});
