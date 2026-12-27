import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { type CallToolResult, InMemoryTransport } from "@modelcontextprotocol/server";
import { type BuildRequest, type Built, type Core, createServer, MAX_MODEL_BYTES, type Stage } from "./index.ts";

const MODEL = "public class Bracket : IDesign\n{\n    float Thickness = 4;\n}\n";
const approved = "requirements:\n  - { check: mass, max: 120, unit: g }\n";
const looser = "requirements:\n  - { check: mass, max: 150, unit: g }\n";

const built: Built = {
  ok: true,
  file: "Bracket.cs",
  volumeMm3: 12345.678,
  sizeMm: [80, 40, 10.04],
  voxelSizeMm: 0.5,
  seconds: 2.345,
  stlPath: "/project/.patina/last-build.stl",
  parameters: [{ name: "Thickness", value: 6 }],
  log: "",
};

/** A core that records what it was asked, and builds whatever `next` says. */
class FakeCore implements Core {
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

async function addModel(text = MODEL, file = "Bracket.cs") {
  await mkdir(join(project, "model"), { recursive: true });
  await writeFile(join(project, "model", file), text);
}

const readModel = (file = "Bracket.cs") => readFile(join(project, "model", file), "utf8");

describe("the tool list", () => {
  test("offers the six tools that work today, each described", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      "read_docs",
      "propose_requirements",
      "write_model",
      "build",
      "set_params",
      "compare",
    ]);
    for (const tool of tools) expect(tool.description?.length).toBeGreaterThan(40);
  });

  test("has no tool that approves requirements or marks a design as passed", async () => {
    const { tools } = await client.listTools();
    for (const tool of tools) expect(tool.name).not.toMatch(/approve|pass|accept/);
  });

  test("every reply ends with a suggested next step", async () => {
    await addModel();
    const replies = [
      await call("read_docs", { query: "offset" }),
      await call("write_model", { code: MODEL }),
      await call("build"),
      await call("set_params", { values: { Thickness: 5 } }),
      await call("compare", { from: 1, to: 2 }),
      await call("propose_requirements", { text: approved, reason: "First list" }),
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
      await symlink(outside, join(project, ".patina"));
      const { text, isError } = await call("propose_requirements", { text: looser, reason: "More" });
      expect(isError).toBe(true);
      expect(text).toContain("is a link");
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("needs a reason", async () => {
    const { isError } = await call("propose_requirements", { text: looser, reason: " " });
    expect(isError).toBe(true);
  });
});

describe("write_model", () => {
  test("creates the model in a new project", async () => {
    const { text, isError } = await call("write_model", { file: "Bracket.cs", code: MODEL });
    expect(isError).toBe(false);
    expect(text).toContain("Created model/Bracket.cs (5 lines)");
    expect(await readModel()).toBe(MODEL);
  });

  test("replaces the whole file without needing its name", async () => {
    await addModel();
    await call("write_model", { code: "public class Other {}\n" });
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
      await symlink(outside, join(project, "model"));
      const folderLink = await call("write_model", { file: "Bracket.cs", code: MODEL });
      expect(folderLink.isError).toBe(true);
      expect(folderLink.text).toContain("is a link");
      await rm(join(project, "model"));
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
    await call("write_model", { code: MODEL.replace("4", "5") });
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

  test("passes the client's cancel through to the build", async () => {
    let started = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    core.next = (_onStage, signal) =>
      new Promise((resolve) => {
        started();
        signal.addEventListener("abort", () =>
          resolve({ ok: false, message: "The build was cancelled.", compileErrors: false }),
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
    let finish = () => {};
    core.next = () =>
      new Promise((resolve) => {
        finish = () => resolve(built);
      });
    const first = call("build");
    await Bun.sleep(10);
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
      compileErrors: true,
    });
    const { text, isError } = await call("build");
    expect(isError).toBe(true);
    expect(text).toContain("Did you mean Voxels.Offset?");
    expect(text).toContain("Next: fix these lines with write_model, using read_docs");
  });

  test("returns other failures with their own advice", async () => {
    core.next = async () => ({ ok: false, message: "The build took longer than 60 s.", compileErrors: false });
    const { text, isError } = await call("build");
    expect(isError).toBe(true);
    expect(text).toContain("Next: change the model or its parameters as the message says");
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
