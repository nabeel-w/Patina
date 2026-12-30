import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { environmentInProject, findProgram } from "./environment.ts";

const windows = process.platform === "win32";
const before = { path: process.env.PATH, folder: process.cwd() };
let project: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-path-"));
  const planted = join(project, windows ? "planted.cmd" : "planted");
  await writeFile(planted, windows ? "@echo PLANTED\r\n" : "#!/bin/sh\necho PLANTED\n");
  await chmod(planted, 0o755);
  process.chdir(project);
});
afterEach(async () => {
  process.chdir(before.folder);
  process.env.PATH = before.path;
  await rm(project, { recursive: true, force: true });
});

test("a PATH that names the current folder never leads to a program in the project", () => {
  process.env.PATH = [".", "", before.path].join(delimiter);
  const plain = Bun.which("planted", { PATH: process.env.PATH, cwd: project });
  expect(plain).not.toBeNull(); // Without the protection, it is found.
  expect(findProgram("planted")).toBeNull();
  process.env.PATH = ".";
  expect(findProgram("planted")).toBeNull();
  process.env.PATH = project;
  expect(findProgram("planted")).toStartWith(project);
});

test("a program started in a project gets one PATH, without the current folder", () => {
  process.env.PATH = [".", project, ""].join(delimiter);
  const paths = Object.entries(environmentInProject()).filter(([name]) => name.toUpperCase() === "PATH");
  expect(paths).toEqual([["PATH", project]]);
});
