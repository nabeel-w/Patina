// The designs that a search tried, one line each, so that one that was stopped can go on (#78, #79). It sits in the project, where
// anything could write it, so it only saves builds: nothing is ever proposed, used or passed by what it says.
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { refuseLink } from "./last-build.ts";

const Header = z.object({ format: z.literal(1), key: z.string() });

export class Journal<Entry> {
  readonly entries: Entry[] = [];

  private constructor(readonly path: string) {}

  /**
   * @param file From the project's folder.
   * @param key What every design in it depends on. If any of it changed, those tried before say nothing any more.
   */
  static async open<Entry>(
    project: string,
    file: string,
    key: string,
    type: z.ZodType<Entry>,
    again: boolean,
  ): Promise<{ journal: Journal<Entry>; changed: boolean }> {
    for (const path of [".patina", dirname(file), file]) await refuseLink(join(project, path));
    await mkdir(join(project, dirname(file)), { recursive: true });
    const journal = new Journal<Entry>(join(project, file));
    const lines = again
      ? []
      : (await readFile(journal.path, "utf8").catch(() => "")).split("\n").filter((it) => it.trim() !== "");
    const parse = <T>(as: z.ZodType<T>, line: string | undefined): T | undefined => {
      try {
        return as.safeParse(JSON.parse(line ?? "")).data;
      } catch {
        return undefined;
      }
    };
    if (parse(Header, lines[0])?.key !== key) {
      await rm(journal.path, { force: true });
      await writeFile(journal.path, `${JSON.stringify({ format: 1, key })}\n`);
      return { journal, changed: lines.length > 1 };
    }
    for (const line of lines.slice(1)) {
      // One that was cut off is tried again.
      const entry = parse(type, line);
      if (entry) journal.entries.push(entry);
    }
    // The next line must not be added to half of one.
    await appendFile(journal.path, "\n");
    return { journal, changed: false };
  }

  async add(entry: Entry): Promise<void> {
    await appendFile(this.path, `${JSON.stringify(entry)}\n`);
  }
}
