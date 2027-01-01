// CI splits the tests between computers. These make sure that nothing falls between them.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testParts } from "./dev.ts";
import { root } from "./tools.ts";

type Row = { target: string; parts: string; designs?: string; check?: boolean; build?: boolean };
type Step = { uses?: string; with?: { path?: string; key?: string } };
type Job = {
  if?: string;
  environment?: string;
  needs?: string;
  steps: Step[];
  strategy?: { matrix: { include: Row[] } };
};

const read = (path: string) => readFileSync(join(root, path), "utf8");
const jobs = (file: string) =>
  (Bun.YAML.parse(read(`.github/workflows/${file}`)) as { jobs: Record<string, Job> }).jobs;
const rows = jobs("ci.yml").platform?.strategy?.matrix.include ?? [];

test.each(["macos-arm64", "windows-x64", "linux-x64"])("CI runs every part of the tests once on %s", (target) => {
  const mine = rows.filter((it) => it.target === target);
  const parts = mine.flatMap((it) => it.parts.split(" "));
  // The designs are shared between computers.
  const expected = Object.keys(testParts).filter((it) => it !== "designs");
  expect(parts.filter((it) => it !== "designs").sort()).toEqual(expected.sort());
  const shares = mine.filter((it) => it.parts.split(" ").includes("designs")).map((it) => it.designs ?? "1/1");
  const all = shares.map((_, index) => `${index + 1}/${shares.length}`);
  expect(shares.sort()).toEqual(all);
  expect(shares.length).toBeGreaterThan(0);
  expect(mine.filter((it) => it.check)).toHaveLength(1);
  expect(mine.filter((it) => it.build)).toHaveLength(1);
});

test("the job that main requires waits for all the others", () => {
  const { checks, ...others } = jobs("ci.yml");
  expect([checks?.needs].flat()).toEqual(Object.keys(others));
});

test("only a version tag publishes a release, and a branch only rehearses one", () => {
  const { publish, rehearse, ...others } = jobs("release.yml");
  expect(publish?.if).toBe("github.ref_type == 'tag'");
  expect(rehearse?.if).toBe("github.ref_type != 'tag'");
  // The signing key is in this environment, and no other job may ask for it.
  expect(publish?.environment).toBe("release");
  expect(Object.values({ rehearse, ...others }).filter((it) => it?.environment)).toEqual([]);
});

test("every end-to-end test is in a part", () => {
  const listed = read("scripts/dev.ts");
  const files = [...new Bun.Glob("{packages,apps}/*/src/**/*.e2e.ts").scanSync(root)];
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((it) => !listed.includes(`"./${it.replaceAll("\\", "/")}"`))).toEqual([]);
});

test("main fills the same caches that CI reads", () => {
  const caches = (file: string, job: string) =>
    (jobs(file)[job]?.steps ?? [])
      .filter((it) => /^actions\/cache(\/restore)?@/.test(it.uses ?? ""))
      .map((it) => [it.with?.path, it.with?.key]);
  expect(caches("cache.yml", "fill")).toHaveLength(2);
  expect(caches("cache.yml", "fill")).toEqual(caches("ci.yml", "platform"));
  expect(caches("cache.yml", "installer")).toHaveLength(1);
  expect(caches("installers.yml", "build")).toEqual([
    ...caches("cache.yml", "fill").slice(0, 1),
    ...caches("cache.yml", "installer"),
  ]);
});

test("releases are signed with a kind of key that minisign 0.12 and earlier can read", () => {
  // "RW" is how an Ed25519 key starts. Those of minisign 2 start with "U0".
  const key = read("minisign.pub").trim().split(/\r?\n/)[1];
  expect(key).toMatch(/^RW[A-Za-z0-9+/]{54}$/);
  expect(read("README.md")).toContain(`minisign -V -P ${key} `);
});
