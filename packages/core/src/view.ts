// "patina view", and Ctrl+G in the terminal app (#276): the part in a window of its own, to turn, cut and measure by eye,
// because blocks of characters say little about a shape. The window is Patina's desktop app, started with only the part
// in it, so there is one viewer, no browser and no port. It decides nothing, and it can't approve.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { environmentInProject } from "@patina/acp";
import { UsageError } from "./build.ts";
import { parseReview } from "./review.ts";
import { isCompiled, PatinaError } from "./worker.ts";

export const VIEW_USAGE = `       patina view [--project <folder>]
                                       Open the last part built in a window of its own, to turn it and cut it open`;

/** How long a window gets to fail, as when a library that it needs is missing. */
const SETTLED_MS = 1200;

/** What this computer has. Passed in, so that tests can act as another one. */
export interface Screen {
  platform: string;
  env: Record<string, string | undefined>;
  exists: (path: string) => boolean;
  /** The folder of Patina's own program, or of the checkout's build of the desktop app. Never a setting, or a project. */
  folder: string;
}

const thisScreen = (): Screen => ({
  platform: process.platform,
  env: process.env,
  exists: existsSync,
  folder: isCompiled()
    ? dirname(realpathSync(process.execPath))
    : join(import.meta.dir, "../../../apps/desktop/src-tauri/target/release"),
});

/** Patina's desktop app, or why no window can open here. */
export function windowProgram(on: Screen = thisScreen()): { program: string } | { problem: string } {
  const { platform, env } = on;
  if (platform === "linux" ? !env.DISPLAY && !env.WAYLAND_DISPLAY : env.SSH_CONNECTION || env.SSH_TTY)
    return {
      problem:
        platform === "linux"
          ? "This terminal has no display, so no window can open."
          : "This terminal is on another computer, so no window can open.",
    };
  const program = join(on.folder, platform === "win32" ? "patina-desktop.exe" : "patina-desktop");
  if (!on.exists(program))
    return { problem: "The desktop app isn't installed beside this command, so no window can open." };
  return { program };
}

/** Starts the window's program. It keeps running after this one ends. */
export type StartWindow = (program: string, args: string[]) => ChildProcess;

const startWindow: StartWindow = (program, args) =>
  spawn(program, args, {
    // In the person's own folder, never the project's, where somebody else's files could be picked up instead.
    cwd: homedir(),
    env: environmentInProject(),
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });

/** The window for one project's part. It is opened once, and comes to the front when it is asked for again. */
export class PartWindow {
  #open: ChildProcess | undefined;
  #opening: Promise<{ problem?: string }> | undefined;

  constructor(
    private readonly project: string,
    private readonly on: () => Screen = thisScreen,
    private readonly start: StartWindow = startWindow,
    private readonly settledMs = SETTLED_MS,
  ) {}

  /** Opens it or brings it to the front. `problem` says why it couldn't. */
  show(): Promise<{ problem?: string }> {
    // Two quick presses must not open two windows.
    this.#opening ??= this.#show().finally(() => {
      this.#opening = undefined;
    });
    return this.#opening;
  }

  async #show(): Promise<{ problem?: string }> {
    const open = this.#open;
    if (open && open.exitCode === null && open.signalCode === null && open.stdin?.writable) {
      open.stdin.write("front\n");
      return {};
    }
    this.#open = undefined;
    const found = windowProgram(this.on());
    if ("problem" in found) return found;
    const child = this.start(found.program, ["--view", "--project", this.project]);
    const failed = await new Promise<string | undefined>((resolve) => {
      const settled = setTimeout(() => resolve(undefined), this.settledMs);
      const fail = (why: string) => {
        clearTimeout(settled);
        resolve(why);
      };
      child.once("error", (error) => fail(error.message));
      child.once("exit", (code) => fail(`It ended at once${code === null ? "" : `, with exit code ${code}`}.`));
    });
    if (failed) return { problem: `The window couldn't open. ${failed}` };
    // A window that closes later must not end this program with an error about a closed pipe.
    child.on("error", () => undefined);
    child.stdin?.on("error", () => undefined);
    child.unref();
    (child.stdin as { unref?: () => void } | null)?.unref?.();
    this.#open = child;
    return {};
  }
}

export function parseView(args: string[]): { project: string } {
  let values: { project: string };
  try {
    ({ values } = parseArgs({ args, options: { project: { type: "string", default: "." } } }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  return { project: parseReview(["--project", values.project]).project };
}

export async function runView(args: string[], window = (project: string) => new PartWindow(project)): Promise<number> {
  const { project } = parseView(args);
  const { problem } = await window(project).show();
  if (problem)
    throw new PatinaError({
      message: `${problem} "patina watch" can draw the part in the terminal instead: press Ctrl+G there.`,
    });
  console.log("The part is in its own window, which shows each new build. Close it when you like.");
  return 0;
}
