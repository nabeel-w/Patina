// Reads the design problems in bench/problems. See bench/README.md.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isNeverDecided, parseRequirements } from "@patina/requirements";

export type Problem = {
  /** The folder's name, such as "01-shelf-bracket". */
  id: string;
  request: string;
  requirements: string;
  /** From the hand check in notes.md. The agent never sees it. */
  solvable: boolean;
  /** The checks it asks for that Patina can't pass or fail for any design yet, so that no try can count as solved. */
  undecided: string[];
  /** Of everything that decides a result, so that two runs on different problems are never compared silently. */
  sha256: string;
};

const EXPECTED = /\*\*Expected:\*\* (Solvable|Not solvable as stated)\r?\n/;

/** Every problem in a folder, in order. */
export async function loadProblems(folder: string): Promise<Problem[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  const names = entries.filter((it) => it.isDirectory()).map((it) => it.name);
  return Promise.all(
    names.sort().map(async (id) => {
      const read = async (name: string) => (await readFile(join(folder, id, name), "utf8")).replaceAll("\r\n", "\n");
      const [request, requirements, notes] = await Promise.all(
        ["request.md", "requirements.yaml", "notes.md"].map(read),
      );
      const expected = EXPECTED.exec(notes ?? "")?.[1];
      if (!request || !requirements || !expected)
        throw new Error(`The problem ${id} is incomplete. notes.md must say whether it can be solved.`);
      const solvable = expected === "Solvable";
      const sha256 = createHash("sha256")
        .update(JSON.stringify([request, requirements, solvable]))
        .digest("hex");
      const parsed = parseRequirements(requirements);
      const asked = parsed.ok ? parsed.value.requirements.filter(isNeverDecided).map((it) => it.check) : [];
      return { id, request, requirements, solvable, undecided: [...new Set(asked)], sha256 };
    }),
  );
}

/** The problems the user named, such as "01" or "01-shelf-bracket", or all of them. */
export function pickProblems(all: Problem[], wanted: string[]): Problem[] {
  if (!wanted.length) return all;
  const picked = new Set<string>();
  for (const name of wanted) {
    const found = all.find((it) => it.id === name || it.id.startsWith(`${name.padStart(2, "0")}-`));
    if (!found) throw new Error(`There is no problem "${name}". There are: ${all.map((it) => it.id).join(", ")}.`);
    picked.add(found.id);
  }
  return all.filter((it) => picked.has(it.id));
}
