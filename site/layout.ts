// What every page has around its text: the head that search engines read, the top bar and the foot.
import { icon } from "./icons.ts";
import { groups, pages } from "./pages.ts";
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
  const link = (slug: string, name: string) =>
    `<a href="${BASE}/${slug}/"${here(`/${slug}/`)}>${icon(pages.find((it) => it.slug === slug)?.icon ?? "map")}${name}</a>`;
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
<meta property="og:image:height" content="705">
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
<script src="${BASE}/site.js" defer></script>
<script type="module" src="${BASE}/find.js"></script>${head.script ? `\n<script type="module" src="${BASE}/${head.script}"></script>` : ""}
</head>
<body>
<a class="skip" href="#main">Skip to the text</a>
<header class="bar">
<button class="menu" type="button" popovertarget="menu">${icon("menu")}Menu</button>
<a class="brand" href="${BASE}/"><img src="${BASE}/logo.svg" width="26" height="26" alt="">Patina</a>
<nav aria-label="Main">${link("tour", "Tour")}${link("guide", "Guide")}${link("simulation", "Simulation")}${link("heat", "Heat and flow")}${link("tests", "Tests")}${link("wiki", "All pages")}<a href="${REPO}">${icon("code-xml")}GitHub</a></nav>
<button class="find" type="button" data-search aria-label="Search" aria-keyshortcuts="/ Control+K Meta+K">${icon("search")}<span>Search</span><kbd>/</kbd></button>
</header>
${drawer(head.path)}
${body}
${finding}
<footer class="foot">
<p>Patina is open source under <a href="${REPO}/blob/main/LICENSE">Apache-2.0</a>, and built on <a href="https://picogk.org">PicoGK</a>. It helps with checking a design. It doesn't certify one.</p>
<p>These pages are made from the <a href="${REPO}/tree/main/docs">documents in the repository</a>. They set no cookies and load nothing from other sites.</p>
</footer>
</body>
</html>
`;
}

/** What the search window offers before anything is typed. */
const HINTS = ["safety factor", "leaks between fluids", "pressure drop", "install on Windows", "trapped powder"];

/** The search window, and the bar that goes through the matches on a page. find.js fills them. Without it neither shows. */
const finding = `<dialog class="search" id="search" aria-label="Search">
<div>
<p class="field">${icon("search")}<input type="text" role="combobox" aria-expanded="true" aria-controls="hits" aria-autocomplete="list" aria-label="Search all pages" placeholder="Search every page" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go"><button type="button" data-does="close" aria-label="Close">${icon("x")}</button></p>
<p class="scopes" hidden><button type="button" data-scope="all" aria-pressed="true">${icon("map")}All pages</button><button type="button" data-scope="page" aria-pressed="false">${icon("file-text")}This page</button></p>
<p class="status" role="status"></p>
<div class="hints"><p>Try one of these, or a word from a result that you got.</p>${HINTS.map((it) => `<button type="button" data-try="${it}">${icon("search")}${it}</button>`).join("")}</div>
<div class="hits" id="hits" role="listbox" aria-label="Results"></div>
<p class="keys" aria-hidden="true"><span><kbd>↑</kbd> <kbd>↓</kbd> to choose</span><span><kbd>Enter</kbd> to open</span><span><kbd>Esc</kbd> to close</span></p>
</div>
</dialog>
<div class="found" id="found" role="group" aria-label="Matches on this page" hidden>${icon("search")}<span data-is="query"></span><span data-is="count" role="status"></span><button type="button" data-does="previous" aria-label="Previous match">${icon("chevron-up")}</button><button type="button" data-does="next" aria-label="Next match">${icon("chevron-down")}</button><button type="button" data-does="stop" aria-label="Stop marking matches">${icon("x")}</button></div>`;

/**
 * The menu for small screens: every page, with each group in a list that opens. The browser opens and closes it by itself,
 * so it works without JavaScript too.
 */
function drawer(path: string): string {
  const current = (it: string) => (path === it ? ' aria-current="page"' : "");
  const lists = groups.map((group) => {
    const isHere = group.pages.some((it) => path === `/${it.slug}/`);
    const links = group.pages.map(
      (it) => `<li><a href="${BASE}/${it.slug}/"${current(`/${it.slug}/`)}>${icon(it.icon)}${it.name}</a></li>`,
    );
    return `<details class="${group.tone}" name="menu"${isHere ? " open" : ""}><summary><span>${icon(group.icon)}${group.name}</span></summary><ul>${links.join("")}</ul></details>`;
  });
  return `<nav class="drawer" id="menu" popover aria-label="Menu">
<p><a class="brand" href="${BASE}/"${current("/")}><img src="${BASE}/logo.svg" width="26" height="26" alt="">Patina</a><button class="menu" type="button" popovertarget="menu" popovertargetaction="hide">${icon("x")}Close</button></p>
${lists.join("\n")}
<a href="${BASE}/#install">${icon("download")}Download</a>
<a href="${BASE}/wiki/"${current("/wiki/")}>${icon("map")}All pages</a>
<a href="${REPO}">${icon("code-xml")}GitHub</a>
</nav>`;
}

export const sideList = (current: string) =>
  groups
    .map(
      (group) =>
        `<h2 class="${group.tone}">${icon(group.icon)}${group.name}</h2><ul class="${group.tone}">${group.pages
          .map(
            (it) =>
              `<li><a href="${BASE}/${it.slug}/"${it.slug === current ? ' aria-current="page"' : ""}>${icon(it.icon)}${it.name}</a></li>`,
          )
          .join("")}</ul>`,
    )
    .join("");
