// The window for the part (#276), with stand-ins for the desktop app: another computer's screen, and a small program
// that listens as the real one does.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageError } from "./build.ts";
import { PartWindow, parseView, runView, type Screen, windowProgram } from "./view.ts";

const screen = (parts: Partial<Screen> = {}): Screen => ({
  platform: "darwin",
  env: {},
  exists: () => true,
  folder: join("/", "Patina"),
  ...parts,
});
const problemOf = (on: Screen) => {
  const found = windowProgram(on);
  return "problem" in found ? found.problem : undefined;
};

test("the desktop app is looked for only beside this command", () => {
  const asked: string[] = [];
  const exists = (path: string) => asked.push(path) > 0;
  expect(windowProgram(screen({ exists }))).toEqual({ program: join("/", "Patina", "patina-desktop") });
  expect(windowProgram(screen({ exists, platform: "win32" }))).toEqual({
    program: join("/", "Patina", "patina-desktop.exe"),
  });
  expect(asked).toHaveLength(2);
  expect(problemOf(screen({ exists: () => false }))).toContain("isn't installed");
});

test("no window opens where nobody would see it", () => {
  expect(problemOf(screen({ env: { SSH_CONNECTION: "10.0.0.2 1 10.0.0.1 22" } }))).toContain("another computer");
  expect(problemOf(screen({ platform: "win32", env: { SSH_TTY: "x" } }))).toContain("another computer");
  expect(problemOf(screen({ platform: "linux" }))).toContain("no display");
  // SSH can pass a display on, which is then the person's own.
  const linux = (env: Screen["env"]) => problemOf(screen({ platform: "linux", env }));
  expect(linux({ DISPLAY: "localhost:10.0", SSH_CONNECTION: "x" })).toBeUndefined();
  expect(linux({ WAYLAND_DISPLAY: "wayland-0" })).toBeUndefined();
});

let folder: string;
const started: ChildProcess[] = [];
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-view-"));
});
afterEach(async () => {
  for (const it of started.splice(0)) it.kill();
  await rm(folder, { recursive: true, force: true });
});

/** A program in place of the desktop app, run by Bun, and what it was started with. */
function standIn(code: string) {
  const asked: string[][] = [];
  const start = (program: string, args: string[]) => {
    asked.push([program, ...args]);
    const child = spawn(process.execPath, ["-e", code], { cwd: folder, stdio: ["pipe", "ignore", "ignore"] });
    started.push(child);
    return child;
  };
  return { asked, start };
}

test("it opens once, comes to the front after that, and opens again when it was closed", async () => {
  const heard = join(folder, "heard.txt");
  const { asked, start } = standIn(
    `for await (const line of console) require("node:fs").appendFileSync(${JSON.stringify(heard)}, line + "\\n");`,
  );
  const window = new PartWindow("/parts/bracket", () => screen(), start, 200);
  expect(await Promise.all([window.show(), window.show()])).toEqual([{}, {}]);
  expect(asked).toEqual([[join("/", "Patina", "patina-desktop"), "--view", "--project", "/parts/bracket"]]);
  expect(await window.show()).toEqual({});
  expect(asked).toHaveLength(1);
  let text = "";
  for (let tries = 0; tries < 100 && !text; tries++) {
    await Bun.sleep(50);
    text = await readFile(heard, "utf8").catch(() => "");
  }
  expect(text).toBe("front\n");

  const [child] = started;
  const closed = new Promise((resolve) => child?.once("exit", resolve));
  child?.kill();
  await closed;
  expect(await window.show()).toEqual({});
  expect(asked).toHaveLength(2);
});

test("a window that ends at once, or can't be started, says so", async () => {
  const { start } = standIn("process.exit(7)");
  const ended = await new PartWindow("/p", () => screen(), start, 20_000).show();
  expect(ended.problem).toContain("exit code 7");
  const missing = await new PartWindow(
    "/p",
    () => screen(),
    () => spawn(join(folder, "nothing-here"), [], { stdio: ["pipe", "ignore", "ignore"] }),
    20_000,
  ).show();
  expect(missing.problem).toContain("couldn't open");
});

test("patina view takes a project, and points to the terminal when no window can open", async () => {
  expect(parseView(["--project", folder]).project).toBe(folder);
  expect(() => parseView(["--port", "80"])).toThrow(UsageError);
  const none = () => new PartWindow(folder, () => screen({ exists: () => false }));
  expect(runView(["--project", folder], none)).rejects.toThrow("patina watch");
});
