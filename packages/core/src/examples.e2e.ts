// The example projects of the user guide: each is checked, saved and rebuilt with the real worker, and has to
// give the results that the guide and its README describe. It needs "bun run build" first. See scripts/dev.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FINE_VOXEL_MM, hashText, RequirementsStore } from "@patina/requirements";
import { EXAMPLE_MATERIAL, exampleRequirements } from "./example.ts";
import { ProjectVersions } from "./versions.ts";

const examples = join(import.meta.dir, "../../../examples");
let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-examples-e2e-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

/** What each requirement has to give at 0.25 mm voxels, unless VOXEL_MM says otherwise. An example that isn't here fails the first test. */
const EXPECTED: Record<string, Record<string, string>> = {
  bracket: { mass: "pass", size: "pass", single_body: "pass", safety_factor: "inconclusive" },
  "heat-exchanger": {
    single_body: "pass",
    separate_fluids: "pass",
    min_fluid_wall: "pass",
    "pressure_drop hot": "inconclusive",
    "pressure_drop cold": "inconclusive",
    heat_transfer: "inconclusive",
  },
  "light-block": { mass: "pass", size: "pass", single_body: "pass", min_wall: "pass", trapped_powder: "pass" },
  // It goes past the limits on purpose.
  "print-test": { single_body: "pass", size: "pass", overhang_angle: "fail", min_wall: "fail", min_gap: "fail" },
  "test-strip": { deflection: "pass", size: "pass", single_body: "pass", safety_factor: "inconclusive" },
};

/** An example that needs finer voxels than the others, as its README says. */
const VOXEL_MM: Record<string, number> = { "heat-exchanger": 0.05, "print-test": 0.1 };

test("every example project is tested here", async () => {
  expect((await readdir(examples)).filter((it) => !it.startsWith(".")).sort()).toEqual(Object.keys(EXPECTED).sort());
});

async function patina(project: string, ...args: string[]) {
  const command = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), ...args, "--project", project], {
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

test.each(Object.keys(EXPECTED))(
  "%s gives the results that its README says, and rebuilds exactly",
  async (name) => {
    const project = join(folder, name);
    await cp(join(examples, name), project, { recursive: true });
    const file = Bun.file(join(project, "requirements.yaml"));
    // The bracket's come with "patina example", which fills in the person's own material.
    const text = (await file.exists()) ? await file.text() : exampleRequirements(EXAMPLE_MATERIAL);
    await Bun.write(file, text);
    // Only in this copy, as the user would in the desktop app.
    const approved = await new RequirementsStore(project).approveAsIs({
      approvedBy: "user",
      shownTextHash: hashText(text),
    });
    expect(approved.ok).toBe(true);

    const saved = await patina(project, "save", "--voxel", String(VOXEL_MM[name] ?? FINE_VOXEL_MM));
    expect(saved.errors).not.toContain("error CS");
    const { results } = await new ProjectVersions(project).read(1);
    const outcomes = results.checks.map(({ requirement: { check, fluid }, outcome }) => [
      fluid ? `${check} ${fluid}` : check,
      outcome,
    ]);
    expect(Object.fromEntries(outcomes)).toEqual(EXPECTED[name] as Record<string, string>);

    if (name === "test-strip") {
      // F L³ / (3 E I), with I = w t³ / 12, for 20 N on a strip of 100 × 10 × 5 mm with E = 110 GPa. Any textbook on
      // beams has it, such as Gere and Goodno, Mechanics of Materials.
      const byHand = (20 * 100 ** 3) / (3 * 110_000 * ((10 * 5 ** 3) / 12));
      const moved = results.checks.find((it) => it.requirement.check === "deflection")?.values[0] as number;
      expect(Math.abs(moved / byHand - 1)).toBeLessThan(0.01);
    }

    // The numbers and the reason that the pages of the others give.
    const found = (check: string) => results.checks.find((it) => it.requirement.check === check);
    if (name === "light-block") expect((found("mass")?.values[0] as number) * 1000).toBeCloseTo(61.5, 0);
    if (name === "heat-exchanger") {
      const drops = results.checks.filter((it) => it.requirement.check === "pressure_drop").map((it) => it.values[0]);
      // Systems can differ a little in the voxels.
      const near = (value: unknown, expected: number) =>
        expect(Math.abs((value as number) / expected - 1)).toBeLessThan(0.005);
      near(drops[0], 608);
      near(drops[1], 694);
      near(found("heat_transfer")?.values[0], 20.5);
    }
    if (name === "print-test") {
      // Exactly the pieces that its page says go past each limit.
      expect(found("overhang_angle")?.explanation).toContain("13 undersides are flatter");
      expect(found("min_wall")?.explanation).toContain("3 walls are narrower");
      expect(found("min_gap")?.explanation).toContain("2 gaps are narrower");
    }
    if (name === "bracket") expect(found("safety_factor")?.explanation).toContain("less than 3 voxels");

    const rebuilt = await patina(project, "rebuild", "1");
    expect(rebuilt.output).toContain("is identical");
    expect(rebuilt.code).toBe(0);
  },
  300_000,
);
