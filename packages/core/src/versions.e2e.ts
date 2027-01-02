// Saves and rebuilds with the real worker, so it needs "bun run build" first. See "test" in scripts/dev.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashText, RequirementsStore } from "@patina/requirements";

const root = join(import.meta.dir, "../../..");
let temporary: string;
let folder: string;
beforeAll(async () => {
  temporary = await mkdtemp(join(tmpdir(), "patina-e2e-"));
  // PicoGK can't write to a path like this on Windows, and a build adds about 100 characters to it.
  folder = join(temporary, "проект-部品".padEnd(Math.max(180 - temporary.length, 20), "-"));
  await cp(join(root, "examples/bracket/model"), join(folder, "model"), { recursive: true });
});
afterAll(() => rm(temporary, { recursive: true, force: true }));

async function patina(...args: string[]) {
  const command = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), ...args], {
    cwd: folder,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [output, errors, code] = await Promise.all([
    new Response(command.stdout).text(),
    new Response(command.stderr).text(),
    command.exited,
  ]);
  return { output, errors, code };
}

/** Writes requirements.yaml and approves it, as the user would in the desktop app. */
async function approve(project: string, text: string) {
  await Bun.write(join(project, "requirements.yaml"), text);
  const result = await new RequirementsStore(project).approveAsIs({
    approvedBy: "user",
    shownTextHash: hashText(text),
  });
  if (!result.ok) throw new Error(result.problem);
}

test("saves two versions, goes back to the first and rebuilds it exactly", async () => {
  const model = await Bun.file(join(folder, "model/Bracket.cs")).text();
  expect((await patina("save", "--voxel", "0.5", "--note", "first")).code).toBe(0);
  await Bun.write(join(folder, "model/Bracket.cs"), model.replace("60, 40, Plate", "50, 40, Plate"));
  expect((await patina("save", "--voxel", "0.5", "--param", "Plate=6")).code).toBe(0);

  const { output } = await patina("compare", "1", "2");
  expect(output).toContain("Model         changed");
  expect(output).toContain("Plate: 5 → 6");
  expect(output).toMatch(/Region {8}load_face: [\d.]+ mm² → [\d.]+ mm² \(-/);
  expect(output).toContain("60.0 × 40.0 × 60.0 mm → 50.0 × 40.0 × 60.0 mm");

  expect((await patina("restore", "1")).code).toBe(0);
  expect(await Bun.file(join(folder, "model/Bracket.cs")).text()).toBe(model);
  await rm(join(folder, "versions/0001/part.vdb"));
  const rebuilt = await patina("rebuild", "1");
  expect(rebuilt.code).toBe(0);
  expect(rebuilt.output).toContain("is identical");
  expect(rebuilt.output).toContain("Replaced, because missing or damaged: its saved voxels.");
  expect((await patina("rebuild", "1")).output).toBe("Version 1 was rebuilt, and is identical.\n");
  expect(await Bun.file(join(folder, "versions/0001/part.vdb")).exists()).toBe(true);

  for (const format of ["3mf", "vdb", "stl"]) {
    const exported = await patina("export", "1", "--format", format);
    expect(exported.code).toBe(0);
    expect(exported.output).toContain("Not passed. There are no requirements, so nothing can pass.");
    expect(exported.output.includes("no room for")).toBe(format === "stl");
    expect(exported.output).not.toContain("needs a sandbox");
    expect(Bun.file(join(folder, `Bracket-v1.${format}`)).size).toBeGreaterThan(10_000);
  }
  // PicoGK wrote these beside the voxels.
  const voxels = await Bun.file(join(folder, "Bracket-v1.vdb")).bytes();
  expect(Buffer.from(voxels).includes("patina_verdict")).toBe(true);
}, 90_000);

test("checks the part against requirements.yaml, and saves each result", async () => {
  const mass = "material: alsi10mg-lpbf-as-built\nrequirements:\n  - { check: mass, max: 120, unit: g }\n";
  await approve(folder, mass);
  const passed = await patina("check", "--voxel", "0.5");
  expect(passed.output).toContain("✓ Pass          mass: at most 120 g");
  expect(passed.output).toContain("The only requirement passed.");
  expect(passed.code).toBe(0);

  // The highest stress is at the edge of a held screw hole, where a simulation can't be trusted.
  const shelf = (region: string) =>
    `${mass}  - { check: size, max: [60, 40, 50], unit: mm }\n  - { check: safety_factor, min: 2, load: shelf }\n` +
    `loads:\n  - { name: shelf, region: ${region}, force: [0, 0, -30], unit: N }\nsupports:\n  - { region: bolt_holes, fixed: all }\n`;
  // The model marks load_face, so a load on anything else would act on nothing.
  await approve(folder, shelf("shelf_top"));
  for (const command of ["check", "save"]) {
    const lost = await patina(command, "--voxel", "0.5");
    expect(lost.errors).toContain('refers to the region "shelf_top", which the model doesn\'t mark');
    expect(lost.errors).toContain('marks only the regions "bolt_holes", "load_face"');
    expect(lost.code).toBe(1);
  }

  await approve(folder, shelf("load_face"));
  const mixed = await patina("check", "--voxel", "0.5");
  expect(mixed.output).toContain("1 of 3 requirements passed: 1 failed, 1 inconclusive.");
  expect(mixed.output).toMatch(/Region {2}bolt_holes: [\d.]+ mm² around \(2\.5, 20\.0, /);
  expect(mixed.code).toBe(1);

  const saved = await patina("save", "--voxel", "0.5");
  expect(saved.output).toContain("1 of 3 requirements passed");
  expect(saved.output).toContain("Not passed. It didn't pass.");
  expect(saved.code).toBe(0);
  const { checks, regions } = await Bun.file(join(folder, "versions/0003/results.json")).json();
  expect(regions.map((it: { name: string }) => it.name)).toEqual(["bolt_holes", "load_face"]);
  expect(checks.map((it: { outcome: string }) => it.outcome)).toEqual(["pass", "fail", "inconclusive"]);
  expect(checks[0]).toMatchObject({ unit: "kg", voxelSizeMm: 0.5, method: expect.stringContaining("AlSi10Mg") });

  for (const format of ["md", "pdf"])
    expect((await patina("report", "3", "--format", format)).output).toContain("Not passed. It didn't pass.");
  const report = await Bun.file(join(folder, "Bracket-v3-report.md")).text();
  // The values and sources are those of the material list.
  expect(report).toContain("| density | 2.67 g/cm3 | As built, EOS M 290,");
  expect(report).toContain("| Requirements | Approved in Patina when the version was saved |");
  expect(Bun.file(join(folder, "Bracket-v3-report-part.png")).size).toBeGreaterThan(5_000);
  expect(await Bun.file(join(folder, "Bracket-v3-report.pdf")).slice(0, 5).text()).toBe("%PDF-");
  await rm(join(folder, "requirements.yaml"));
  await rm(join(folder, "requirements-history.jsonl"));
}, 90_000);

// A good teardrop hole. Its peak is a narrow strip, which only voxels of about 0.1 mm can tell from one that is too wide.
const TEARDROP = `using System.Numerics;
using Patina.Sdk;
using PicoGK;

[MaxSize(20, 12, 20)]
public sealed class Teardrop : IDesign
{
    public Voxels Build(Library lib)
    {
        var part = new Plate(new(0, 0, 0), new(20, 12, 20)).Build(lib);
        part.BoolSubtract(new BoltHole(new(10, 0, 8), Vector3.UnitY, 6, 12) { Teardrop = true, TeardropAngle = 55 }.Build(lib));
        return part;
    }
}
`;

test("passes a good teardrop hole without being told a voxel size", async () => {
  const project = join(temporary, "teardrop");
  await Bun.write(join(project, "model/Teardrop.cs"), TEARDROP);
  // The wall limit alone would ask for 0.333 mm, from where two rebuilds don't reach 0.1 mm.
  await approve(
    project,
    "requirements:\n  - { check: overhang_angle, min: 45, unit: deg }\n  - { check: min_wall, min: 1, unit: mm }\n",
  );

  const { output, errors, code } = await patina("check", "--project", project);
  expect(errors).toContain("Building again with 0.2 mm voxels");
  expect(errors).toContain("Building again with 0.1 mm voxels");
  expect(output).toContain("This is about the part built with 0.1 mm voxels");
  expect(output).toContain("All 2 requirements passed.");
  expect(code).toBe(0);
}, 90_000);

test("a teardrop hole that needs smaller voxels still gets a stress, on larger voxels of the same part", async () => {
  const project = join(temporary, "loaded-teardrop");
  const model = TEARDROP.replace(
    "    public Voxels Build",
    "    public Regions Regions { get; } = new();\n\n    public Voxels Build",
  ).replace(
    "        var part = new Plate(new(0, 0, 0), new(20, 12, 20)).Build(lib);",
    `        var block = new Plate(new(0, 0, 0), new(20, 12, 20));
        Regions.Mark("foot", block.Face(lib, -Vector3.UnitZ));
        Regions.Mark("top", block.Face(lib, Vector3.UnitZ));
        var part = block.Build(lib);`,
  );
  await Bun.write(join(project, "model/Teardrop.cs"), model);
  await approve(
    project,
    "material: ti-6al-4v-lpbf-as-built\nloads:\n  - { name: press, region: top, force: [0, 0, -500], unit: N }\nsupports:\n  - { region: foot, fixed: all }\n" +
      "requirements:\n  - { check: overhang_angle, min: 45, unit: deg }\n  - { check: deflection, max: 1, unit: mm, load: press }\n",
  );

  const { errors, code } = await patina("save", "--project", project);
  expect(errors).toMatch(
    /Building again with 0\.1 mm voxels, because 0\.2 mm is too large to be sure of overhang_angle, near \(/,
  );
  expect(code).toBe(0);
  const { voxelSizeMm, largestSimulationVoxelMm, checks, simulations } = await Bun.file(
    join(project, "versions/0001/results.json"),
  ).json();
  expect({ voxelSizeMm, largestSimulationVoxelMm }).toEqual({ voxelSizeMm: 0.1, largestSimulationVoxelMm: 0.25 });
  expect(checks).toMatchObject([
    { outcome: "pass", voxelSizeMm: 0.1 },
    { outcome: "pass", voxelSizeMm: 0.2 },
  ]);
  expect(simulations).toMatchObject([{ load: "press", voxelSizeMm: 0.2, comparedWithMm: 0.4 }]);
  expect((await patina("rebuild", "1", "--project", project)).output).toContain("is identical");
}, 180_000);

// A solid block, so that only the voxel size can leave the wall check unsure. 1.2 mm needs voxels of 0.4 mm or less.
const BLOCK = `using System.Numerics;
using Patina.Sdk;
using PicoGK;

[MaxSize(20, 20, 20)]
public sealed class Block : IDesign, IImplicit
{
    public Voxels Build(Library lib) => new(lib, this, new BBox3(new Vector3(-1), new Vector3(21)));

    public float fSignedDistance(in Vector3 p)
    {
        var q = Vector3.Abs(p - new Vector3(10)) - new Vector3(10);
        return Vector3.Max(q, Vector3.Zero).Length() + float.Min(float.Max(q.X, float.Max(q.Y, q.Z)), 0);
    }
}
`;

test("builds again with smaller voxels when a check needs them, and keeps the part that was checked", async () => {
  const project = join(temporary, "block");
  await Bun.write(join(project, "model/Block.cs"), BLOCK);
  await approve(project, "requirements:\n  - { check: min_wall, min: 1.2, unit: mm }\n");

  const exact = await patina("check", "--project", project, "--voxel", "0.5");
  expect(exact.output).toContain("0 of 1 requirements passed: 1 inconclusive.");
  expect(exact.errors).not.toContain("Building again");
  expect(exact.code).toBe(1);

  const refined = await patina("check", "--project", project);
  expect(refined.errors).toContain("Building again with 0.4 mm voxels");
  expect(refined.output).toContain("This is about the part built with 0.4 mm voxels");
  expect(refined.code).toBe(0);

  expect((await patina("save", "--project", project)).code).toBe(0);
  const { voxelSizeMm, checks } = await Bun.file(join(project, "versions/0001/results.json")).json();
  expect(voxelSizeMm).toBe(0.4);
  expect(checks).toMatchObject([{ outcome: "pass", voxelSizeMm: 0.4 }]);
  expect((await patina("rebuild", "1", "--project", project)).output).toContain("is identical");
}, 90_000);

// A bar that is held at one end and pulled at the other.
const BAR = `using System.Numerics;
using Patina.Sdk;
using PicoGK;

[MaxSize(60, 10, 10)]
public sealed class Bar : IDesign
{
    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        var bar = new Plate(new(0, 0, 0), new(60, 10, 10));
        Regions.Mark("root", bar.Face(lib, -Vector3.UnitX));
        Regions.Mark("tip", bar.Face(lib, Vector3.UnitX));
        return bar.Build(lib);
    }
}
`;

test("keeps the stress and movement of a simulated load with the version", async () => {
  const project = join(temporary, "bar");
  await Bun.write(join(project, "model/Bar.cs"), BAR);
  await approve(
    project,
    "material: ti-6al-4v-lpbf-as-built\nrequirements:\n  - { check: deflection, max: 1, unit: mm, load: pull }\n" +
      "loads:\n  - { name: pull, region: tip, force: [5000, 0, 0], unit: N }\nsupports:\n  - { region: root, fixed: all }\n",
  );

  expect((await patina("save", "--project", project, "--voxel", "1")).code).toBe(0);
  const { checks, simulations } = await Bun.file(join(project, "versions/0001/results.json")).json();
  expect(checks).toMatchObject([{ outcome: "pass", unit: "mm" }]);
  expect(simulations).toMatchObject([
    { load: "pull", voxelSizeMm: 1, comparedWithMm: 2, movementMm: { region: "tip" }, file: "load-1.vdb" },
  ]);
  expect(simulations[0].movementMm.value).toBe(checks[0].values[0]);
  // The part, and two fields for each of its 6,000 voxels.
  expect(Bun.file(join(project, "versions/0001/simulation/load-1.vdb")).size).toBeGreaterThan(50_000);
}, 90_000);

test("finds the fluids that the requirements name, measures them, and stops when they would mix", async () => {
  const project = join(temporary, "exchanger");
  const model = (gapMm: number, extra = "") => `[MaxSize(30, 30, 20)]
public sealed class Exchanger : IDesign
{
    public Fluids Fluids { get; } = new();

    public Voxels Build(Library lib)
    {
        var block = new Plate(new(0, 0, 0), new(20, 24, 12)).Build(lib);
        var hot = new BoltHole(new(0, 7, 6), Vector3.UnitX, 6, 20).Build(lib);
        hot.BoolIntersect(block);
        var cold = new Plate(new(0, ${10 + gapMm}, 3), new(20, 21, 9)).Build(lib);
        var part = block.voxBoolSubtract(hot);
        part.BoolSubtract(cold);
        ${extra}
        foreach (var (name, space) in new[] { ("hot", hot), ("cold", cold) })
        {
            Fluids.Fill(name, space);
            foreach (var (end, x) in new[] { ("in", 0f), ("out", 20f) })
                Fluids.Open($"{name}_{end}", name, new Plate(new(x - 1, 0, 0), new(x + 1, 24, 12)).Build(lib).voxBoolIntersect(space));
        }
        return part;
    }
}
`;
  await Bun.write(join(project, "model/Exchanger.cs"), model(3));
  await approve(
    project,
    "fluids:\n  - { name: hot, inlet: hot_in, outlet: hot_out }\n  - { name: cold, inlet: cold_in, outlet: cold_out }\n" +
      "requirements:\n  - { check: single_body }\n",
  );

  const saved = await patina("save", "--project", project, "--voxel", "0.25");
  expect(saved.errors).not.toContain("error");
  expect(saved.code).toBe(0);
  expect(saved.output).toContain("The only requirement passed.");
  // π × 3² × 20 = 565.5 and 8 × 6 × 20 = 960 mm³.
  const volume = (name: string) => {
    const line = new RegExp(`Fluid   ${name}: ([\\d.]+) mm³, with the openings ${name}_in, ${name}_out\n`);
    return Number(line.exec(saved.output)?.[1]);
  };
  expect(Math.abs(volume("hot") / 565.5 - 1)).toBeLessThan(0.03);
  expect(Math.abs(volume("cold") / 960 - 1)).toBeLessThan(0.03);
  expect((await patina("rebuild", "1", "--project", project)).output).toContain("is identical");

  // What flows is accepted. Its checks show what they measured and calculated, and don't decide (#73, #72).
  const flowing = (name: string, celsius: number) =>
    `  - { name: ${name}, inlet: ${name}_in, outlet: ${name}_out, fluid: water, flow: 2, flow_unit: l/min, inlet_temperature: ${celsius}, inlet_temperature_unit: degC }\n`;
  await approve(
    project,
    `fluids:\n${flowing("hot", 60)}${flowing("cold", 15)}requirements:\n  - { check: single_body }\n` +
      "  - { check: pressure_drop, max: 20, unit: mbar, fluid: hot }\n  - { check: heat_transfer, min: 500, unit: W }\n",
  );
  const flows = await patina("check", "--project", project);
  expect(flows.code).toBe(1);
  expect(flows.output).toContain("1 of 3 requirements passed: 2 inconclusive.");
  expect(flows.output).toMatch(
    /\? Inconclusive\s+pressure_drop: at most 2000 Pa, for "hot"\n[^?]*The formulas give a pressure drop of [\d.]+ Pa for "hot", through one round channel/,
  );
  expect(flows.output).toMatch(/\? Inconclusive\s+heat_transfer: at least 500 W\n/);

  // The two stay apart, with 3 mm between them (#74).
  await approve(
    project,
    "fluids:\n  - { name: hot, inlet: hot_in, outlet: hot_out }\n  - { name: cold, inlet: cold_in, outlet: cold_out }\n" +
      "requirements:\n  - { check: separate_fluids }\n  - { check: min_fluid_wall, min: 2.5, unit: mm }\n",
  );
  const apart = await patina("check", "--project", project, "--voxel", "0.25");
  expect(apart.output).toMatch(/✓ Pass\s+separate_fluids\n\s+No fluid reaches another or the outside/);
  expect(apart.output).toMatch(/✓ Pass\s+min_fluid_wall: at least 2.5 mm\n\s+The thinnest wall is 3 mm/);
  expect(apart.output).toContain("test the printed part for leaks");
  expect(apart.code).toBe(0);

  // Then a hole 0.5 mm wide, 2 voxels, goes through the wall. The build doesn't see it, because no marks overlap.
  await Bun.write(
    join(project, "model/Exchanger.cs"),
    model(
      3,
      "var pin = new Lattice(lib); pin.AddBeam(new(11, 9, 6), 0.25f, new(11, 14, 6), 0.25f, false); part.BoolSubtract(new Voxels(pin));",
    ),
  );
  const leaking = await patina("check", "--project", project, "--voxel", "0.25");
  expect(leaking.code).toBe(1);
  expect(leaking.output).toMatch(
    /✕ Fail\s+separate_fluids\n\s+"hot" leaks into "cold" through a hole about 0\.\d+ mm wide at \(11, 11\.5, 6\) mm/,
  );
  expect(leaking.output).toMatch(/✕ Fail\s+min_fluid_wall/);

  // Now the second channel starts 1 mm inside the first.
  await Bun.write(join(project, "model/Exchanger.cs"), model(-1));
  const mixed = await patina("check", "--project", project);
  expect(mixed.code).toBe(1);
  expect(mixed.errors).toContain('The fluids "cold" and "hot" share space around (');
  expect(mixed.output).not.toContain("Pass");
}, 120_000);

test("patina build uses the project's params.json, and --param wins", async () => {
  await Bun.write(join(folder, "params.json"), '{ "Plate": 6, "Cell": 12 }');

  const { output, errors, code } = await patina("build", "model/Bracket.cs", "--voxel", "0.5", "--param", "Plate=8");

  expect(errors).toContain("Using params.json from the project: Plate=8 Cell=12");
  expect(output).toContain("Volume");
  expect(code).toBe(0);
  await rm(join(folder, "params.json"));
}, 60_000);

test("a model that doesn't compile is not saved, and the error names the real file", async () => {
  await Bun.write(join(folder, "model/Bracket.cs"), "public class Bracket : IDesign { }");

  const { errors, code } = await patina("save");

  expect(code).toBe(1);
  expect(errors).toMatch(/model[\\/]Bracket\.cs:1:\d+: CS0535/);
  expect((await patina("versions")).output.trim().split("\n")).toHaveLength(3);
}, 60_000);
