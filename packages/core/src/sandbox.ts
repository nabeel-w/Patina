import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installed } from "./worker.ts";

/**
 * Why the sandbox can't start here, in words for the user, or undefined if it can. Only Linux depends on something that may
 * be missing or switched off. This is for saying so early: the worker decides, and refuses to run a model without it.
 */
export async function sandboxProblem(launcher = installed().sandbox): Promise<string | undefined> {
  // Without a launcher, the worker says what to do.
  if (process.platform !== "linux" || !existsSync(launcher)) return undefined;
  const folder = await mkdtemp(join(tmpdir(), "patina-"));
  try {
    // The launcher starts itself in the sandbox, which takes a few milliseconds.
    const command = [launcher, "--read", launcher, "--write", folder, "--", launcher, "--version"];
    const trial = Bun.spawn(command, { env: {}, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    const [errors, code] = await Promise.all([new Response(trial.stderr).text(), trial.exited]);
    if (code === 0) return undefined;
    const reason = errors.replace("Refusing to run without a sandbox. ", "").trim();
    return `Patina can't build models here, because its sandbox doesn't start. ${reason}`;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
