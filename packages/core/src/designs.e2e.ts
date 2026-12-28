// The known design for each benchmark problem that can be solved, built and checked with the real worker. Building needs
// the sandbox, so this is skipped where there is none. It needs "bun run build" first. See "designs" in scripts/dev.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProblems } from "@patina/bench";
import { FINE_VOXEL_MM } from "@patina/requirements";
import { runBuild } from "./build.ts";
import { hasSandbox } from "./sandbox.ts";
import { ProjectVersions } from "./versions.ts";

const root = join(import.meta.dir, "../../..");
let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-designs-e2e-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

const problems = join(root, "bench", "problems");
const solvable = (await loadProblems(problems)).filter((it) => it.solvable);

// "1/2" is the first of two shares, for CI. Every design is in one of them, and all of them run without it.
const [share = 1, shares = 1] = (process.env.PATINA_DESIGNS ?? "1/1").split("/").map(Number);
if (!(Number.isInteger(share) && Number.isInteger(shares) && share >= 1 && share <= shares))
  throw new Error(`PATINA_DESIGNS is "${process.env.PATINA_DESIGNS}". Use a share such as 1/2.`);
const mine = solvable.filter((_, index) => index % shares === share - 1);

test.if(hasSandbox()).each(mine.map((it) => [it.id]))(
  "the known design for %s fails nothing, and passes every check that isn't simulated",
  async (id) => {
    const project = join(folder, id);
    await mkdir(join(project, "model"), { recursive: true });
    await cp(join(problems, id, "design.cs"), join(project, "model", "Design.cs"));
    await cp(join(problems, id, "requirements.yaml"), join(project, "requirements.yaml"));
    const signal = AbortSignal.timeout(280_000);
    const { checks } = await new ProjectVersions(project).check(
      { voxelSizeMm: FINE_VOXEL_MM, signal, refine: () => {} },
      (params) => runBuild(params, signal, () => {}),
    );
    const notPassed = checks.filter((it) => it.outcome !== "pass");
    // Strength and movement are also worked out by hand, in notes.md, because a simulated check can't always decide.
    const byHand = ["safety_factor", "deflection"];
    for (const it of checks.filter(({ requirement }) => byHand.includes(requirement.check)))
      console.log(`${id}, ${it.requirement.check}: ${it.outcome}. ${it.explanation}`);
    const unexpected = notPassed.filter(
      (it) => it.outcome !== "inconclusive" || !byHand.includes(it.requirement.check),
    );
    expect(unexpected.map((it) => `${it.requirement.check}: ${it.outcome}. ${it.explanation}`)).toEqual([]);
    expect(checks.length).toBeGreaterThan(notPassed.length);
  },
  300_000,
);
