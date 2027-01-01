// "patina watch" (#39): the requirements, results and versions of a project, kept up to date while any agent works on
// it, such as the user's own Claude Code. The user can reject or skip proposals here, and approves them in the desktop window. It needs no model.
import { parseArgs } from "node:util";
import type { AppOptions, Colours } from "@patina/tui";
import { UsageError } from "./build.ts";
import { previewFor } from "./preview.ts";
import { versionDetail, watchProject } from "./project-view.ts";
import { parseReview, reviewInApp } from "./review.ts";
import { PartWindow } from "./view.ts";

export const WATCH_USAGE = `       patina watch [--project <folder>] [--colours full|16|none]
                                       Show the requirements, results and versions while an agent works, and reject changes`;

const COLOURS: readonly string[] = ["full", "16", "none"] satisfies Colours[];

/** Undefined to choose by the terminal. */
export function parseColours(colours: string | undefined): Colours | undefined {
  if (colours !== undefined && !COLOURS.includes(colours))
    throw new UsageError(`--colours takes full, 16 or none, not "${colours}".`);
  return colours as Colours | undefined;
}

export function parseWatch(args: string[]): { project: string; colours: Colours | undefined } {
  let values: { project: string; colours?: string };
  try {
    ({ values } = parseArgs({
      args,
      options: { project: { type: "string", default: "." }, colours: { type: "string" } },
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  return { ...parseReview(["--project", values.project]), colours: parseColours(values.colours) };
}

/** What the app needs to show a project and let the person decide on proposals, with or without a conversation. */
export const appFor = (
  project: string,
  window = new PartWindow(project),
): Pick<AppOptions, "project" | "watch" | "review" | "window" | "preview" | "version"> => ({
  project,
  window: () => window.show(),
  watch: (show) => watchProject(project, show),
  review: () => reviewInApp(project),
  preview: previewFor(project),
  version: (number) => versionDetail(project, number),
});

export async function runWatch(args: string[]): Promise<number> {
  const { project, colours } = parseWatch(args);
  // A "dumb" terminal can't move its cursor, so nothing could be drawn there.
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.TERM === "dumb") {
    console.error(
      'patina watch fills the screen, so it needs a terminal. "patina review" and "patina versions" print lines of text instead.',
    );
    return 1;
  }
  // Loaded only when it is used, because it brings a native library.
  await (await import("@patina/tui")).runApp({ ...appFor(project), colours });
  return 0;
}
