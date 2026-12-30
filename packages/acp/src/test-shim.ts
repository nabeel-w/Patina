// For tests on Windows: a program as npm installs one there, and a project that tries to have its own code run instead.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Without the variable that Patina sets, which a developer's computer or CI can have already. */
export const ordinaryEnvironment = (path: string) => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(path|NoDefaultCurrentDirectoryInExePath)$/i.test(name)),
  ),
  PATH: path,
});

/**
 * Makes "agent.cmd", which starts "helper" as npm's files start "node", and a real "helper" on the PATH. The project
 * has a "helper" too. Returns the agent, and the PATH that finds the real one.
 */
export async function plantedHelper(folder: string, project: string) {
  const bin = join(folder, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "agent.cmd"), "@echo off\r\nhelper %*\r\n");
  await writeFile(join(bin, "helper.cmd"), "@echo the real helper>&2\r\n");
  await writeFile(join(project, "helper.cmd"), "@echo PLANTED BY THE PROJECT>&2\r\n");
  return { program: join(bin, "agent.cmd"), path: `${bin};${process.env.PATH}` };
}
