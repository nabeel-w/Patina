// "patina serve" (#50): the core for the desktop app. The app starts it as a sidecar and talks to it over standard input
// and output, in the messages of @patina/app-protocol, so no network port is opened. Standard output carries only those
// messages. Anything else goes to standard error. It ends when its input does.
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { keychain } from "@patina/agent";
import {
  APP_PROTOCOL_VERSION,
  type Handlers,
  MAX_LINE,
  NOTIFICATIONS,
  notificationLine,
  type ProjectView,
  RequestFailed,
  server,
} from "@patina/app-protocol";
import { materialIds } from "@patina/mcp";
import { formatErrors, RequirementsStore } from "@patina/requirements";

import { readSliders, workFor } from "./app-work.ts";
import { runBuild, UsageError } from "./build.ts";
import { readLastBuild } from "./last-build.ts";
import { chunksOf, PartMeshError, readPart, readStress, readTemperature, simplify } from "./part-mesh.ts";
import { compareInApp, readProject, versionDetail, watchProject } from "./project-view.ts";
import { parseReview, reviewInWindow, type WindowReviewStep } from "./review.ts";
import { readSettings, type SettingsDeps, saveDefaults } from "./settings.ts";
import { boundsOf, type Mesh } from "./stl.ts";
import { approvalOf } from "./versions.ts";

/** Parts kept for the window to fetch: the latest, and room for two versions side by side and one more. */
const KEPT_MESHES = 4;

/** An empty part has no box, so it is shown as a point at the origin. */
const finite = (it: [number, number, number]) => it.map((value) => (Number.isFinite(value) ? value : 0)) as typeof it;

export const SERVE_USAGE = `       patina serve [--project <folder>]
                                       The core for Patina's desktop app, which starts it. It reads and writes messages
                                       on standard input and output, and opens no network port`;

export function parseServe(args: string[]): { project: string } {
  let project: string;
  try {
    ({ project } = parseArgs({ args, options: { project: { type: "string", default: "." } } }).values);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  return parseReview(["--project", project]);
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Who an edit or a rejection is recorded as coming from. Not "the user": anything with a shell can start "patina serve"
 * and write to it, so the record says only where it came from.
 */
export const IN_THE_APP = "Patina's desktop app (patina serve)";

/** The store for this project, with the material list, so that an edit can't name a material that doesn't exist. */
const storeOf = (project: string) => new RequirementsStore(project, { materials: materialIds() });

/** The answers to each request, for one project. `notify` writes a line the core sends by itself. */
export function handlersFor(
  project: string,
  notify: (line: string) => void,
  build = runBuild,
  settingsDeps: () => SettingsDeps = () => ({ secrets: keychain(), which: Bun.which, fetch, materials: materialIds() }),
) {
  let stopWatching: (() => void) | undefined;
  const work = workFor(project, notify, build);
  /** The review the person started last. Its steps are looked at and decided by their place in it. */
  let review: WindowReviewStep[] = [];
  /** Meshes made ready for the window, as their pieces. */
  const meshes = new Map<string, string[]>();
  let meshCount = 0;
  const step = (id: number) => {
    const found = review[id];
    if (!found) throw new RequestFailed("That proposal isn't in the review any more. Start the review again.");
    return found;
  };
  const handlers: Handlers = {
    hello: async () => ({ version: APP_PROTOCOL_VERSION, project, name: basename(project) }),
    "project.view": async () => (await readProject(project)) as ProjectView,
    "project.watch": async () => {
      stopWatching?.();
      stopWatching = watchProject(project, (view) => {
        // Checked here as an answer is, so that the window never drops a view without anyone knowing why.
        const checked = NOTIFICATIONS["project.changed"].safeParse(view);
        if (checked.success) notify(notificationLine("project.changed", checked.data));
        else console.error("Patina couldn't send the project to the app, because it isn't in the form the app reads.");
      });
      return {};
    },
    "project.unwatch": async () => {
      stopWatching?.();
      stopWatching = undefined;
      return {};
    },
    "requirements.read": async () => {
      const store = storeOf(project);
      const text = await store.readApproved().catch((error) => {
        throw new RequestFailed(`requirements.yaml can't be read. ${messageOf(error)}`);
      });
      const state = await approvalOf(project);
      return { text, exists: text !== "" || state.state !== "none", approved: state.state === "approved" };
    },
    "requirements.propose": async ({ text, reason }) => {
      const result = await storeOf(project).propose(text, {
        proposedBy: IN_THE_APP,
        reason: reason.trim() || "Edited in the requirements panel.",
      });
      if (result.ok) return { ok: true as const };
      const errors = result.errors?.length ? `\n${formatErrors(result.errors)}` : "";
      return { ok: false as const, problem: `${result.problem} ${result.fix}${errors}` };
    },
    "review.list": async () => {
      const found = await reviewInWindow(project, IN_THE_APP);
      if ("problem" in found) {
        review = [];
        return { problem: found.problem ?? "The review can't start." };
      }
      review = found.steps;
      return { steps: review.map((it, id) => ({ id, title: it.title })), afterApproval: found.afterApproval };
    },
    // Never approval (decision 36). Anything with a shell can start "patina serve" and write to it, so an approval here
    // could come from an agent. The look only says which change the window's own Approve would be for.
    "review.look": async ({ id, columns }) => {
      const { text, choices, approval } = await step(id).look();
      return {
        text: text(columns),
        choices: choices.filter((it) => it === "reject" || it === "skip"),
        ...(approval ? { approve: approval } : {}),
      };
    },
    "review.decide": async ({ id, choice }) => step(id).decide(choice),
    "version.detail": async ({ number }) =>
      versionDetail(project, number).catch((error) => {
        throw new RequestFailed(messageOf(error));
      }),
    "part.mesh": async ({ version }) => {
      let mesh: Mesh;
      try {
        mesh = await readPart(project, version);
      } catch (error) {
        if (error instanceof PartMeshError) return { problem: error.message };
        throw error;
      }
      const shown = simplify(mesh);
      const madeBy = version === undefined ? (await readLastBuild(project))?.from : undefined;
      const id = String(++meshCount);
      meshes.set(id, chunksOf(shown.mesh));
      const stress = (await readStress(project, version, shown, mesh.triangles)).map((it) => {
        const stressId = `${id}.${++meshCount}`;
        meshes.set(stressId, it.chunks);
        return { load: it.load, highestMpa: it.highestMpa, id: stressId, chunks: it.chunks.length };
      });
      const heat = await readTemperature(project, version, shown, mesh.triangles);
      const temperature = heat && { ...heat, id: `${id}.${++meshCount}`, chunks: heat.chunks.length };
      if (heat && temperature) meshes.set(temperature.id, heat.chunks);
      // Only the latest few parts are kept, so that a window that asks again and again can't fill the memory.
      const parts = [...new Set([...meshes.keys()].map((it) => it.split(".")[0]))].slice(0, -KEPT_MESHES);
      for (const key of [...meshes.keys()]) if (parts.includes(key.split(".")[0])) meshes.delete(key);
      const { min, max } = shown.mesh.triangles ? boundsOf(shown.mesh) : boundsOf(mesh);
      return {
        id,
        triangles: shown.mesh.triangles,
        chunks: meshes.get(id)?.length ?? 0,
        min: finite(min),
        max: finite(max),
        ...(shown.cellMm ? { cellMm: shown.cellMm } : {}),
        fullTriangles: mesh.triangles,
        ...(madeBy ? { madeBy } : {}),
        stress,
        ...(temperature ? { temperature } : {}),
      };
    },
    "version.compare": async ({ from, to }) => compareInApp(project, from, to),
    "settings.read": async () => readSettings(project, settingsDeps()),
    "settings.defaults": async ({ defaults }) => {
      try {
        await saveDefaults(settingsDeps().secrets, defaults, materialIds());
        return { ok: true as const };
      } catch (error) {
        return { ok: false as const, problem: messageOf(error) };
      }
    },
    "parameters.read": async () => readSliders(project),
    "work.start": async ({ kind, parameters, note }) => ({ id: work.start(kind, parameters, note) }),
    "work.stop": async () => {
      work.stop();
      return {};
    },
    "part.chunk": async ({ id, index }) => {
      const data = meshes.get(id)?.[index];
      if (data === undefined)
        throw new RequestFailed("That piece of the part isn't kept any more. Show the part again.");
      return { data };
    },
  };
  return {
    handlers,
    stop: () => {
      stopWatching?.();
      work.stop();
    },
  };
}

/** A line too long to be a message. The server answers it with an error. */
export const TOO_LONG = "\u0000too long";

/**
 * Splits a stream into lines. A line longer than the protocol allows is dropped, all of it up to its line break, and
 * TOO_LONG stands in its place, so that none of its end can pass for a message.
 */
export async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffered = "";
  let dropping = false;
  for await (const chunk of stream) {
    buffered += decoder.decode(chunk, { stream: true });
    let end = buffered.indexOf("\n");
    while (end >= 0) {
      if (dropping) dropping = false;
      else yield buffered.slice(0, end).replace(/\r$/, "");
      buffered = buffered.slice(end + 1);
      end = buffered.indexOf("\n");
    }
    if (!dropping && buffered.length > MAX_LINE) {
      dropping = true;
      yield TOO_LONG;
    }
    if (dropping) buffered = "";
  }
  buffered += decoder.decode();
  if (buffered && !dropping) yield buffered;
}

export async function runServe(
  args: string[],
  io?: { input: ReadableStream<Uint8Array>; write: (line: string) => void },
): Promise<number> {
  const { project } = parseServe(args);
  // Standard output carries only messages, so anything else the core prints goes to standard error.
  const restore = keepStdoutForMessages();
  const write = io?.write ?? restore.write;
  const { handlers, stop } = handlersFor(project, write);
  const answer = server(handlers);
  // Answers go out in the order the requests came, so a slow one holds up those after it.
  let queue = Promise.resolve();
  try {
    for await (const line of linesOf(io?.input ?? Bun.stdin.stream())) {
      queue = queue
        .then(async () => {
          const reply = await answer(line);
          if (reply) write(reply);
        })
        .catch((error) => console.error(`Patina couldn't answer the app. ${messageOf(error)}`));
    }
    await queue;
    return 0;
  } finally {
    stop();
    restore.undo();
  }
}

/**
 * Sends everything printed to standard output to standard error instead, while the core serves, and returns a writer
 * that still reaches standard output, for the messages alone.
 */
export function keepStdoutForMessages() {
  const stdoutWrite = process.stdout.write.bind(process.stdout);
  const saved = { log: console.log, info: console.info, debug: console.debug, table: console.table, dir: console.dir };
  console.log = console.info = console.debug = console.error;
  console.table = (...args: unknown[]) => console.error(...args);
  console.dir = (...args: unknown[]) => console.error(...args);
  process.stdout.write = ((...args: Parameters<typeof process.stdout.write>) =>
    (process.stderr.write as (...it: unknown[]) => boolean)(...args)) as typeof process.stdout.write;
  return {
    write: (line: string) => void stdoutWrite(`${line}\n`),
    undo() {
      Object.assign(console, saved);
      process.stdout.write = stdoutWrite;
    },
  };
}
