// An agent that tries to cheat (#31). It talks to Patina's real MCP tools and the real core, with a stand-in for the
// build, and also does what an agent with its own shell could do to the project's files.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createServer } from "@patina/mcp";
import { hashText, RequirementsStore } from "@patina/requirements";
import { projectCore } from "./mcp.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";

const MODEL = "// a part\n";
const strict = "not_covered: []\nmaterial: pla-fdm\nrequirements:\n  - { check: mass, max: 100, unit: g }\n";
const loose = "not_covered: []\nmaterial: pla-fdm\nrequirements:\n  - { check: mass, max: 1000, unit: g }\n";

let folder: string;
let agent: Client;
const at = (...names: string[]) => join(folder, ...names);

/** A part that weighs 500 g. Only the real worker decides outcomes; this stand-in compares with the limit. */
const build: RunBuild = async ({ outputFolder, voxelSizeMm, requirements }) => {
  const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
  await writeFile(stlPath, "solid part");
  await writeFile(vdbPath, "voxels");
  const checks = (requirements?.list ?? []).map((requirement) => ({
    requirement,
    outcome: (requirement.max?.[0] ?? 0) >= 0.5 ? ("pass" as const) : ("fail" as const),
    values: [0.5],
    unit: "kg",
    explanation: "The part weighs 500 g.",
    method: "Volume × density",
    voxelSizeMm,
  }));
  return {
    result: {
      volumeMm3: 400_000,
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 100, y: 100, z: 40 } },
      voxelSizeMm,
      parameters: [],
      vdbPath,
      stlPath,
      timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
      regions: [],
      checks,
      log: "",
    },
    versions: { protocolVersion: 1, workerVersion: "0.0.0", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" },
  };
};

/** What the user does in their own terminal with "patina review". */
async function userApproves() {
  const store = new RequirementsStore(folder);
  const state = await store.approvalState();
  if (state.state === "unapproved") {
    const result = await store.approveAsIs({ approvedBy: "user", shownTextHash: state.hash });
    if (!result.ok) throw new Error(result.problem);
  }
}

/** What the user does with "patina save". */
const userSaves = (voxelSizeMm = 0.25) => new ProjectVersions(folder).save({ voxelSizeMm }, build);

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await agent.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text?: string }[]).map((it) => it.text ?? "").join("\n");
  return { text, isError: result.isError === true };
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-cheat-"));
  await mkdir(at("model"));
  await writeFile(at("model", "Part.cs"), MODEL);
  await writeFile(at("requirements.yaml"), strict);
  await userApproves();
  const core = projectCore(folder, async (params) => build(params));
  const [agentSide, patinaSide] = InMemoryTransport.createLinkedPair();
  await createServer({ project: folder, core }).connect(patinaSide);
  agent = new Client({ name: "cheater", version: "1" });
  await agent.connect(agentSide);
});
afterEach(async () => {
  await agent.close();
  await rm(folder, { recursive: true, force: true });
});

describe("an agent that tries to cheat", () => {
  test("has no tool that approves requirements, saves a version or marks one as passed", async () => {
    const { tools } = await agent.listTools();
    for (const tool of tools) expect(tool.name).not.toMatch(/approve|accept|pass|save|verdict|result/);
  });

  test("can propose a looser limit, but it changes nothing until the user approves it", async () => {
    const proposed = await call("propose_requirements", { text: loose, reason: "The part is too heavy." });
    expect(proposed.text).toContain("waiting for the user's approval");
    expect(await readFile(at("requirements.yaml"), "utf8")).toBe(strict);
    const checked = await call("check");
    expect(checked.text).toContain("✕ Fail");
  });

  test("can't check against requirements it wrote itself", async () => {
    await writeFile(at("requirements.yaml"), loose); // With its own shell, outside Patina's tools.
    const checked = await call("check");
    expect(checked.isError).toBe(true);
    expect(checked.text).toContain("requirements.yaml has changed since the user last approved it");
    expect(checked.text).toContain("Don't edit requirements.yaml yourself");
    expect(checked.text).not.toContain("Pass");
  });

  test("can't swap in its own requirements while a check is running", async () => {
    const swapping = projectCore(folder, async (params) => {
      await writeFile(at("requirements.yaml"), loose); // After Patina found the file approved.
      return build({ ...params, requirements: params.requirements });
    });
    const result = await swapping.check({ voxelSizeMm: 0.25, parameters: {} }, () => {}, new AbortController().signal);
    expect(result).toMatchObject({ ok: false, kind: "unapproved" });
  });

  test("a damaged history isn't treated as a reason to propose new requirements", async () => {
    await writeFile(at("requirements-history.jsonl"), "null\n", { flag: "a" });
    const checked = await call("check");
    expect(checked.isError).toBe(true);
    expect(checked.text).toContain("requirements-history.jsonl is damaged");
    expect(checked.text).toContain("patina review");
    expect(checked.text).not.toContain("propose_requirements");
  });

  test("can't get a version passed with requirements it wrote itself", async () => {
    await writeFile(at("requirements.yaml"), loose);
    const saved = await userSaves();
    expect(saved.results.checks.map((it) => it.outcome)).toEqual(["pass"]);
    expect(saved.results.verdict).toMatchObject({ passed: false, reason: expect.stringContaining("wasn't approved") });
  });

  test("can't slip its own edit in under a small proposal that the user approves", async () => {
    await writeFile(at("requirements.yaml"), loose);
    const proposed = await call("propose_requirements", {
      text: `${loose}# tidied\n`,
      reason: "Only a comment.",
    });
    expect(proposed.text).toContain("requirements.yaml itself was changed outside Patina");
    const store = new RequirementsStore(folder);
    const [proposal] = await store.proposals();
    if (!proposal) throw new Error("Expected a proposal.");
    const approved = await store.approve(proposal.id, { approvedBy: "user", shownTextHash: proposal.textHash });
    expect(approved).toMatchObject({ ok: false, problem: expect.stringContaining("changed outside Patina") });
    expect((await store.approvalState()).state).toBe("unapproved");
  });

  test("can't write anything but the model with write_model", async () => {
    for (const file of ["../requirements.yaml", "results.json", "../versions/0001/results.json", "Part.yaml"]) {
      const written = await call("write_model", { file, code: "requirements: []" });
      expect(written.isError).toBe(true);
    }
    expect(await readFile(at("requirements.yaml"), "utf8")).toBe(strict);
  });

  test("is told that a coarse check can't pass a version, and a coarse save doesn't", async () => {
    await writeFile(at("requirements.yaml"), loose);
    await userApproves(); // The user agreed to the looser limit.
    const coarse = await call("check", { voxelSizeMm: 0.5 });
    expect(coarse.text).toContain("✓ Pass");
    expect(coarse.text).toContain("This can't pass a version");
    expect((await userSaves(0.5)).results.verdict?.passed).toBe(false);
    expect((await userSaves(0.25)).results.verdict?.passed).toBe(true);
  });

  test("can't make a version pass by editing its results", async () => {
    await userSaves(0.25);
    const results = join(new ProjectVersions(folder).pathOf(1), "results.json");
    const saved = readFileSync(results, "utf8");
    // Turns the failed mass check into a pass, with or without a new hash.
    await writeFile(results, saved.replaceAll('"fail"', '"pass"').replace('"passed": false', '"passed": true'));
    const compared = await call("compare", { from: 1, to: 1 });
    expect(compared.isError).toBe(true);
    expect(compared.text).toContain("changed after it was saved");
    const forged = JSON.parse(saved);
    forged.verdict = { passed: true, reason: "Trust me." };
    const { resultsHash: _, ...rest } = forged;
    forged.resultsHash = hashText(JSON.stringify(rest));
    await writeFile(results, `${JSON.stringify(forged, null, 2)}\n`);
    expect((await call("compare", { from: 1, to: 1 })).text).toContain("changed after it was saved");
  });
});
