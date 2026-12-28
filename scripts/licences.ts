// Writes the notices of everything that ends up inside Patina's installers, from what was really built in: the
// JavaScript packages in the "patina" command, those in the window's pages, and the Rust crates in the window.
// It stops at a licence that nobody has agreed to, so a new dependency can't bring one in unnoticed.
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { env, root } from "./tools.ts";

/** Fit for use in an Apache-2.0 program. MPL-2.0 covers only its own files, and their source is public. */
const AGREED = new Set([
  "0BSD",
  "Apache-2.0",
  "Apache-2.0 WITH LLVM-exception",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BSL-1.0",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MIT-0",
  "MPL-2.0",
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "Unlicense",
  "Zlib",
]);

/** Whether a licence, such as "MIT OR (Apache-2.0 AND ISC)", can be met with the agreed ones. */
export function isAgreed(licence: string): boolean {
  const words = licence.replace(/\//g, " OR ").match(/[()]|[^\s()]+/g) ?? [];
  let at = 0;
  const one = (): boolean => {
    if (words[at] === "(") {
      at++;
      const inside = any();
      return words[at++] === ")" && inside;
    }
    let name = words[at++] ?? "";
    if (words[at] === "WITH") {
      name += ` WITH ${words[at + 1]}`;
      at += 2;
    }
    return AGREED.has(name);
  };
  const all = (): boolean => {
    let good = one();
    while (words[at] === "AND") {
      at++;
      good = one() && good;
    }
    return good;
  };
  const any = (): boolean => {
    let good = all();
    while (words[at] === "OR") {
      at++;
      good = all() || good;
    }
    return good;
  };
  const good = any();
  return good && at === words.length;
}

export type Package = { name: string; version: string; licence: string; folder: string; source?: string };

type Manifest = {
  name: string;
  version: string;
  license?: string | { type?: string };
  repository?: string | { url?: string };
  dependencies?: Record<string, string>;
};
const manifestOf = async (folder: string): Promise<Manifest> => Bun.file(join(folder, "package.json")).json();
const packageAt = async (folder: string): Promise<Package> => {
  const { name, version, license, repository } = await manifestOf(folder);
  return {
    name,
    version,
    licence: (typeof license === "string" ? license : license?.type) ?? "",
    folder,
    source: typeof repository === "string" ? repository : repository?.url,
  };
};

/** The npm packages that Bun put in a program, from the metafile it wrote while compiling. */
export async function packagesIn(metafile: string, from: string): Promise<Package[]> {
  const { inputs } = (await Bun.file(metafile).json()) as { inputs: Record<string, unknown> };
  const folders = new Set<string>();
  for (const input of Object.keys(inputs)) {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input.replaceAll("\\", "/"));
    if (match?.[1]) folders.add(join(from, match[1]));
  }
  return Promise.all([...folders].map(packageAt));
}

/** Next.js names what it needs to build pages as well. Of those, only these reach a page. */
const IN_PAGES: Record<string, string[]> = { next: ["@swc/helpers", "styled-jsx", "client-only"] };

/** The npm packages that the window's pages use. */
export async function packagesOfPages(): Promise<Package[]> {
  const found = new Map<string, Package>();
  const visit = async (folder: string) => {
    const { name, dependencies = {} } = await manifestOf(folder);
    const wanted = IN_PAGES[name] ?? Object.keys(dependencies);
    for (const dependency of wanted) {
      let place = folder;
      while (!existsSync(join(place, "node_modules", dependency)) && place !== dirname(place)) place = dirname(place);
      const at = join(place, "node_modules", dependency);
      if (!existsSync(at)) {
        if (dependencies[dependency]) throw new Error(`${name} needs ${dependency}, which isn't installed.`);
        continue;
      }
      const real = await realpath(at);
      if (found.has(real)) continue;
      const it = await packageAt(real);
      if (!it.name.startsWith("@patina/")) found.set(real, it);
      else found.set(real, { ...it, name: "" });
      await visit(real);
    }
  };
  await visit(join(root, "apps/desktop"));
  return [...found.values()].filter((it) => it.name);
}

/** The Rust crates that are linked into the window, for the system this runs on. */
export async function cratesOfWindow(target: string): Promise<Package[]> {
  const metadata = await Bun.$`cargo metadata --locked --format-version 1 --filter-platform ${target}`
    .cwd(join(root, "apps/desktop/src-tauri"))
    .env(env as Record<string, string>)
    .quiet()
    .json();
  type Node = { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] };
  type Crate = {
    id: string;
    name: string;
    version: string;
    license: string | null;
    repository: string | null;
    manifest_path: string;
  };
  const nodes = new Map((metadata.resolve.nodes as Node[]).map((it) => [it.id, it]));
  const linked = new Set<string>();
  const visit = (id: string) => {
    if (linked.has(id)) return;
    linked.add(id);
    // Tools that only run while compiling don't ship.
    for (const { pkg, dep_kinds } of nodes.get(id)?.deps ?? [])
      if (dep_kinds.some((it) => it.kind === null)) visit(pkg);
  };
  visit(metadata.resolve.root);
  linked.delete(metadata.resolve.root);
  return (metadata.packages as Crate[])
    .filter((it) => linked.has(it.id))
    .map(({ name, version, license, repository, manifest_path }) => ({
      name,
      version,
      licence: license ?? "",
      folder: dirname(manifest_path),
      source: repository ?? undefined,
    }));
}

const NOTICE = /^(licen[cs]e|copying|notice|copyright|unlicense)/i;

/** One text file: a list of the packages, then each different licence text once, with who uses it. */
export async function noticesOf(title: string, packages: Package[]): Promise<string> {
  const sorted = packages.toSorted((a, b) => `${a.name} ${a.version}`.localeCompare(`${b.name} ${b.version}`, "en"));
  const refused = sorted.filter((it) => !isAgreed(it.licence));
  if (refused.length)
    throw new Error(
      `Nobody has agreed to these licences:\n${refused.map((it) => `  ${it.name} ${it.version}: ${it.licence || "none given"}`).join("\n")}\n` +
        "Check that they fit Apache-2.0 before adding them to scripts/licences.ts, or remove the dependency.",
    );
  const texts = new Map<string, { text: string; users: string[] }>();
  for (const it of sorted) {
    const files = readdirSync(it.folder, { withFileTypes: true }).filter(
      (file) => file.isFile() && NOTICE.test(file.name),
    );
    for (const file of files) {
      const text = (await readFile(join(it.folder, file.name), "utf8")).replaceAll("\r\n", "\n").trim();
      const key = createHash("sha256").update(text).digest("hex");
      const known = texts.get(key) ?? { text, users: [] };
      const user = `${it.name} ${it.version}`;
      if (!known.users.includes(user)) known.users.push(user);
      texts.set(key, known);
    }
  }
  const covered = new Set([...texts.values()].flatMap((it) => it.users));
  const line = (it: Package) =>
    `${it.name} ${it.version}: ${it.licence}${covered.has(`${it.name} ${it.version}`) ? "" : `. Its package has no licence text. See ${it.source ?? "its author"}`}`;
  const rule = "-".repeat(80);
  return `${title}\n\n${sorted.map(line).join("\n")}\n${[...texts.values()]
    .map(({ text, users }) => `\n${rule}\n${users.join(", ")}\n${rule}\n\n${text}\n`)
    .join("")}`;
}

/** Adds the notices of the command and the window to a packaged folder, which already has those of the worker. */
export async function writeLicences(
  folder: string,
  options: { metafile: string; builtIn: string; rustTarget: string },
) {
  const { metafile, builtIn, rustTarget } = options;
  await mkdir(folder, { recursive: true });
  const [command, pages, crates] = await Promise.all([
    packagesIn(metafile, builtIn),
    packagesOfPages(),
    cratesOfWindow(rustTarget),
  ]);
  const files = {
    "command.txt": await noticesOf('JavaScript packages in the "patina" command', command),
    "window-pages.txt": await noticesOf("JavaScript packages in the desktop app's pages", pages),
    "window.txt": await noticesOf("Rust packages in the desktop app's window", crates),
  };
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
  console.log(
    `Licences: ${command.length} packages in the command, ${pages.length} in the pages, ${crates.length} in the window (${relative(root, folder)}).`,
  );
}
