// The first page. Its numbers are read from the documents when the site is built, so that they can't differ from them.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { STOPS } from "../apps/desktop/src/lib/inferno.ts";
import { type Icon, icon } from "./icons.ts";
import { groups } from "./pages.ts";
import { BASE, REPO, root, toHtml } from "./paths.ts";
import type { Release } from "./release.ts";
import { type Picture, resolveLink, slugOf } from "./render.ts";
import type { Material } from "./strip.ts";

/** Questions that people ask a search engine or an assistant. Each answer has to be true by itself. */
export const questions: [string, string][] = [
  [
    "What is Patina?",
    "Patina is a free, open-source workbench for designing 3D-printed parts with AI. You describe a part, an AI agent writes a PicoGK model in C#, and ordinary code checks the finished geometry against requirements that you approved. It runs on macOS, Windows and Linux.",
  ],
  [
    "Who decides whether a part passes?",
    "Code does, never an AI model. An agent can propose requirements, but only you can approve them, and it has no tool to mark a part as passed. If Patina can't be sure of a result, it says inconclusive.",
  ],
  [
    "Can Patina simulate stress, heat and flow?",
    "Yes. It solves for stress, movement, vibration, buckling and temperature directly on the part's voxels, works out heat exchangers with measured channels and published formulas, and follows the flow and its heat through one repeat of a lattice. Stress, movement and the lowest frequency can pass. Buckling can only fail for now, and heat and flow results are always inconclusive for now.",
  ],
  [
    "How accurate is the simulation?",
    "Every solver is compared with known answers, and the errors are published, misses included. With enough voxels, stress in a cantilever, a plate with a hole and a thick pipe is within the limits of 5% and 10% that were set before the first result. No printed part has been measured yet.",
  ],
  [
    "Which AI models does it work with?",
    "Your own Claude Code, a ChatGPT plan, API keys for Anthropic, OpenAI, Amazon Bedrock, OpenRouter and Vercel AI Gateway, other agents such as Codex and GitHub Copilot CLI, and local models through Ollama. Patina's checks work without any AI model.",
  ],
  [
    "What does Patina cost, and what does it send?",
    "Patina is free under the Apache-2.0 licence, needs no account and sends nothing about you to anyone. If you connect a cloud AI model, its provider gets what you write and what the tools show it, and may charge you.",
  ],
  [
    "Can I trust Patina for a part that keeps people safe?",
    "Not by itself. Its results are engineering estimates, not certification. Have a qualified engineer review and physically test any part whose failure could hurt someone.",
  ],
];

/** What the puzzle's strip is made of: the values that Patina's own checks use. */
export function material(id: string): Material {
  type Value = { value: number };
  const list = Bun.YAML.parse(
    readFileSync(join(root, "worker/src/Patina.Checks/Materials/materials.yaml"), "utf8"),
  ) as {
    materials: { id: string; name: string; properties: Record<string, Value> }[];
  };
  const found = list.materials.find((it) => it.id === id);
  const value = (name: string) => {
    const it = found?.properties[name]?.value;
    if (it === undefined) throw new Error(`The material list has no ${name} for ${id}.`);
    return it;
  };
  return {
    name: found?.name ?? id,
    densityGPerCm3: value("density"),
    stiffnessGpa: value("youngs_modulus"),
    yieldMpa: value("yield_strength"),
  };
}

/** The plate with a hole at each voxel size, from the table of known answers. */
export function holeRows(): { voxels: number; off: string; apart: number }[] {
  const document = readFileSync(join(root, "docs/simulation.md"), "utf8");
  const rows = [
    ...document.matchAll(/^\| Plate with a hole, highest stress \| (\d+)[^|]*\| ([^|]+) \| ([\d.]+)% \|/gm),
  ].map((it) => ({ voxels: Number(it[1]), off: it[2] as string, apart: Number(it[3]) }));
  if (rows.length < 2) throw new Error("docs/simulation.md has no rows for the plate with a hole.");
  return rows;
}

/** Chosen rows of a table in a document, by what their first cells say. */
function readTable(file: string, heading: string, wanted?: string[]) {
  const after = readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n").split(`\n${heading}\n`)[1];
  const table = after?.split("\n").slice(after.split("\n").findIndex((it) => it.startsWith("|")));
  const end = table?.findIndex((it) => !it.startsWith("|")) ?? 0;
  const [head, line, ...rows] = table?.slice(0, end) ?? [];
  if (!head || !line || rows.length === 0) throw new Error(`${file} has no table under "${heading}".`);
  const chosen = wanted?.map((start) => {
    const row = rows.find((it) => it.startsWith(`| ${start} |`));
    if (!row) throw new Error(`The table under "${heading}" in ${file} has no row "${start}".`);
    return row;
  });
  return { head, line, rows: chosen ?? rows };
}

export function rowsOf(file: string, heading: string, wanted?: string[]): string {
  const { head, line, rows } = readTable(file, heading, wanted);
  const html = Bun.markdown.html([head, line, ...rows].join("\n"));
  const linked = new HTMLRewriter()
    .on("a[href]", {
      element: (it) => void it.setAttribute("href", resolveLink(file, it.getAttribute("href") as string)),
    })
    .transform(html);
  return `<div class="scroll" role="region" aria-label="Table" tabindex="0">${linked}</div>`;
}

/** Some of the validation cases, shown as a chart and as a table. */
const CASES = [
  "Cantilever, movement | 8",
  "Plate with a hole, highest stress | 16",
  "Plate with a hole, highest stress | 64",
  "Thick cylinder, highest stress | 64",
  "Flat wall, temperature | 16",
  "Warm cylinder, highest stress | 8 through the wall",
  "Warm cylinder, highest stress | 64",
];

export type Share = { name: string; voxels: number; off: number; said: string; limit: number };
/** How much of the error that is allowed each case uses, from the table of known answers. */
export function shares(): Share[] {
  return readTable("docs/simulation.md", "## Validation cases", CASES).rows.map((row) => {
    const [name = "", voxels = "", off = "", , limit = ""] = row
      .split("|")
      .slice(1)
      .map((it) => it.trim());
    const number = (text: string) => Number(/[\d.]+/.exec(text)?.[0]);
    const it = { name, voxels: number(voxels), off: number(off), said: off, limit: number(limit) };
    if (![it.voxels, it.off, it.limit].every(Number.isFinite)) throw new Error(`This row can't be drawn: ${row}`);
    return it;
  });
}

function chart(): string {
  const all = shares();
  // Room for the largest, in whole limits.
  const end = Math.ceil(Math.max(1, ...all.map((it) => it.off / it.limit)));
  const rows = all.map((it) => {
    const isOver = it.off > it.limit;
    const wide = Math.max(0.4, (100 * it.off) / it.limit / end);
    return `<li><span>${it.name}<small>${it.voxels} voxels</small></span><span class="track"><span class="${isOver ? "over" : "within"}" style="width:${wide.toFixed(1)}%"></span></span><span class="value">${it.said}<small>${isOver ? "✕ Over" : "Within"} ${it.limit}%</small></span></li>`;
  });
  return `<figure class="errors" style="--limit:${(100 / end).toFixed(2)}%">
<figcaption><strong>How much of the allowed error was used</strong> The line is the limit.</figcaption>
<ul>${rows.join("")}</ul>
</figure>`;
}

/** Numbers that are counted when the site is built. The last is as true as the list of what nobody has shown yet. */
function counts(): string {
  const tests = readFileSync(join(root, "docs/testing.md"), "utf8").matchAll(
    /`[\w./-]+(?:\.(?:test|e2e)\.(?:ts|tsx|mjs)|Tests\.cs|\.rs)`/g,
  );
  // Each name once, so that this is never more than there are.
  const files = Math.floor(new Set([...tests].map((it) => it[0])).size / 10) * 10;
  const answers = readTable("docs/simulation.md", "## Validation cases").rows.length;
  const problems = readdirSync(join(root, "bench/problems"), { withFileTypes: true }).filter((it) => it.isDirectory());
  const all: [Icon, string, string, string][] = [
    ["flask-conical", `${files}+`, "files of tests", "tests"],
    ["target", `${answers}`, "simulated answers beside an exact one", "simulation"],
    ["trophy", `${problems.length}`, "design problems for AI models", "benchmark/problems"],
    ["printer", "0", "printed parts measured so far", "status"],
  ];
  return `<ul class="counts">${all.map(([name, number, words, slug]) => `<li><a href="${BASE}/${slug}/">${icon(name)}<strong>${number}</strong><span>${words}</span></a></li>`).join("")}</ul>`;
}

/** Who does what, which is what makes a result worth something. */
const STEPS: [who: "You" | "Agent" | "Code", icon: Icon, name: string, words: string][] = [
  ["You", "messages-square", "Describe", "Say what the part is for, in your own words."],
  ["Agent", "file-sliders", "Propose", "It suggests limits that can be measured."],
  ["You", "user-check", "Approve", "Only you can agree to a limit, or change one."],
  ["Agent", "code-xml", "Model", "It writes the part as a PicoGK program."],
  ["Code", "calculator", "Measure", "The finished part is built, measured and simulated."],
  ["Code", "scale", "Decide", "Each limit gets pass, fail or inconclusive."],
];
const TONES = { You: "copper", Agent: "mallow", Code: "cobalt" };
const steps = () => `<section>
<h2>Who does what</h2>
<p>An AI model never marks its own work. You set the limits, an agent designs, and code decides.</p>
<ol class="steps">${STEPS.map(([who, name, title, words]) => `<li class="${TONES[who]}"><span class="who">${icon(name)}${who}</span><strong>${title}</strong><span>${words}</span></li>`).join("")}</ol>
<p class="small">If a limit isn't met, the agent reads the result, changes the model, and the part is built and measured again.</p>
</section>`;

const page = (slug: string, name: string) => `<a href="${BASE}/${slug}/">${name}</a>`;

export function home(release: Release | undefined, pictures: Map<string, Picture>): string {
  const figure = (file: string, alt: string, caption: string, sizes: string, first = false) => {
    const it = pictures.get(file);
    if (!it) throw new Error(`The first page shows ${file}, which the site doesn't copy.`);
    return `<figure><a href="${it.large}"><img src="${it.large}" srcset="${it.small} 800w, ${it.large} ${it.width}w" sizes="${sizes}" width="${it.width}" height="${it.height}" alt="${alt}"${first ? ' fetchpriority="high"' : ' loading="lazy"'}></a><figcaption>${caption}</figcaption></figure>`;
  };
  const half = "(min-width: 800px) 560px, 100vw";
  const full = "(min-width: 1180px) 1140px, 100vw";
  return `<main id="main" class="home">
<section class="hero">
<h1>Describe a part. Get geometry that has been checked.</h1>
<p class="lede">Patina is an open-source AI workbench for 3D-printed parts. An agent writes the model, and ordinary code builds it, measures it, simulates it and compares it with the requirements that you approved.</p>
${downloads(release)}
${figure("docs/assets/window.png", "Patina's window: a conversation with an agent on the left, a lattice bracket green with patina in the centre, its four passed requirements on the right, and its saved versions below", "A shelf bracket that an agent made lighter, and that passed its four checks, on macOS. Whether it holds the shelf isn't checked here, and the window says so.", "(min-width: 1180px) 1140px, (max-width: 640px) 200vw, 100vw", true)}
<p>${page("tour", "Take the tour in pictures")}, from the first approval to a finished part.</p>
</section>

${counts()}

${steps()}

${puzzle()}

<section>
<h2>An honest answer about every requirement</h2>
<p>Each requirement gets one of three results, decided by code and never by an AI model.</p>
<dl class="results">
<div class="pass"><dt><span aria-hidden="true">✓</span> Pass</dt><dd>The finished part meets your limit, and the number can be trusted.</dd></div>
<div class="fail"><dt><span aria-hidden="true">✕</span> Fail</dt><dd>It doesn't. Patina says by how much, and where on the part.</dd></div>
<div class="doubt"><dt><span aria-hidden="true">?</span> Inconclusive</dt><dd>Patina can't be sure, and says why and what would settle it.</dd></div>
</dl>
<div class="pair">
${figure("site/screens/review-windows.png", "The review of a change that an agent suggested: three stricter limits, and Skip, Reject and Approve", "An agent can only suggest a requirement. You approve it, in this review.", half)}
${figure("site/screens/inconclusive-windows.png", "The example bracket: mass, size and single body passed, and the safety factor is inconclusive", "Three passed and one is open: the safety factor can't be trusted beside the screw holes.", half)}
${figure("docs/assets/window-failed.webp", "A print test with a thin rib marked in red: its thinnest wall is 0.298 mm and has to be at least 1 mm", "A fail says where. One press turns the part to the rib that is too thin.", half)}
${figure("docs/assets/window-passed.webp", "A saved shelf, green with patina, with 4 of 4 requirements passed", "A saved version that meets every requirement gets its patina.", half)}
</div>
</section>

<section>
<h2 class="cobalt">${icon("file-sliders")}Change it yourself, without any AI</h2>
<p>The sizes in a model become sliders. Patina builds and checks the part again when you move one. It can also look for lighter sizes, or compare several shapes for the same job, all on your own computer.</p>
<div class="pair">
${figure("docs/assets/window-sizes.webp", "A bracket cut open to show the lattice inside, with sliders for the plate, the screw hole and the lattice", "Four sliders, and the bracket cut open.", half)}
${figure("docs/assets/window-shapes.webp", "Estimates for 150 designs of four shapes, by mass and movement, with one of them chosen and shown", "150 designs of four shapes, three of them written by agents. The points are estimates, never results.", half)}
</div>
</section>

<section class="split">
<div>
<h2 class="cobalt">${icon("activity")}Simulation on the part's own voxels</h2>
<p>Patina solves for stress, movement, vibration and buckling without a mesh to prepare, at two voxel sizes. If the two disagree, or the highest stress is at a sharp corner, the result is inconclusive.</p>
<p>These are some of its errors against known answers. A limit is set before the first result and never raised. ${page("simulation", "How the simulation works, with every row")}.</p>
</div>
${figure("docs/assets/window-stress.png", "A strip held at one end, coloured by stress from dark at the free end to bright at the held one, with its scale to 46 MPa", "Stress in a strip that is held at one end.", half)}
${voxels()}
<div class="whole">${chart()}
<details class="numbers"><summary>The same numbers as a table</summary>${rowsOf("docs/simulation.md", "## Validation cases", CASES)}</details></div>
</section>

<section>
<h2 class="cobalt">${icon("thermometer")}Heat and flow, with the misses</h2>
<p>Patina finds how hot a part gets, the stress that heat causes, how much heat goes from one fluid to another, and the pressure that each fluid loses. It measures the channels on the finished part, and follows the flow through a gyroid. <strong>These results are always inconclusive for now,</strong> and this table shows why. ${page("heat", "Heat and flow, from start to finish")}.</p>
<div class="pair">
${figure("docs/assets/window-temperature.webp", "A heat sink from below, coloured by temperature from 42 to 152 °C, brightest in the middle where the chip is", "A heat sink in steel above a chip of 25 W. 152 °C is too hot, and still only inconclusive.", half)}
${figure("docs/assets/window-exchanger.webp", "A heat exchanger cut open to show its fine channels, with no leaks, and pressure drops and heat transfer that are inconclusive", "The channels of a heat exchanger, measured on the finished part.", half)}
</div>
${rowsOf("docs/heat.md", "## How far off it is")}
</section>

<section>
<h2 class="cobalt">${icon("flask-conical")}Tested against answers that were known before</h2>
<p>The worst bug that Patina can have is a wrong pass, so most tests exist to prevent one. Every pull request runs all of them on macOS, Windows and Linux.</p>
<ul class="facts">
<li>${icon("calculator")}<strong>Solvers and formulas</strong> against textbooks, published measurements and exact solutions.</li>
<li>${icon("droplets")}<strong>Leaks:</strong> no hole of two voxels between two fluids ever passes.</li>
<li>${icon("lock")}<strong>The sandbox:</strong> attacks that work without it have to fail inside it.</li>
<li>${icon("bot")}<strong>Agents</strong> have no tool to approve a requirement or to mark a version as passed.</li>
</ul>
<p>${page("tests", "Every test file, and what it proves")}. ${page("verification", "Every check, its formula and its limits")}.</p>
</section>

<section>
<h2 class="mallow">${icon("bot")}Work with the agent you have</h2>
<div class="pair">
${figure("site/screens/claude-code-windows.png", "Claude Code in its own tab beside a mounting plate that passed four of four requirements", "Claude Code in Patina's window, on Windows. It is your own copy, with your own sign-in.", half)}
${figure("docs/assets/window-agents.webp", "Three agents at work on a shelf: one has kept its shape, one builds and one checks", "Three agents on one ChatGPT plan, each with an idea of its own for the same shelf.", half)}
</div>
<p>${page("agent", "Connect Claude Code, a ChatGPT plan, an API key or a local model")}. ${page("mcp", "Use Patina's tools from any agent over MCP")}.</p>
</section>

<section>
<h2 class="mallow">${icon("square-terminal")}Or stay in the terminal</h2>
<p>The terminal app opens the same projects. Talk to an agent there, or leave it open beside another one to see each result as it comes.</p>
${figure("docs/assets/terminal-chat.webp", "A conversation in the terminal: the agent changed sizes, Patina says that every requirement passed, and a stricter limit that the agent suggested waits for you", "The line beside the agent's words keeps them apart from Patina's. A real conversation on a ChatGPT plan, where the agent proposed a limit that its own design would fail. Only you can approve one.", full)}
<div class="pair">
${figure("docs/assets/window-part.png", "The part's own window: a bracket cut open to show its lattice, on a grid numbered in millimetres", "Ctrl+G opens the part in a window, to turn it and cut it open.", half)}
${figure("docs/assets/terminal-watch.webp", "Three results passed, and the safety factor is inconclusive with its reason", "Watching a project while another agent works.", half)}
</div>
</section>

<section id="install">
<h2 class="copper">${icon("download")}Install</h2>
${table(release)}
<p>Every file is signed. Your computer will warn you, because Patina has no paid Apple or Microsoft certificate yet. ${page("install", "Check the signature and get past the warning")}, or <a href="${REPO}#try-it">run Patina from source</a>.</p>
</section>

<section>
<h2 class="ash">${icon("eye-off")}What nobody has shown yet</h2>
<ul>
<li>No printed part has been measured, for strength, leaks, heat or size.</li>
<li>That AI models design well. One cloud model has run the ${page("benchmark", "benchmark")}, once, and solved 1 of the 14 problems that can be solved.</li>
<li>The app has been used by hand on one Mac and one Windows PC, and on Linux only by automatic tests.</li>
</ul>
<p>${page("status", "What works today, feature by feature")}.</p>
</section>

<section>
<h2 class="ash">${icon("messages-square")}Questions</h2>
${questions.map(([question, answer]) => `<h3 id="${slugOf(question)}">${question}</h3>\n<p>${answer}</p>`).join("\n")}
</section>

<section>
<h2 class="ash">${icon("map")}All pages</h2>
${wikiGroups()}
</section>
</main>`;
}

const data = (it: unknown) => toHtml(JSON.stringify(it));

function puzzle(): string {
  const metal = material("alsi10mg-lpbf-as-built");
  const slider = (name: string, label: string) =>
    `<label class="slider"><span>${label} <output data-is="${name}-value"></output></span><input type="range" data-is="${name}" min="1" max="30"></label>`;
  const row = (name: string, label: string) =>
    `<li data-is="${name}"><span class="badge"></span><span>${label}<span class="limit"></span></span><span class="value"></span></li>`;
  return `<section id="strip" class="play" data-material="${data(metal)}" hidden>
<h2>Your turn: make the part pass</h2>
<p>You are the agent now. Change the strip until all three checks pass. A part that passes gets its patina.</p>
<div class="board">
<div class="stage"><svg data-is="drawing" viewBox="0 0 490 290" role="img" aria-label="A metal strip, held by a wall at one end and bent by a weight at the other"></svg></div>
<div class="controls">
<h3 data-is="title" tabindex="-1"></h3>
<p data-is="story"></p>
${slider("width", "Width")}
${slider("thick", "Thickness")}
<ul class="checks">${row("mass", "Mass")}${row("move", "Movement")}${row("safety", "Safety factor")}</ul>
<p class="says" data-is="says" aria-live="polite"></p>
<p class="buttons"><button class="button main" type="button" data-is="next" hidden></button><button class="button" type="button" data-is="give-up">It can't be done</button></p>
</div>
</div>
<p class="small">Worked out in your browser with beam theory, for ${metal.name}, with the values in ${page("simulation", "Patina's material list")}. As in Patina, a simulated limit needs 10% to spare, or the result is inconclusive. Patina itself solves the real shape and has <a href="${BASE}/verification/#when-a-simulation-passes-or-fails">more rules</a>. The bend is drawn larger than it is.</p>
</section>`;
}

const voxels =
  () => `<div id="hole" class="play whole" data-rows="${data(holeRows())}" data-colours="${data(STOPS)}" hidden>
<h3>How small do voxels have to be?</h3>
<div class="board">
<div class="stage"><canvas data-is="drawing" width="640" height="640" role="img" aria-label="A plate with a hole that is pulled sideways, made of voxels and coloured by stress. The stress is highest above and below the hole."></canvas></div>
<div class="controls">
<p>A plate with a hole is pulled from both sides. Handbooks say that the stress beside the hole is three times the pull. With few voxels, the hole is a staircase and the peak gets lost.</p>
<label class="slider"><span>Voxels <output data-is="voxels"></output></span><input type="range" data-is="size" min="0" max="3" value="0"></label>
<ul class="checks"><li><span></span><span>Off by</span><span class="value" data-is="off"></span></li><li><span class="badge" data-is="trust"></span><span>Two voxel sizes differ by</span><span class="value" data-is="apart"></span></li></ul>
<p class="says" data-is="says" aria-live="polite"></p>
<p class="small">The numbers are Patina's own, from the table below. The picture is drawn from Kirsch's formula.</p>
</div>
</div>
</div>`;

const size = (megabytes: number) => `${megabytes} MB`;
const day = (date: string) =>
  new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function downloads(release: Release | undefined): string {
  const all = `<a href="${REPO}/releases">all releases</a>`;
  if (!release)
    return `<p class="buttons"><a class="button main" href="${BASE}/install/">${icon("download")}How to install Patina</a> <a class="button" href="${REPO}">${icon("code-xml")}Source on GitHub</a></p>
<p class="small">No installer has been published yet. The download links appear here with the first release. See ${all}.</p>`;
  const buttons = release.downloads
    .map(
      (it) =>
        `<a class="button" data-system="${it.system}" href="${it.url}">${icon("download")}Download for ${it.label}</a>`,
    )
    .join(" ");
  const beta = release.prerelease ? " This is a beta, so expect rough edges." : "";
  return `<p class="buttons">${buttons}</p>
<p class="small">Version ${release.version}, ${day(release.date)}.${beta} <a href="${release.url}">What changed</a>, and ${all}.</p>`;
}

function table(release: Release | undefined): string {
  if (!release)
    return `<p>No installer has been published yet. When one is, it will be on the <a href="${REPO}/releases">releases page</a> and here.</p>`;
  const rows = release.downloads.map(
    (it) =>
      `<tr><td>${it.label}</td><td><a href="${it.url}">${it.file}</a></td><td>${size(it.megabytes)}</td><td>${it.signature ? `<a href="${it.signature}">Signature</a>` : "None"}</td></tr>`,
  );
  return `<div class="scroll" role="region" aria-label="Downloads" tabindex="0"><table><thead><tr><th>System</th><th>File, version ${release.version}</th><th>Size</th><th>Signature</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

export const wikiGroups = () =>
  groups
    .map(
      (group) =>
        `<section class="group ${group.tone}"><h3>${icon(group.icon)}${group.name}</h3><p>${group.about}</p><ul>${group.pages
          .map((it) => `<li>${icon(it.icon)}${page(it.slug, it.name)}<span>${it.description}</span></li>`)
          .join("")}</ul></section>`,
    )
    .join("\n");
