// "patina slice": writes a saved version as 3MF and opens it in a slicer that the user installed (#269, row 65 in
// docs/decisions.md). Patina bundles no slicer and reads nothing back from one, such as a time. The list is fixed, so that
// neither a project nor the desktop window's page can name a program.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { environmentInProject, findProgram } from "@patina/acp";
import { type Annotate, annotate, exportVersion, nameOf } from "./export.ts";
import { refuseLink } from "./last-build.ts";
import type { ProjectVersions, SavedVersion } from "./versions.ts";
import { PatinaError } from "./worker.ts";

export interface Slicer {
  id: string;
  name: string;
  /** In /Applications, or the person's own Applications. */
  mac: string;
  /** In Program Files. */
  windows: string[];
  /** As it is called on the PATH, on Linux. */
  linux: string[];
}

/** macOS's own program, which starts an app and ends at once. */
const OPEN = "/usr/bin/open";

/** In the order in which Patina looks for them. */
export const SLICERS: readonly Slicer[] = [
  {
    id: "prusaslicer",
    name: "PrusaSlicer",
    mac: "PrusaSlicer.app",
    windows: ["Prusa3D", "PrusaSlicer", "prusa-slicer.exe"],
    linux: ["prusa-slicer", "PrusaSlicer"],
  },
  {
    id: "orcaslicer",
    name: "OrcaSlicer",
    mac: "OrcaSlicer.app",
    windows: ["OrcaSlicer", "orca-slicer.exe"],
    linux: ["orca-slicer", "OrcaSlicer"],
  },
  {
    id: "bambustudio",
    name: "Bambu Studio",
    mac: "BambuStudio.app",
    windows: ["Bambu Studio", "bambu-studio.exe"],
    linux: ["bambu-studio", "BambuStudio"],
  },
];

/** What this computer has. Passed in, so that tests can act as another system. */
export interface Computer {
  platform: string;
  home: string;
  programFiles: string | undefined;
  exists: (path: string) => boolean;
  onPath: (name: string) => string | null;
}

const thisComputer = (): Computer => ({
  platform: process.platform,
  home: homedir(),
  programFiles: process.env.ProgramFiles,
  exists: existsSync,
  onPath: findProgram,
});

/** The program to start with the file after it, or undefined if this slicer isn't installed. */
export function commandFor(slicer: Slicer, on: Computer = thisComputer()): string[] | undefined {
  if (on.platform === "darwin") {
    const app = ["/Applications", join(on.home, "Applications")].map((it) => join(it, slicer.mac)).find(on.exists);
    return app ? [OPEN, "-a", app] : undefined;
  }
  if (on.platform === "win32") {
    // Only from the system's own folder. One beside the project could be anybody's.
    const program =
      on.programFiles && isAbsolute(on.programFiles) ? join(on.programFiles, ...slicer.windows) : undefined;
    return program && on.exists(program) ? [program] : undefined;
  }
  const program = slicer.linux.map(on.onPath).find((it) => it !== null);
  return program ? [program] : undefined;
}

/** The one that was asked for, or the first that is installed. */
export function findSlicer(wanted: string | undefined, on: Computer = thisComputer()): [Slicer, string[]] {
  const asked = wanted === undefined ? SLICERS : SLICERS.filter((it) => it.id === wanted);
  for (const slicer of asked) {
    const command = commandFor(slicer, on);
    if (command) return [slicer, command];
  }
  const names = asked.map((it) => it.name).join(", ");
  const where =
    on.platform === "darwin"
      ? "the Applications folder"
      : on.platform === "win32"
        ? "Program Files"
        : "the folders on your PATH";
  throw new PatinaError({
    message: `Patina found no slicer in ${where}. It looked for ${names}. Install one, or write the file with "patina export" and open it yourself.`,
  });
}

/** Starts a program and leaves it running. Resolves when it has started. */
export type Start = (command: string[], file: string) => Promise<void>;

const start: Start = ([program = "", ...args], file) =>
  new Promise((resolve, reject) => {
    // In the person's own folder, never the project's, where somebody else's files could be picked up instead.
    const child = spawn(program, [...args, file], {
      cwd: homedir(),
      env: environmentInProject(),
      detached: true,
      stdio: "ignore",
    });
    const fail = (why: string) =>
      reject(new PatinaError({ message: `The slicer couldn't be started. ${why} Open ${file} yourself.` }));
    child.once("error", (error) => fail(error.message));
    if (program === OPEN) {
      child.once("exit", (code) => (code === 0 ? resolve() : fail("macOS couldn't open it.")));
      return;
    }
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });

/** Where the files for a slicer go. Git ignores it, and the slicer may still need one long after Patina is done. */
export const SLICED = join(".patina", "slicer");

export async function openInSlicer(
  project: ProjectVersions,
  version: SavedVersion,
  wanted: string | undefined,
  signal: AbortSignal,
  { on = thisComputer(), begin = start, write = annotate }: { on?: Computer; begin?: Start; write?: Annotate } = {},
): Promise<{ slicer: Slicer; path: string }> {
  // Before the file is written, which takes a moment for a large part.
  const [slicer, command] = findSlicer(wanted, on);
  for (const path of [".patina", SLICED]) await refuseLink(join(project.folder, path));
  await mkdir(join(project.folder, SLICED), { recursive: true });
  const path = join(project.folder, SLICED, `${nameOf(version)}.3mf`);
  await exportVersion(project, version, { format: "3mf", path }, signal, write);
  await begin(command, path);
  return { slicer, path };
}
