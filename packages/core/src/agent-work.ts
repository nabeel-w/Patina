// Says in the project that an agent is building or checking (#240), or that the optimiser is at work (#78). They run in
// another process than the desktop window's core, so without this nothing outside their own terminal would show it. Only
// for showing: the file sits in the project, so anything could write it, and nothing may be decided or stopped by it.
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Core } from "@patina/mcp";
import { z } from "zod";
import { refuseLink } from "./last-build.ts";
import { pastLocks, replaceFile } from "./versions.ts";

export const AGENT_WORK = join(".patina", "agent-work.json");

/** It is written again this often, so that an agent that was closed in the middle doesn't seem to work for ever. */
const BEAT_MS = 5_000;
const GONE_MS = 15_000;
/** Far more than a real one has. */
const MOST_BYTES = 10_000;

const AgentWork = z.object({
  format: z.literal(1),
  id: z.string(),
  kind: z.enum(["build", "check", "optimise", "explore"]),
  voxelSizeMm: z.number().positive(),
  at: z.iso.datetime(),
});
type AgentWork = z.infer<typeof AgentWork>;

async function read(project: string): Promise<AgentWork | undefined> {
  const path = join(project, AGENT_WORK);
  try {
    await refuseLink(join(project, ".patina"));
    const file = await lstat(path);
    if (!file.isFile() || file.size > MOST_BYTES) return undefined;
    return AgentWork.safeParse(JSON.parse(await pastLocks(() => readFile(path, "utf8")))).data;
  } catch {
    return undefined;
  }
}

/** What an agent is doing now, in words, or undefined when none is building or checking. */
export async function agentWork(project: string, now = Date.now()): Promise<string | undefined> {
  const work = await read(project);
  if (!work || Math.abs(now - Date.parse(work.at)) > GONE_MS) return undefined;
  if (work.kind === "optimise") return `The optimiser is trying designs, with ${work.voxelSizeMm} mm voxels…`;
  if (work.kind === "explore") return `Patina is comparing shapes, with ${work.voxelSizeMm} mm voxels…`;
  return `An agent is ${work.kind === "check" ? "checking" : "building"} the part, with ${work.voxelSizeMm} mm voxels…`;
}

/** Does some work, and says in the project what it is until it ends. A failure to say so never stops the work. */
export async function sayingWork<T>(
  project: string,
  kind: AgentWork["kind"],
  asked: number,
  work: (size: (voxelSizeMm: number) => void) => Promise<T>,
  beatMs = BEAT_MS,
): Promise<T> {
  const id = randomUUID();
  let voxelSizeMm = asked;
  let written: number | undefined;
  let writing = Promise.resolve();
  const say = (again = false) => {
    writing = writing
      .then(async () => {
        // The write before this one may have said it already, and one too many could hide another agent's.
        if (!again && written === voxelSizeMm) return;
        written = voxelSizeMm;
        await refuseLink(join(project, ".patina"));
        await mkdir(join(project, ".patina"), { recursive: true });
        const record: AgentWork = { format: 1, id, kind, voxelSizeMm, at: new Date().toISOString() };
        await replaceFile(join(project, AGENT_WORK), `${JSON.stringify(record)}\n`);
      })
      .catch(() => undefined);
  };
  say();
  const beat = setInterval(() => say(true), beatMs);
  try {
    return await work((it) => {
      if (it === voxelSizeMm) return;
      voxelSizeMm = it;
      say();
    });
  } finally {
    clearInterval(beat);
    await writing;
    // Another agent may have started meanwhile, and then the file is about its work.
    if ((await read(project))?.id === id)
      await pastLocks(() => rm(join(project, AGENT_WORK), { force: true })).catch(() => undefined);
  }
}

/** The same tools, which say in the project when they build or check. */
export function showingWork(core: Core, project: string, beatMs = BEAT_MS): Core {
  const during = <T>(kind: AgentWork["kind"], asked: number, work: Parameters<typeof sayingWork<T>>[3]) =>
    sayingWork(project, kind, asked, work, beatMs);
  return {
    ...(core.command === undefined ? {} : { command: core.command }),
    build: (request, onStage, signal) =>
      during("build", request.voxelSizeMm, () => core.build(request, onStage, signal)),
    check: (request, onStage, signal) =>
      during("check", request.voxelSizeMm, (size) =>
        core.check(
          request,
          (stage, voxelSizeMm) => {
            size(voxelSizeMm);
            onStage(stage, voxelSizeMm);
          },
          signal,
        ),
      ),
    compare: (...args) => core.compare(...args),
    estimate: (...args) => core.estimate(...args),
    render: (...args) => core.render(...args),
    restoreBest: () => core.restoreBest(),
    keepConcept: (shape) => core.keepConcept(shape),
  };
}
