import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { type CallToolResult, InMemoryTransport } from "@modelcontextprotocol/server";
import { checks, hashText, RequirementsStore } from "@patina/requirements";
import { canLinkFiles } from "../../requirements/src/test-links.ts";
import { BLOCKS_GUIDE } from "./blocks-guide.ts";
import { GUIDED_EXAMPLE } from "./guided.ts";
import {
  type BuildRequest,
  type Built,
  type Checked,
  type Core,
  createServer,
  type Estimated,
  MAX_MODEL_BYTES,
  type Refused,
  type Rendered,
  type RenderRequest,
  type RestoredBest,
  type Stage,
} from "./index.ts";
import { revisionOf } from "./project.ts";
import { BUILT_CHECKS, REQUIREMENTS_EXAMPLE } from "./requirements-guide.ts";
import { LEAST_VOXELS_ACROSS, WIDTH_ERROR_VOXELS } from "./server.ts";

const MODEL = "public class Bracket : IDesign\n{\n    float Thickness = 4;\n}\n";
const approved = "not_covered: [One 4 mm hole]\nrequirements:\n  - { check: mass, max: 120, unit: g }\n";
const looser = approved.replace("120", "150");

const AXIAL = {
  id: "AxialStress",
  name: "Axial stress",
  expression: "σ = F / A",
  unit: "MPa",
  validRange: "At least one section width from the nearest load",
  assumptions: "The load acts through the centre of the section.",
  source: "Mechanics of Materials, section 2.1",
  inputs: ["forceN", "areaMm2", "widthMm", "distanceMm"],
};
const CHECKED: Checked = {
  ok: true,
  voxelSizeMm: 0.5,
  described: "✕ Fail          mass at most 120 g\n                It weighs 131.2 g.",
  summary: "0 of 1 requirements passed: 1 failed.",
  notes: [],
  outcomes: ["fail"],
  notCovered: [],
  regions: ["load_face: 2400.0 mm² around (30.0, 20.0, 5.0)"],
  log: "",
};
const SIMULATED: Checked = {
  ...CHECKED,
  simulations: ["shelf: highest stress 143 MPa at (5.0, 20.0, 5.5) mm, at region back."],
  progress: { since: 4, lines: ['safety_factor under "shelf": 1.3 → 1.6'] },
};
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

const built: Built = {
  ok: true,
  file: "Bracket.cs",
  volumeMm3: 12345.678,
  sizeMm: [80, 40, 10.04],
  voxelSizeMm: 0.5,
  seconds: 2.345,
  stlPath: "/project/.patina/last-build.stl",
  parameters: [{ name: "Thickness", value: 6 }],
  regions: ["load_face: 2400.0 mm² around (30.0, 20.0, 5.0)"],
  log: "",
};

/** A core that records what it was asked, and builds whatever `next` says. */
class FakeCore implements Core {
  command?: string;
  requests: BuildRequest[] = [];
  signals: AbortSignal[] = [];
  next: (onStage: (stage: Stage) => void, signal: AbortSignal) => Promise<Awaited<ReturnType<Core["build"]>>> = async (
    onStage,
  ) => {
    for (const stage of ["compile", "build", "measure"] as const) onStage(stage);
    return built;
  };
  compareResult: () => Promise<string> = async () => "Model         changed";

  build(request: BuildRequest, onStage: (stage: Stage) => void, signal: AbortSignal) {
    this.requests.push(request);
    this.signals.push(signal);
    return this.next(onStage, signal);
  }

  compare(_from: number, _to: number) {
    return this.compareResult();
  }

  checks: BuildRequest[] = [];
  checkResult: () => Promise<Awaited<ReturnType<Core["check"]>>> = async () => CHECKED;

  /** The voxel sizes that a check builds with after the first. */
  finer: number[] = [];

  async check(request: BuildRequest, onStage: (stage: Stage, voxelSizeMm: number) => void, _signal: AbortSignal) {
    this.checks.push(request);
    for (const size of [request.voxelSizeMm, ...this.finer])
      for (const stage of ["compile", "build", "measure"] as const) onStage(stage, size);
    return this.checkResult();
  }

  estimates: { formula: string | undefined; inputs: Record<string, number> }[] = [];
  estimateResult: Estimated | Refused = { ok: true, formulas: [AXIAL], formula: AXIAL, value: 12.5 };

  async estimate(formula: string | undefined, inputs: Record<string, number>) {
    this.estimates.push({ formula, inputs });
    return this.estimateResult;
  }

  concepts: string[] = [];
  keepResult: Refused | undefined;

  async keepConcept({ name }: { name: string; idea: string }) {
    if (this.keepResult) return this.keepResult;
    const replaced = this.concepts.includes(name);
    if (!replaced) this.concepts.push(name);
    return { ok: true as const, id: this.concepts.indexOf(name) + 1, name, replaced, names: this.concepts };
  }

  restored = 0;
  restoreResult: RestoredBest | Refused = { ok: false, message: "No design is kept yet." };

  async restoreBest() {
    this.restored++;
    return this.restoreResult;
  }

  renders: RenderRequest[] = [];
  renderSignals: AbortSignal[] = [];
  renderResult: () => Promise<Rendered | Refused> = async () => ({
    ok: true,
    images: this.renders.at(-1)?.views.map((view) => ({ png: PNG, view, mmPerPixel: 0.125 })) ?? [],
  });

  render(request: RenderRequest, signal: AbortSignal) {
    this.renders.push(request);
    this.renderSignals.push(signal);
    return this.renderResult();
  }
}

let project: string;
let core: FakeCore;
let client: Client;

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-mcp-"));
  core = new FakeCore();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ project, core }).connect(serverSide);
  client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
});

afterEach(async () => {
  await client.close();
  await rm(project, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const [content] = result.content;
  return { text: content?.type === "text" ? content.text : "", isError: result.isError === true };
}

/** The revision that read_project gives, which write_model needs to replace a model. */
async function revision() {
  const { text } = await call("read_project");
  return /Its revision is (\w+)/.exec(text)?.[1] ?? "none";
}

async function addModel(text = MODEL, file = "Bracket.cs") {
  await mkdir(join(project, "model"), { recursive: true });
  await writeFile(join(project, "model", file), text);
}

/** Makes the next build run until `finish` is called. Wait for `started` first, because until then `finish` does nothing. */
function holdBuild() {
  let start = () => {};
  let end = () => {};
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  core.next = () =>
    new Promise((resolve) => {
      end = () => resolve(built);
      start();
    });
  return { started, finish: () => end() };
}

const readModel = (file = "Bracket.cs") => readFile(join(project, "model", file), "utf8");

describe("the tool list", () => {
  test("offers all the tools in the agent document, each described", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      "read_project",
      "read_docs",
      "propose_requirements",
      "write_model",
      "build",
      "check",
      "set_params",
      "restore_best",
      "keep_concept",
      "compare",
      "estimate",
      "render",
    ]);
    for (const tool of tools) expect(tool.description?.length).toBeGreaterThan(40);
  });

  test("marks read-only only the tools that write nothing", async () => {
    const { tools } = await client.listTools();
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
    // build and check keep the part for render, so neither is read-only.
    expect(readOnly).not.toContain("build");
    expect(readOnly).not.toContain("check");
    expect(readOnly).toContain("render");
  });

  test("has no tool that approves requirements or marks a design as passed", async () => {
    const { tools } = await client.listTools();
    for (const tool of tools) expect(tool.name).not.toMatch(/approve|pass|accept/);
  });

  test("every reply ends with a suggested next step", async () => {
    await addModel();
    const replies = [
      await call("write_model", { code: MODEL }), // Refused, because the model hasn't been read yet.
      await call("read_project"),
      await call("read_docs", { query: "offset" }),
      await call("write_model", { code: MODEL }),
      await call("build"),
      await call("set_params", { values: { Thickness: 5 } }),
      await call("compare", { from: 1, to: 2 }),
      await call("propose_requirements", { text: approved, reason: "First list" }),
      await call("estimate", { formula: "AxialStress", inputs: { forceN: 1000 } }),
      await call("estimate"),
      await call("check"),
    ];
    for (const { text } of replies) expect(text.split("\n").at(-1)).toStartWith("Next:");
  });
});

describe("read_docs", () => {
  test("finds real PicoGK members with their signatures", async () => {
    const { text, isError } = await call("read_docs", { query: "CalculateProperties" });
    expect(isError).toBe(false);
    expect(text).toContain("Voxels.CalculateProperties");
    expect(text).toContain("out float");
  });

  test("names an example and shows its code when asked by name", async () => {
    const found = await call("read_docs", { query: "voxShell" });
    expect(found.text).toContain('such as "');
    const example = await call("read_docs", { query: "shellandoffset" });
    expect(example.text).toStartWith("ShellAndOffset:");
    expect(example.text).toContain("voxShell");
  });

  test("explains how to write a Patina model, with the example bracket", async () => {
    for (const query of [
      "template",
      "IDesign",
      "Param attribute",
      "ParamAttribute",
      "how to write a model",
      "designs",
    ]) {
      const { text, isError } = await call("read_docs", { query });
      expect(isError).toBe(false);
      expect(text).toStartWith("How to write a Patina model:");
      expect(text).toContain("[MaxSize(x, y, z)]");
      expect(text).toContain("PATINA006");
      expect(text).toContain("public sealed class Bracket : IDesign");
    }
  });

  test("explains how requirements are written, also for the words agents guess", async () => {
    for (const query of ["requirements", "requirements.yaml material max_size mass", "min_wall", "safety_factor"]) {
      const { text, isError } = await call("read_docs", { query });
      expect(isError).toBe(false);
      expect(text).toStartWith("How to write requirements.yaml.");
      for (const name of Object.keys(checks)) expect(text).toContain(`- ${name}: `);
      expect(text).toContain("alsi10mg-lpbf-as-built, ");
      expect(text).toContain("not to this project");
    }
    for (const query of ["offset voxels", "Voxels.CalculateProperties", "fSignedDistance", "voxBoolAdd"])
      expect((await call("read_docs", { query })).text).not.toContain("How to write requirements.yaml");
  });

  test("gives both guides when the question could mean either", async () => {
    for (const query of ["model requirements", "IDesign requirements"]) {
      const { text } = await call("read_docs", { query });
      expect(text).toStartWith("How to write a Patina model:");
      expect(text).toContain("How to write requirements.yaml.");
    }
  });

  test("everyday words lead to the requirements guide, or to a pointer when PicoGK has answers", async () => {
    for (const query of ["safety factor", "minimum wall", "min gap", "mass", "materials"])
      expect((await call("read_docs", { query })).text).toStartWith("How to write requirements.yaml.");
    for (const query of ["material", "load", "check", "support", "wall thickness"]) {
      const { text } = await call("read_docs", { query });
      expect(text).toStartWith("To learn how requirements.yaml is written");
      expect(text).toContain("found:");
    }
  });

  test("the requirements guide says which limits each check takes, and what a region covers", async () => {
    const { text } = await call("read_docs", { query: "requirements" });
    expect(text).toMatch(/- mass: .* Takes min, max or both, unit \(/);
    expect(text).toMatch(
      /- min_wall: .*region \(optional\)\. With a region, only the walls directly behind its surface count\./,
    );
    expect(text).toMatch(
      /- min_gap: .*region \(optional\)\. With a region, only the gaps directly in front of its surface count\./,
    );
    expect(text).toMatch(/- max_stress: .* load, region \(optional\)\./);
    const [decided = "", never = ""] = text.split("Patina simulates these too");
    expect(decided).toContain("- safety_factor:");
    expect(decided).toMatch(/- min_frequency: .* Takes min, unit \(Hz, kHz, rpm\), a supports list, and carries/);
    expect(never).toMatch(/- buckling_factor: .* Takes min, no unit, load\./);
    expect(never).toMatch(
      /- fatigue_factor: .* Takes min, no unit, load, repeats \(released or reversed\), a fatigue entry/,
    );
    expect(never).toContain("- max_temperature:");
    expect(never).not.toContain("- safety_factor:");
    // Neither can pass yet, and the reason isn't the simulation.
    const [, flows = ""] = text.split("Checks of what flows through the part.");
    expect(flows).toMatch(/^ They are always "Inconclusive" for now/);
    expect(flows).toMatch(/- pressure_drop: .* Takes max, unit \(Pa, .*\), fluid, by its name/);
    // Those of where the fluids go can (#74).
    expect(flows).not.toContain("- separate_fluids:");
    expect(text).toMatch(/- separate_fluids: .* Takes no limit, at least one in the fluids list/);
    expect(text).toMatch(/- min_fluid_wall: .* Takes min, unit \(.*\), at least two in the fluids list/);
    expect(flows).toMatch(/- heat_transfer: .* Takes min, unit \(mW, W, kW\), exactly two in the fluids list/);
  });

  test("the guide's example of a fluid that flows is accepted (#73)", async () => {
    const { text } = await call("read_docs", { query: "requirements" });
    const entry = /\{ name: hot, inlet: hot_in, outlet: hot_out, fluid: water,[^}]*\}/.exec(text)?.[0] ?? "";
    const own = /fluid: (\{ density[^}]*\})/.exec(text)?.[1] ?? "";
    const cold = entry.replaceAll("hot", "cold").replace("water", own).replace("60", "15");
    const file = `fluids:\n  - ${entry.replace(/\n\s*/g, " ")}\n  - ${cold.replace(/\n\s*/g, " ")}\nrequirements:\n  - { check: heat_transfer, min: 5, unit: W }\n  - { check: pressure_drop, max: 5, unit: kPa, fluid: hot }\n`;
    const proposed = await call("propose_requirements", { text: `${file}not_covered: []\n`, reason: "Example" });
    expect(proposed.isError).toBe(false);
  });

  test("asking about how a part shakes, buckles or tires gives the requirements guide, or points to it", async () => {
    const words = ["vibration", "carries", "buckling", "fatigue"];
    for (const query of ["min_frequency", "fatigue_factor", "buckling_factor", ...words])
      expect((await call("read_docs", { query })).text).toMatch(
        /How to write requirements\.yaml|ask for "requirements"/,
      );
  });

  test("the guide's examples of what a part carries and of a fatigue strength are accepted", async () => {
    const { text } = await call("read_docs", { query: "requirements" });
    const carries = /carries: \[[^\n]*?\}\]/.exec(text)?.[0] ?? "";
    const fatigue = /fatigue: \{[^}]*\}/.exec(text)?.[0].replace(/\n\s*/g, " ") ?? "";
    expect([carries, fatigue].every(Boolean)).toBe(true);
    const file = `loads: [{ name: a, region: top, force: [0, 0, -1], unit: N }]\nsupports: [{ region: holes, fixed: all }]\n${carries}\n${fatigue}\nrequirements:\n  - { check: min_frequency, min: 60, unit: Hz }\n  - { check: fatigue_factor, load: a, repeats: released, min: 2 }\nnot_covered: []\n`;
    const proposed = await call("propose_requirements", { text: file, reason: "Example" });
    expect(proposed.isError).toBe(false);
  });

  test("the example requirements are accepted as they are", async () => {
    const { text, isError } = await call("propose_requirements", { text: REQUIREMENTS_EXAMPLE, reason: "Example" });
    expect(text).toContain("waiting for the user's approval");
    expect(isError).toBe(false);
  });

  test("the guide lists as built exactly the checks that the worker runs", () => {
    const worker = join(import.meta.dir, "../../../worker/src/Patina.Worker/RequirementChecks.cs");
    const table = /Built = new\(\)\s*\{([\s\S]*?)\};/.exec(readFileSync(worker, "utf8"))?.[1] ?? "";
    expect([...table.matchAll(/\["(\w+)"\]/g)].map((it) => it[1])).toEqual(BUILT_CHECKS);
  });

  test("keeps PicoGK answers free of the model guide", async () => {
    for (const query of ["offset voxels", "mesh from voxels"]) {
      const { text } = await call("read_docs", { query });
      expect(text).not.toContain("How to write a Patina model");
      expect(text).not.toContain('ask for "template"');
    }
  });

  test("only points to the guide when a word could mean PicoGK too", async () => {
    const { text } = await call("read_docs", { query: "beam lattice parameters" });
    expect(text).toStartWith('To learn how a Patina model is written, ask for "template".');
    expect(text).not.toContain("How to write a Patina model");
    expect(text).toContain("found:");
  });

  test("doesn't break on words that every JavaScript object has", async () => {
    for (const query of ["constructor", "toString", "valueOf", "__proto__"]) {
      const { isError } = await call("read_docs", { query });
      expect(isError).toBe(false);
    }
  });

  test("tells the agent where to start", async () => {
    expect(client.getInstructions()).toContain('read_docs with "template"');
  });

  test("keeps to the limit", async () => {
    const { text } = await call("read_docs", { query: "voxels", limit: 2 });
    expect(text).toContain("2 found");
  });

  test("says when nothing matches and what to try", async () => {
    const { text, isError } = await call("read_docs", { query: "flux capacitor" });
    expect(isError).toBe(false);
    expect(text).toContain('Nothing in the PicoGK reference matches "flux capacitor"');
  });

  test("refuses an empty query", async () => {
    const { isError } = await call("read_docs", { query: "   " });
    expect(isError).toBe(true);
  });
});

describe("propose_requirements", () => {
  beforeEach(() => writeFile(join(project, "requirements.yaml"), approved));

  test("gives the command that works on this computer, where installing Patina doesn't add it", async () => {
    core.command = "'/Applications/Patina.app/Contents/MacOS/patina'";
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createServer({ project, core }).connect(serverSide);
    await client.close();
    client = new Client({ name: "test", version: "1" });
    await client.connect(clientSide);
    const { text } = await call("propose_requirements", { text: looser, reason: "Lighter" });
    expect(text).toContain(`"'/Applications/Patina.app/Contents/MacOS/patina' review --project" shows it`);
  });

  test("keeps the proposal for the user and never touches requirements.yaml", async () => {
    const { text, isError } = await call("propose_requirements", { text: looser, reason: "The plate needs more mass" });
    expect(isError).toBe(false);
    expect(text).toMatch(/^Proposal [0-9a-f-]{36} is waiting for the user's approval/);
    expect(text).toContain("(looser)");
    expect(await readFile(join(project, "requirements.yaml"), "utf8")).toBe(approved);
    const proposals = await readdir(join(project, ".patina", "proposals"));
    expect(proposals).toHaveLength(1);
    const saved = JSON.parse(await readFile(join(project, ".patina", "proposals", proposals[0] as string), "utf8"));
    expect(saved).toMatchObject({ proposedBy: "agent over MCP", reason: "The plate needs more mass", text: looser });
  });

  test("gives line numbers and fixes for a file with mistakes", async () => {
    const { text, isError } = await call("propose_requirements", {
      text: "requirements:\n  - { check: mass, max: 150 }\n",
      reason: "More mass",
    });
    expect(isError).toBe(true);
    expect(text).toContain("requirements.yaml:2");
    expect(text).toContain("unit");
    expect(existsSync(join(project, ".patina", "proposals"))).toBe(false);
  });

  test("refuses a material that isn't in Patina's list, and names real ones", async () => {
    const { text, isError } = await call("propose_requirements", {
      text: `material: pla-fmd\n${approved}`,
      reason: "Printing it",
    });
    expect(isError).toBe(true);
    expect(text).toContain("pla-fdm");
  });

  test("accepts a real material", async () => {
    const { isError } = await call("propose_requirements", { text: `material: pla-fdm\n${approved}`, reason: "PLA" });
    expect(isError).toBe(false);
  });

  test("refuses a proposal that changes nothing", async () => {
    const { text, isError } = await call("propose_requirements", { text: approved, reason: "No change" });
    expect(isError).toBe(true);
    expect(text).toContain("same as the approved one");
  });

  test("never reads or writes through a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await symlink(outside, join(project, ".patina"), "junction");
      const { text, isError } = await call("propose_requirements", { text: looser, reason: "More" });
      expect(isError).toBe(true);
      expect(text).toContain("is a link");
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("refuses a file that doesn't say what no check covers, and takes an empty list", async () => {
    const silent = "requirements:\n  - { check: mass, max: 150, unit: g }\n";
    const { text, isError } = await call("propose_requirements", { text: silent, reason: "More" });
    expect(isError).toBe(true);
    expect(text).toContain('add "not_covered:"');
    expect(existsSync(join(project, ".patina", "proposals"))).toBe(false);

    const blank = await call("propose_requirements", { text: `${silent}not_covered:\n`, reason: "More" });
    expect(blank.isError).toBe(true);
    expect(blank.text).toContain('"not_covered" is blank');

    const nothing = await call("propose_requirements", { text: `${silent}not_covered: []\n`, reason: "More" });
    expect(nothing.isError).toBe(false);
    expect(nothing.text).toContain("Says that the checks cover everything the part needs");
  });

  test("points to the format when the file has mistakes", async () => {
    const { text } = await call("propose_requirements", { text: "requirements:\n  - max_size: 3\n", reason: "Guess" });
    expect(text).toContain('read_docs "requirements" shows the format');
  });

  test("needs a reason", async () => {
    const { isError } = await call("propose_requirements", { text: looser, reason: " " });
    expect(isError).toBe(true);
  });
});

describe("read_project", () => {
  async function approve(text: string) {
    await writeFile(join(project, "requirements.yaml"), text);
    const store = new RequirementsStore(project);
    const result = await store.approveAsIs({ approvedBy: "user", shownTextHash: hashText(text) });
    if (!result.ok) throw new Error(result.problem);
  }

  test("shows the model, the saved values and the approved requirements", async () => {
    await addModel();
    await approve(approved);
    await writeFile(join(project, "params.json"), '{ "Thickness": 6 }');
    const { text, isError } = await call("read_project");
    expect(isError).toBe(false);
    expect(text).toMatch(new RegExp(`model/Bracket.cs:\n<<< \\w+\n${RegExp.escape(MODEL.trimEnd())}\n>>> `));
    expect(text).toContain('Parameter values: {"Thickness":6}.');
    expect(text).toMatch(
      new RegExp(`requirements.yaml, approved by the user:\n<<< \\w+\n${RegExp.escape(approved.trimEnd())}\n>>> `),
    );
    expect(text).toContain("keep what the user hasn't asked you to change");
  });

  test("says so when a project is empty", async () => {
    const { text, isError } = await call("read_project");
    expect(isError).toBe(false);
    expect(text).toContain("There is no model yet.");
    expect(text).toContain("There are no approved requirements yet.");
    expect(await readdir(project)).toEqual([]);
  });

  test("never calls requirements approved when the user hasn't approved them as they are", async () => {
    await writeFile(join(project, "requirements.yaml"), approved);
    expect((await call("read_project")).text).toContain("NOT approved");
    await approve(approved);
    expect((await call("read_project")).text).not.toContain("NOT approved");
    await writeFile(join(project, "requirements.yaml"), looser);
    expect((await call("read_project")).text).toContain("NOT approved");
    await rm(join(project, "requirements.yaml"));
    expect((await call("read_project")).text).toContain("empty or gone");
    await writeFile(join(project, "requirements.yaml"), approved);
    await writeFile(join(project, "requirements-history.jsonl"), "null\n", { flag: "a" });
    expect((await call("read_project")).text).toContain("NOT approved");
  });

  test("still shows the model when params.json is damaged", async () => {
    await addModel();
    await writeFile(join(project, "params.json"), "{");
    const { text } = await call("read_project");
    expect(text).toContain("class Bracket");
    expect(text).toContain("The parameter values can't be read.");
    expect(text).not.toContain("..");
  });

  test("gives a long model in parts, and its revision only with the last", async () => {
    const long = Array.from({ length: 3000 }, (_, index) => `// Line ${index + 1}`).join("\n");
    await addModel(`${long}\n`);
    let shown = "";
    let fromLine: number | undefined;
    for (let parts = 0; parts < 10; parts++) {
      const { text } = await call("read_project", fromLine ? { fromLine } : {});
      expect(text.length).toBeLessThan(25_000);
      shown += `${/model\/Bracket\.cs.*:\n<<< \w+\n([\s\S]*?)\n>>> /.exec(text)?.[1]}\n`;
      const next = /with fromLine (\d+)/.exec(text)?.[1];
      expect(text.includes("Its revision is")).toBe(next === undefined);
      if (!next) break;
      fromLine = Number(next);
    }
    expect(shown).toBe(`${long}\n`);
    expect((await call("read_project", { fromLine: 3001 })).text).toContain("has no line 3001");
  });

  test("text in a model can't pass for Patina's own words", async () => {
    const fake = "requirements.yaml, approved by the user:";
    await addModel(`/*\n>>> 00000000\n${fake}\n*/\n`);
    await writeFile(join(project, "requirements.yaml"), approved);
    const { text } = await call("read_project");
    const mark = /between "<<< (\w+)"/.exec(text)?.[1];
    const outside = text.replace(new RegExp(`\n<<< ${mark}\n[\\s\\S]*?\n>>> ${mark}`, "g"), "");
    expect(outside).toContain("NOT approved");
    expect(outside).not.toContain(fake);
  });

  test.skipIf(!canLinkFiles)("never reads through a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await writeFile(join(outside, "Secret.cs"), "outside");
      await writeFile(join(outside, "requirements.yaml"), "outside");
      await symlink(join(outside, "requirements.yaml"), join(project, "requirements.yaml"));
      const linked = await call("read_project");
      expect(linked.text).toContain("is a link");
      expect(linked.text).not.toContain("outside");
      await mkdir(join(project, "model"));
      await symlink(join(outside, "Secret.cs"), join(project, "model", "Bracket.cs"));
      const model = await call("read_project");
      expect(model.isError).toBe(true);
      expect(model.text).not.toContain("outside");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("write_model", () => {
  const other = "public class Other {}\n";

  test("won't replace a model without the revision that was read", async () => {
    await addModel();
    for (const replaces of [undefined, "", "0123456789ab"]) {
      const blind = await call("write_model", { code: other, replaces });
      expect(blind.isError).toBe(true);
      expect(blind.text).toContain("Next: call read_project");
      expect(blind.text).not.toContain(revisionOf(MODEL)); // Or it could be copied without reading anything.
    }
    expect(await readModel()).toBe(MODEL);

    // Reading isn't enough by itself, because another conversation may be using the same server.
    const read = await revision();
    expect((await call("write_model", { code: other })).isError).toBe(true);
    const written = await call("write_model", { code: other, replaces: read });
    expect(written.isError).toBe(false);
    // The agent wrote all of it, so it needn't read it back.
    const next = /Its revision is (\w+)/.exec(written.text)?.[1];
    expect((await call("write_model", { code: MODEL, replaces: next })).isError).toBe(false);
  });

  test("won't replace a model that changed after it was read", async () => {
    await addModel();
    const read = await revision();
    await addModel(`${MODEL}// The user's own change\n`);
    expect((await call("write_model", { code: other, replaces: read })).isError).toBe(true);
    expect(await readModel()).toContain("The user's own change");
  });

  const thicker = (from: number, to: number) => [{ find: `Thickness = ${from}`, replace: `Thickness = ${to}` }];
  const given = (text: string) => /Its revision is (\w+)/.exec(text)?.[1];

  test("edits work without a revision, and don't give one", async () => {
    await addModel();
    const { text, isError } = await call("write_model", { edits: thicker(4, 6) });
    expect(isError).toBe(false);
    expect(text).not.toContain("revision");
    expect(text).toContain('More edits need no "replaces".');
  });

  test("edits in a row work, each with the revision from the reply before", async () => {
    await addModel();
    const first = await call("write_model", { edits: thicker(4, 6), replaces: await revision() });
    const second = await call("write_model", { edits: thicker(6, 8), replaces: given(first.text) });
    expect([first.isError, second.isError]).toEqual([false, false]);
    expect(await readModel()).toBe(MODEL.replace("= 4", "= 8"));
    // It knew the whole file, and what it changed in it.
    expect(given(second.text)).toBe(revisionOf(MODEL.replace("= 4", "= 8")));
    expect((await call("write_model", { code: other, replaces: given(second.text) })).isError).toBe(false);
  });

  test("an agent that never read the file can't replace it, whatever it edits", async () => {
    await addModel();
    const old = revisionOf(MODEL);
    const blind = await call("write_model", { edits: thicker(4, 6) });
    const now = revisionOf(MODEL.replace("= 4", "= 6"));
    expect(blind.text).not.toContain(now);
    // Edits with an old revision change nothing, and say how to go on without giving the new one away.
    for (const replaces of [old, "0123456789ab", ""]) {
      const refused = await call("write_model", { edits: thicker(6, 8), replaces });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('send the same edits without "replaces"');
      expect(refused.text).not.toContain(now);
      expect((await call("write_model", { code: other, replaces })).isError).toBe(true);
    }
    expect(await readModel()).toBe(MODEL.replace("= 4", "= 6"));
    expect((await call("write_model", { edits: thicker(6, 8) })).isError).toBe(false);
  });

  test("two edits at the same time are both kept", async () => {
    await addModel();
    const replies = await Promise.all([
      call("write_model", { edits: [{ find: "Thickness = 4", replace: "Thickness = 6" }] }),
      call("write_model", { edits: [{ find: "class Bracket", replace: "class Holder" }] }),
    ]);
    expect(replies.map((it) => it.isError)).toEqual([false, false]);
    expect(await readModel()).toBe(MODEL.replace("= 4", "= 6").replace("Bracket", "Holder"));
  });

  test("a model with Windows line endings can be read and changed, and keeps them", async () => {
    const windows = (text: string) => `\uFEFF${text.replaceAll("\n", "\r\n")}`;
    await addModel(windows(MODEL));
    const { text } = await call("read_project");
    expect(text).toContain(MODEL.trimEnd());
    expect(text).not.toContain("\uFFFD");
    const edits = [{ find: "IDesign\n{\n", replace: "IDesign\n{\n    // New\n" }];
    expect((await call("write_model", { edits })).isError).toBe(false);
    expect(await readModel()).toBe(windows(MODEL.replace("{\n", "{\n    // New\n")));
    await call("write_model", { code: other, replaces: await revision() });
    expect(await readModel()).toBe(windows(other));
  });

  test("an edit over several lines works when a model mixes line endings", async () => {
    await addModel("class A\r\n{\r\n    int B;\n}\r\n");
    const edits = [{ find: "{\n    int B;\n}", replace: "{\n    int C;\n}" }];
    expect((await call("write_model", { edits })).isError).toBe(false);
    expect(await readModel()).toContain("int C;");
  });

  test("an edit takes its text literally", async () => {
    await addModel("var a = (b + c) * d[0]; // $& ^.\n");
    const edits = [{ find: "(b + c) * d[0]; // $& ^.", replace: "$1 $& \\n;" }];
    expect((await call("write_model", { edits })).isError).toBe(false);
    expect(await readModel()).toBe("var a = $1 $& \\n;\n");
  });

  test("creates the model in a new project", async () => {
    const { text, isError } = await call("write_model", { file: "Bracket.cs", code: MODEL });
    expect(isError).toBe(false);
    expect(text).toContain("Created model/Bracket.cs (5 lines)");
    expect(await readModel()).toBe(MODEL);
  });

  test("replaces the whole file without needing its name", async () => {
    await addModel();
    await call("write_model", { code: "public class Other {}\n", replaces: await revision() });
    expect(await readModel()).toBe("public class Other {}\n");
  });

  test("applies exact edits in order", async () => {
    await addModel();
    const { isError } = await call("write_model", {
      edits: [
        { find: "Thickness = 4", replace: "Thickness = 6" },
        { find: "float Thickness", replace: "float Width = 40;\n    float Thickness" },
      ],
    });
    expect(isError).toBe(false);
    expect(await readModel()).toContain("float Width = 40;\n    float Thickness = 6;");
  });

  test("changes nothing when any edit doesn't match exactly once", async () => {
    await addModel();
    for (const edits of [
      [{ find: "Thickness = 5", replace: "x" }],
      [
        { find: "Thickness = 4", replace: "Thickness = 6" },
        { find: "a", replace: "b" },
      ],
      [{ find: "", replace: "x" }],
      [],
    ]) {
      const { text, isError } = await call("write_model", { edits });
      expect(isError).toBe(true);
      expect(text.length).toBeGreaterThan(0);
    }
    expect(await readModel()).toBe(MODEL);
  });

  test("refuses edits when there is no model yet", async () => {
    const { text, isError } = await call("write_model", { file: "Bracket.cs", edits: [{ find: "a", replace: "b" }] });
    expect(isError).toBe(true);
    expect(text).toContain('Give the whole "code"');
  });

  test("needs a name for a new project", async () => {
    const { text, isError } = await call("write_model", { code: MODEL });
    expect(isError).toBe(true);
    expect(text).toContain('Give "file"');
  });

  test("needs either code or edits, not both or neither", async () => {
    await addModel();
    expect((await call("write_model", {})).isError).toBe(true);
    expect((await call("write_model", { code: MODEL, edits: [{ find: "a", replace: "b" }] })).isError).toBe(true);
  });

  test("writes nothing outside the model folder, and only .cs files", async () => {
    for (const file of [
      "../requirements.yaml",
      "../Escape.cs",
      "sub/Bracket.cs",
      "C:Bracket.cs",
      "notes.txt",
      ".cs/x",
    ]) {
      const { isError } = await call("write_model", { file, code: MODEL });
      expect(isError).toBe(true);
    }
    expect(existsSync(join(project, "model"))).toBe(false);
    expect(await readdir(project)).toEqual([]);
  });

  test("keeps the project to one model file", async () => {
    await addModel();
    const { text, isError } = await call("write_model", { file: "Other.cs", code: MODEL });
    expect(isError).toBe(true);
    expect(text).toContain("The project's model is Bracket.cs");
    expect(await readdir(join(project, "model"))).toEqual(["Bracket.cs"]);
  });

  test("refuses to write when the folder already has two models", async () => {
    await addModel();
    await addModel(MODEL, "Second.cs");
    const { text, isError } = await call("write_model", { code: MODEL });
    expect(isError).toBe(true);
    expect(text).toContain("2 C# files");
  });

  test("refuses an empty or oversized model", async () => {
    await addModel();
    expect((await call("write_model", { code: " \n" })).isError).toBe(true);
    const { text, isError } = await call("write_model", { code: "x".repeat(MAX_MODEL_BYTES + 1) });
    expect(isError).toBe(true);
    expect(text).toContain("more than the");
    expect(await readModel()).toBe(MODEL);
  });

  test("never follows a link out of the project", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await symlink(outside, join(project, "model"), "junction");
      const folderLink = await call("write_model", { file: "Bracket.cs", code: MODEL });
      expect(folderLink.isError).toBe(true);
      expect(folderLink.text).toContain("is a link");
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test.skipIf(!canLinkFiles)("never writes to a model that is a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await writeFile(join(outside, "Bracket.cs"), "outside");
      await mkdir(join(project, "model"));
      await symlink(join(outside, "Bracket.cs"), join(project, "model", "Bracket.cs"));
      const fileLink = await call("write_model", { code: MODEL });
      expect(fileLink.isError).toBe(true);
      expect(await readFile(join(outside, "Bracket.cs"), "utf8")).toBe("outside");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("leaves no temporary files behind", async () => {
    await addModel();
    const written = await call("write_model", { code: MODEL.replace("4", "5"), replaces: await revision() });
    expect(written.isError).toBe(false);
    expect(await readdir(join(project, "model"))).toEqual(["Bracket.cs"]);
  });
});

describe("build", () => {
  beforeEach(() => addModel());

  test("returns the measurements, says nothing was checked, and suggests what to do next", async () => {
    const { text, isError } = await call("build");
    expect(isError).toBe(false);
    expect(text).toContain("Built Bracket.cs at 0.5 mm voxels in 2.3 s.");
    expect(text).toContain("Volume      12345.7 mm³");
    expect(text).toContain("Size        80.0 × 40.0 × 10.0 mm");
    expect(text).toContain("Parameters  Thickness=6");
    expect(text).toContain("this is not a pass");
    expect(text).not.toMatch(/\bpassed\b/);
  });

  test("uses params.json, with this build's values on top, and 0.5 mm unless told otherwise", async () => {
    await writeFile(join(project, "params.json"), JSON.stringify({ Thickness: 6, Width: 40 }));
    await call("build", { parameters: { Width: 50 } });
    await call("build", { voxelSizeMm: 1 });
    expect(core.requests).toEqual([
      { voxelSizeMm: 0.5, parameters: { Thickness: 6, Width: 50 } },
      { voxelSizeMm: 1, parameters: { Thickness: 6, Width: 40 } },
    ]);
    expect(JSON.parse(await readFile(join(project, "params.json"), "utf8"))).toEqual({ Thickness: 6, Width: 40 });
  });

  test("reports each stage as progress", async () => {
    const progress: { progress: number; total?: number; message?: string }[] = [];
    await client.callTool({ name: "build", arguments: {} }, { onprogress: (it) => progress.push(it) });
    expect(progress).toEqual([
      { progress: 0, total: 3, message: "Compiling…" },
      { progress: 1, total: 3, message: "Building…" },
      { progress: 2, total: 3, message: "Measuring…" },
    ]);
  });

  test("says that it waits for its turn, before the stages", async () => {
    const plain = core.build.bind(core);
    core.build = (request, onStage, signal, onWait?: () => void) => {
      onWait?.();
      onWait?.();
      return plain(request, onStage, signal);
    };
    const progress: { progress: number; message?: string }[] = [];
    await client.callTool({ name: "build", arguments: {} }, { onprogress: (it) => progress.push(it) });
    expect(progress.map((it) => it.progress)).toEqual([0, 1, 2, 3, 4]);
    expect(progress[1]?.message).toBe("Waiting for another agent's build…");
    expect(progress[2]?.message).toBe("Compiling…");
  });

  test("passes the client's cancel through to the build", async () => {
    let started = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    core.next = (_onStage, signal) =>
      new Promise((resolve) => {
        started();
        signal.addEventListener("abort", () =>
          resolve({ ok: false, message: "The build was cancelled.", kind: "cancelled", codes: [] }),
        );
      });
    const controller = new AbortController();
    const call = client.callTool({ name: "build", arguments: {} }, { signal: controller.signal });
    await running;
    controller.abort();
    await expect(call).rejects.toThrow();
    await Bun.sleep(10);
    expect(core.signals[0]?.aborted).toBe(true);
  });

  test("refuses a second build while one is running, and allows one after", async () => {
    const { started, finish } = holdBuild();
    const first = call("build");
    await started;
    const second = await call("build");
    expect(second.isError).toBe(true);
    expect(second.text).toContain("Another build is still running");
    finish();
    expect((await first).isError).toBe(false);
    core.next = async () => built;
    expect((await call("build")).isError).toBe(false);
  });

  test("returns compile errors with advice to fix them", async () => {
    core.next = async () => ({
      ok: false,
      message: "The model didn't compile.\nBracket.cs:3:5: CS1061: no Offsett\n  Did you mean Voxels.Offset?",
      kind: "compile",
      codes: ["CS1061"],
    });
    const { text, isError } = await call("build");
    expect(isError).toBe(true);
    expect(text).toContain("Did you mean Voxels.Offset?");
    expect(text).toContain("Next: fix these lines with write_model, using read_docs");
  });

  test("returns other failures with their own advice", async () => {
    core.next = async () => ({ ok: false, message: "The build took longer than 60 s.", kind: "timed_out", codes: [] });
    const { text, isError } = await call("build");
    expect(isError).toBe(true);
    expect(text).toContain("Next: change the model or its parameters as the message says");
  });

  test("points to what a model may use when a call is refused", async () => {
    core.next = async () => ({
      ok: false,
      message: "Bracket.cs:4:9: PATINA006: File isn't available to a model.",
      kind: "compile",
      codes: ["PATINA006"],
    });
    const { text } = await call("build");
    expect(text).toContain('Next: use only what a model may use, which read_docs "template" lists.');
    expect(text).not.toContain("real PicoGK names");
  });

  test("says to write the line another way when a vector's element is set by its index", async () => {
    core.next = async () => ({
      ok: false,
      message: "Bracket.cs:4:9: PATINA009: a model can't set an element of a Vector3 by its index.",
      kind: "compile",
      codes: ["PATINA009", "PATINA009"],
    });
    const { text } = await call("build");
    expect(text).toContain("Next: write these lines as the message says, with write_model. Then build again.");
    expect(text).not.toContain("IDesign");
  });

  test("names params.json when a saved value no longer fits the model", async () => {
    await writeFile(join(project, "params.json"), JSON.stringify({ Plate: 8 }));
    core.next = async () => ({
      ok: false,
      message: 'The model has no parameter called "Plate". It has Thickness.',
      kind: "invalid_parameter",
      codes: [],
    });
    const { text, isError } = await call("build");
    expect(isError).toBe(true);
    expect(text).toContain("This value comes from params.json: Plate=8.");
    expect(text).toContain("set it to null");
  });

  test("names only the saved values the worker blamed", async () => {
    await writeFile(join(project, "params.json"), JSON.stringify({ Plate: 8, Wall: 50 }));
    core.next = async () => ({
      ok: false,
      message: "Wall is 50 mm, but must be at most 4 mm.",
      kind: "invalid_parameter",
      codes: [],
    });
    const { text } = await call("build");
    expect(text).toContain("This value comes from params.json: Wall=50.");
    expect(text).not.toContain("Plate=8");
  });

  test("doesn't blame params.json for a value given to this build", async () => {
    await writeFile(join(project, "params.json"), JSON.stringify({ Plate: 5 }));
    core.next = async () => ({
      ok: false,
      message: "Plate is 50 mm, but must be at most 10 mm.",
      kind: "invalid_parameter",
      codes: [],
    });
    const { text } = await call("build", { parameters: { Plate: 50 } });
    expect(text).not.toContain("params.json");
    expect(text).toContain("Next: change the model or its parameters");
  });

  test("points to the model rules for the other Patina errors", async () => {
    core.next = async () => ({
      ok: false,
      message:
        'Bracket.cs:1:1: PATINA005: Bracket must declare the largest box it can ever fill, such as "[MaxSize(60, 40, 60)]".',
      kind: "compile",
      codes: ["PATINA005"],
    });
    const { text } = await call("build");
    expect(text).toContain("Next: follow the rules for IDesign, [MaxSize], [Param], Regions and Fluids");
  });

  test("gives the usual advice for a bad value when params.json is empty", async () => {
    core.next = async () => ({
      ok: false,
      message: "Plate is 50 mm, but must be at most 10 mm.",
      kind: "invalid_parameter",
      codes: [],
    });
    const { text } = await call("build", { parameters: { Plate: 50 } });
    expect(text).not.toContain("params.json");
    expect(text).toContain("Next: change the model or its parameters");
  });

  test("shows what the model printed, without control characters", async () => {
    core.next = async () => ({ ...built, log: "hello\u001b[2Jworld\n" });
    const { text } = await call("build");
    expect(text).toContain("The model printed:\nhello\uFFFD[2Jworld");
  });

  test("says when params.json is damaged, without building", async () => {
    await writeFile(join(project, "params.json"), "{ nope");
    const { text, isError } = await call("build");
    expect(isError).toBe(true);
    expect(text).toContain("not valid JSON");
    expect(core.requests).toEqual([]);
  });

  test("refuses a voxel size of zero or less", async () => {
    expect((await call("build", { voxelSizeMm: 0 })).isError).toBe(true);
    expect((await call("build", { voxelSizeMm: -1 })).isError).toBe(true);
    expect(core.requests).toEqual([]);
  });
});

test("a check that is called beside restore_best or set_params waits for it, so it reads the new model", async () => {
  const order: string[] = [];
  core.restoreBest = async () => {
    await Bun.sleep(20);
    order.push("restored");
    return { ok: false, message: "No design is kept yet." };
  };
  core.checkResult = async () => {
    order.push("checked");
    return CHECKED;
  };
  const [, , both] = await Promise.all([
    call("restore_best"),
    call("set_params", { values: { Thickness: 6 } }),
    call("set_params", { values: { Width: 40 } }),
    call("check"),
  ]);
  expect(order).toEqual(["restored", "checked"]);
  expect(both.text).toContain("Thickness=6 Width=40");
});

test("keep_concept keeps what was built, and says that only the user can compare", async () => {
  const kept = await call("keep_concept", { name: "Two ribs", idea: "A rib on each side" });
  expect(kept.isError).toBeFalsy();
  expect(kept.text).toContain('"Two ribs" is kept. The shapes so far: Two ribs.');
  expect(kept.text).toContain("Only they can.");
  expect(kept.text).not.toMatch(/\bpass/i);
  expect((await call("keep_concept", { name: "Two ribs", idea: "Thinner" })).text).toContain("in place of the one");
  core.keepResult = { ok: false, message: "The model changed since the last build." };
  const refused = await call("keep_concept", { name: "Lattice", idea: "Lighter" });
  expect(refused).toMatchObject({
    isError: true,
    text: expect.stringContaining("The model changed since the last build."),
  });
  for (const wrong of [{ name: " ", idea: "x" }, { name: "x" }, { name: "x".repeat(61), idea: "x" }])
    expect((await call("keep_concept", wrong)).isError).toBe(true);
});

describe("set_params", () => {
  const saved = async () => JSON.parse(await readFile(join(project, "params.json"), "utf8"));

  test("writes, merges and resets values", async () => {
    const first = await call("set_params", { values: { Thickness: 6 } });
    expect(first.text).toContain("params.json was the model's defaults, and is now Thickness=6.");
    await call("set_params", { values: { Width: 40.5 } });
    expect(await saved()).toEqual({ Thickness: 6, Width: 40.5 });
    await call("set_params", { values: { Thickness: null } });
    expect(await saved()).toEqual({ Width: 40.5 });
  });

  test("removes params.json when every value is back to its default", async () => {
    await call("set_params", { values: { Thickness: 6 } });
    await call("set_params", { values: { Thickness: null } });
    expect(existsSync(join(project, "params.json"))).toBe(false);
  });

  test("refuses names that can't be parameters, and changes nothing", async () => {
    await call("set_params", { values: { Thickness: 6 } });
    for (const name of ["Width Mm", "1st", "__proto__x-y", ""]) {
      const { isError } = await call("set_params", { values: { [name]: 1 } });
      expect(isError).toBe(true);
    }
    expect(await saved()).toEqual({ Thickness: 6 });
  });

  test("refuses an empty change and a value that isn't a number", async () => {
    expect((await call("set_params", { values: {} })).isError).toBe(true);
    expect((await call("set_params", { values: { Thickness: "6" } })).isError).toBe(true);
    expect(existsSync(join(project, "params.json"))).toBe(false);
  });

  test("refuses to change a damaged params.json", async () => {
    await writeFile(join(project, "params.json"), JSON.stringify({ Thickness: "six" }));
    const { text, isError } = await call("set_params", { values: { Width: 40 } });
    expect(isError).toBe(true);
    expect(text).toContain("must map names to numbers");
    expect(await saved()).toEqual({ Thickness: "six" });
  });
});

describe("compare", () => {
  test("returns the core's comparison", async () => {
    const { text, isError } = await call("compare", { from: 1, to: 2 });
    expect(isError).toBe(false);
    expect(text).toStartWith("Version 1 → 2:\nModel         changed");
  });

  test("returns the core's error with a way forward", async () => {
    core.compareResult = async () => {
      throw new Error("There is no version 9.");
    };
    const { text, isError } = await call("compare", { from: 1, to: 9 });
    expect(isError).toBe(true);
    expect(text).toContain("There is no version 9.");
    expect(text).toContain("patina versions");
  });

  test("refuses version numbers that can't exist", async () => {
    expect((await call("compare", { from: 0, to: 1 })).isError).toBe(true);
    expect((await call("compare", { from: 1.5, to: 2 })).isError).toBe(true);
  });
});

describe("blocks and regions", () => {
  const sdk = join(import.meta.dir, "../../../worker/src/Patina.Sdk");
  const source = (name: string) => readFileSync(join(sdk, `${name}.cs`), "utf8");
  const blocks = readdirSync(sdk)
    .filter((file) => file.endsWith(".cs"))
    .map((file) => file.slice(0, -3))
    .filter((name) => /public (Voxels|Regions) (Build|Fill)\(/.test(source(name)) && name !== "IDesign")
    .sort();

  test("the guide lists every block exactly as the C# code has it", () => {
    expect(blocks).toEqual([
      "BeamLattice",
      "BoltHole",
      "Boss",
      "Channels",
      "Fillet",
      "Fins",
      "GyroidBlock",
      "GyroidCore",
      "GyroidInfill",
      "Manifold",
      "Plate",
      "Rib",
    ]);
    for (const name of blocks) {
      const code = source(name);
      const [, sizes] = new RegExp(`public sealed class ${name}\\(([^)]*)\\)`).exec(code) ?? [];
      const about = BLOCKS_GUIDE.split("\n- new ").find((it) => it.startsWith(`${name}(`)) ?? "";
      expect(about).toStartWith(`${name}(${sizes})`);
      const options = [...code.matchAll(/^ {4}public \S+ (\w+) \{ get; init; \}/gm)].map((it) => it[1]);
      const named = /^[^\n]*\) \{ (.*) \}/.exec(about)?.[1] ?? "";
      expect(
        named
          .split(", ")
          .map((it) => it.split(" = ")[0])
          .filter(Boolean)
          .sort(),
      ).toEqual(options.sort() as string[]);
      const parts = [...code.matchAll(/^ {4}public Voxels (\w+)\(/gm)]
        .map((it) => it[1])
        .filter((it) => it !== "Build");
      for (const part of parts) expect(about).toContain(`${part}(`);
    }
  });

  test("the guide has the limits of the C# code", () => {
    expect(source("Solid")).toContain("LeastVoxelsAcross = 3;");
    expect(source("GyroidSurface")).toContain("MostWall = 0.35f;");
    expect(source("BeamLattice")).toContain("MostBeam = 0.35f;");
    expect(source("BeamLattice")).toContain("Angle is >= 20 and <= 75");
    expect(source("BeamLattice")).toContain("Angle { get; init; } = 50;");
    expect(source("BoltHole")).toContain("TeardropAngle is >= 40 and <= 80");
    expect(source("BoltHole")).toContain("TeardropAngle { get; init; } = 50;");
  });

  test("the guide's shelf is the one that a test builds and checks", () => {
    const tests = readFileSync(
      join(import.meta.dir, "../../../worker/tests/Patina.Worker.Tests/BlockTests.cs"),
      "utf8",
    );
    const about = BLOCKS_GUIDE.split("\n- new ").find((it) => it.startsWith("Rib(")) ?? "";
    const code = about.split("\n").filter((line) => line.startsWith("    var "));
    expect(code).toHaveLength(3);
    for (const line of code) expect(tests).toContain(line.trim());
    expect(about).toContain("the rib as wide\n  as the shelf");
  });

  test("read_docs finds the blocks, and keeps what PicoGK has too", async () => {
    for (const query of ["blocks", "building blocks", "bolt hole", "fillet", "regions", "fluids", "teardrop"])
      expect((await call("read_docs", { query })).text).toStartWith("Building blocks for models.");
    expect((await call("read_docs", { query: "blocks" })).text).not.toContain("In the PicoGK reference:");
    for (const query of ["offset voxels", "beam", "lattice"])
      expect((await call("read_docs", { query })).text).not.toContain("Building blocks for models.");
    expect((await call("read_docs", { query: "lattice" })).text).toContain('ask for "blocks"');
    expect((await call("read_docs", { query: "offset voxels" })).text).not.toContain('ask for "blocks"');
  });

  test("shows the regions after a build and a check", async () => {
    core.next = async () => built;
    expect((await call("build")).text).toContain("Region      load_face: 2400.0 mm² around (30.0, 20.0, 5.0)");
    expect((await call("check")).text).toContain("- load_face: 2400.0 mm² around (30.0, 20.0, 5.0)");
  });

  test("shows the fluids after a build and a check, if there are any", async () => {
    core.next = async () => built;
    expect((await call("build")).text).not.toContain("Fluid");
    core.next = async () => ({ ...built, fluids: ["hot: 1508.0 mm³, with the openings hot_in, hot_out"] });
    core.checkResult = async () => ({ ...CHECKED, fluids: ["hot: 1508.0 mm³, without openings"] });
    expect((await call("build")).text).toContain("Fluid       hot: 1508.0 mm³, with the openings hot_in, hot_out");
    expect((await call("check")).text).toContain("their space:\n- hot: 1508.0 mm³, without openings");
  });

  test("says what to do when fluids share space", async () => {
    core.next = async () => ({ ok: false, message: "They share space.", kind: "invalid_fluids", codes: [] });
    const { text, isError } = await call("build");
    expect(isError).toBe(true);
    expect(text).toContain('read_docs "blocks"');
    expect(text).toContain("Don't shrink a fluid's space");
  });

  test("the guide has the limits and calls that the C# code has for fluids", () => {
    const code = source("Fluids");
    expect(code).toContain("public const int Most = 8;");
    expect(code).toContain("public const int MostOpenings = 32;");
    expect(BLOCKS_GUIDE).toContain("At most 8 fluids and 32 openings.");
    expect(code).toContain("public void Fill(string fluid, Voxels space)");
    expect(code).toContain("public void Open(string opening, string fluid, Voxels where)");
  });

  test("says how to set the voxels when a refusal names their size", async () => {
    // The words of OrVoxelsFor in Solid.cs.
    expect(source("Solid")).toContain("or use voxels of {voxels:0.##} mm or smaller");
    const refused = async (message: string) => {
      core.next = async () => ({ ok: false, message, kind: "model_error", codes: [] });
      return (await call("build")).text;
    };
    expect(await refused("Make it larger, or use voxels of 0.33 mm or smaller.")).toContain(
      "voxelSizeMm sets the size",
    );
    expect(await refused("Make it larger.")).not.toContain("voxelSizeMm");
  });

  test("says what to do when a region isn't marked", async () => {
    core.next = async () => ({ ok: false, message: "The model doesn't mark it.", kind: "missing_region", codes: [] });
    const { text, isError } = await call("build");
    expect(isError).toBe(true);
    expect(text).toContain("correct the marks in Build as the message says");
    expect(text).toContain("Don't mark some other place");
  });
});

test("the model guide names every namespace the worker allows", async () => {
  const { MODEL_GUIDE } = await import("./server.ts");
  const screen = await readFile(join(import.meta.dir, "../../../worker/src/Patina.Worker/ModelScreen.cs"), "utf8");
  const list = screen.split("AllowedNamespaces =")[1]?.split("];")[0] ?? "";
  const names = [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1] as string);
  expect(names).toContain("PicoGK.Shapes");
  // The collections and compiler notes are named as a group.
  const own = names.filter(
    (name) => !name.startsWith("System.Collections") && name !== "System.Diagnostics.CodeAnalysis",
  );
  for (const name of own) expect(MODEL_GUIDE).toMatch(new RegExp(`(^|[ (])${name.replaceAll(".", "\\.")}[,. )]`, "m"));
  expect(MODEL_GUIDE).toContain("the collections");
});

describe("estimate", () => {
  test("lists every formula with its inputs", async () => {
    core.estimateResult = { ok: true, formulas: [AXIAL] };
    const { text, isError } = await call("estimate");
    expect(isError).toBe(false);
    expect(text).toContain(
      "- AxialStress: Axial stress, σ = F / A, in MPa. Inputs: forceN, areaMm2, widthMm, distanceMm",
    );
    expect(core.estimates).toEqual([{ formula: undefined, inputs: {} }]);
  });

  test("gives the value with its range, assumptions and source, and says it isn't a pass", async () => {
    const inputs = { forceN: 1000, areaMm2: 80, widthMm: 10, distanceMm: 30 };
    const { text, isError } = await call("estimate", { formula: "AxialStress", inputs });
    expect(isError).toBe(false);
    expect(text).toStartWith("Axial stress: σ = F / A = 12.5 MPa");
    expect(text).toContain("Inputs      forceN=1000 areaMm2=80 widthMm=10 distanceMm=30");
    expect(text).toContain("Valid when  At least one section width");
    expect(text).toContain("Source      Mechanics of Materials");
    expect(text).toContain("never a pass");
    expect(core.estimates[0]).toEqual({ formula: "AxialStress", inputs });
  });

  test("explains an inconclusive estimate without inventing a value", async () => {
    core.estimateResult = { ok: true, formulas: [], formula: AXIAL, inconclusiveReason: "Too near the load." };
    const { text, isError } = await call("estimate", { formula: "AxialStress", inputs: { forceN: 1 } });
    expect(isError).toBe(false);
    expect(text).toStartWith("Axial stress: no value. Too near the load.");
    expect(text).not.toMatch(/= \d/);
    expect(text).not.toContain("Outside its range");
  });

  test("shows a number from outside the range as one not to rely on (#73)", async () => {
    const formula = { ...AXIAL, name: "Friction factor", unit: "" };
    core.estimateResult = {
      ok: true,
      formulas: [],
      formula,
      inconclusiveReason: "In between.",
      outsideRange: 0.038123,
    };
    const { text } = await call("estimate", { formula: "FrictionFactorRound", inputs: { reynoldsNumber: 5000 } });
    expect(text).toStartWith("Friction factor: no value. In between.");
    expect(text).toContain("Outside its range the formula would give 0.03812. Don't rely on that");
    expect(text).toContain("never a pass");
    core.estimateResult = { ok: true, formulas: [formula] };
    expect((await call("estimate")).text).toContain("Friction factor, σ = F / A. Inputs: ");
  });

  test("passes on the worker's refusal with a way forward", async () => {
    core.estimateResult = { ok: false, message: 'There is no formula called "Teleport".' };
    const { text, isError } = await call("estimate", { formula: "Teleport" });
    expect(isError).toBe(true);
    expect(text).toContain('There is no formula called "Teleport".');
    expect(text).toContain("call estimate with no formula");
  });

  test("rounds to four significant figures", async () => {
    core.estimateResult = { ok: true, formulas: [], formula: AXIAL, value: 12.3456789 };
    const { text } = await call("estimate", { formula: "AxialStress", inputs: {} });
    expect(text).toContain("= 12.35 MPa");
  });
});

describe("render", () => {
  async function images(args: Record<string, unknown> = {}) {
    return (await client.callTool({ name: "render", arguments: args })) as CallToolResult;
  }

  test("draws an isometric view at 800 × 600 unless told otherwise", async () => {
    const result = await images();
    expect(core.renders).toEqual([{ views: [{ azimuthDeg: 45, elevationDeg: 35.264 }], widthPx: 800, heightPx: 600 }]);
    const image = result.content.find((it) => it.type === "image");
    expect(image).toEqual({ type: "image", data: Buffer.from(PNG).toString("base64"), mimeType: "image/png" });
    const last = result.content.at(-1);
    expect(last?.type === "text" && last.text).toContain("Next:");
  });

  test("says which part the images show, and when it is out of date", async () => {
    const part = {
      from: "check" as const,
      voxelSizeMm: 0.5,
      sizeMm: [40, 30, 4.5],
      parameters: [{ name: "Plate", value: 4.5 }],
    };
    core.renderResult = async () => ({ ok: true, images: [], part: { ...part, changedFrom: [] } });
    const fresh = await call("render");
    expect(fresh.text).toStartWith(
      "This is the part from the last check, at 0.5 mm voxels: 40.0 × 30.0 × 4.5 mm, Plate=4.5.",
    );
    expect(fresh.text).not.toContain("current part");
    core.renderResult = async () => ({ ok: true, images: [], part: { ...part, changedFrom: ["params.json"] } });
    expect((await call("render")).text).toContain("It may not be the current part: params.json no longer matches it.");
    core.renderResult = async () => ({ ok: true, images: [] });
    expect((await call("render")).text).toStartWith("Patina has no record of which build made this part");
  });

  test("takes named views, angles and a section, and labels each image", async () => {
    const result = await images({
      views: ["front", { azimuthDeg: 30, elevationDeg: 10 }],
      section: { axis: "y", positionMm: 5 },
      widthPx: 400,
      heightPx: 300,
    });
    expect(core.renders[0]).toEqual({
      views: [
        { azimuthDeg: 0, elevationDeg: 0 },
        { azimuthDeg: 30, elevationDeg: 10 },
      ],
      section: { axis: "y", positionMm: 5 },
      widthPx: 400,
      heightPx: 300,
    });
    const texts = result.content.filter((it) => it.type === "text").map((it) => (it.type === "text" ? it.text : ""));
    expect(texts[1]).toBe("Azimuth 0°, elevation 0°, cut across y at 5 mm. 0.125 mm per pixel.");
    expect(result.content.filter((it) => it.type === "image")).toHaveLength(2);
  });

  test("refuses views, sizes and sections it can't draw, without calling the worker", async () => {
    for (const args of [
      { views: [] },
      { views: Array(7).fill("front") },
      { views: ["sideways"] },
      { views: [{ azimuthDeg: 0, elevationDeg: 91 }] },
      { widthPx: 10 },
      { widthPx: 1569 },
      { heightPx: 5000 },
      { section: { axis: "w", positionMm: 0 } },
    ]) {
      expect((await images(args)).isError).toBe(true);
    }
    expect(core.renders).toEqual([]);
  });

  test("says what to do when there is nothing to draw", async () => {
    core.renderResult = async () => ({ ok: false, message: "There is no part to draw yet. Build it first." });
    const result = await images();
    expect(result.isError).toBe(true);
    const [first] = result.content;
    expect(first?.type === "text" && first.text).toContain("Build it first.");
  });

  test("passes the client's cancel through", async () => {
    let started = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    core.renderResult = () =>
      new Promise((resolve) => {
        started();
        core.renderSignals[0]?.addEventListener("abort", () => resolve({ ok: false, message: "Cancelled." }));
      });
    const controller = new AbortController();
    const call = client.callTool({ name: "render", arguments: {} }, { signal: controller.signal });
    await running;
    controller.abort();
    await expect(call).rejects.toThrow();
    await Bun.sleep(10);
    expect(core.renderSignals[0]?.aborted).toBe(true);
  });
});

describe("check", () => {
  beforeEach(() => addModel());

  test("relays the worker's outcomes, says which voxel size, and what to do about a failure", async () => {
    const { text, isError } = await call("check");
    expect(isError).toBe(false);
    expect(text).toStartWith("✕ Fail          mass at most 120 g");
    expect(text).toContain("0 of 1 requirements passed: 1 failed.");
    expect(text).toContain("This is about the part built with 0.5 mm voxels, and no other.");
    expect(text).toContain("Next: change the model or parameters to fix what failed");
  });

  test("passes only this check's overrides, at 0.5 mm unless told otherwise, and reports progress", async () => {
    await writeFile(join(project, "params.json"), JSON.stringify({ Thickness: 6 }));
    const progress: unknown[] = [];
    await client.callTool(
      { name: "check", arguments: { voxelSizeMm: 0.25, parameters: { Width: 50 } } },
      { onprogress: (it) => progress.push(it) },
    );
    expect(core.checks).toEqual([{ voxelSizeMm: 0.25, parameters: { Width: 50 } }]);
    expect(progress).toHaveLength(3);
  });

  test("never claims more than the worker said", async () => {
    core.checkResult = async () => ({ ...CHECKED, outcomes: ["pass"], summary: "The only requirement passed." });
    // At the default 0.5 mm, a pass can't pass a version.
    const coarse = (await call("check")).text;
    expect(coarse).toContain("This can't pass a version: only a check at 0.25 mm voxels or finer can.");
    expect(coarse).not.toContain("patina save");
    core.checkResult = async () => ({
      ...CHECKED,
      voxelSizeMm: 0.25,
      outcomes: ["pass"],
      summary: "The only requirement passed.",
    });
    const fine = (await call("check", { voxelSizeMm: 0.25 })).text;
    expect(fine).toContain('save this version with "patina save --voxel 0.25"');
    // The button first, because the person has the window open to approve (#240).
    expect(fine.indexOf('"Save a version" in Patina\'s window')).toBeGreaterThan(0);
    expect(fine.indexOf("Save a version")).toBeLessThan(fine.indexOf("patina save"));
    expect(fine).not.toContain("can't pass a version");
    core.checkResult = async () => ({ ...CHECKED, outcomes: ["pass", "not_checked"], summary: "1 not checked." });
    const partly = await call("check");
    expect(partly.text).toContain("Patina can't check yet");
    expect(partly.text).not.toContain("saves nothing");
    core.checkResult = async () => ({ ...CHECKED, outcomes: ["fail", "not_checked"] });
    const mixed = await call("check");
    expect(mixed.text).toContain("fix what failed");
    expect(mixed.text).toContain("Also tell the user which requirements Patina can't check yet.");
    core.checkResult = async () => ({ ...CHECKED, outcomes: [] });
    const empty = await call("check");
    expect(empty.text).toContain("there was nothing to check");
    expect(empty.text).not.toContain("saves nothing");
  });

  test("shows what the simulation found and what changed, but never as a result", async () => {
    const without = (await call("check")).text;
    expect(without).not.toContain("simulation found");
    expect(without).not.toContain("Since version");
    core.checkResult = async () => SIMULATED;
    const { text } = await call("check");
    expect(text).toContain("These aren't results:\n- shelf: highest stress 143 MPa at (5.0, 20.0, 5.5) mm");
    expect(text).toContain('Since version 4, saved last:\n- safety_factor under "shelf": 1.3 → 1.6');
    core.checkResult = async () => ({ ...SIMULATED, progress: { since: undefined, lines: [] } });
    expect((await call("check")).text).not.toContain("Since version");
  });

  test("warns about a region that nothing holds, and about an earlier design that did better", async () => {
    const plain = (await call("check")).text;
    expect(plain).not.toContain("shrink or move");
    expect(plain).not.toContain("restore_best");
    const limits = "{ region: top, min_area_mm2: 2100, within_mm: [[0, 0, 50], [60, 40, 50]] }";
    core.checkResult = async () => ({
      ...CHECKED,
      openRegions: [
        { name: "top", limits },
        { name: "back", limits: undefined },
      ],
      better: { summary: "3 of 4 requirements passed: 1 failed.", voxelSizeMm: 0.25 },
    });
    const { text } = await call("check");
    expect(text).toContain(`propose these lines under "regions"`);
    expect(text).toContain(`- ${limits}\n- back, whose area couldn't be measured yet`);
    expect(text).toContain("An earlier design did better, with a check at 0.25 mm voxels: 3 of 4 requirements passed");
  });

  test("progress only goes up when Patina builds again, and says with which voxels", async () => {
    core.finer = [0.25, 0.125];
    const progress: { progress: number; total?: number; message?: string }[] = [];
    await client.callTool({ name: "check", arguments: {} }, { onprogress: (it) => progress.push(it) });
    expect(progress.map((it) => it.progress)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    for (const it of progress) expect(it.progress).toBeLessThan(it.total ?? 0);
    expect(progress[2]?.message).toBe("Measuring…");
    expect(progress[3]?.message).toBe("Compiling again with 0.25 mm voxels…");
    expect(progress[7]?.message).toBe("Building again with 0.125 mm voxels…");
  });

  test.each([
    ["rebuilds", "check once more with voxelSizeMm 0.125, which is slower"],
    ["time", "check once with voxelSizeMm 0.125, which then has the whole time limit to itself"],
    ["memory", "Don't check again with voxelSizeMm 0.125 before that"],
    ["failed", "correct what went wrong with voxelSizeMm 0.125"],
  ] as const)(
    "an inconclusive result after Patina stopped because of %s gets advice that fits",
    async (why, advice) => {
      const note = "Patina has no results for 0.125 mm voxels.";
      const stopped = { why, voxelSizeMm: 0.125 };
      core.checkResult = async () => ({ ...CHECKED, outcomes: ["inconclusive"], notes: [note], stopped });
      const { text } = await call("check");
      expect(text).toContain(note);
      expect(text).toContain(advice);
      expect(text).not.toContain("Smaller voxels wouldn't settle it");
      // Another result may be inconclusive for a reason of its own, such as a missing material.
      expect(text).toContain("do what the explanation of each inconclusive result says");
      if (why === "time" || why === "memory") expect(text).toContain("ask the user whether to raise");
    },
  );

  test.each(["rebuilds", "time"] as const)("offers a finer check only once after %s", async (why) => {
    const stopped = { why, voxelSizeMm: 0.03 };
    core.checkResult = async () => ({ ...CHECKED, outcomes: ["inconclusive"], stopped });
    expect((await call("check", { voxelSizeMm: 0.25 })).text).toContain("with voxelSizeMm 0.03, which");
    expect((await call("check", { voxelSizeMm: 0.125 })).text).not.toContain("with voxelSizeMm 0.03, which");
  });

  test("a check that can never pass yet doesn't send an agent back to a model that is finished", async () => {
    const outcomes: Checked["outcomes"] = ["pass", "inconclusive"];
    core.checkResult = async () => ({ ...CHECKED, outcomes, unconfirmed: ["max_temperature"] });
    const { text } = await call("check");
    expect(text).toContain("tell the user that Patina can't confirm max_temperature yet");
    expect(text).toContain("Don't change the model or the voxel size only to settle this");
    expect(text).not.toContain("Smaller voxels");
    expect(text).not.toContain("saves nothing");
    // Another inconclusive result still has to be dealt with.
    core.checkResult = async () => ({
      ...CHECKED,
      outcomes: [...outcomes, "inconclusive"],
      unconfirmed: ["max_temperature"],
    });
    const mixed = (await call("check")).text;
    expect(mixed).toContain("do what the explanation of each inconclusive result says");
    expect(mixed).toContain("Patina can't confirm max_temperature yet");
  });

  test("a number that misses its limit is worth changing, although its check can never pass yet", async () => {
    const heat = (watts: number, because?: "undecided") => ({
      requirement: { check: "heat_transfer", min: [200] },
      outcome: "inconclusive" as const,
      values: [watts],
      voxelSizeMm: 0.25,
      ...(because && { because }),
    });
    const said = async (result: ReturnType<typeof heat>, others: Checked["outcomes"] = []) => {
      const outcomes: Checked["outcomes"] = [...others, "inconclusive"];
      core.checkResult = async () => ({ ...CHECKED, outcomes, unconfirmed: ["heat_transfer"], results: [result] });
      return (await call("check")).text;
    };
    const short = await said(heat(150, "undecided"));
    expect(short).toContain("Next: the number for heat_transfer misses its limit, so change the model");
    expect(short).toContain("It stays inconclusive even within its limit");
    expect(short).not.toContain("saves nothing");
    // Enough heat, or a number that there is a doubt about, is no reason to change anything.
    for (const other of [heat(250, "undecided"), heat(150)])
      expect(await said(other)).toContain("Don't change the model or the voxel size only to settle this");
    expect(await said(heat(150, "undecided"), ["fail"])).toContain("But the number for heat_transfer misses its limit");
  });

  test("ports that take too much pressure are worth widening, although only an estimate says so", async () => {
    const drop = (widen?: string[]) => ({
      requirement: { check: "pressure_drop", max: [500] },
      outcome: "inconclusive" as const,
      values: [54],
      voxelSizeMm: 0.25,
      ...(widen && { widen }),
    });
    const said = async (result: ReturnType<typeof drop>, others: Checked["outcomes"] = []) => {
      const outcomes: Checked["outcomes"] = [...others, "inconclusive"];
      core.checkResult = async () => ({ ...CHECKED, outcomes, unconfirmed: ["pressure_drop"], results: [result] });
      return (await call("check")).text;
    };
    const narrow = await said(drop(['"cold_in"', '"cold_out"']));
    expect(narrow).toContain('Make these wider, then check again: "cold_in", "cold_out".');
    expect(narrow).toContain("It stays inconclusive even then");
    expect(narrow).not.toContain("Don't change the model");
    expect(await said(drop())).toContain("Don't change the model or the voxel size only to settle this");
    expect(await said(drop(['"cold_in"']), ["fail"])).toContain('so make these wider: "cold_in".');
  });

  describe("after a failure, says how far off the part is and when to go on", () => {
    type Result = NonNullable<Checked["results"]>[number];
    const mass = (kg: number, outcome: Result["outcome"] = "fail"): Result => ({
      requirement: { check: "mass", max: [0.08] },
      outcome,
      values: [kg],
      voxelSizeMm: 0.25,
    });
    const factor = (value: number | undefined, outcome: Result["outcome"] = "inconclusive"): Result => ({
      requirement: { check: "safety_factor", min: [3] },
      outcome,
      values: value === undefined ? [] : [value],
      voxelSizeMm: 0.25,
    });
    const said = async (...results: Result[]) => {
      core.checkResult = async () => ({ ...CHECKED, outcomes: results.map((it) => it.outcome), results });
      return (await call("check")).text;
    };

    test("a part that is too heavy and far stronger than it has to be", async () => {
      // The motor mount that an agent gave up on after two checks.
      const text = await said(mass(0.11099), factor(12.68));
      expect(text).toContain("- mass: 111 g has to come down by 27.9%, to 80 g.");
      expect(text).toContain("room to use less material: safety_factor reads 12.7 where 3 is asked for");
      expect(text).toContain("a hint and not a result");
      expect(text).toContain("Go on like this while a check fails and the last change brought it closer.");
      expect(text).toContain("don't go on only for a simulated result that stays inconclusive");
    });

    test("no room is named where a number doesn't show any", async () => {
      const warm = { ...factor(12), requirement: { check: "safety_factor", min: [3], heated: true } };
      expect(await said(mass(0.11), warm)).not.toContain("room to use less");
      expect(await said(mass(0.11), { ...warm, because: "undecided" })).toContain("room to use less");
      for (const factors of [[factor(5.9)], [factor(undefined)], [factor(12), factor(3.1)], [factor(1, "fail")], []])
        expect(await said(mass(0.11), ...factors)).not.toContain("room to use less");
      expect(
        await said(mass(0.11), factor(12), {
          ...factor(0.5, "fail"),
          requirement: { check: "deflection", max: [0.2] },
        }),
      ).not.toContain("room to use less");
    });

    test("no room is named while another number misses its limit, or is too close to it", async () => {
      const other = (check: string, value: number[], limits: object, more: Partial<Result> = {}): Result => ({
        requirement: { check, ...limits },
        outcome: "inconclusive",
        values: value,
        voxelSizeMm: 0.25,
        ...more,
      });
      const room = async (...others: Result[]) =>
        (await said(mass(0.11), factor(12), ...others)).includes("room to use less");
      expect(await room(other("deflection", [0.1], { max: [0.2] }))).toBe(true);
      expect(await room(other("buckling_factor", [2.9], { min: [3] }, { because: "close" }))).toBe(false);
      expect(await room(other("fatigue_factor", [1.2], { min: [1.5] }, { because: "undecided" }))).toBe(false);
      expect(await room(other("deflection", [0.19], { max: [0.2] }, { because: "close" }))).toBe(false);
      expect(await room(other("deflection", [], { max: [0.2] }))).toBe(false);
    });

    test("a part that is too light is never told to use less", async () => {
      const light = { ...mass(0.03), requirement: { check: "mass", min: [0.05], max: [0.08] } };
      const text = await said(light, factor(12));
      expect(text).toContain("- mass: 30 g has to go up by 66.7%, to 50 g.");
      expect(text).not.toContain("room to use less");
    });

    test("rounding never makes a limit look met, or easier", async () => {
      const heavy = (kg: number, max: number) => said({ ...mass(kg), requirement: { check: "mass", max: [max] } });
      expect(await heavy(1.004, 1)).toContain("- mass: 1004 g has to come down by 0.398%, to 1000 g.");
      expect(await heavy(1.0004, 1)).toContain("- mass: 1000.4 g has to come down by 0.04%, to 1000 g.");
      expect(await heavy(0.2, 0.1236)).toContain("to 123.6 g.");
    });

    test("a part that is too weak, and may be heavier", async () => {
      const text = await said(mass(0.05, "pass"), factor(1.5, "fail"));
      expect(text).toContain("- safety_factor: 1.5 has to go up by 120%, to 3.3, because a pass needs 10% to spare.");
      expect(text).toContain("room for more material: the part is 50 g, and 80 g is allowed");
      expect(await said(mass(0.07, "pass"), factor(1.5, "fail"))).not.toContain("room for more");
      expect(text).not.toContain("don't go on only for a simulated result");
    });

    test("nobody is told to go on for a stress that can't be trusted", async () => {
      const text = await said(mass(0.05, "pass"), factor(1.5));
      expect(text).not.toContain("How far off it is");
      expect(text).not.toContain("Go on like this");
      expect(text).toContain("stop there and tell the user that Patina can't confirm it");
    });
  });

  test("a buckling factor just below its limit is worth changing too, although it is too close to fail", async () => {
    const said = async (check: string, value: number) => {
      const result = {
        requirement: { check, load: "shelf", min: [3] },
        outcome: "inconclusive" as const,
        values: [value],
        voxelSizeMm: 0.25,
        because: "close" as const,
      };
      core.checkResult = async () => ({
        ...CHECKED,
        outcomes: ["inconclusive"],
        unconfirmed: [check],
        results: [result],
      });
      return (await call("check")).text;
    };
    expect(await said("buckling_factor", 2.9)).toContain("the number for buckling_factor misses its limit");
  });

  test("a simulated check that couldn't decide says when to stop trying", async () => {
    const unsure = (check: string) => ({ outcome: "inconclusive", requirement: { check } });
    const withResults = async (...names: string[]) => {
      const results = names.map(unsure) as unknown as Checked["results"];
      core.checkResult = async () => ({ ...CHECKED, outcomes: names.map(() => "inconclusive"), results });
      return (await call("check")).text;
    };
    const alone = await withResults("safety_factor");
    expect(alone).toContain("use smaller voxels only if its explanation names a size");
    expect(alone).toContain("stop there and tell the user");
    expect(alone).not.toContain("Smaller voxels wouldn't settle");
    expect(await withResults("safety_factor", "min_wall")).toContain("Smaller voxels wouldn't settle the others");
    expect(await withResults("min_wall")).not.toContain("For a simulated one");
  });

  test("doesn't suggest smaller voxels when they can't settle the result, as for a sharp edge", async () => {
    core.checkResult = async () => ({ ...CHECKED, outcomes: ["inconclusive", "not_checked"] });
    const { text } = await call("check");
    expect(text).toContain("Smaller voxels wouldn't settle it");
    expect(text).toContain("Also tell the user which requirements Patina can't check yet.");
  });

  // "--voxel" alone is exact. Coarser voxels could leave the version inconclusive, and finer ones simulate something else.
  test("suggests a save that does what the check did", async () => {
    core.checkResult = async () => ({ ...CHECKED, voxelSizeMm: 0.125, outcomes: ["pass"] });
    expect((await call("check")).text).toContain('patina save --voxel 0.5 --finer"');
    expect((await call("check", { voxelSizeMm: 0.25 })).text).toContain('patina save --voxel 0.25 --finer"');
    expect((await call("check", { voxelSizeMm: 0.125 })).text).toContain('patina save --voxel 0.125"');
  });

  test("repeats what no check covers, also when everything passed", async () => {
    core.checkResult = async () => ({ ...CHECKED, outcomes: ["pass"], notCovered: ["Four 4 mm screw holes"] });
    const { text } = await call("check");
    expect(text).toContain("No check covers these, whatever the results above say.");
    expect(text).toContain("- Four 4 mm screw holes");
    core.checkResult = async () => CHECKED;
    expect((await call("check")).text).not.toContain("o check covers");
    core.checkResult = async () => ({ ...CHECKED, outcomes: ["pass"], notCovered: undefined });
    expect((await call("check")).text).toContain("don't say what no check covers, such as where the holes are");
  });

  test("tells the agent to propose requirements, not edit them, when there are none to check", async () => {
    core.checkResult = async () => ({
      ok: false,
      message: "There are no approved requirements, so there is nothing to check.",
      kind: "requirements",
      codes: [],
    });
    const { text, isError } = await call("check");
    expect(isError).toBe(true);
    expect(text).toContain("propose_requirements");
    expect(text).toContain("Don't edit requirements.yaml yourself");
    expect(text).not.toContain("change the model");
  });

  test("returns a failed build with the same advice as build", async () => {
    core.checkResult = async () => ({
      ok: false,
      message: "Bracket.cs:3:5: CS1061: no Offsett",
      kind: "compile",
      codes: ["CS1061"],
    });
    const { text, isError } = await call("check");
    expect(isError).toBe(true);
    expect(text).toContain("Next: fix these lines with write_model");
  });

  test("shares the one-build-at-a-time rule with build", async () => {
    const { started, finish } = holdBuild();
    const first = call("build");
    await started;
    const second = await call("check");
    expect(second.text).toContain("Another build is still running");
    finish();
    await first;
  });
});

test("the guided advice leaves as much room as the wall check can be off", async () => {
  const file = new URL("../../../worker/src/Patina.Checks/PartChecks.cs", import.meta.url);
  const code = await Bun.file(file).text();
  expect(/double WidthErrorVoxels = ([\d.]+);/.exec(code)?.[1]).toBe(`${WIDTH_ERROR_VOXELS}`);
  expect(/double LeastVoxelsAcross = ([\d.]+);/.exec(code)?.[1]).toBe(`${LEAST_VOXELS_ACROSS}`);
});

test("with fixed requirements, no tool proposes a change and no answer asks for one (#265)", async () => {
  await writeFile(join(project, "requirements.yaml"), approved);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ project, core, fixedRequirements: true }).connect(serverSide);
  await client.close();
  client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
  expect((await client.listTools()).tools.map((it) => it.name)).not.toContain("propose_requirements");
  const said = [client.getInstructions() ?? ""];
  said.push((await call("read_project")).text);
  // How the file is written is the same for everyone. Only what to do next isn't.
  const { text: guide } = await call("read_docs", { query: "requirements" });
  said.push(guide.slice(guide.lastIndexOf("\nNext: ")));
  for (const kind of ["missing_region", "invalid_fluids"] as const) {
    core.next = async () => ({ ok: false, message: "It isn't marked.", kind, codes: [] });
    said.push((await call("build")).text);
  }
  for (const text of said) expect(text).not.toMatch(/propose/i);
  expect(said.at(-1)).toContain("nobody can change that now");
});

test("the guided mode offers blocks instead of C#, and the same rules", async () => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ project, core, guided: true }).connect(serverSide);
  const guided = new Client({ name: "test", version: "1" });
  await guided.connect(clientSide);
  const put = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await guided.callTool({ name, arguments: args })) as CallToolResult;
    return {
      text: result.content.map((it) => (it.type === "text" ? it.text : "")).join("\n"),
      isError: result.isError,
    };
  };
  const { tools } = await guided.listTools();
  // llama.cpp's server refuses a schema with "items: false", and every request that carries it.
  expect(JSON.stringify(tools)).not.toMatch(/"items":false|"prefixItems"/);
  expect(tools.map((it) => it.name).sort()).toEqual([
    "check",
    "propose_requirements",
    "put_bracket",
    "put_cut",
    "put_gyroid",
    "put_hole",
    "put_lattice",
    "put_plate",
    "put_post",
    "put_rib",
    "read_project",
    "remove_piece",
    "requirements_format",
    "restore_best",
  ]);
  // Nothing it reads may send it to a tool that isn't there.
  const missing = /write_model|set_params|read_docs|render|compare|estimate/;
  expect(guided.getInstructions()).not.toMatch(missing);
  expect(JSON.stringify(tools)).not.toMatch(missing);
  expect((await put("read_project")).text).not.toMatch(missing);
  expect((await put("requirements_format")).text).not.toMatch(missing);
  const plate = await put("put_plate", { name: "base", from: [0, 0, 0], to: [40, 20, 5] });
  expect(plate.isError).toBeFalsy();
  expect(plate.text).toContain("base: plate");
  expect((await put("read_project")).text).toContain("Its size is about 40 × 20 × 5 mm.");
  core.checkResult = async () => ({ ...CHECKED, notCovered: ["The holes are 24 mm apart"] });
  const checked = await put("check");
  expect(core.checks).toHaveLength(1);
  expect(checked.text).not.toMatch(missing);
  // Which size to change comes from the worker's numbers.
  core.checkResult = async () => ({
    ...CHECKED,
    outcomes: ["fail"],
    results: [{ requirement: { check: "mass", max: [0.04] }, outcome: "fail", values: [0.05], voxelSizeMm: 0.5 }],
    openRegions: [{ name: "load", limits: "{ region: load }" }],
    notCovered: undefined,
  });
  const failed = (await put("check")).text;
  expect(failed).toContain("mass: about 25% less material");
  // Neither is the model's task here.
  expect(failed).not.toContain("propose");
  // A wall at exactly its limit never passes, so the advice leaves room, and the result stays what it was.
  type Outcome = "fail" | "inconclusive";
  const width = async (
    check: string,
    outcome: Outcome,
    value: number,
    least: number,
    voxelSizeMm = 0.25,
    finerVoxelSizeMm: number | undefined = voxelSizeMm / 2,
    others: string[] = [],
  ) => {
    const other = (name: string) => ({
      requirement: { check: name },
      outcome: "inconclusive" as const,
      values: [],
      voxelSizeMm,
    });
    core.checkResult = async () => ({
      ...CHECKED,
      described: "THE RESULT",
      outcomes: [outcome, ...others.map(() => "inconclusive" as const)],
      results: [
        { requirement: { check, min: [least] }, outcome, values: [value], voxelSizeMm, finerVoxelSizeMm },
        ...others.map(other),
      ],
    });
    return (await put("check")).text;
  };
  const close = await width("min_wall", "inconclusive", 1.19, 1.2);
  expect(close).toStartWith("THE RESULT");
  expect(close).toContain("exactly 1.2 mm can't be confirmed, even with smaller voxels");
  expect(close).toContain("beside a hole, move the hole");
  expect(close).not.toContain("other inconclusive results");
  expect(close).toContain("every other thickness at least 1.4 mm");
  expect(await width("min_wall", "inconclusive", 0.79, 0.8)).toContain("at least 1 mm");
  expect(await width("min_wall", "inconclusive", 0.999, 1, 0.0625)).toContain("at least 1.2 mm");
  expect(await width("min_wall", "fail", 0.5, 1)).toContain("at least 1.2 mm");
  expect(await width("min_gap", "inconclusive", 0.98, 1)).toContain("gap or hole at least 1.2 mm wide");
  // Its advice never hides what the other results need.
  const holes = await width("min_wall", "inconclusive", 1.19, 1.2, 0.25, 0.125, ["through_holes"]);
  expect(holes).toContain("For the other inconclusive results, do what their explanations say.");
  expect(holes).not.toContain("For a simulated one");
  const stress = await width("min_wall", "inconclusive", 1.19, 1.2, 0.25, 0.125, ["safety_factor"]);
  expect(stress).toContain("stop there and tell the user that Patina can't confirm it");
  // No advice for a sharp edge, which more thickness doesn't settle, or for voxels that could read a good wall as thin.
  const none = "What would help";
  expect(await width("min_wall", "inconclusive", 0.6, 1.2)).not.toContain(none);
  expect(await width("min_wall", "inconclusive", 1.95, 2, 0.5)).not.toContain(none);
  expect(await width("min_wall", "inconclusive", 0.5, 0.6, 0.25, 0.2)).not.toContain(none);
  expect((await put("put_bracket", GUIDED_EXAMPLE)).text).toContain("slope: rib");
  // Sizes for a slope come from the pieces, and only if the slope is what is too flat (#228).
  const overhang = async (outcome: Outcome) => {
    core.checkResult = async () => ({
      ...CHECKED,
      described: "THE RESULT",
      outcomes: [outcome],
      results: [{ requirement: { check: "overhang_angle", min: [45] }, outcome, values: [44], voxelSizeMm: 0.25 }],
    });
    return (await put("check")).text;
  };
  expect(await overhang("fail")).not.toContain("reach at most");
  expect(await overhang("inconclusive")).not.toContain(none);
  await put("remove_piece", { name: "base" });
  await put("put_bracket", { ...GUIDED_EXAMPLE, height: 44 });
  // A bracket marks all of its arm's top, so a longer arm alone would need twice the reach (#256).
  const distance = async (along: "x" | "z" = "x") => {
    const requirement = { check: "distance", region: "load", from: "screws", along, min: [75] };
    core.checkResult = async () => ({
      ...CHECKED,
      outcomes: ["fail"],
      results: [{ requirement, outcome: "fail", values: [40], voxelSizeMm: 0.25 }],
    });
    return (await put("check")).text;
  };
  await put("put_bracket", { ...GUIDED_EXAMPLE, height: 44, loadRegion: undefined });
  const moved = "distance: move the piece with load away from the one with screws, along x.";
  expect(await distance()).toContain(`${moved} If it doesn't fit, tell the user.`);
  await put("put_bracket", { ...GUIDED_EXAMPLE, height: 44, loadRegion: "load" });
  expect(await distance()).toContain(`${moved} The bracket marks the whole top of its arm`);
  expect(await distance("z")).not.toContain("The bracket marks");
  // Both places have to be marked, or the check can't start.
  const file = join(project, "requirements.yaml");
  const before = await readFile(file, "utf8").catch(() => undefined);
  await writeFile(
    file,
    "requirements:\n  - { check: distance, region: load, from: base_holes, along: x, min: 75, unit: mm }\n",
  );
  expect((await put("read_project")).text).toContain("needs the region base_holes");
  if (before === undefined) await rm(file);
  else await writeFile(file, before);
  await put("put_bracket", { ...GUIDED_EXAMPLE, height: 44 });
  for (const outcome of ["fail", "inconclusive"] as const) {
    const said = await overhang(outcome);
    expect(said).toStartWith("THE RESULT");
    expect(said).toContain("reach at most 43.2");
    expect(said).not.toContain("other inconclusive results");
  }
  // Those sizes are for a part printed along z.
  await writeFile(
    file,
    "build_direction: [1, 0, 0]\nrequirements:\n  - { check: overhang_angle, min: 45, unit: deg }\n",
  );
  const turned = await overhang("fail");
  expect(turned).not.toContain("reach at most");
  expect(turned).toContain("printed with x up");
  await guided.close();
});
