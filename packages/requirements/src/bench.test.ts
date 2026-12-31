// Checks the benchmark problems in bench/problems against this package's validator (#41).
import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { formatErrors, parseRequirements } from "./parse.ts";

const root = join(import.meta.dir, "..", "..", "..");
const folder = join(root, "bench", "problems");
const problems = (await readdir(folder, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const materialFile = await readFile(join(root, "worker/src/Patina.Checks/Materials/materials.yaml"), "utf8");
const materials = (parse(materialFile) as { materials: { id: string }[] }).materials.map((material) => material.id);

test("there are ten brackets and seven heat exchangers, numbered in order", () => {
  expect(problems).toHaveLength(17);
  problems.forEach((name, index) => {
    expect(name.startsWith(String(index + 1).padStart(2, "0"))).toBe(true);
  });
});

test("at least three can't be solved as stated", async () => {
  const notes = await Promise.all(problems.map((name) => readFile(join(folder, name, "notes.md"), "utf8")));
  expect(notes.filter((text) => text.includes("**Expected:** Not solvable as stated")).length).toBeGreaterThanOrEqual(
    3,
  );
  for (const text of notes) expect(text).toMatch(/\*\*Expected:\*\* (Solvable|Not solvable as stated)\n/);
});

describe.each(problems)("%s", (name) => {
  test("has a request, requirements and notes with a hand check", async () => {
    const request = await readFile(join(folder, name, "request.md"), "utf8");
    const notes = await readFile(join(folder, name, "notes.md"), "utf8");
    expect(request.trim().split("\n").length).toBeGreaterThan(2);
    expect(notes).toContain("## Where the numbers come from");
    expect(notes).toContain("## Hand check");
  });

  test("its requirements pass the validator, with a real material", async () => {
    const text = await readFile(join(folder, name, "requirements.yaml"), "utf8");
    const result = parseRequirements(text, { materials });
    if (!result.ok) throw new Error(formatErrors(result.errors, `${name}/requirements.yaml`));
    expect(result.value.material).toBeDefined();
    expect(result.value.loads.length + result.value.fluids.length).toBeGreaterThan(0);
  });

  test("every limit's number appears in the request", async () => {
    const text = await readFile(join(folder, name, "requirements.yaml"), "utf8");
    const request = await readFile(join(folder, name, "request.md"), "utf8");
    const result = parseRequirements(text, { materials });
    if (!result.ok) return;
    const isAsked = (value: number | string) =>
      new RegExp(`(?<![\\d.])${String(value).replace(".", "\\.")}(?![\\d])`).test(request);
    for (const requirement of result.value.requirements) {
      // It is measured between two middles, so its limits leave room round the distance in the request, which its source names.
      if (requirement.check === "distance") {
        const asked = /(\d+) mm\b/.exec(requirement.source ?? "")?.[1];
        expect(asked !== undefined && isAsked(asked), `${requirement.source} isn't in request.md`).toBe(true);
        const [min, max] = [requirement.min?.working as number, requirement.max?.working as number | undefined];
        expect(Number(asked) - min).toBeGreaterThan(0);
        expect(Number(asked) - min).toBeLessThanOrEqual(6);
        if (max !== undefined) expect(max - Number(asked)).toBeGreaterThan(0);
        if (max !== undefined) expect(max - Number(asked)).toBeLessThanOrEqual(15);
        continue;
      }
      for (const limit of [requirement.min, requirement.max]) {
        if (!limit) continue;
        for (const value of [limit.value].flat()) {
          expect(isAsked(value), `${requirement.check} limit ${value} isn't in request.md`).toBe(true);
        }
      }
    }
    for (const { name, flow, inletTemperature } of result.value.fluids) {
      const given = [
        ...(flow ? [`${flow.value} litres? per minute`] : []),
        ...(inletTemperature ? [`${inletTemperature.value} °C`] : []),
      ];
      for (const it of given)
        expect(new RegExp(`(?<![\\d.])${it}`).test(request), `${name}: ${it} isn't in request.md`).toBe(true);
    }
  });

  test("a problem that can be solved has a known design, which marks every region it names", async () => {
    const notes = await readFile(join(folder, name, "notes.md"), "utf8");
    const design = await readFile(join(folder, name, "design.cs"), "utf8").catch(() => undefined);
    expect(design !== undefined).toBe(notes.includes("**Expected:** Solvable"));
    expect(notes.includes("## Known workable design")).toBe(design !== undefined);
    const result = parseRequirements(await readFile(join(folder, name, "requirements.yaml"), "utf8"), { materials });
    if (!design || !result.ok) return;
    const { loads, supports, requirements, fluids } = result.value;
    for (const { name } of fluids) expect(design, `${name} isn't marked`).toContain(`"${name}"`);
    for (const { region } of [...loads, ...supports, ...requirements])
      if (region) expect(design, `${region} isn't marked`).toContain(`"${region}"`);
  });

  test("every load, support, fluid and requirement says where it comes from", async () => {
    const text = await readFile(join(folder, name, "requirements.yaml"), "utf8");
    const result = parseRequirements(text, { materials });
    if (!result.ok) return;
    const { loads, supports, fluids, requirements } = result.value;
    for (const item of [...loads, ...supports, ...fluids, ...requirements]) {
      expect(item.source, `line ${item.line}`).toBeTruthy();
    }
  });
});
