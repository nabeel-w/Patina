import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRequirements } from "@patina/requirements";
import { EXAMPLE_MATERIAL, exampleRequirements, makeExample, projectSettings } from "./example.ts";
import { readLimits, readStartVoxel } from "./project.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-example-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

test("makes the example bracket, with requirements that wait to be approved", async () => {
  const made = await makeExample(join(folder, "try"), {});
  expect(readFileSync(join(made, "model", "Bracket.cs"), "utf8")).toContain("class Bracket : IDesign");
  expect(readFileSync(join(made, "requirements.yaml"), "utf8")).toContain(`material: ${EXAMPLE_MATERIAL}`);
  // Nothing is approved for the person.
  expect(existsSync(join(made, "requirements-history.jsonl"))).toBe(false);
  expect(readLimits(join(made, "model", "Bracket.cs"))).toEqual({ timeSeconds: 120, memoryMb: 4096 });
  expect(readStartVoxel(made)).toBe(0.5);
});

test("uses the person's own defaults", async () => {
  const made = await makeExample(join(folder, "try"), {
    material: "pla-fdm",
    voxelMm: 0.4,
    timeSeconds: 300,
    memoryMb: 8192,
  });
  expect(readFileSync(join(made, "requirements.yaml"), "utf8")).toContain("material: pla-fdm");
  expect(readLimits(join(made, "model", "Bracket.cs"))).toEqual({ timeSeconds: 300, memoryMb: 8192 });
  expect(readStartVoxel(made)).toBe(0.4);
});

test("never puts the example over the person's own files", async () => {
  await mkdir(join(folder, "mine"));
  await writeFile(join(folder, "mine", "notes.txt"), "mine");
  await expect(makeExample(join(folder, "mine"), {})).rejects.toThrow("already has files in it");
  expect(readFileSync(join(folder, "mine", "notes.txt"), "utf8")).toBe("mine");
  await writeFile(join(folder, "file"), "mine");
  await expect(makeExample(join(folder, "file"), {})).rejects.toThrow("is a file");
  await mkdir(join(folder, "elsewhere"));
  await symlink(join(folder, "elsewhere"), join(folder, "link"), "junction");
  await expect(makeExample(join(folder, "link"), {})).rejects.toThrow("is a link");
  // An empty folder is fine.
  await mkdir(join(folder, "empty"));
  expect(await makeExample(join(folder, "empty"), {})).toBe(join(folder, "empty"));
});

test("the example's requirements are valid, and its settings are read back as written", () => {
  const parsed = parseRequirements(exampleRequirements(EXAMPLE_MATERIAL));
  expect(parsed.ok).toBe(true);
  // A stored material can't add lines of its own.
  expect(exampleRequirements("x\nrequirements: []")).toContain('material: "x\\nrequirements: []"');
  expect(projectSettings({ voxelMm: 0.3 })).toContain("voxel_mm: 0.3");
});

test("an option is never taken for a folder", async () => {
  const { runExample } = await import("./example.ts");
  await expect(runExample(["--", "--help"], async () => ({}))).rejects.toThrow("isn't a folder");
  await expect(runExample([], async () => ({}))).rejects.toThrow("Name one folder");
});
