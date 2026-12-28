// Uses a stand-in for the build, so these run without the geometry worker. The last test starts the real command and
// talks to it with the MCP SDK's own client.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { BuildParams, Stage } from "@patina/protocol";
import type { runBuild } from "./build.ts";
import { UsageError } from "./build.ts";
import { LAST_BUILD, parseMcp, projectCore } from "./mcp.ts";
import { PatinaError } from "./worker.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-mcp-core-"));
  await mkdir(join(folder, "model"));
  await writeFile(join(folder, "model", "Part.cs"), "// part\n");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const engine = { protocolVersion: 3, workerVersion: "0.0.0", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" };

/** Writes a "part" and reports every stage, as the worker would. */
const fakeBuild =
  (seen: BuildParams[] = []): typeof runBuild =>
  async (params, _signal, onStage) => {
    seen.push(params);
    for (const stage of ["compile", "build", "measure"] as Stage[]) onStage?.(stage);
    const stlPath = join(params.outputFolder, "part.stl");
    await writeFile(stlPath, "solid part");
    return {
      result: {
        volumeMm3: 1200,
        bounds: { min: { x: -10, y: 0, z: 0 }, max: { x: 50, y: 40, z: 5 } },
        voxelSizeMm: params.voxelSizeMm,
        parameters: [{ name: "Plate", label: "Plate", default: 4, value: 5 }],
        vdbPath: join(params.outputFolder, "part.vdb"),
        stlPath,
        timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
        checks: [],
        log: "hello",
      },
      versions: engine,
    };
  };

const failing =
  (error: PatinaError): typeof runBuild =>
  async () => {
    throw error;
  };

const request = { voxelSizeMm: 0.5, parameters: { Plate: 5 } };
const live = () => new AbortController().signal;

describe("patina mcp options", () => {
  test("uses this folder unless told otherwise", () => {
    expect(parseMcp([])).toEqual({ project: process.cwd() });
    expect(parseMcp(["--project", folder])).toEqual({ project: folder });
  });

  test("refuses a folder that doesn't exist, and anything else it doesn't know", () => {
    expect(() => parseMcp(["--project", join(folder, "nowhere")])).toThrow(UsageError);
    expect(() => parseMcp(["--colour", "red"])).toThrow(UsageError);
    expect(() => parseMcp(["extra"])).toThrow(UsageError);
    expect(() => parseMcp(["--project", join(folder, "model", "Part.cs")])).toThrow("There is no folder at");
  });
});

describe("builds for the MCP tools", () => {
  test("build the project's model and keep the part in .patina", async () => {
    const seen: BuildParams[] = [];
    const stages: Stage[] = [];
    const result = await projectCore(folder, fakeBuild(seen)).build(request, (it) => stages.push(it), live());
    expect(result).toMatchObject({
      ok: true,
      file: "Part.cs",
      volumeMm3: 1200,
      sizeMm: [60, 40, 5],
      voxelSizeMm: 0.5,
      stlPath: join(folder, LAST_BUILD),
      parameters: [{ name: "Plate", value: 5 }],
      log: "hello",
    });
    expect(stages).toEqual(["compile", "build", "measure"]);
    expect(seen[0]).toMatchObject({
      modelPath: join(folder, "model", "Part.cs"),
      voxelSizeMm: 0.5,
      parameters: { Plate: 5 },
    });
    expect(await readFile(join(folder, LAST_BUILD), "utf8")).toBe("solid part");
    expect(existsSync(seen[0]?.outputFolder ?? "")).toBe(false);
  });

  test("use the project's build limits", async () => {
    await writeFile(join(folder, "patina.yaml"), "limits:\n  time_seconds: 12\n");
    const seen: BuildParams[] = [];
    await projectCore(folder, fakeBuild(seen)).build(request, () => {}, live());
    expect(seen[0]?.limits.timeSeconds).toBe(12);
  });

  test("return compile errors with the real PicoGK names", async () => {
    const error = new PatinaError({
      message: "The model didn't compile.",
      data: {
        kind: "compile",
        diagnostics: [
          { line: 3, column: 9, code: "CS1061", message: "'Voxels' does not contain a definition for 'Offsett'" },
        ],
      },
    });
    const result = await projectCore(folder, failing(error)).build(request, () => {}, live());
    expect(result).toMatchObject({ ok: false, kind: "compile", codes: ["CS1061"] });
    if (result.ok) throw new Error("It should have failed.");
    expect(result.message).toContain("Part.cs:3:9: CS1061");
    expect(result.message).toContain("Voxels.Offset");
  });

  test("return other failures as they are", async () => {
    const error = new PatinaError({ message: "The build took too long.", data: { kind: "timed_out" } });
    const result = await projectCore(folder, failing(error)).build(request, () => {}, live());
    expect(result).toEqual({ ok: false, message: "The build took too long.", kind: "timed_out", codes: [] });
  });

  test("say when there is no model", async () => {
    await rm(join(folder, "model"), { recursive: true });
    const result = await projectCore(folder, fakeBuild()).build(request, () => {}, live());
    expect(result).toMatchObject({ ok: false, codes: [] });
    if (result.ok) throw new Error("It should have failed.");
    expect(result.message).toContain("There is no model");
  });

  test("keep nothing from a cancelled build", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await projectCore(folder, fakeBuild()).build(request, () => {}, controller.signal);
    expect(result).toEqual({ ok: false, message: "The build was cancelled.", codes: [] });
    expect(existsSync(join(folder, LAST_BUILD))).toBe(false);
  });

  test("never write the part through a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await symlink(outside, join(folder, ".patina"));
      const result = await projectCore(folder, fakeBuild()).build(request, () => {}, live());
      expect(result).toMatchObject({ ok: false });
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("never build a model reached through a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await writeFile(join(outside, "Secret.cs"), "// secret\n");
      await rm(join(folder, "model"), { recursive: true });
      await symlink(outside, join(folder, "model"));
      const seen: BuildParams[] = [];
      const folderLink = await projectCore(folder, fakeBuild(seen)).build(request, () => {}, live());
      expect(folderLink).toMatchObject({ ok: false, message: expect.stringContaining("is a link") });

      await rm(join(folder, "model"));
      await mkdir(join(folder, "model"));
      await symlink(join(outside, "Secret.cs"), join(folder, "model", "Secret.cs"));
      const fileLink = await projectCore(folder, fakeBuild(seen)).build(request, () => {}, live());
      // A linked file doesn't count as a model at all.
      expect(fileLink).toMatchObject({ ok: false, message: expect.stringContaining("There is no model") });
      expect(seen).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("replace a link at the part's own path instead of writing through it", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await writeFile(join(outside, "target.stl"), "untouched");
      await mkdir(join(folder, ".patina"));
      await symlink(join(outside, "target.stl"), join(folder, LAST_BUILD));
      const result = await projectCore(folder, fakeBuild()).build(request, () => {}, live());
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("is a link") });
      expect(await readFile(join(outside, "target.stl"), "utf8")).toBe("untouched");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("stop a build cancelled part way, and keep nothing", async () => {
    const controller = new AbortController();
    const cancelling: typeof runBuild = async (params, signal, onStage) => {
      const built = await fakeBuild()(params, signal, onStage);
      controller.abort();
      return built;
    };
    const result = await projectCore(folder, cancelling).build(request, () => {}, controller.signal);
    expect(result).toEqual({ ok: false, message: "The build was cancelled.", codes: [] });
    expect(readdirSync(folder).sort()).toEqual(["model"]);
  });

  test("compare says when a version doesn't exist", async () => {
    await expect(projectCore(folder, fakeBuild()).compare(1, 2)).rejects.toThrow(PatinaError);
  });
});

test("patina mcp serves the tools over standard input and output, and stops when the agent leaves", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dir, "cli.ts"), "mcp", "--project", folder],
    stderr: "pipe",
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("build");
    const written = await client.callTool({ name: "write_model", arguments: { code: "// changed\n" } });
    expect(written.isError).toBeFalsy();
    expect(await readFile(join(folder, "model", "Part.cs"), "utf8")).toBe("// changed\n");
    const compared = await client.callTool({ name: "compare", arguments: { from: 1, to: 2 } });
    expect(compared.isError).toBe(true);
  } finally {
    await client.close();
  }
}, 20_000);

test("patina mcp ends cleanly when standard input closes, without printing anything but messages", async () => {
  const cli = join(import.meta.dir, "cli.ts");
  const server = Bun.spawn([process.execPath, cli, "mcp", "--project", folder], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  server.stdin.end();
  expect(await server.exited).toBe(0);
  expect(await new Response(server.stdout).text()).toBe("");
  expect(await new Response(server.stderr).text()).toContain("serving its tools over MCP");
}, 20_000);
