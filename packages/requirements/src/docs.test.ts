import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { formatErrors, parseRequirements } from "./parse.ts";

const root = join(import.meta.dir, "..", "..", "..");

/** YAML blocks in a Markdown file that look like requirements files. */
async function examples(file: string): Promise<string[]> {
  const text = await readFile(join(root, file), "utf8");
  return [...text.matchAll(/```yaml\n([\s\S]*?)```/g)]
    .map((match) => match[1] ?? "")
    .filter((yaml) => yaml.includes("requirements:"));
}

test.each(["docs/architecture.md", "packages/requirements/README.md"])("the example in %s is valid", async (file) => {
  const found = await examples(file);
  expect(found.length).toBeGreaterThan(0);
  for (const yaml of found) {
    const result = parseRequirements(yaml);
    if (!result.ok) throw new Error(formatErrors(result.errors, file));
  }
});
