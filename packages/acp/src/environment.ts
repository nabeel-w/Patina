import { delimiter, isAbsolute } from "node:path";

/**
 * The PATH without folders such as "." or an empty one, which mean the current folder. That can be somebody else's
 * project, where anyone could put a program (#63). `find_on_path` in the desktop app's shell does the same.
 */
const safePath = () =>
  (process.env.PATH ?? "")
    .split(delimiter)
    .filter((folder) => isAbsolute(folder))
    .join(delimiter);

/** Where a program is on the PATH, never in the current folder. Use this for any program that Patina starts. */
export const findProgram = (name: string): string | null => Bun.which(name, { PATH: safePath() });

/**
 * The environment for another program that Patina starts in a project's folder, such as the user's Claude Code.
 *
 * On Windows, many of these are small ".cmd" files that npm made, which start "node". Windows' command prompt looks for
 * that in the current folder first, so a "node.cmd" in somebody else's project would run in its place, outside the
 * sandbox (#63). With this variable, it looks only in the folders on the PATH.
 */
export function environmentInProject(): Record<string, string | undefined> {
  // Windows usually calls it "Path", and must not get it twice.
  const others = Object.entries(process.env).filter(([name]) =>
    process.platform === "win32" ? name.toUpperCase() !== "PATH" : name !== "PATH",
  );
  return {
    ...Object.fromEntries(others),
    ...(process.env.PATH === undefined ? {} : { PATH: safePath() }),
    ...(process.platform === "win32" ? { NoDefaultCurrentDirectoryInExePath: "1" } : {}),
  };
}
