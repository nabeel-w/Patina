// Turns one Markdown document into the HTML of its page, with links that work on the site.
import { readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { drawDiagram } from "./diagram.ts";
import { type Icon, icon } from "./icons.ts";
import { type Page, pages } from "./pages.ts";
import { BASE, fromHtml, REPO, root, SITE, toHtml } from "./paths.ts";

export type Heading = { level: number; id: string; text: string };
export type Picture = { small: string; large: string; width: number; height: number };
export type Rendered = { html: string; h1: string; id: string; headings: Heading[]; words: number; markdown: string };

const text = (html: string) => fromHtml(html.replace(/<[^>]+>/g, "")).trim();

/** The anchor that GitHub gives a heading, so that links into a document work in both places. */
export const slugOf = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

/** The icon of each kind of note that GitHub knows. */
const NOTES: Record<string, Icon> = {
  Note: "info",
  Tip: "lightbulb",
  Important: "circle-exclamation-point",
  Warning: "triangle-exclamation-point",
  Caution: "triangle-exclamation-point",
};

export function readPage(page: Page): string {
  const whole = readFileSync(join(root, page.file), "utf8").replaceAll("\r\n", "\n");
  if (!page.section) return whole;
  const start = whole.indexOf(`\n## ${page.section}\n`);
  if (start < 0) throw new Error(`${page.file} has no heading "${page.section}". Change site/pages.ts.`);
  const rest = whole.slice(start + 1);
  const end = rest.indexOf("\n## ", 1);
  return (end < 0 ? rest : rest.slice(0, end)).replace(/^##/gm, "#");
}

const anchors = new Map(
  pages.map((page) => [
    page,
    new Set(
      [
        ...readPage(page)
          .replace(/```[\s\S]*?```/g, "")
          .matchAll(/^#{1,6}\s+(.+)$/gm),
      ].map((it) => slugOf((it[1] as string).replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim())),
    ),
  ]),
);

/** Where a link in a document leads: to another page if the site has it, and otherwise to the file on GitHub. */
export function resolveLink(from: string, link: string): string {
  if (/^[a-z]+:/i.test(link)) return link;
  const [path = "", anchor] = link.split("#");
  const file = path
    ? normalize(join(dirname(from), path))
        .replaceAll("\\", "/")
        .replace(/\/$/, "")
    : from;
  const stat = statSync(join(root, file), { throwIfNoEntry: false });
  if (!stat) throw new Error(`${from} links to ${link}, which doesn't exist.`);
  const target = stat.isDirectory() ? `${file}/README.md` : file;
  const page = pages.find((it) => it.file === target && (anchor ? anchors.get(it)?.has(anchor) : !it.section));
  const hash = anchor ? `#${anchor}` : "";
  if (page) return `${BASE}/${page.slug}/${hash}`;
  return `${REPO}/${stat.isDirectory() ? "tree" : "blob"}/main/${file}${hash}`;
}

export function render(page: Page, pictures: Map<string, Picture>): Rendered {
  const source = readPage(page);
  const headings: Heading[] = [];
  const used = new Map<string, number>();
  let h1 = "";
  let html = Bun.markdown.html(source);
  html = html.replace(/<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g, (_, it) =>
    drawDiagram(fromHtml(it as string)),
  );
  html = html.replace(/<blockquote>\n<p>\[!(\w+)\]\n/g, (_, kind) => {
    const word = `${(kind as string)[0]}${(kind as string).slice(1).toLowerCase()}`;
    return `<blockquote class="note">\n<p class="kind">${icon(NOTES[word] ?? "info")}${word}</p>\n<p>`;
  });
  html = html.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>\n?/g, (_, digit, inside) => {
    const level = Number(digit);
    const words = text(inside as string);
    if (level === 1) {
      h1 ||= words;
      return "";
    }
    const slug = slugOf(words);
    const times = used.get(slug) ?? 0;
    used.set(slug, times + 1);
    const id = times ? `${slug}-${times}` : slug;
    headings.push({ level, id, text: words });
    return `<h${level} id="${id}">${inside}<a class="anchor" href="#${id}" aria-label="Link to ${toHtml(words)}">${icon("link")}</a></h${level}>\n`;
  });
  html = html.replace(/<table>/g, '<div class="scroll" role="region" aria-label="Table" tabindex="0"><table>');
  html = html.replace(/<\/table>/g, "</table></div>");
  html = new HTMLRewriter()
    .on("a[href]", {
      element(it) {
        const link = fromHtml(it.getAttribute("href") as string);
        if (!link.startsWith("#") || page.section) it.setAttribute("href", resolveLink(page.file, link));
      },
    })
    .on("img", {
      element(it) {
        const file = normalize(join(dirname(page.file), it.getAttribute("src") as string)).replaceAll("\\", "/");
        const picture = pictures.get(file);
        if (picture) {
          it.setAttribute("src", picture.large);
          it.setAttribute("srcset", `${picture.small} 800w, ${picture.large} ${picture.width}w`);
          it.setAttribute("sizes", "(min-width: 800px) 760px, 100vw");
          it.setAttribute("width", String(picture.width));
          it.setAttribute("height", String(picture.height));
          // A whole window is small in a column, so it opens at its full size, as on GitHub.
          it.before(`<a class="enlarge" href="${picture.large}">`, { html: true });
          it.after("</a>", { html: true });
        } else if (file.endsWith(".svg")) it.setAttribute("src", `${BASE}/${file.split("/").pop()}`);
        else throw new Error(`${page.file} shows ${file}, which the site doesn't copy.`);
        it.setAttribute("loading", "lazy");
      },
    })
    .transform(html);
  return {
    html,
    id: slugOf(h1),
    // A package's page is headed by its npm name, which says little to a reader.
    h1: h1.startsWith("@") ? page.name : h1,
    headings,
    words: text(html).split(/\s+/).length,
    markdown: absolute(page, source),
  };
}

/** The document for programs that read Markdown. Its links have to work from anywhere. */
function absolute(page: Page, source: string): string {
  const site = (link: string) => resolveLink(page.file, link).replace(new RegExp(`^${BASE}/`), `${SITE}/`);
  return source
    .split(/(```[\s\S]*?```|`[^`\n]+`)/)
    .map((part, index) =>
      index % 2
        ? part
        : part
            .replace(/(!?)\]\(([^)\s]+)\)/g, (_, mark, link) => `${mark}](${site(link as string)})`)
            .replace(/(src|srcset|href)="([^"]+)"/g, (_, name, link) => `${name}="${site(link as string)}"`),
    )
    .join("");
}
