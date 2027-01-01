// The website has to lead everywhere that it says, and say nothing that the documents don't.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COLOURS } from "../packages/ui/src/tokens.ts";
import { build } from "./build.ts";
import { drawDiagram, parseDiagram } from "./diagram.ts";
import { holeRows, material, questions, rowsOf, shares } from "./home.ts";
import { ICONS, sprite } from "./icons.ts";
import { groups, pages } from "./pages.ts";
import { BASE, fromHtml, REPO, root, SITE } from "./paths.ts";
import { newestRelease } from "./release.ts";
import { slugOf } from "./render.ts";
import { apart, excerpt, type Library, marks, prepare, search, stem } from "./search.ts";
import { judge, LEAST, levels, STEP } from "./strip.ts";

const asset = (tag: string, name: string, size = 120_000_000) => ({
  name,
  size,
  browser_download_url: `${REPO}/releases/download/${tag}/${name}`,
});
const listed = (version: string, date: string, more: object = {}) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease: version.includes("-"),
  published_at: date,
  assets: ["macos-arm64.dmg", "windows-x64.exe", "linux-x64.deb"].flatMap((it) => [
    asset(`v${version}`, `patina-cad-${version}-${it}`),
    asset(`v${version}`, `patina-cad-${version}-${it}.minisig`, 300),
  ]),
  ...more,
});
const beta = listed("0.1.0-beta.1", "2027-01-10T10:00:00Z");

const out = mkdtempSync(join(tmpdir(), "patina-site-"));
const files = new Map<string, string>();
beforeAll(async () => {
  await build(out, newestRelease([beta]));
  for (const file of readdirSync(out, { recursive: true }) as string[])
    if (/\.(html|md|txt|xml|svg|json)$/.test(file))
      files.set(file.replaceAll("\\", "/"), readFileSync(join(out, file), "utf8"));
}, 120_000);
afterAll(() => rm(out, { recursive: true, force: true }));
const html = () => [...files].filter(([name]) => name.endsWith(".html"));
const attributes = (text: string, name: string) =>
  [...text.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((it) => fromHtml(it[1] as string));

test("every document is on the site", () => {
  const shown = new Set(pages.map((it) => it.file));
  const documents = [
    ...readdirSync(join(root, "docs"))
      .filter((it) => it.endsWith(".md"))
      .map((it) => `docs/${it}`),
    ...readdirSync(join(root, "examples"), { withFileTypes: true })
      .filter((it) => it.isDirectory())
      .map((it) => `examples/${it.name}/README.md`),
  ];
  expect(documents.filter((it) => !shown.has(it))).toEqual([]);
  expect(new Set(pages.map((it) => it.slug)).size).toBe(pages.length);
});

test("every link, picture and heading that a page leads to exists", () => {
  const ids = new Map([...files].map(([name, text]) => [name, attributes(text, "id")]));
  const broken: string[] = [];
  for (const [name, text] of html()) {
    const own = ids.get(name) as string[];
    if (new Set(own).size !== own.length) broken.push(`${name} has two headings with one id`);
    const links = [
      ...attributes(text, "href"),
      ...attributes(text, "src"),
      ...attributes(text, "srcset").flatMap((it) => it.split(", ").map((one) => one.split(" ")[0] as string)),
    ].map((it) => it.replace(SITE, BASE));
    for (const link of links) {
      if (/^https?:/.test(link)) continue;
      const [path = "", anchor] = link.split("#");
      const file = path ? path.slice(BASE.length + 1) + (path.endsWith("/") ? "index.html" : "") : name;
      const exists = (!path || path.startsWith(`${BASE}/`)) && readable(file);
      if (!exists || (anchor && !ids.get(file)?.includes(anchor))) broken.push(`${name}: ${link}`);
    }
  }
  expect(broken).toEqual([]);
});
const readable = (file: string) => files.has(file) || Bun.file(join(out, file)).size > 0;

test("search engines get one heading, a title and a description of their own for each page", () => {
  const shown = html().filter(([name]) => name !== "404.html");
  const titles = new Set<string>();
  for (const [name, text] of shown) {
    const title = /<title>([^<]+)<\/title>/.exec(text)?.[1] ?? "";
    const description = /<meta name="description" content="([^"]+)"/.exec(text)?.[1] ?? "";
    expect({ name, h1: text.match(/<h1[ >]/g)?.length }).toEqual({ name, h1: 1 });
    expect({ name, title: fromHtml(title).length > 15 && fromHtml(title).length <= 75 }).toEqual({ name, title: true });
    expect({ name, long: fromHtml(description).length > 160 }).toEqual({ name, long: false });
    titles.add(title).add(description);
    const path = `/${name.replace(/index\.html$/, "")}`;
    expect(text).toContain(`<link rel="canonical" href="${SITE}${path}">`);
    expect(files.get("sitemap.xml")).toContain(`<loc>${SITE}${path}</loc>`);
    for (const [, data] of text.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g))
      expect(JSON.parse(data as string)["@context"]).toBe("https://schema.org");
  }
  expect(titles.size).toBe(shown.length * 2);
  expect(files.get("404.html")).toContain("noindex");
});

test("every picture says what it shows, and no page loads anything from another site", () => {
  for (const [name, text] of html()) {
    for (const [image] of text.matchAll(/<img[^>]*>/g)) expect(image).toContain(" alt=");
    for (const link of attributes(text, "src"))
      expect({ name, link }).toEqual({ name, link: expect.stringMatching(/^\/Patina\//) });
    expect(text).not.toMatch(/<link rel="(stylesheet|preconnect|preload)" href="http/);
  }
  expect(readFileSync(join(out, "site.css"), "utf8")).not.toMatch(/url\(|@import/);
});

test("a picture in a document opens at its full size, and one that is ready is copied as it is", () => {
  const tour = files.get("tour/index.html") as string;
  const shown = [...tour.matchAll(/<a class="enlarge" href="([^"]+)"><img [^>]*src="([^"]+)"[^>]*><\/a>/g)];
  expect(shown.length).toBeGreaterThan(20);
  expect(shown.length).toBe(tour.match(/<img [^>]*images\//g)?.length ?? 0);
  for (const [, large, source] of shown) expect(large).toBe(source);
  const name = "terminal-chat.webp";
  expect(readFileSync(join(out, "images", name)).equals(readFileSync(join(root, "docs/assets", name)))).toBe(true);
});

test("the menu for small screens leads to every page, and needs no JavaScript", () => {
  for (const [name, text] of html()) {
    const menu = /<nav class="drawer" id="menu" popover[\s\S]*?<\/nav>/.exec(text)?.[0] ?? "";
    expect({ name, opens: text.includes('popovertarget="menu"') }).toEqual({ name, opens: true });
    for (const { slug } of pages) expect(menu).toContain(`href="${BASE}/${slug}/"`);
    // The group of this page is open, and no other.
    const page = pages.find((it) => `${it.slug}/index.html` === name);
    expect({ name, open: menu.match(/ open>/g)?.length ?? 0 }).toEqual({ name, open: page ? 1 : 0 });
    if (page) expect(menu).toContain(`href="${BASE}/${page.slug}/" aria-current="page"`);
  }
});

test("AI assistants get every page as Markdown, with links that work from anywhere", () => {
  const map = files.get("llms.txt") as string;
  expect(map).toStartWith("# Patina\n\n> ");
  for (const { slug } of pages) {
    expect(map).toContain(`${SITE}/${slug}/index.md`);
    const copy = (files.get(`${slug}/index.md`) as string).replace(/```[\s\S]*?```|`[^`\n]+`/g, "");
    const near = [...copy.matchAll(/\]\(([^)\s]+)\)/g)]
      .map((it) => it[1] as string)
      .filter((it) => !/^[a-z]+:/.test(it));
    expect({ slug, near }).toEqual({ slug, near: [] });
  }
  for (const [question, answer] of questions)
    expect(files.get("index.html")).toContain(`<h3 id="${slugOf(question)}">${question}</h3>\n<p>${answer}</p>`);
});

test("the downloads are the installers of the newest release", () => {
  const first = files.get("index.html") as string;
  for (const it of beta.assets) expect(first).toContain(it.browser_download_url);
  expect(first).toContain("This is a beta");

  expect(newestRelease([])).toBeUndefined();
  // A full release comes before a newer beta. A draft, and a release without installers, are never offered.
  const full = listed("0.1.0", "2027-02-01T10:00:00Z");
  const later = listed("0.2.0-beta.1", "2027-03-01T10:00:00Z");
  expect(newestRelease([later, full, beta])?.version).toBe("0.1.0");
  expect(newestRelease([beta, later])?.version).toBe("0.2.0-beta.1");
  expect(newestRelease([{ ...full, draft: true }, { ...later, assets: [] }, beta])?.version).toBe("0.1.0-beta.1");
  const elsewhere = { ...beta.assets[0], browser_download_url: "https://example.com/patina.dmg" };
  expect(newestRelease([{ ...beta, assets: [elsewhere] }])).toBeUndefined();
  expect(() => newestRelease({ message: "API rate limit exceeded" })).toThrow("isn't a list");
});

test("without a release, no page offers a download", async () => {
  const empty = mkdtempSync(join(tmpdir(), "patina-site-"));
  await build(empty, undefined);
  const first = readFileSync(join(empty, "index.html"), "utf8");
  await rm(empty, { recursive: true, force: true });
  expect(first).toContain("No installer has been published yet");
  expect(first).not.toContain("/releases/download/");
}, 120_000);

test("a diagram has every box and arrow, and one that can't be drawn stops the build", () => {
  const source = 'flowchart TB\n  A["One<br/>two"] --> B["Three"]\n  B -- "back" --> A\n  A <--> C["Four & five"]';
  expect(parseDiagram(source).arrows).toHaveLength(3);
  const drawn = drawDiagram(source);
  for (const words of ["One", "two", "Three", "back", "Four &amp; five"]) expect(drawn).toContain(`>${words}</text>`);
  expect(drawn).toContain("One two → Three. Three → One two (back)");
  expect(() => drawDiagram("sequenceDiagram\n  A->>B: hello")).toThrow("can't draw");
  expect(() => drawDiagram('flowchart TB\n  A["x"] -.-> B["y"]')).toThrow("can't draw");
});

test("a table on the first page is the document's own, and a row that went away stops the build", () => {
  expect(rowsOf("docs/simulation.md", "## Validation cases", ["Cantilever, movement | 8"])).toContain("<td>8</td>");
  expect(() => rowsOf("docs/simulation.md", "## Validation cases", ["Bridge"])).toThrow("no row");
  expect(() => rowsOf("docs/simulation.md", "## Nothing")).toThrow("no table");
});

test("the site uses Patina's colours", () => {
  const style = readFileSync(join(root, "site/assets/site.css"), "utf8");
  const used = [...style.matchAll(/--(\w+): (#[0-9a-f]{6});/g)];
  expect(used.length).toBeGreaterThan(8);
  for (const [, name, value] of used)
    expect({ name, value }).toEqual({ name, value: COLOURS[name as keyof typeof COLOURS].toLowerCase() });
  // Green means a pass, here too.
  const green = [...style.matchAll(/([^{}]+)\{[^{}]*var\(--verdigris\)/g)].map((it) => (it[1] as string).trim());
  expect(green).toEqual([".pass", ".strip.passed"]);
});

test("the icons are those of the desktop app, and each one is used", async () => {
  const drawn = readFileSync(join(root, "site/assets/icons.svg"), "utf8").replaceAll("\r\n", "\n");
  // If this fails, run "bun site/icons.ts".
  expect(drawn).toBe(await sprite());
  expect(drawn).toContain("Copyright (c) 2026 Lucide Icons and Contributors");
  const source = readdirSync(join(root, "site"))
    .filter((it) => it.endsWith(".ts") && it !== "icons.ts" && it !== "site.test.ts")
    .map((it) => readFileSync(join(root, "site", it), "utf8"))
    .join("\n");
  expect(ICONS.filter((it) => !source.includes(`"${it}"`))).toEqual([]);
});

test("no group has the colour of a result", () => {
  for (const { name, tone } of groups)
    expect({ name, tone, free: !["verdigris", "crimson", "amber"].includes(tone) }).toEqual({ name, tone, free: true });
});

test("the chart's bars are the published errors", () => {
  const all = shares();
  expect(all).toHaveLength(7);
  expect(all).toContainEqual({
    name: "Plate with a hole, highest stress",
    voxels: 16,
    off: 14.7,
    said: "−14.7%",
    limit: 10,
  });
  const first = files.get("index.html") as string;
  const over = all.filter((it) => it.off > it.limit).length;
  expect(over).toBe(2);
  expect(first.match(/class="over"/g)).toHaveLength(over);
  expect(first.match(/✕ Over 10%/g)).toHaveLength(over);
});

test("the search leads to headings that exist, and has the text of every page", () => {
  const { places, sections } = JSON.parse(files.get("search.json") as string) as Library;
  expect(places).toHaveLength(pages.length + 1);
  const broken = sections.filter((it) => {
    const page = files.get(`${places[it.place]?.path.slice(1)}index.html`) ?? "";
    return !it.heading || !page.includes(` id="${it.id}"`);
  });
  expect(broken).toEqual([]);
  expect(new Set(sections.map((it) => it.place)).size).toBe(places.length);
  for (const { text } of sections) expect(text).not.toMatch(/<\/(p|td|code|a|svg)>/);
});

test("the search finds what people look for", () => {
  const index = prepare(JSON.parse(files.get("search.json") as string) as Library);
  const first = (query: string, place?: number) => {
    const { section } = search(index, query, place).hits[0] ?? {};
    return section && `${index.library.places[section.place]?.path}#${section.id}`;
  };
  expect(first("trapped powder")).toBe("/verification/#trapped-powder");
  expect(first("overhang")).toBe("/verification/#overhangs");
  expect(first("leaks between fluids")).toBe("/verification/#leaks-between-fluids");
  expect(first("How do I approve a requirement?")).toBe("/agent/#approving-requirements");
  expect(first("smartscreen")).toBe("/install/#your-computer-will-warn-you");
  expect(first("fea")).toStartWith("/simulation/");
  // While somebody is still typing, and with letters that are wrong or swapped.
  expect(first("trapped pow")).toBe("/verification/#trapped-powder");
  for (const wrong of ["overhnag", "overhangg", "ovrhang"]) {
    expect(first(wrong)).toBe("/verification/#overhangs");
    expect(search(index, wrong).corrected).toHaveLength(1);
  }
  // Only on one page.
  const heat = index.library.places.findIndex((it) => it.path === "/heat/");
  const inside = search(index, "pressure", heat).hits;
  expect(inside.length).toBeGreaterThan(2);
  expect(inside.every((it) => it.section.place === heat)).toBe(true);
  // Nothing is made up when nothing fits, and some of the words are never shown as all of them.
  expect(search(index, "zzqqxx").hits).toEqual([]);
  expect(search(index, "").hits).toEqual([]);
  expect(search(index, "pressure drop").partly).toBe(false);
  expect(search(index, "pressure zzqqxx").partly).toBe(true);
});

test("the search marks whole words, in text that it doesn't change", () => {
  expect(["printed", "printing", "prints", "print"].map(stem)).toEqual(Array(4).fill("print"));
  expect(stem("vibrations")).toBe(stem("vibrate"));
  expect(["stress", "stresses"].map(stem)).toEqual(["stress", "stress"]);
  expect([apart("gyriod", "gyroid", 2), apart("wall", "wall", 1), apart("a", "abcd", 1)]).toEqual([1, 0, 2]);
  const words = [["wall"], ["thin"]];
  const text = `${"Nothing of use here. ".repeat(20)}A min_wall of 1 mm isn't thin, and walls < 1 mm are.${" More.".repeat(60)}`;
  expect(marks("min_wall", words)).toEqual([{ from: 4, to: 8, word: 0 }]);
  const pieces = excerpt(text, words);
  expect(pieces.filter((it) => it.marked).map((it) => it.text)).toEqual(["wall", "thin", "walls"]);
  expect(text).toContain(
    pieces
      .map((it) => it.text)
      .join("")
      .replace(/^… | …$/g, ""),
  );
  expect(excerpt("Short.", words)).toEqual([{ text: "Short.", marked: false }]);
});

test("the strip puzzle agrees with beam theory, and can be solved exactly where it says so", () => {
  const metal = material("alsi10mg-lpbf-as-built");
  const [first] = levels;
  if (!first) throw new Error("There are no levels.");
  // By hand: 4 F L^3 / (E b h^3), with I = 20 x 4^3 / 12 mm^4 and 68 GPa. 206 MPa against 33.75.
  const { massG, moveMm, safety, outcomes } = judge(first, metal, 20, 4);
  expect(massG).toBeCloseTo(12.816, 3);
  expect(moveMm).toBeCloseTo(0.2978, 4);
  expect(safety).toBeCloseTo(6.104, 3);
  // Under the limit of 0.3 mm, but without 10% to spare.
  expect(outcomes).toEqual({ mass: "pass", move: "inconclusive", safety: "pass" });

  for (const level of levels) {
    let passes = 0;
    for (let width = LEAST.width; width <= level.most.width; width += STEP.width)
      for (let thick = LEAST.thick; thick <= level.most.thick; thick += STEP.thick)
        if (judge(level, metal, width, thick).passed) passes++;
    expect({ title: level.title, solvable: passes > 0 }).toEqual({ title: level.title, solvable: level.solvable });
    // Nobody wins before they have touched a slider.
    expect(judge(level, metal, level.start.width, level.start.thick).passed).toBe(false);
  }
  // The impossible one fails for certain, even with all the room there is.
  const last = levels.find((it) => !it.solvable);
  if (!last) throw new Error("No level is impossible.");
  expect(judge(last, metal, last.most.width, last.most.thick).outcomes.move).toBe("fail");
});

test("the hole's numbers are those of the published table", () => {
  const rows = holeRows();
  expect(rows.map((it) => it.voxels)).toEqual([8, 16, 32, 64]);
  for (const { off, apart } of rows)
    expect(files.get("simulation/index.html")?.includes(`<td>${off}</td><td>${apart}%</td>`)).toBe(true);
});
