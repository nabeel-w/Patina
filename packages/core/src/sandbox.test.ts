import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxProblem } from "./sandbox.ts";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-test-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

const linux = test.if(process.platform === "linux");

async function launcher(name: string, script: string) {
  const path = join(folder, name);
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
  return path;
}

linux("says why the sandbox doesn't start", async () => {
  const broken = await launcher("broken", 'echo "Refusing to run without a sandbox. Install it." >&2; exit 90');
  expect(await sandboxProblem(broken)).toEndWith("doesn't start. Install it.");
});

linux("says nothing when it starts", async () => {
  expect(await sandboxProblem(await launcher("works", "exit 0"))).toBeUndefined();
});

test("leaves a missing launcher to the worker", async () => {
  expect(await sandboxProblem(join(folder, "nowhere"))).toBeUndefined();
});
