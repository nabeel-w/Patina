// That the desktop window can see an agent build or check, although its tools run in another process (#240).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Core } from "@patina/mcp";
import { AGENT_WORK, agentWork, showingWork } from "./agent-work.ts";
import { watchProject } from "./project-view.ts";
import { pastLocks } from "./versions.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-agent-work-"));
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const REFUSED = { ok: false as const, message: "No.", kind: undefined, codes: [] };
/** Tools whose check waits for `go`, after it went on to finer voxels. */
function slow() {
  let go = () => {};
  const waiting = new Promise<void>((done) => {
    go = done;
  });
  const core = {
    build: async () => REFUSED,
    check: async (_request, onStage) => {
      onStage("build", 0.15);
      await waiting;
      return REFUSED;
    },
  } as Partial<Core> as Core;
  return { core, go };
}
const signal = new AbortController().signal;
const until = async (found: () => Promise<boolean> | boolean) => {
  for (const end = Date.now() + 10_000; !(await found()) && Date.now() < end; ) await Bun.sleep(5);
  expect(await found()).toBe(true);
};
const CHECKING = "An agent is checking the part, with 0.15 mm voxels…";

test("a check by an agent shows with its voxel size, and is gone once it ends", async () => {
  const { core, go } = slow();
  const seen: (string | undefined)[] = [];
  const stop = watchProject(folder, (view) => seen.push(view.agent), 20);
  try {
    await until(() => seen.length === 1);
    const checked = showingWork(core, folder).check({ voxelSizeMm: 0.5, parameters: {} }, () => {}, signal);
    await until(() => seen.at(-1) === CHECKING);
    go();
    expect(await checked).toEqual(REFUSED);
    await until(() => seen.at(-1) === undefined);
  } finally {
    stop();
  }
  expect(existsSync(join(folder, AGENT_WORK))).toBe(false);
});

test("a long check goes on showing, and an agent that was closed in the middle doesn't", async () => {
  const { core, go } = slow();
  const checked = showingWork(core, folder, 20).check({ voxelSizeMm: 0.5, parameters: {} }, () => {}, signal);
  await until(async () => (await agentWork(folder)) === CHECKING);
  const first = await Bun.file(join(folder, AGENT_WORK)).json();
  await until(
    async () =>
      (
        await Bun.file(join(folder, AGENT_WORK))
          .json()
          .catch(() => first)
      ).at !== first.at,
  );
  expect(await agentWork(folder, Date.now() + 60_000)).toBeUndefined();
  go();
  await checked;
});

test("another agent's word is left alone, and a file that isn't Patina's says nothing", async () => {
  const { core, go } = slow();
  // So slow a beat that nothing is written again meanwhile.
  const checked = showingWork(core, folder, 60_000).check({ voxelSizeMm: 0.5, parameters: {} }, () => {}, signal);
  await until(async () => (await agentWork(folder)) === CHECKING);
  const other = { format: 1, id: "other", kind: "build", voxelSizeMm: 0.5, at: new Date().toISOString() };
  await writeFile(join(folder, AGENT_WORK), JSON.stringify(other));
  go();
  await checked;
  expect(await agentWork(folder)).toBe("An agent is building the part, with 0.5 mm voxels…");
  for (const text of ["", "{", JSON.stringify({ ...other, kind: "✓ Passed" }), " ".repeat(20_000)]) {
    await writeFile(join(folder, AGENT_WORK), text);
    expect(await agentWork(folder)).toBeUndefined();
  }
});

test("never writes through a link, and the work goes on", async () => {
  const elsewhere = join(folder, "elsewhere");
  await mkdir(elsewhere);
  await symlink(elsewhere, join(folder, ".patina"), "junction");
  const { core, go } = slow();
  go();
  expect(await showingWork(core, folder).check({ voxelSizeMm: 0.5, parameters: {} }, () => {}, signal)).toEqual(
    REFUSED,
  );
  expect(existsSync(join(elsewhere, "agent-work.json"))).toBe(false);
});

// Without this, a virus scanner that reads the file as a check ends would leave "An agent is checking" on screen.
test("a file that Windows holds for a moment is tried again, and any other problem isn't", async () => {
  let tries = 0;
  const refuse = (code: string, times: number) => async () => {
    if (++tries <= times) throw Object.assign(new Error(code), { code });
    return "read";
  };
  expect(await pastLocks(refuse("EBUSY", 2))).toBe("read");
  expect(tries).toBe(3);
  tries = 0;
  expect(pastLocks(refuse("ENOENT", 2))).rejects.toThrow("ENOENT");
  expect(tries).toBe(1);
});
