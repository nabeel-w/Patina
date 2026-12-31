// "patina explore" and the window's work with the real worker, on the test strip of the examples and a slotted one beside it.
// It needs "bun run build" first. See scripts/dev.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkDone, WorkStage } from "@patina/app-protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import { shownFolder, workFor } from "./app-work.ts";
import { PRESENT_NAME } from "./explore.ts";
import { projectCore } from "./mcp.ts";
import { readPart, readStress } from "./part-mesh.ts";

let folder: string;
let solid: string;
let requirements: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-explore-e2e-"));
  await cp(join(import.meta.dir, "../../../examples/test-strip"), folder, { recursive: true });
  // The strip's safety factor has no answer at any size, as its README says, so it would stop the search.
  const file = join(folder, "requirements.yaml");
  requirements = (await readFile(file, "utf8"))
    .split("\n")
    .filter((line) => !line.includes("check: safety_factor"))
    .join("\n");
  await writeFile(file, requirements);
  await new RequirementsStore(folder).approveAsIs({ approvedBy: "user", shownTextHash: hashText(requirements) });

  const model = join(folder, "model/TestStrip.cs");
  solid = await readFile(model, "utf8");
  const slotted = solid.replace(
    "return strip.Build(lib);",
    "var part = strip.Build(lib); part.BoolSubtract(new Plate(new(10, Width / 2 - 1, -1), new(90, Width / 2 + 1, Thickness + 1)).Build(lib)); return part;",
  );
  expect(slotted).not.toBe(solid);
  await writeFile(model, slotted);
  const core = projectCore(folder);
  const nobody = new AbortController().signal;
  // As an agent does it: nothing is kept that wasn't just built.
  expect(await core.keepConcept({ name: "Slotted", idea: "Less material" })).toMatchObject({ ok: false });
  expect(await core.check({ voxelSizeMm: 0.5, parameters: {} }, () => {}, nobody)).toMatchObject({ ok: true });
  expect(await core.keepConcept({ name: "Slotted", idea: "Less material" })).toMatchObject({ ok: true, id: 1 });
  await writeFile(model, solid);
}, 300_000);
afterAll(() => rm(folder, { recursive: true, force: true }));

test("the command compares them, and changes nothing", async () => {
  const command = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "cli.ts"),
      "explore",
      "--project",
      folder,
      "--trials",
      "16",
      "--voxel",
      "0.5",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [output, errors, code] = await Promise.all([
    new Response(command.stdout).text(),
    new Response(command.stderr).text(),
    command.exited,
  ]);
  expect({ code, errors: code ? errors : "" }).toEqual({ code: 0, errors: "" });
  expect(output).toContain("Slotted: ");
  expect(output).toContain(`${PRESENT_NAME}: `);
  expect(output).toContain("not results");
  expect(existsSync(join(folder, "versions"))).toBe(false);
  expect(existsSync(join(folder, "params.json"))).toBe(false);
  expect(await readFile(join(folder, "model/TestStrip.cs"), "utf8")).toBe(solid);
}, 900_000);

test("the window shows a design and puts it in the project, and its numbers are those of beam theory", async () => {
  const stages: WorkStage[] = [];
  const ended: WorkDone[] = [];
  const work = workFor(folder, (line) => {
    const { method, params } = JSON.parse(line);
    if (method === "work.stage") stages.push(WorkStage.parse(params));
    else ended.push(WorkDone.parse(params));
  });
  const done = async (id: number) => {
    for (;;) {
      const found = ended.find((it) => it.id === id);
      if (found) return found;
      await Bun.sleep(20);
    }
  };
  const explore = { shapes: [0, 1], trials: 16, minutes: 10 };
  const found = await done(work.start("explore", {}, { explore }));
  if (!found.ok || !found.explored) throw new Error(JSON.stringify(found));
  const points = stages.flatMap((it) => it.point ?? []);
  const plot = stages.find((it) => it.plot)?.plot;
  expect(plot?.goal).toMatchObject({ check: "deflection", unit: "mm", isMore: false });
  // Force × length³ / (3 × stiffness × width × thickness³ / 12).
  const solids = points.filter((it) => it.shape === 0 && it.goal !== undefined);
  expect(solids.length).toBeGreaterThan(3);
  const products = solids.map(({ sizes, goal = 0 }) => {
    const [thickness = 0, width = 0] = ["Thickness", "Width"].map(
      (name) => sizes.find((it) => it.name === name)?.value,
    );
    return goal * width * thickness ** 3;
  });
  // The stiffness is the same for all of them, so this product has to be too.
  expect(Math.max(...products) / Math.min(...products)).toBeLessThan(1.05);

  const point = points.find((it) => it.shape === 1 && it.good) ?? points.find((it) => it.good);
  if (!point) throw new Error("No design is good.");
  expect(await done(work.start("show", {}, { point: point.number }))).toMatchObject({ ok: true });
  const shown = await readPart(await shownFolder(folder));
  expect(shown.triangles).toBeGreaterThan(100);
  expect(await readStress(await shownFolder(folder), undefined, { mesh: shown }, shown.triangles)).toHaveLength(1);
  expect(await readFile(join(folder, "model/TestStrip.cs"), "utf8")).toBe(solid);

  const used = await done(work.start("use", {}, { point: point.number }));
  expect(used.ok).toBe(true);
  expect(used.used).toBe(true);
  expect(await readFile(join(folder, "requirements.yaml"), "utf8")).toBe(requirements);
  expect(await readFile(join(folder, ".patina/replaced/1/TestStrip.cs"), "utf8")).toBe(solid);
  expect((await readFile(join(folder, "model/TestStrip.cs"), "utf8")).includes("BoolSubtract")).toBe(point.shape === 1);
}, 900_000);
