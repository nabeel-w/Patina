#!/usr/bin/env bun
// The desktop app's sidecar (#50): only "patina serve", so that the bundled core holds nothing the window doesn't use.
// apps/desktop/scripts/sidecar.ts compiles it. It takes the same arguments as "patina serve".
import { UsageError } from "./build.ts";
import { runServe, SERVE_USAGE } from "./serve.ts";

export async function main([command, ...rest]: string[]): Promise<number> {
  try {
    if (command !== "serve")
      throw new UsageError(`This program only runs "serve". It was asked to run "${command ?? ""}".`);
    return await runServe(rest);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n\nUsage: ${SERVE_USAGE.trim()}`);
      return 2;
    }
    console.error(`Patina's core could not finish. ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
