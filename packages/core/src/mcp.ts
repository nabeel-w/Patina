// "patina mcp": serves Patina's tools to the user's own agent, such as Claude Code, over MCP (#30). The tools
// themselves are in packages/mcp. This file gives them the core's builds and versions.
import { statSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type Core, createServer, type DrawnPart, type Stopped, serveStdio } from "@patina/mcp";
import { isNeverDecided, RequirementsStore } from "@patina/requirements";
import { showingWork } from "./agent-work.ts";
import { explain, runBuild, UsageError } from "./build.ts";
import { keepConcept, listConcepts } from "./concepts.ts";
import { describeFluids } from "./fluids.ts";
import { keepLastBuild, LAST_BUILD, type LastBuild, readLastBuild, refuseLink, sha256 } from "./last-build.ts";
import { readLimits } from "./project.ts";
import { recordChecks } from "./record-checks.ts";
import { describeRegions, limitsFor } from "./regions.ts";
import { describeResults, requirementsFrom, SIMULATED, summarise } from "./requirements.ts";
import { describeProgress, describeSimulations, measuredIn } from "./simulations.ts";
import { describeComparison } from "./version-commands.ts";
import { approvalOf, compareVersions, ProjectVersions, valuesDiffer } from "./versions.ts";
import { commandName, GeometryWorker, PatinaError } from "./worker.ts";

export const MCP_USAGE = `       patina mcp [--project <folder>]  Serve Patina's tools to an agent such as Claude Code, over MCP`;

/**
 * Which part the record describes, and what no longer matches it: the model, or a value the next build would use
 * from params.json, which also catches a value given to that build only.
 */
async function describeLastBuild(record: LastBuild, versions: ProjectVersions): Promise<DrawnPart> {
  const changed: string[] = [];
  const model = await versions.currentModel().catch(() => undefined);
  if (!model || sha256(model.text) !== record.modelSha256) changed.push("the model");
  const saved = await versions.currentParameters().catch(() => undefined);
  if (!saved || valuesDiffer(record.parameters, saved)) changed.push("params.json");
  const { from, voxelSizeMm, sizeMm, parameters } = record;
  return {
    from,
    voxelSizeMm,
    sizeMm,
    parameters: parameters.map(({ name, value }) => ({ name, value })),
    changedFrom: changed,
  };
}

export function parseMcp(args: string[]): { project: string; recordChecks?: string; withoutSimulation?: boolean } {
  let values: {
    project: string;
    "record-checks"?: string | undefined;
    "without-simulation"?: boolean | undefined;
  };
  try {
    ({ values } = parseArgs({
      args,
      // The other two are for the benchmark, which starts this itself, so the usage doesn't list them. Neither can make
      // anything pass: a check without a simulation stays open.
      options: {
        project: { type: "string", default: "." },
        "record-checks": { type: "string" },
        "without-simulation": { type: "boolean" },
      },
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const project = resolve(values.project);
  if (!statSync(project, { throwIfNoEntry: false })?.isDirectory())
    throw new UsageError(`There is no folder at ${project}.`);
  const record = values["record-checks"];
  if (record !== undefined && !statSync(record, { throwIfNoEntry: false })?.isDirectory())
    throw new UsageError(`There is no folder at ${record}.`);
  return {
    project,
    ...(record === undefined ? {} : { recordChecks: resolve(record) }),
    ...(values["without-simulation"] ? { withoutSimulation: true } : {}),
  };
}

/**
 * Why there is nothing to check, in words for an agent, which may not change the requirements. Undefined when the
 * approved file has requirements to check.
 */
export const UNAPPROVED =
  "requirements.yaml has changed since the user last approved it in Patina, or was never approved, so nothing was " +
  "checked. A check against requirements that nobody approved could pass a part that doesn't meet them.";

export async function requirementsProblem(
  project: string,
): Promise<string | { message: string; kind: "unapproved" } | undefined> {
  const path = join(project, "requirements.yaml");
  const store = new RequirementsStore(project);
  const link = await store.linkProblem();
  if (link) return `${link.problem} ${link.fix}`;
  try {
    const state = await approvalOf(project);
    if (state.state === "unapproved")
      return {
        message: UNAPPROVED,
        kind: "unapproved",
      };
  } catch (error) {
    // A damaged history is the user's to repair, so it isn't a reason to propose new requirements.
    if (error instanceof PatinaError) return { message: error.message, kind: "unapproved" };
    throw error;
  }
  try {
    const text = await readFile(path, "utf8").catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    });
    if (requirementsFrom(text, path) === undefined)
      return "There are no approved requirements, so there is nothing to check.";
  } catch (error) {
    if (!(error instanceof PatinaError)) throw error;
    const [, ...errors] = error.message.split("\n");
    return ["The approved requirements.yaml has a mistake, so nothing was checked.", ...errors].join("\n");
  }
  return undefined;
}

/** What estimate and render need from the geometry worker. */
export type FormulaWorker = Pick<GeometryWorker, "estimate" | "render" | "close">;

/** Runs `work` with a worker of its own, and turns a refusal into a message for the agent. */
async function withWorker<T>(
  start: () => Promise<FormulaWorker>,
  work: (worker: FormulaWorker) => Promise<T>,
): Promise<T | { ok: false; message: string }> {
  let worker: FormulaWorker | undefined;
  try {
    worker = await start();
    return await work(worker);
  } catch (error) {
    if (!(error instanceof PatinaError)) throw error;
    return { ok: false, message: error.message };
  } finally {
    await worker?.close();
  }
}

/** Builds, compares, estimates and draws within one project, for the MCP tools. */
export function projectCore(
  project: string,
  build: typeof runBuild = runBuild,
  startWorker: () => Promise<FormulaWorker> = () => GeometryWorker.start(),
  /** Leaves every simulated check open, for a benchmark run that measures what the simulation is worth. */
  withoutSimulation = false,
): Core {
  const versions = new ProjectVersions(project);
  return {
    command: commandName(),
    async check({ voxelSizeMm, parameters }, onStage, signal) {
      const refused = await requirementsProblem(project);
      if (typeof refused === "string") return { ok: false, message: refused, kind: "requirements", codes: [] };
      if (refused) return { ok: false, ...refused, codes: [] };
      let modelPath = "The model";
      try {
        const current = await versions.currentModel();
        modelPath = current.path;
        let checkedModel = current.text;
        const notes: string[] = [];
        let stopped: Stopped | undefined;
        const result = await versions.check(
          {
            voxelSizeMm,
            parameters,
            signal,
            refine: (message, why) => {
              notes.push(message);
              stopped = why;
            },
            leaveOut: withoutSimulation ? SIMULATED : undefined,
            // So that render shows the part that was checked, which isn't always the last one built.
            keep: async (part, code) => {
              checkedModel = code;
              if (!signal.aborted) await keepLastBuild(project, part, code, "check");
            },
          },
          (params) => build(params, signal, (stage) => onStage(stage, params.voxelSizeMm)),
        );
        if (signal.aborted) throw new PatinaError({ message: "The check was cancelled." });
        // The file may have changed after it was found approved. Only the text that was checked counts.
        const after = await approvalOf(project);
        if (after.state !== "approved" || after.hash !== result.requirementsSha256)
          return { ok: false, message: UNAPPROVED, kind: "unapproved", codes: [] };
        const last = await versions.latest();
        const better = await versions.keepBest({
          requirementsSha256: result.requirementsSha256,
          modelFile: current.file,
          model: checkedModel,
          parameters: result.parameters.map(({ name, value, default: fallback }) => ({
            name,
            value,
            default: fallback,
          })),
          voxelSizeMm: result.voxelSizeMm,
          checks: result.checks,
        });
        return {
          ok: true,
          voxelSizeMm: result.voxelSizeMm,
          described: describeResults(result.checks),
          summary: summarise(result.checks),
          notes,
          stopped,
          outcomes: result.checks.map((it) => it.outcome),
          unconfirmed: result.checks
            .filter((it) => it.outcome === "inconclusive" && isNeverDecided(it.requirement))
            .map(({ requirement: { check, load } }) => (load ? `${check} under "${load}"` : check)),
          results: result.checks,
          requirementsSha256: result.requirementsSha256,
          notCovered: result.notCovered,
          regions: describeRegions(result.regions),
          fluids: describeFluids(result.fluids),
          openRegions: result.openRegions.map((name) => {
            const region = result.regions.find((it) => it.name === name);
            return { name, limits: region && limitsFor(region, result.bounds, result.voxelSizeMm) };
          }),
          ...(better ? { better: { summary: summarise(better.checks), voxelSizeMm: better.voxelSizeMm } } : {}),
          simulations: describeSimulations(result.simulations ?? [], result.heat),
          progress: {
            since: last?.number,
            lines: describeProgress(last && measuredIn(last), result),
          },
          log: result.log,
        };
      } catch (error) {
        if (!(error instanceof PatinaError)) throw error;
        const { kind, diagnostics = [] } = error.details ?? {};
        return { ok: false, message: explain(error, modelPath), kind, codes: diagnostics.map((it) => it.code) };
      }
    },
    estimate: (formula, inputs) =>
      withWorker(startWorker, async (worker) => {
        const result = await worker.estimate({ ...(formula ? { formula } : {}), inputs });
        return { ok: true as const, ...result };
      }),
    async render(request, signal) {
      const stl = join(project, LAST_BUILD);
      try {
        await refuseLink(join(project, ".patina"));
        await refuseLink(stl);
      } catch (error) {
        if (error instanceof PatinaError) return { ok: false, message: error.message };
        throw error;
      }
      if (!statSync(stl, { throwIfNoEntry: false })?.isFile())
        return { ok: false, message: "There is no part to draw yet. Build or check it first." };
      const folder = await mkdtemp(join(tmpdir(), "patina-"));
      try {
        // A copy is drawn, and the record read before and after copying, so a build that finishes meanwhile can't
        // pair one part's images with another part's description.
        const before = await readLastBuild(project);
        const copy = join(folder, "part.stl");
        await copyFile(stl, copy);
        const after = await readLastBuild(project);
        const record = before && after && Bun.deepEquals(before, after) ? after : undefined;
        return await withWorker(startWorker, async (worker) => {
          if (signal.aborted) return { ok: false as const, message: "Drawing the images was cancelled." };
          const running = worker.render({ stlPath: copy, outputFolder: folder, ...request });
          const cancel = () => running.cancel();
          signal.addEventListener("abort", cancel, { once: true });
          try {
            const { images } = await running.result;
            // Only files in the folder made for this call, whatever the worker says.
            if (
              images.some((image) => dirname(resolve(image.path)) !== resolve(folder) || resolve(image.path) === copy)
            )
              throw new PatinaError({
                message: "The worker named an image outside its folder. Build again and retry.",
              });
            const read = images.map(async (image) => ({
              png: await readFile(image.path),
              view: image.view,
              mmPerPixel: image.mmPerPixel,
            }));
            const part = record && (await describeLastBuild(record, versions));
            return { ok: true as const, images: await Promise.all(read), ...(part ? { part } : {}) };
          } finally {
            signal.removeEventListener("abort", cancel);
          }
        });
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
    async build({ voxelSizeMm, parameters }, onStage, signal) {
      const started = performance.now();
      let modelPath = "The model";
      // Built in the system's temporary folder, because PicoGK can't write to every path on Windows.
      const folder = await mkdtemp(join(tmpdir(), "patina-"));
      try {
        // currentModel follows a linked folder, so an agent could otherwise see text from a file outside the project.
        await refuseLink(join(project, "model"));
        const model = await versions.currentModel();
        modelPath = model.path;
        const limits = readLimits(model.path);
        const params = { modelPath, outputFolder: folder, voxelSizeMm, parameters, limits };
        const { result } = await build(params, signal, onStage);
        if (signal.aborted) throw new PatinaError({ message: "The build was cancelled." });
        const out = await keepLastBuild(project, result, model.text, "build");
        const { min, max } = result.bounds;
        return {
          ok: true,
          file: model.file,
          volumeMm3: result.volumeMm3,
          sizeMm: [max.x - min.x, max.y - min.y, max.z - min.z],
          voxelSizeMm: result.voxelSizeMm,
          seconds: (performance.now() - started) / 1000,
          stlPath: out,
          regions: describeRegions(result.regions),
          fluids: describeFluids(result.fluids),
          parameters: result.parameters.map(({ name, value }) => ({ name, value })),
          log: result.log,
        };
      } catch (error) {
        if (!(error instanceof PatinaError)) throw error;
        const { kind, diagnostics = [] } = error.details ?? {};
        return { ok: false, message: explain(error, modelPath), kind, codes: diagnostics.map((it) => it.code) };
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
    async restoreBest() {
      try {
        const { best, replacedIn } = await versions.restoreBest();
        return {
          ok: true,
          file: best.modelFile,
          parameters: best.parameters.map(({ name, value }) => ({ name, value })),
          summary: summarise(best.checks),
          voxelSizeMm: best.voxelSizeMm,
          ...(replacedIn ? { replacedIn: replacedIn.replaceAll("\\", "/") } : {}),
        };
      } catch (error) {
        if (!(error instanceof PatinaError)) throw error;
        return { ok: false, message: error.message };
      }
    },
    async keepConcept(shape) {
      try {
        const { concept, replaced } = await keepConcept(project, shape);
        const names = (await listConcepts(project)).map((it) => it.name);
        return { ok: true, id: concept.id, name: concept.name, replaced, names };
      } catch (error) {
        if (!(error instanceof PatinaError)) throw error;
        return { ok: false, message: error.message };
      }
    },
    async compare(from, to) {
      return describeComparison(compareVersions(await versions.read(from), await versions.read(to)));
    },
  };
}

/** The same for an agent, which also says in the project when it builds or checks, for the desktop window to show. */
export const agentCore: typeof projectCore = (project, ...rest) => showingWork(projectCore(project, ...rest), project);

/** Serves until the agent closes the connection. Nothing may print to standard output meanwhile. */
export async function serveMcp(args: string[]): Promise<number> {
  const { project, recordChecks: folder, withoutSimulation } = parseMcp(args);
  const tools = agentCore(project, undefined, undefined, withoutSimulation);
  const core = folder === undefined ? tools : recordChecks(tools, project, folder);
  console.error(`Patina is serving its tools over MCP for ${project}. Close standard input to stop.`);
  await serveStdio(() => createServer({ project, core }));
  return 0;
}
