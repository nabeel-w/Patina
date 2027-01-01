// Builds the website from the documents, into dist/site: bun site/build.ts [--releases releases.json]
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { home, questions, wikiGroups } from "./home.ts";
import { type Head, layout, sideList } from "./layout.ts";
import { groups, type Page, pages } from "./pages.ts";
import { BASE, REPO, root, SITE } from "./paths.ts";
import { newestRelease, type Release } from "./release.ts";
import { type Picture, type Rendered, render } from "./render.ts";

const SUMMARY =
  "Patina is a free, open-source AI workbench for 3D-printed parts. An agent writes a PicoGK model, and code checks the geometry, stress and heat.";

/** When a document last changed. Needs the whole history, which the workflow fetches. */
function changed(file: string): string {
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", ...args, "--", file], { cwd: root })
      .stdout.toString()
      .trim();
  return git("status", "--porcelain") ? today() : git("log", "-1", "--format=%cs") || today();
}
const today = () => new Date().toISOString().slice(0, 10);
const readable = (date: string) =>
  new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Screenshots as WebP in two sizes, which is much less to load than the PNG files. */
async function copyPictures(out: string): Promise<Map<string, Picture>> {
  const pictures = new Map<string, Picture>();
  await mkdir(join(out, "images"), { recursive: true });
  for (const folder of ["docs/assets", "site/screens"])
    for (const file of (await readdir(join(root, folder))).sort()) {
      if (!file.endsWith(".png") || file.startsWith("mockup-") || file === "logo-exploration.png") continue;
      const path = join(root, folder, file);
      const { width, height } = await new Bun.Image(path).metadata();
      const name = file.slice(0, -4);
      const large = Math.min(width, 1600);
      const write = (wide: number, as: string) =>
        new Bun.Image(path)
          .resize(wide)
          .webp({ quality: 88 })
          .write(join(out, "images", as));
      await write(large, `${name}.webp`);
      await write(Math.min(width, 800), `${name}-800.webp`);
      pictures.set(`${folder}/${file}`, {
        large: `${BASE}/images/${name}.webp`,
        small: `${BASE}/images/${name}-800.webp`,
        width: large,
        height: Math.round((height * large) / width),
      });
    }
  return pictures;
}

const publisher = { "@type": "Organization", name: "Patina", url: `${SITE}/`, logo: `${SITE}/icon.svg` };
const crumbs = (...path: [string, string][]) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: path.map(([name, item], index) => ({
    "@type": "ListItem",
    position: index + 1,
    name,
    item: `${SITE}${item}`,
  })),
});

export async function build(out: string, release: Release | undefined) {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const pictures = await copyPictures(out);
  for (const file of ["site.css", "site.js", "play.js"]) await cp(join(root, "site/assets", file), join(out, file));
  const strip = await Bun.file(join(root, "site/strip.ts")).text();
  await Bun.write(join(out, "strip.js"), new Bun.Transpiler({ loader: "ts" }).transformSync(strip));
  for (const file of ["logo.svg", "logo-light.svg", "icon.svg"])
    await cp(join(root, "docs/assets", file), join(out, file));
  // For link previews, which don't all read WebP.
  await new Bun.Image(join(root, "docs/assets/window.png"))
    .resize(1200)
    .jpeg({ quality: 86 })
    .write(join(out, "share.jpg"));

  const write = (path: string, text: string) => Bun.write(join(out, path), text);
  const dates = new Map<string, string>();
  const rendered = new Map<Page, Rendered>();
  for (const page of pages) {
    const it = render(page, pictures);
    rendered.set(page, it);
    const date = changed(page.file);
    dates.set(`/${page.slug}/`, date);
    await write(`${page.slug}/index.html`, document(page, it, date));
    await write(`${page.slug}/index.md`, it.markdown);
  }

  const software = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Patina",
    description: SUMMARY,
    url: `${SITE}/`,
    image: `${SITE}/share.jpg`,
    applicationCategory: "DesignApplication",
    operatingSystem: "macOS 15 or later on Apple Silicon, Windows 10 or later x64, Linux x64",
    license: "https://www.apache.org/licenses/LICENSE-2.0",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    sameAs: [REPO],
    ...(release && { softwareVersion: release.version, downloadUrl: release.url, datePublished: release.date }),
  };
  const faq = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: questions.map(([name, text]) => ({
      "@type": "Question",
      name,
      acceptedAnswer: { "@type": "Answer", text },
    })),
  };
  const website = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Patina",
    url: `${SITE}/`,
    inLanguage: "en-GB",
  };
  const put = (file: string, head: Head, body: string) => write(file, layout(head, body));
  await put(
    "index.html",
    {
      path: "/",
      title: "Patina: open-source AI CAD with checked 3D-printed parts",
      description: SUMMARY,
      type: "website",
      script: "play.js",
      data: [software, website, faq],
    },
    home(release, pictures),
  );
  await put(
    "wiki/index.html",
    {
      path: "/wiki/",
      title: "All pages about Patina",
      description:
        "Every page of Patina's documentation: guides, examples, simulation, heat and flow, tests, architecture and decisions.",
      type: "website",
      data: [crumbs(["Patina", "/"], ["All pages", "/wiki/"])],
    },
    `<main id="main" class="home"><h1>All pages</h1><p class="lede">Everything that is written about Patina, in the order in which most people need it.</p>${wikiGroups().replace(/(<\/?)h3>/g, "$1h2>")}</main>`,
  );
  await put(
    "404.html",
    {
      path: "/404.html",
      title: "Page not found · Patina",
      description: "This page doesn't exist.",
      data: [],
      hidden: true,
    },
    `<main id="main" class="home"><p class="badge fail">✕ Fail</p><h1>Single body: 0 pieces</h1><p class="lede">There is no part at this address. It may have moved, or it was never printed. <a href="${BASE}/wiki/">See all pages</a>, or go to <a href="${BASE}/">the start</a>.</p></main>`,
  );

  const newest = [...dates.values()].sort().at(-1) as string;
  const addresses = [["/", newest], ["/wiki/", newest], ...dates];
  await write(
    "sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${addresses.map(([path, date]) => `<url><loc>${SITE}${path}</loc><lastmod>${date}</lastmod></url>`).join("\n")}\n</urlset>\n`,
  );
  await write("llms.txt", llms(release));
  // For a program that wants everything at once. What only concerns people who change Patina stays out.
  const useful = pages.filter(
    (it) =>
      groups.slice(0, 3).some((group) => group.pages.includes(it)) ||
      ["agent", "requirements", "mcp"].includes(it.slug),
  );
  await write(
    "llms-full.txt",
    `${llms(release).split("\n## ")[0]}\n${useful.map((it) => `<!-- ${SITE}/${it.slug}/ -->\n\n${rendered.get(it)?.markdown.trim()}\n`).join("\n---\n\n")}`,
  );
  return { pages: pages.length + 2, out };
}

function document(page: Page, it: Rendered, date: string): string {
  const index = pages.indexOf(page);
  const group = groups.find((one) => one.pages.includes(page)) as (typeof groups)[number];
  const near = (other: Page | undefined, word: string) =>
    other
      ? `<a rel="${word === "Next" ? "next" : "prev"}" href="${BASE}/${other.slug}/"><span>${word}</span>${other.name}</a>`
      : "<span></span>";
  const contents = it.headings.filter((heading) => heading.level <= 3);
  const list = contents.map(
    (heading) =>
      `<li class="level-${heading.level}"><a href="#${heading.id}">${heading.text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</a></li>`,
  );
  const head: Head = {
    path: `/${page.slug}/`,
    title: `${page.title} · Patina`,
    description: page.description,
    markdown: `${BASE}/${page.slug}/index.md`,
    data: [
      {
        "@context": "https://schema.org",
        "@type": "TechArticle",
        headline: page.title,
        description: page.description,
        url: `${SITE}/${page.slug}/`,
        image: `${SITE}/share.jpg`,
        dateModified: date,
        inLanguage: "en-GB",
        license: "https://www.apache.org/licenses/LICENSE-2.0",
        author: publisher,
        publisher,
      },
      crumbs(["Patina", "/"], ["All pages", "/wiki/"], [page.name, `/${page.slug}/`]),
    ],
  };
  return layout(
    head,
    `<div class="page">
<main id="main">
<article>
<p class="crumbs"><a href="${BASE}/wiki/">${group.name}</a></p>
<h1 id="${it.id}">${it.h1.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</h1>
<p class="lede">${page.description}</p>
<p class="small">Updated <time datetime="${date}">${readable(date)}</time> · ${Math.max(1, Math.round(it.words / 220))} min to read · <a href="${REPO}/blob/main/${page.file}">Source</a> · <a href="${BASE}/${page.slug}/index.md">Markdown</a></p>
${list.length > 2 ? `<details class="contents"><summary>On this page</summary><ul>${list.join("")}</ul></details>` : ""}
${it.html}
</article>
<nav class="near" aria-label="Nearby pages">${near(pages[index - 1], "Previous")}${near(pages[index + 1], "Next")}</nav>
</main>
<nav class="side" aria-label="All pages">${sideList(page.slug)}</nav>
<nav class="toc" aria-label="On this page">${list.length > 2 ? `<h2>On this page</h2><ul>${list.join("")}</ul>` : ""}</nav>
</div>`,
  );
}

/** A short map of the site for AI assistants, in the format of llmstxt.org. */
function llms(release: Release | undefined): string {
  const version = release
    ? `The newest release is ${release.version}${release.prerelease ? ", a beta" : ""}: ${release.url}`
    : `No installer has been published yet. Releases will be at ${REPO}/releases`;
  return `# Patina

> ${SUMMARY}

Code decides whether a part passes, never an AI model. A result is pass, fail or inconclusive, and a doubtful one is always inconclusive. Results for heat, heat exchangers and pressure drop are always inconclusive for now. No printed part has been measured yet. Results are engineering estimates, not certification.

- ${version}
- Source, under Apache-2.0: ${REPO}
- All pages below in one file: ${SITE}/llms-full.txt
${groups.map((group) => `\n## ${group.name}\n\n${group.pages.map((it) => `- [${it.name}](${SITE}/${it.slug}/index.md): ${it.description}`).join("\n")}\n`).join("")}`;
}

if (import.meta.main) {
  const at = process.argv.indexOf("--releases");
  const file = at > 0 ? process.argv[at + 1] : undefined;
  const release = file ? newestRelease(await Bun.file(file).json()) : undefined;
  if (!release) console.log("There is no release to link to, so the site says that none is published.");
  const made = await build(join(root, "dist", "site"), release);
  console.log(`${made.pages} pages in ${made.out}${release ? `, with downloads of ${release.version}` : ""}`);
}
