// What every page has around its text: the head that search engines read, the top bar and the foot.
import { groups } from "./pages.ts";
import { BASE, REPO, SITE, toHtml } from "./paths.ts";

export type Head = {
  /** From the site's root, as in /simulation/. */
  path: string;
  title: string;
  description: string;
  type?: "website" | "article";
  data: object[];
  /** The Markdown copy of the page. */
  markdown?: string;
  hidden?: boolean;
  /** A module that only this page needs. */
  script?: string;
};

/** JSON inside a script element, where "<" could otherwise end it. */
const json = (it: object) => JSON.stringify(it).replaceAll("<", "\\u003c");

export function layout(head: Head, body: string): string {
  const url = `${SITE}${head.path}`;
  const title = toHtml(head.title);
  const description = toHtml(head.description);
  const here = (path: string) => (head.path === path ? ' aria-current="page"' : "");
  const link = (slug: string, name: string) => `<a href="${BASE}/${slug}/"${here(`/${slug}/`)}>${name}</a>`;
  const shown = head.hidden
    ? '<meta name="robots" content="noindex">'
    : `<link rel="canonical" href="${url}">
<meta name="robots" content="max-image-preview:large">
<meta property="og:type" content="${head.type ?? "article"}">
<meta property="og:site_name" content="Patina">
<meta property="og:locale" content="en_GB">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="${SITE}/share.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="682">
<meta property="og:image:alt" content="Patina's window with a lattice bracket that passed its four requirements">
<meta name="twitter:card" content="summary_large_image">`;
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
${shown}
<meta name="theme-color" content="#12100E">
<link rel="icon" href="${BASE}/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${BASE}/site.css">${head.markdown ? `\n<link rel="alternate" type="text/markdown" href="${head.markdown}">` : ""}
${head.data.map((it) => `<script type="application/ld+json">${json(it)}</script>`).join("\n")}
<script src="${BASE}/site.js" defer></script>${head.script ? `\n<script type="module" src="${BASE}/${head.script}"></script>` : ""}
</head>
<body>
<a class="skip" href="#main">Skip to the text</a>
<header class="bar">
<button class="menu" type="button" popovertarget="menu"><svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14"/></svg>Menu</button>
<a class="brand" href="${BASE}/"><img src="${BASE}/logo.svg" width="26" height="26" alt="">Patina</a>
<nav aria-label="Main">${link("guide", "Guide")}${link("simulation", "Simulation")}${link("heat", "Heat and flow")}${link("tests", "Tests")}${link("wiki", "All pages")}<a href="${REPO}">GitHub</a></nav>
</header>
${drawer(head.path)}
${body}
<footer class="foot">
<p>Patina is open source under <a href="${REPO}/blob/main/LICENSE">Apache-2.0</a>, and built on <a href="https://picogk.org">PicoGK</a>. It helps with checking a design. It doesn't certify one.</p>
<p>These pages are made from the <a href="${REPO}/tree/main/docs">documents in the repository</a>. They set no cookies and load nothing from other sites.</p>
</footer>
</body>
</html>
`;
}

/**
 * The menu for small screens: every page, with each group in a list that opens. The browser opens and closes it by itself,
 * so it works without JavaScript too.
 */
function drawer(path: string): string {
  const current = (it: string) => (path === it ? ' aria-current="page"' : "");
  const lists = groups.map((group) => {
    const isHere = group.pages.some((it) => path === `/${it.slug}/`);
    const links = group.pages.map(
      (it) => `<li><a href="${BASE}/${it.slug}/"${current(`/${it.slug}/`)}>${it.name}</a></li>`,
    );
    return `<details name="menu"${isHere ? " open" : ""}><summary>${group.name}</summary><ul>${links.join("")}</ul></details>`;
  });
  return `<nav class="drawer" id="menu" popover aria-label="Menu">
<p><a class="brand" href="${BASE}/"${current("/")}><img src="${BASE}/logo.svg" width="26" height="26" alt="">Patina</a><button class="menu" type="button" popovertarget="menu" popovertargetaction="hide">Close</button></p>
${lists.join("\n")}
<a href="${BASE}/#install">Download</a>
<a href="${BASE}/wiki/"${current("/wiki/")}>All pages</a>
<a href="${REPO}">GitHub</a>
</nav>`;
}

export const sideList = (current: string) =>
  groups
    .map(
      (group) =>
        `<h2>${group.name}</h2><ul>${group.pages
          .map(
            (it) =>
              `<li><a href="${BASE}/${it.slug}/"${it.slug === current ? ' aria-current="page"' : ""}>${it.name}</a></li>`,
          )
          .join("")}</ul>`,
    )
    .join("");
