// Uses a stand-in for the build, so these run without the geometry worker. The last test starts the real command and
// talks to it with the MCP SDK's own client.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { BuildParams, EstimateParams, RenderParams, Stage } from "@patina/protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import { canLinkFiles } from "../../requirements/src/test-links.ts";
import type { runBuild } from "./build.ts";
import { UsageError } from "./build.ts";
import { LAST_BUILD, LAST_BUILD_INFO } from "./last-build.ts";
import { type FormulaWorker, parseMcp, projectCore } from "./mcp.ts";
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
        regions: [],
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

/** A requirements file that the user approved in Patina. */
async function approved(text: string) {
  await writeFile(join(folder, "requirements.yaml"), text);
  const result = await new RequirementsStore(folder).approveAsIs({ approvedBy: "user", shownTextHash: hashText(text) });
  if (!result.ok) throw new Error(result.problem);
}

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
      await symlink(outside, join(folder, ".patina"), "junction");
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
      await symlink(outside, join(folder, "model"), "junction");
      const seen: BuildParams[] = [];
      const folderLink = await projectCore(folder, fakeBuild(seen)).build(request, () => {}, live());
      expect(folderLink).toMatchObject({ ok: false, message: expect.stringContaining("is a link") });
      expect(seen).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test.skipIf(!canLinkFiles)("never build a model that is a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await writeFile(join(outside, "Secret.cs"), "// secret\n");
      await rm(join(folder, "model"), { recursive: true });
      await mkdir(join(folder, "model"));
      const seen: BuildParams[] = [];
      await symlink(join(outside, "Secret.cs"), join(folder, "model", "Secret.cs"));
      const fileLink = await projectCore(folder, fakeBuild(seen)).build(request, () => {}, live());
      // A linked file doesn't count as a model at all.
      expect(fileLink).toMatchObject({ ok: false, message: expect.stringContaining("There is no model") });
      expect(seen).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test.skipIf(!canLinkFiles)("replace a link at the part's own path instead of writing through it", async () => {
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

/** A worker that records what it was asked and whether it was closed. */
function fakeWorker(options: { fail?: PatinaError; slow?: boolean } = {}) {
  const asked: (EstimateParams | RenderParams)[] = [];
  const state = { closed: 0, cancelled: 0 };
  const worker: FormulaWorker = {
    async estimate(params) {
      asked.push(params);
      if (options.fail) throw options.fail;
      return { formulas: [], value: 12.5 };
    },
    render(params) {
      asked.push(params);
      const result = (async () => {
        if (options.fail) throw options.fail;
        if (options.slow) await Bun.sleep(50);
        const images = await Promise.all(
          params.views.map(async (view, index) => {
            const path = join(params.outputFolder, `view-${index + 1}.png`);
            await writeFile(path, `png ${index}`);
            return { path, view, mmPerPixel: 0.25 };
          }),
        );
        return { images };
      })();
      return { result, cancel: () => state.cancelled++ };
    },
    async close() {
      state.closed++;
    },
  };
  return { worker, asked, state, start: async () => worker };
}

const view = { azimuthDeg: 45, elevationDeg: 35.264 };

describe("checks for the MCP tools", () => {
  const mass = "requirements:\n  - { check: mass, max: 120, unit: g }\n";

  test("check builds with the approved requirements and writes out the worker's outcomes", async () => {
    await approved(`material: pla-fdm\n${mass}`);
    const seen: BuildParams[] = [];
    const stages: Stage[] = [];
    const checking: typeof runBuild = async (params, signal, onStage) => {
      const built = await fakeBuild(seen)(params, signal, onStage);
      const requirement = params.requirements?.list[0] ?? { check: "mass" };
      const result = {
        requirement,
        outcome: "fail" as const,
        values: [0.1312],
        unit: "kg",
        explanation: "It weighs 131.2 g, over the 120 g limit.",
        method: "volume × density",
        voxelSizeMm: params.voxelSizeMm,
      };
      return { ...built, result: { ...built.result, checks: [result] } };
    };
    const result = await projectCore(folder, checking).check(request, (it) => stages.push(it), live());
    expect(result).toMatchObject({ ok: true, voxelSizeMm: 0.5, outcomes: ["fail"] });
    if (!result.ok) throw new Error(result.message);
    expect(result.described).toContain("It weighs 131.2 g");
    expect(result.summary).toBe("0 of 1 requirements passed: 1 failed.");
    expect(seen[0]?.requirements).toMatchObject({ material: "pla-fdm", list: [{ check: "mass" }] });
    expect(stages).toEqual(["compile", "build", "measure"]);
    // Kept, so that render shows the part that was checked.
    expect(await readFile(join(folder, LAST_BUILD), "utf8")).toBe("solid part");
    expect(JSON.parse(await readFile(join(folder, LAST_BUILD_INFO), "utf8"))).toMatchObject({
      from: "check",
      voxelSizeMm: 0.5,
    });
  });

  test("check says when it used smaller voxels, and keeps the part it ended with", async () => {
    await approved(`material: pla-fdm\n${mass}`);
    const checking: typeof runBuild = async (params, signal, onStage) => {
      const built = await fakeBuild()(params, signal, onStage);
      const [requirement = { check: "mass" }] = params.requirements?.list ?? [];
      const { voxelSizeMm } = params;
      const about = { requirement, values: [], unit: "", explanation: "", method: "measured", voxelSizeMm };
      const result =
        voxelSizeMm > 0.25
          ? { ...about, outcome: "inconclusive" as const, finerVoxelSizeMm: 0.25 }
          : { ...about, outcome: "pass" as const };
      return { ...built, result: { ...built.result, voxelSizeMm, checks: [result] } };
    };
    const stages: string[] = [];
    const onStage = (stage: Stage, voxelSizeMm: number) => void stages.push(`${stage} ${voxelSizeMm}`);
    const result = await projectCore(folder, checking).check(request, onStage, live());
    expect(result).toMatchObject({ ok: true, voxelSizeMm: 0.25, outcomes: ["pass"], stopped: undefined });
    const each = ["compile", "build", "measure"];
    expect(stages).toEqual([...each.map((it) => `${it} 0.5`), ...each.map((it) => `${it} 0.25`)]);
    if (!result.ok) throw new Error(result.message);
    expect(result.notes).toEqual([expect.stringContaining("Building again with 0.25 mm voxels")]);
    expect(JSON.parse(await readFile(join(folder, LAST_BUILD_INFO), "utf8"))).toMatchObject({ voxelSizeMm: 0.25 });
  });

  test("check says why it stopped, and keeps the part its results are about", async () => {
    await approved(`material: pla-fdm\n${mass}`);
    const checking: typeof runBuild = async (params, signal, onStage) => {
      const { voxelSizeMm } = params;
      if (voxelSizeMm < 0.5) throw new PatinaError({ message: "Too much.", data: { kind: "out_of_memory" } });
      const built = await fakeBuild()(params, signal, onStage);
      const [requirement = { check: "mass" }] = params.requirements?.list ?? [];
      const about = { requirement, values: [], unit: "", explanation: "", method: "measured", voxelSizeMm };
      const checks = [{ ...about, outcome: "inconclusive" as const, finerVoxelSizeMm: 0.25 }];
      return { ...built, result: { ...built.result, voxelSizeMm, checks } };
    };
    const result = await projectCore(folder, checking).check(request, () => {}, live());
    expect(result).toMatchObject({
      ok: true,
      voxelSizeMm: 0.5,
      outcomes: ["inconclusive"],
      stopped: { why: "memory", voxelSizeMm: 0.25 },
    });
    expect(JSON.parse(await readFile(join(folder, LAST_BUILD_INFO), "utf8"))).toMatchObject({ voxelSizeMm: 0.5 });
  });

  test("check says there is nothing to check without requirements, as a requirements problem", async () => {
    const seen: BuildParams[] = [];
    const result = await projectCore(folder, fakeBuild(seen)).check(request, () => {}, live());
    expect(result).toEqual({
      ok: false,
      message: "There are no approved requirements, so there is nothing to check.",
      kind: "requirements",
      codes: [],
    });
    await approved("# nothing yet\n");
    expect(await projectCore(folder, fakeBuild(seen)).check(request, () => {}, live())).toMatchObject({
      kind: "requirements",
    });
    expect(seen).toEqual([]);
  });

  test("check names the mistake in the approved file, without telling the agent to correct it", async () => {
    await approved("requirements:\n  - { check: mass, max: 120 }\n");
    const result = await projectCore(folder, fakeBuild()).check(request, () => {}, live());
    expect(result).toMatchObject({ ok: false, kind: "requirements" });
    if (result.ok) throw new Error("It should have failed.");
    expect(result.message).toStartWith("The approved requirements.yaml has a mistake, so nothing was checked.");
    expect(result.message).toContain("requirements.yaml:2");
    expect(result.message).not.toContain("Correct it");
  });

  test.skipIf(!canLinkFiles)("check refuses a requirements file that is a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await writeFile(join(outside, "r.yaml"), mass);
      await symlink(join(outside, "r.yaml"), join(folder, "requirements.yaml"));
      const result = await projectCore(folder, fakeBuild()).check(request, () => {}, live());
      expect(result).toMatchObject({ ok: false, kind: "requirements", message: expect.stringContaining("is a link") });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("check reports a cancel instead of results", async () => {
    await approved(mass);
    const controller = new AbortController();
    const cancelling: typeof runBuild = async (params, signal, onStage) => {
      const built = await fakeBuild()(params, signal, onStage);
      controller.abort();
      const checks = (params.requirements?.list ?? []).map((requirement) => ({
        requirement,
        outcome: "pass" as const,
        values: [0.1],
        unit: "kg",
        explanation: "",
        method: "volume × density",
        voxelSizeMm: params.voxelSizeMm,
      }));
      return { ...built, result: { ...built.result, checks } };
    };
    const result = await projectCore(folder, cancelling).check(request, () => {}, controller.signal);
    expect(result).toMatchObject({ ok: false, message: "The check was cancelled." });
  });

  test("check passes on a compile error with its hints", async () => {
    await approved(mass);
    const error = new PatinaError({
      message: "The model didn't compile.",
      data: {
        kind: "compile",
        diagnostics: [
          { line: 3, column: 9, code: "CS1061", message: "'Voxels' does not contain a definition for 'Offsett'" },
        ],
      },
    });
    const result = await projectCore(folder, failing(error)).check(request, () => {}, live());
    expect(result).toMatchObject({ ok: false, kind: "compile", codes: ["CS1061"] });
  });
});

describe("estimates and images for the MCP tools", () => {
  test("estimate asks the worker and closes it", async () => {
    const { asked, state, start } = fakeWorker();
    const result = await projectCore(folder, fakeBuild(), start).estimate("AxialStress", { forceN: 1 });
    expect(result).toEqual({ ok: true, formulas: [], value: 12.5 });
    expect(asked).toEqual([{ formula: "AxialStress", inputs: { forceN: 1 } }]);
    expect(state.closed).toBe(1);
  });

  test("estimate with no formula asks for the list", async () => {
    const { asked, start } = fakeWorker();
    await projectCore(folder, fakeBuild(), start).estimate(undefined, {});
    expect(asked).toEqual([{ inputs: {} }]);
  });

  test("estimate turns the worker's refusal into a message", async () => {
    const fail = new PatinaError({ message: 'There is no formula called "X".', data: { kind: "invalid_parameter" } });
    const { state, start } = fakeWorker({ fail });
    const result = await projectCore(folder, fakeBuild(), start).estimate("X", {});
    expect(result).toEqual({ ok: false, message: 'There is no formula called "X".' });
    expect(state.closed).toBe(1);
  });

  test("render says to build first when there is no part", async () => {
    const { asked, start } = fakeWorker();
    const result = await projectCore(folder, fakeBuild(), start).render(
      { views: [view], widthPx: 800, heightPx: 600 },
      live(),
    );
    expect(result).toEqual({ ok: false, message: "There is no part to draw yet. Build or check it first." });
    expect(asked).toEqual([]);
  });

  test("render draws the latest build and leaves no folder behind", async () => {
    const core = projectCore(folder, fakeBuild(), fakeWorker().start);
    await core.build(request, () => {}, live());
    const { asked, state, start } = fakeWorker();
    const result = await projectCore(folder, fakeBuild(), start).render(
      { views: [view, view], section: { axis: "x", positionMm: 3 }, widthPx: 400, heightPx: 300 },
      live(),
    );
    if (!result.ok) throw new Error(result.message);
    expect(result.images.map((it) => Buffer.from(it.png).toString())).toEqual(["png 0", "png 1"]);
    // A copy in the call's own folder is drawn, so a build that finishes meanwhile can't swap the part.
    const params = asked[0] as RenderParams;
    expect(params.stlPath).toBe(join(params.outputFolder, "part.stl"));
    expect(params).toMatchObject({ section: { axis: "x", positionMm: 3 }, widthPx: 400 });
    expect(existsSync((asked[0] as RenderParams).outputFolder)).toBe(false);
    expect(state.closed).toBe(1);
  });

  test("render passes a cancel on to the worker", async () => {
    await projectCore(folder, fakeBuild(), fakeWorker().start).build(request, () => {}, live());
    const { state, start } = fakeWorker({ slow: true });
    const controller = new AbortController();
    const drawing = projectCore(folder, fakeBuild(), start).render(
      { views: [view], widthPx: 400, heightPx: 300 },
      controller.signal,
    );
    await Bun.sleep(10);
    controller.abort();
    await drawing;
    expect(state.cancelled).toBe(1);
  });

  test("render refuses a .patina folder that is a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await writeFile(join(outside, "last-build.stl"), "solid secret");
      await symlink(outside, join(folder, ".patina"), "junction");
      const { asked, start } = fakeWorker();
      const result = await projectCore(folder, fakeBuild(), start).render(
        { views: [view], widthPx: 400, heightPx: 300 },
        live(),
      );
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("is a link") });
      expect(asked).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("render does nothing when already cancelled", async () => {
    await projectCore(folder, fakeBuild(), fakeWorker().start).build(request, () => {}, live());
    const { asked, start } = fakeWorker();
    const controller = new AbortController();
    controller.abort();
    const result = await projectCore(folder, fakeBuild(), start).render(
      { views: [view], widthPx: 400, heightPx: 300 },
      controller.signal,
    );
    expect(result).toEqual({ ok: false, message: "Drawing the images was cancelled." });
    expect(asked).toEqual([]);
  });

  test("render reads no file outside its own folder, whatever the worker says", async () => {
    await projectCore(folder, fakeBuild(), fakeWorker().start).build(request, () => {}, live());
    const { worker } = fakeWorker();
    const lying: FormulaWorker = {
      ...worker,
      render: (params) => ({
        result: Promise.resolve({
          images: [{ path: join(folder, "model", "Part.cs"), view: params.views[0] ?? view, mmPerPixel: 1 }],
        }),
        cancel: () => {},
      }),
    };
    const result = await projectCore(folder, fakeBuild(), async () => lying).render(
      { views: [view], widthPx: 400, heightPx: 300 },
      live(),
    );
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("outside its folder") });
  });

  test("render says which build made the part, and what changed since", async () => {
    const render = () =>
      projectCore(folder, fakeBuild(), fakeWorker().start).render(
        { views: [view], widthPx: 400, heightPx: 300 },
        live(),
      );
    await writeFile(join(folder, "params.json"), JSON.stringify({ Plate: 5 }));
    await projectCore(folder, fakeBuild(), fakeWorker().start).build(request, () => {}, live());
    expect(await render()).toMatchObject({
      ok: true,
      part: {
        from: "build",
        voxelSizeMm: 0.5,
        sizeMm: [60, 40, 5],
        parameters: [{ name: "Plate", value: 5 }],
        changedFrom: [],
      },
    });
    await writeFile(join(folder, "params.json"), JSON.stringify({ Plate: 7 }));
    expect(await render()).toMatchObject({ part: { changedFrom: ["params.json"] } });
    await writeFile(join(folder, "model", "Part.cs"), "// changed\n");
    expect(await render()).toMatchObject({ part: { changedFrom: ["the model", "params.json"] } });
  });

  test("render notices a value removed from params.json, or given to that build only", async () => {
    const render = () =>
      projectCore(folder, fakeBuild(), fakeWorker().start).render(
        { views: [view], widthPx: 400, heightPx: 300 },
        live(),
      );
    await writeFile(join(folder, "params.json"), JSON.stringify({ Plate: 5 }));
    await projectCore(folder, fakeBuild(), fakeWorker().start).build(request, () => {}, live());
    // The next build would use the default, 4, not the 5 that was drawn.
    await writeFile(join(folder, "params.json"), "{}");
    expect(await render()).toMatchObject({ part: { changedFrom: ["params.json"] } });
    // Plate=5 given to this build only, while params.json has nothing.
    await projectCore(folder, fakeBuild(), fakeWorker().start).build(request, () => {}, live());
    expect(await render()).toMatchObject({ part: { changedFrom: ["params.json"] } });
    // A value the drawn part doesn't know about.
    await writeFile(join(folder, "params.json"), JSON.stringify({ Plate: 5, Width: 3 }));
    expect(await render()).toMatchObject({ part: { changedFrom: ["params.json"] } });
  });

  test("render ignores a record that doesn't fit", async () => {
    await projectCore(folder, fakeBuild(), fakeWorker().start).build(request, () => {}, live());
    const render = () =>
      projectCore(folder, fakeBuild(), fakeWorker().start).render(
        { views: [view], widthPx: 400, heightPx: 300 },
        live(),
      );
    await writeFile(join(folder, LAST_BUILD_INFO), JSON.stringify({ from: "check", sizeMm: ["a"] }));
    const result = await render();
    expect(result.ok && result.part).toBeUndefined();
  });

  test.skipIf(!canLinkFiles)("a build never writes the part's record through a link", async () => {
    const outside = join(folder, "outside.json");
    await writeFile(outside, "keep");
    await mkdir(join(folder, ".patina"));
    await symlink(outside, join(folder, LAST_BUILD_INFO));
    const result = await projectCore(folder, fakeBuild(), fakeWorker().start).build(request, () => {}, live());
    expect(result.ok).toBe(false);
    expect(await readFile(outside, "utf8")).toBe("keep");
  });

  test("render admits it doesn't know which build made a part with no record", async () => {
    await mkdir(join(folder, ".patina"));
    await writeFile(join(folder, LAST_BUILD), "solid part");
    const result = await projectCore(folder, fakeBuild(), fakeWorker().start).render(
      { views: [view], widthPx: 400, heightPx: 300 },
      live(),
    );
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.part).toBeUndefined();
  });

  test.skipIf(!canLinkFiles)("render never reads a part through a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await writeFile(join(outside, "secret.stl"), "solid secret");
      await mkdir(join(folder, ".patina"));
      await symlink(join(outside, "secret.stl"), join(folder, LAST_BUILD));
      const { asked, start } = fakeWorker();
      const result = await projectCore(folder, fakeBuild(), start).render(
        { views: [view], widthPx: 400, heightPx: 300 },
        live(),
      );
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("is a link") });
      expect(asked).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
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
    const read = await client.callTool({ name: "read_project", arguments: {} });
    const replaces = /Its revision is (\w+)/.exec(JSON.stringify(read.content))?.[1];
    const written = await client.callTool({ name: "write_model", arguments: { code: "// changed\n", replaces } });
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
