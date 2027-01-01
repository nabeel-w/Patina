// docs/testing.md says that it lists every test file. This keeps that true.
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { root } from "./tools.ts";

const page = readFileSync(join(root, "docs/testing.md"), "utf8");
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  cwd: root,
  encoding: "utf8",
}).split("\n");

test("docs/testing.md names every test file", () => {
  const tests = files.filter((it) => /\.(test|e2e)\.(ts|tsx|mjs)$|Tests\.cs$|^sandbox\/tests\/.+\.rs$/.test(it));
  expect(tests.length).toBeGreaterThan(150);
  // A name can be there twice, such as ReferenceDesignTests.cs, so a row's folder matters too.
  const missing = tests.filter((it) => {
    const name = it.endsWith(".rs") ? it : basename(it);
    if (/\.cs$|\.rs$/.test(it)) return !page.includes(name);
    const folder = it.slice(0, it.lastIndexOf("/"));
    return !rowsOf(folder).includes(`\`${name}\``);
  });
  expect(missing).toEqual([]);
});

test("docs/testing.md names no test file that is gone", () => {
  const named = [...page.matchAll(/`([\w./-]+\.(?:test|e2e)\.(?:ts|tsx|mjs)|[\w./-]+Tests\.cs|[\w./-]+\.rs)`/g)];
  expect(named.length).toBeGreaterThan(150);
  const gone = named.map((it) => it[1] as string).filter((name) => !files.some((it) => `/${it}`.endsWith(`/${name}`)));
  expect(gone).toEqual([]);
});

test("every test outside packages and apps is started by name", () => {
  const dev = readFileSync(join(root, "scripts/dev.ts"), "utf8");
  const tests = files.filter((it) => /^(scripts|site)\/.+\.test\.(ts|mjs)$/.test(it));
  expect(tests.length).toBeGreaterThan(3);
  // dev.ts puts the ending on those of its own folder.
  const isStarted = (it: string) => dev.includes(it) || dev.includes(`"${basename(it, ".test.ts")}"`);
  expect(tests.filter((it) => !isStarted(it))).toEqual([]);
});

/** The rows for a folder. Those below it with an empty first cell belong to it too. */
function rowsOf(folder: string): string {
  let inside = false;
  return page
    .split("\n")
    .filter((line) => {
      const first = /^\| ([^|]*)\|/.exec(line)?.[1]?.trim();
      if (first === undefined) inside = false;
      else if (first) inside = first.includes(`\`${folder}\``);
      return inside;
    })
    .join("\n");
}
