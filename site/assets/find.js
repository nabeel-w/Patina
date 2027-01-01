// The search window, and the bar that goes from one match to the next on a page. What is typed stays in this browser.
import { excerpt, marks, prepare, search } from "./search.js";

const base = new URL(".", import.meta.url).pathname;
const here = location.pathname.slice(base.length - 1);
const KEPT = "patina-found";
const PAGES = 8;
const IN_EACH = 4;
const IN_ONE = 40;

const make = (tag, attributes = {}, ...inside) => {
  const it = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) it.setAttribute(name, value);
  it.append(...inside);
  return it;
};
const iconOf = (name) => {
  const it = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  it.setAttribute("class", "icon");
  it.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `${base}icons.svg#${name}`);
  it.append(use);
  return it;
};
const count = (number, word) => `${number} ${word}${number === 1 ? "" : "s"}`;

/* The matches on this page */
const article = document.querySelector("article");
const bar = document.querySelector("#found");
const say = bar.querySelector("[data-is=count]");
let stops = [];
let at = 0;

/** The parts of the page that have the most of the words: a paragraph with both comes before two with one each. */
function collect(words) {
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  const blocks = new Map();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const block = node.parentElement.closest("p, li, tr, pre, h1, h2, h3, h4, h5, h6, figcaption");
    if (!block || block.closest("svg, .contents, .small")) continue;
    for (const { from, to, word } of marks(node.data, words)) {
      const range = new Range();
      range.setStart(node, from);
      range.setEnd(node, to);
      const it = blocks.get(block) ?? { block, ranges: [], words: new Set() };
      it.ranges.push(range);
      it.words.add(word);
      blocks.set(block, it);
    }
  }
  const all = [...blocks.values()];
  const most = Math.max(0, ...all.map((it) => it.words.size));
  return all.filter((it) => it.words.size === most);
}

function show(next, move = true) {
  at = (next + stops.length) % stops.length;
  const stop = stops[at];
  say.textContent = `${at + 1} of ${stops.length}`;
  if (globalThis.CSS?.highlights && globalThis.Highlight) {
    CSS.highlights.set("found", new Highlight(...stops.flatMap((it) => it.ranges)));
    const now = new Highlight(...stop.ranges);
    now.priority = 1;
    CSS.highlights.set("found-now", now);
  }
  for (const it of stops) it.block.classList.toggle("found-here", it === stop);
  if (move) stop.block.scrollIntoView({ block: "center" });
}

function stopFinding() {
  bar.hidden = true;
  for (const it of stops) it.block.classList.remove("found-here");
  stops = [];
  globalThis.CSS?.highlights?.delete("found");
  globalThis.CSS?.highlights?.delete("found-now");
}

/** Marks the words on this page, and goes to the first match in or after the heading that was picked. */
function startFinding({ words, query }) {
  if (!article) return;
  stopFinding();
  stops = collect(words);
  if (stops.length === 0) return;
  const heading = document.getElementById(decodeURIComponent(location.hash.slice(1)));
  const after = heading
    ? stops.findIndex(
        ({ block }) =>
          block === heading || heading.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING,
      )
    : 0;
  bar.querySelector("[data-is=query]").textContent = query;
  bar.hidden = false;
  // The heading itself is in view already, with the text below it.
  show(Math.max(0, after), stops[Math.max(0, after)].block !== heading);
}
bar.addEventListener("click", (event) => {
  const does = event.target.closest("button")?.dataset.does;
  if (does === "next") show(at + 1);
  if (does === "previous") show(at - 1);
  if (does === "stop") stopFinding();
});

/* The search window */
const box = document.querySelector("#search");
const field = box.querySelector("input");
const list = box.querySelector("[role=listbox]");
const status = box.querySelector("[role=status]");
const hints = box.querySelector(".hints");
const scopes = [...box.querySelectorAll("[data-scope]")];
let index;
let loading;
let found;
let scope = "all";
let active = -1;

/** The text of every page, which is only loaded once somebody means to search. */
function load() {
  loading ??= fetch(`${base}search.json`)
    .then((answer) => {
      if (!answer.ok) throw new Error(`The search answered ${answer.status}.`);
      return answer.json();
    })
    .then((library) => {
      index = prepare(library);
      const isKnown = article && library.places.some((it) => it.path === here);
      box.querySelector(".scopes").hidden = !isKnown;
    })
    .catch((problem) => {
      loading = undefined;
      throw problem;
    });
  return loading;
}

const options = () => [...list.querySelectorAll("[role=option]")];
function activate(next, scroll = true) {
  const all = options();
  active = all.length === 0 ? -1 : (next + all.length) % all.length;
  for (const [place, it] of all.entries()) it.setAttribute("aria-selected", String(place === active));
  if (active < 0) return field.removeAttribute("aria-activedescendant");
  field.setAttribute("aria-activedescendant", all[active].id);
  if (scroll) all[active].scrollIntoView({ block: "nearest" });
}

const marked = (text, words, most) =>
  excerpt(text, words, most).map((it) => (it.marked ? make("mark", {}, it.text) : it.text));

function update() {
  const query = field.value.trim();
  hints.hidden = query !== "";
  list.replaceChildren();
  activate(-1);
  status.textContent = "";
  if (!query) return;
  if (!index) {
    status.textContent = "Loading the pages…";
    return;
  }
  const { places } = index.library;
  const only = scope === "page" ? places.findIndex((it) => it.path === here) : undefined;
  found = search(index, query, only);
  const groups = new Map();
  for (const { section } of found.hits) {
    if (!groups.has(section.place)) groups.set(section.place, []);
    groups.get(section.place).push(section);
  }
  let number = 0;
  for (const [place, sections] of [...groups].slice(0, PAGES)) {
    const page = places[place];
    const title = make("p", { class: `page-name ${page.tone}`, id: `in-${place}` }, iconOf(page.icon), page.name);
    title.append(make("span", {}, page.group));
    const group = make("div", { role: "group", "aria-labelledby": `in-${place}` }, title);
    const shown = sections.slice(0, only === undefined ? IN_EACH : IN_ONE);
    for (const section of shown) {
      const link = make("a", {
        role: "option",
        id: `hit-${number++}`,
        tabindex: "-1",
        href: `${base.slice(0, -1)}${page.path}#${section.id}`,
      });
      link.append(make("strong", {}, ...marked(section.heading, found.words, 200)));
      link.append(make("span", {}, ...marked(section.text, found.words)));
      group.append(link);
    }
    const more = sections.length - shown.length;
    if (more > 0) group.append(make("p", { class: "more" }, `${count(more, "more place")} on this page`));
    list.append(group);
  }
  status.textContent = summary(query, groups.size, only !== undefined);
  activate(0, false);
  list.scrollTop = 0;
}

function summary(query, pages, isOne) {
  const total = found.hits.length;
  if (total === 0)
    return isOne
      ? `Nothing on this page fits “${query}”. Try all pages.`
      : `Nothing fits “${query}”. Try fewer or shorter words.`;
  const where = isOne ? "on this page" : `on ${count(pages, "page")}`;
  const few = pages > PAGES ? `, the best ${PAGES} pages are shown` : "";
  const notes = found.corrected.map(([typed]) => `No page has “${typed}”, so these have a word like it. `);
  if (found.partly) notes.push("No place has all of these words, so these have some of them. ");
  return `${notes.join("")}${count(total, "place")} ${where}${few}.`;
}

/** Shows what fits now, and again once the pages are there. It leaves the field alone, in which somebody may be typing. */
function refresh() {
  update();
  if (index) return;
  load().then(update, () => {
    status.textContent = "The search couldn't be loaded. Check your connection, then type again.";
  });
}

function open() {
  document.querySelector("#menu")?.hidePopover?.();
  if (!box.open) box.showModal();
  field.select();
  refresh();
}

for (const it of document.querySelectorAll("[data-search]")) {
  it.addEventListener("click", () => open());
  it.addEventListener("pointerenter", () => load().catch(() => {}), { once: true });
}
document.addEventListener("keydown", (event) => {
  const isTyping = event.target.closest?.("input:not([type=range]), textarea, select, [contenteditable]");
  const isKey = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k";
  const isSlash = event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !isTyping;
  if (isKey || isSlash) {
    event.preventDefault();
    open();
  } else if (event.key === "Escape" && !bar.hidden && !box.open) stopFinding();
});
field.addEventListener("input", refresh);
box.addEventListener("keydown", (event) => {
  if (event.target !== field || event.isComposing) return;
  if (event.key === "ArrowDown") activate(active + 1);
  else if (event.key === "ArrowUp") activate(active - 1);
  else if (event.key === "Enter") options()[active]?.click();
  else return;
  event.preventDefault();
});
box.addEventListener("click", (event) => {
  // Beside the window, on what it covers.
  if (event.target === box || event.target.closest("[data-does=close]")) return box.close();
  const hint = event.target.closest("[data-try]");
  if (hint) {
    field.value = hint.dataset.try;
    field.focus();
    return refresh();
  }
  const wanted = event.target.closest("[data-scope]");
  if (wanted) {
    scope = wanted.dataset.scope;
    for (const it of scopes) it.setAttribute("aria-pressed", String(it === wanted));
    field.focus();
    return refresh();
  }
  const link = event.target.closest("[role=option]");
  if (!link) return;
  const kept = { path: new URL(link.href).pathname, words: found.words, query: field.value.trim() };
  if (event.ctrlKey || event.metaKey || event.shiftKey) return;
  // With something like ?from=mail in the address, the browser loads the page again.
  if (kept.path === location.pathname && !location.search) {
    box.close();
    // After the browser went to the heading.
    setTimeout(() => startFinding(kept));
    return;
  }
  try {
    sessionStorage.setItem(KEPT, JSON.stringify(kept));
  } catch {
    // Without storage the page still opens at the right heading.
  }
});

try {
  const kept = JSON.parse(sessionStorage.getItem(KEPT));
  sessionStorage.removeItem(KEPT);
  if (kept?.path === location.pathname) startFinding(kept);
} catch {
  // Nothing was kept.
}
