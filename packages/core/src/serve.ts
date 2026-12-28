// "patina serve" (#50): the core for the desktop app. The app starts it as a sidecar and talks to it over standard input
// and output, in the messages of @patina/app-protocol, so no network port is opened. Standard output carries only those
// messages. Anything else goes to standard error. It ends when its input does.
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  APP_PROTOCOL_VERSION,
  type Handlers,
  MAX_LINE,
  notificationLine,
  type ProjectView,
  RequestFailed,
  server,
} from "@patina/app-protocol";
import { RequirementsStore } from "@patina/requirements";
import type { ReviewStep } from "@patina/tui";
import { UsageError } from "./build.ts";
import { readProject, versionDetail, watchProject } from "./project-view.ts";
import { reviewInApp } from "./review.ts";
import { approvalOf } from "./versions.ts";

export const SERVE_USAGE = `       patina serve [--project <folder>]
                                       The core for Patina's desktop app, which starts it. It reads and writes messages
                                       on standard input and output, and opens no network port`;

export function parseServe(args: string[]): { project: string } {
  try {
    const { values } = parseArgs({ args, options: { project: { type: "string", default: "." } } });
    return { project: resolve(values.project) };
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Who an edit is recorded as coming from. Not "the user": anything that can start "patina serve" can propose, so the
 * review says only where it came from.
 */
const IN_THE_APP = "Patina's desktop app";

/** The answers to each request, for one project. `notify` writes a line the core sends by itself. */
export function handlersFor(project: string, notify: (line: string) => void) {
  let stopWatching: (() => void) | undefined;
  /** The review the person started last. Its steps are looked at and decided by their place in it. */
  let review: ReviewStep[] = [];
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
      stopWatching = watchProject(project, (view) => notify(notificationLine("project.changed", view as ProjectView)));
      return {};
    },
    "project.unwatch": async () => {
      stopWatching?.();
      stopWatching = undefined;
      return {};
    },
    "requirements.read": async () => {
      const store = new RequirementsStore(project);
      const text = await store.readApproved().catch((error) => {
        throw new RequestFailed(`requirements.yaml can't be read. ${messageOf(error)}`);
      });
      const state = await approvalOf(project);
      return { text, exists: text !== "" || state.state !== "none", approved: state.state === "approved" };
    },
    "requirements.propose": async ({ text, reason }) => {
      const result = await new RequirementsStore(project).propose(text, {
        proposedBy: IN_THE_APP,
        reason: reason.trim() || "Edited in the requirements panel.",
      });
      return result.ok ? { ok: true as const } : { ok: false as const, problem: `${result.problem} ${result.fix}` };
    },
    "review.list": async () => {
      const found = await reviewInApp(project, "desktop");
      if ("problem" in found) {
        review = [];
        return { problem: found.problem ?? "The review can't start." };
      }
      review = found.steps;
      return { steps: review.map((it, id) => ({ id, title: it.title })), afterApproval: found.afterApproval };
    },
    // Never approval (decision 33). Anything with a shell can start "patina serve" and write to it, so an approval here
    // could come from an agent. It stays in "patina review", in a terminal.
    "review.look": async ({ id, columns }) => {
      const { text, choices } = await step(id).look();
      return { text: text(columns), choices: choices.filter((it) => it !== "approve") };
    },
    "review.decide": async ({ id, choice }) => step(id).decide(choice),
    "version.detail": async ({ number }) =>
      versionDetail(project, number).catch((error) => {
        throw new RequestFailed(messageOf(error));
      }),
  };
  return { handlers, stop: () => stopWatching?.() };
}

/** Splits a stream into lines, refusing one longer than the protocol allows. */
export async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffered = "";
  for await (const chunk of stream) {
    buffered += decoder.decode(chunk, { stream: true });
    let end = buffered.indexOf("\n");
    while (end >= 0) {
      yield buffered.slice(0, end).replace(/\r$/, "");
      buffered = buffered.slice(end + 1);
      end = buffered.indexOf("\n");
    }
    // A line this long can't be a message, so it is dropped rather than kept growing.
    if (buffered.length > MAX_LINE) {
      buffered = "";
      yield "\u0000too long";
    }
  }
  buffered += decoder.decode();
  if (buffered) yield buffered;
}

export async function runServe(
  args: string[],
  io: { input: ReadableStream<Uint8Array>; write: (line: string) => void } = {
    input: Bun.stdin.stream(),
    write: (line) => void process.stdout.write(`${line}\n`),
  },
): Promise<number> {
  const { project } = parseServe(args);
  const { handlers, stop } = handlersFor(project, io.write);
  const answer = server(handlers);
  // Answers go out in the order the requests came, so a slow one holds up those after it.
  let queue = Promise.resolve();
  // Standard output carries only messages, so anything the rest of the core prints goes to standard error.
  const { log, info } = console;
  console.log = console.info = console.error;
  try {
    for await (const line of linesOf(io.input)) {
      queue = queue
        .then(async () => {
          const reply = await answer(line);
          if (reply) io.write(reply);
        })
        .catch((error) => console.error(`Patina couldn't answer the app. ${messageOf(error)}`));
    }
    await queue;
    return 0;
  } finally {
    stop();
    console.log = log;
    console.info = info;
  }
}
