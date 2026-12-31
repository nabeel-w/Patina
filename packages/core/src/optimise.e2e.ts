// "patina optimise" with the real worker, on the test strip of the examples. It needs "bun run build" first. See scripts/dev.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBuild } from "./build.ts";
import { holds, optimise, parseOptimise } from "./optimise.ts";
import { ProjectVersions } from "./versions.ts";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-optimise-e2e-"));
  await cp(join(import.meta.dir, "../../../examples/test-strip"), folder, { recursive: true });
  // The strip's safety factor has no answer at any size, as its README says, so it would stop the search.
  const file = join(folder, "requirements.yaml");
  const text = await readFile(file, "utf8");
  await writeFile(
    file,
    text
      .split("\n")
      .filter((line) => !line.includes("check: safety_factor"))
      .join("\n"),
  );
});
afterAll(() => rm(folder, { recursive: true, force: true }));

const signal = new AbortController().signal;
const LIMITS = ["--limit", "Thickness=3..5", "--limit", "Width=8..10"];

async function patina(...args: string[]) {
  const command = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), ...args], {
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

test("finds what trying every step of both sizes finds, in fewer builds", async () => {
  const project = new ProjectVersions(folder);
  // The volumes in between can't be missed: every step that the search may take is here.
  let lightest = Number.POSITIVE_INFINITY;
  for (let Thickness = 3; Thickness <= 5; Thickness += 0.5)
    for (let Width = 8; Width <= 10; Width += 0.5) {
      const { checks } = await project.check(
        { voxelSizeMm: 0.25, parameters: { Thickness, Width }, signal, isTrial: true },
        (params) => runBuild(params, signal, () => {}),
      );
      if (holds(checks)) lightest = Math.min(lightest, Thickness * Width);
    }
  expect(lightest).toBeLessThan(Number.POSITIVE_INFINITY);

  const found = await optimise(
    project,
    parseOptimise(["--project", folder, "--trials", "18", ...LIMITS]),
    (params) => runBuild(params, signal, () => {}),
    () => {},
    signal,
  );
  expect(found.kind).toBe("confirmed");
  expect(found.tried).toBeLessThanOrEqual(18);
  const { Thickness = 0, Width = 0 } = found.values ?? {};
  expect(Thickness * Width).toBe(lightest);
}, 900_000);

test("the command goes on from there, and the one that it gives saves the design", async () => {
  const { output, errors, code } = await patina("optimise", "--project", folder, "--trials", "18", ...LIMITS);
  expect(code).toBe(0);
  expect(errors).toContain("Going on from the");
  expect(output).toContain("Confirmed with 0.25 mm voxels. It isn't a result until you save it:");
  expect(existsSync(join(folder, "versions"))).toBe(false);
  expect(existsSync(join(folder, "params.json"))).toBe(false);
  expect(existsSync(join(folder, ".patina/last-check.json"))).toBe(false);

  const parameters = [...output.matchAll(/--param (\S+=\S+)/g)].map((it) => it[1] as string);
  expect(parameters.length).toBeGreaterThan(0);
  await patina("save", "--project", folder, "--voxel", "0.25", ...parameters.flatMap((it) => ["--param", it]));
  const saved = await new ProjectVersions(folder).read(1);
  expect(saved.results.checks.map((it) => it.outcome)).toEqual(["pass", "pass", "pass"]);
}, 300_000);
