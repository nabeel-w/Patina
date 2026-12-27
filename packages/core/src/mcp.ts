// "patina mcp": serves Patina's tools to the user's own agent, such as Claude Code, over MCP (#30). The tools
// themselves are in packages/mcp. This file gives them the core's builds and versions.
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type Core, createServer, serveStdio } from "@patina/mcp";
import { explain, runBuild, UsageError } from "./build.ts";
import { readLimits } from "./project.ts";
import { describeComparison } from "./version-commands.ts";
import { compareVersions, ProjectVersions } from "./versions.ts";
import { PatinaError } from "./worker.ts";

export const MCP_USAGE = `       patina mcp [--project <folder>]  Serve Patina's tools to an agent such as Claude Code, over MCP`;

/** Where the latest build's part goes, inside the project's own folder that isn't committed. */
export const LAST_BUILD = join(".patina", "last-build.stl");

export function parseMcp(args: string[]): { project: string } {
  let values: { project: string };
  try {
    ({ values } = parseArgs({ args, options: { project: { type: "string", default: "." } } }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const project = resolve(values.project);
  if (!statSync(project, { throwIfNoEntry: false })?.isDirectory())
    throw new UsageError(`There is no folder at ${project}.`);
  return { project };
}

/** A project may come from someone else, so a link could point anywhere. */
async function refuseLink(path: string) {
  try {
    if ((await lstat(path)).isSymbolicLink())
      throw new PatinaError({ message: `${path} is a link. Replace it with an ordinary file or folder.` });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Builds and compares within one project, for the MCP tools. */
export function projectCore(project: string, build: typeof runBuild = runBuild): Core {
  const versions = new ProjectVersions(project);
  return {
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
        const out = join(project, LAST_BUILD);
        await refuseLink(join(project, ".patina"));
        await refuseLink(out);
        await mkdir(join(project, ".patina"), { recursive: true });
        // Copied beside it and renamed, so that a hard link or a link made meanwhile is replaced, not written through.
        const copying = `${out}.${randomUUID()}.tmp`;
        try {
          await copyFile(result.stlPath, copying);
          await rename(copying, out);
        } finally {
          await rm(copying, { force: true });
        }
        const { min, max } = result.bounds;
        return {
          ok: true,
          file: model.file,
          volumeMm3: result.volumeMm3,
          sizeMm: [max.x - min.x, max.y - min.y, max.z - min.z],
          voxelSizeMm: result.voxelSizeMm,
          seconds: (performance.now() - started) / 1000,
          stlPath: out,
          parameters: result.parameters.map(({ name, value }) => ({ name, value })),
          log: result.log,
        };
      } catch (error) {
        if (!(error instanceof PatinaError)) throw error;
        return { ok: false, message: explain(error, modelPath), compileErrors: error.details?.kind === "compile" };
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
    async compare(from, to) {
      return describeComparison(compareVersions(await versions.read(from), await versions.read(to)));
    },
  };
}

/** Serves until the agent closes the connection. Nothing may print to standard output meanwhile. */
export async function serveMcp(args: string[]): Promise<number> {
  const { project } = parseMcp(args);
  console.error(`Patina is serving its tools over MCP for ${project}. Close standard input to stop.`);
  await serveStdio(() => createServer({ project, core: projectCore(project) }));
  return 0;
}
