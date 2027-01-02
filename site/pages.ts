// Which documents the website shows, and where. The text itself stays in the documents (#241).

import type { Icon } from "./icons.ts";

export type Page = {
  /** The address under the site, as in /simulation/. */
  slug: string;
  icon: Icon;
  /** The Markdown file, from the repository's folder. */
  file: string;
  /** Only this part of the file, by its heading. */
  section?: string;
  /** What the page is called in lists. Its heading comes from the file. */
  name: string;
  /** For search engines and link previews: what somebody would look for. */
  title: string;
  /** One or two sentences that answer what the page is about. At most 160 characters, or search engines cut them. */
  description: string;
};
/** What a group is mostly about, as on the first page: you, code or agents. Never a result's colour. */
export type Tone = "copper" | "cobalt" | "mallow" | "ash";
export type Group = { name: string; icon: Icon; tone: Tone; about: string; pages: Page[] };

export const groups: Group[] = [
  {
    name: "Start",
    icon: "rocket",
    tone: "copper",
    about: "Get Patina, make a first part and read its results.",
    pages: [
      {
        slug: "install",
        icon: "download",
        file: "docs/installing.md",
        name: "Installing",
        title: "Install Patina on macOS, Windows and Linux",
        description:
          "Download Patina for macOS on Apple Silicon, Windows x64 or Linux x64, check the signature, and get past the warning that your computer shows.",
      },
      {
        slug: "tour",
        icon: "app-window",
        file: "docs/tour.md",
        name: "A tour in pictures",
        title: "A tour of Patina in pictures: desktop and terminal",
        description:
          "Screenshots of Patina at work: approving requirements, results on the part, stress and heat in colour, versions side by side, and the terminal app.",
      },
      {
        slug: "guide",
        icon: "book-open",
        file: "docs/guide.md",
        name: "User guide",
        title: "User guide: from a description to a checked part",
        description:
          "Make a first bracket with Patina, read pass, fail and inconclusive results, and learn in plain words what each check can't tell you.",
      },
      {
        slug: "status",
        icon: "list-checks",
        file: "README.md",
        section: "What works today",
        name: "What works today",
        title: "What works in Patina today",
        description:
          "Every feature of Patina with its real status: what is built, on which systems it was tried, and what nobody has tested yet.",
      },
    ],
  },
  {
    name: "Examples",
    icon: "shapes",
    tone: "copper",
    about: "Five projects to open and change. Tests rebuild each one.",
    pages: [
      {
        slug: "examples/bracket",
        icon: "cuboid",
        file: "examples/bracket/README.md",
        name: "Shelf bracket",
        title: "Example: a shelf bracket with a gyroid lattice",
        description:
          "A PicoGK shelf bracket with a light lattice web, sliders and named regions, checked for mass, size and safety factor.",
      },
      {
        slug: "examples/heat-exchanger",
        icon: "waves-horizontal",
        file: "examples/heat-exchanger/README.md",
        name: "Heat exchanger",
        title: "Example: a microchannel heat exchanger",
        description:
          "Two streams of water in channels of 0.5 by 0.3 mm, like an exchanger that others measured: leaks, wall, pressure drop and heat.",
      },
      {
        slug: "examples/light-block",
        icon: "grid-3x3",
        file: "examples/light-block/README.md",
        name: "Light block",
        title: "Example: a lattice block for metal printing",
        description:
          "A block with a gyroid inside, lighter than a solid one, checked for its thinnest wall and for trapped powder.",
      },
      {
        slug: "examples/print-test",
        icon: "printer",
        file: "examples/print-test/README.md",
        name: "Print test",
        title: "Example: a test print for overhangs, bridges and walls",
        description:
          "A small plate with slopes, bridges, ledges, walls and gaps in steps, to find out what your own 3D printer can do.",
      },
      {
        slug: "examples/test-strip",
        icon: "ruler",
        file: "examples/test-strip/README.md",
        name: "Test strip",
        title: "Example: a cantilever strip to check by hand",
        description:
          "A strip held at one end, simple enough to compare Patina's simulated movement with beam theory on paper.",
      },
    ],
  },
  {
    name: "Engineering",
    icon: "calculator",
    tone: "cobalt",
    about: "How each number is found, how far off it is, and what proves it.",
    pages: [
      {
        slug: "simulation",
        icon: "activity",
        file: "docs/simulation.md",
        name: "Simulation",
        title: "Voxel FEA: stress, vibration, buckling, heat and lattice flow",
        description:
          "How Patina simulates stress, movement, vibration, buckling, heat and lattice flow directly on voxels, with its published errors against known answers.",
      },
      {
        slug: "heat",
        icon: "thermometer",
        file: "docs/heat.md",
        name: "Heat and flow",
        title: "Heat transfer, heat exchangers and pressure drop",
        description:
          "From requirements to a number: temperature, thermal stress, heat between two fluids and pressure drop in channels and gyroids, with every miss.",
      },
      {
        slug: "verification",
        icon: "badge-check",
        file: "docs/verification.md",
        name: "Verification",
        title: "Every check, its formula and its limits",
        description:
          "How Patina checks mass, walls, holes, overhangs, trapped powder, leaks, strength and heat, and when a result is pass, fail or inconclusive.",
      },
      {
        slug: "tests",
        icon: "flask-conical",
        file: "docs/testing.md",
        name: "Tests",
        title: "Every test in Patina, and what it proves",
        description:
          "All of Patina's test files by subject: solvers against known answers, leak and sandbox tests, and what no test shows yet.",
      },
      {
        slug: "benchmark",
        icon: "trophy",
        file: "bench/README.md",
        name: "Benchmark",
        title: "A benchmark for AI models that design parts",
        description:
          "patina bench gives AI models ten bracket and seven heat exchanger problems, and lets code judge the parts. What has been measured so far.",
      },
      {
        slug: "benchmark/problems",
        icon: "puzzle",
        file: "bench/problems/README.md",
        name: "Benchmark problems",
        title: "Seventeen design problems for AI and CAD",
        description:
          "Ten brackets and seven heat exchangers with requirements, known designs and hand checks. Three can't be solved as stated.",
      },
      {
        slug: "findings",
        icon: "lightbulb",
        file: "docs/findings.md",
        name: "Findings",
        title: "What two AI agents got right and wrong when designing parts",
        description:
          "Codex and Claude Code designed the same brackets. What passed, why strength stayed open, and what we changed in Patina afterwards.",
      },
    ],
  },
  {
    name: "Inside Patina",
    icon: "cog",
    tone: "mallow",
    about: "How it is built, and how agents connect to it.",
    pages: [
      {
        slug: "architecture",
        icon: "layers",
        file: "docs/architecture.md",
        name: "Architecture",
        title: "Architecture: core, geometry worker and sandbox",
        description:
          "How Patina's TypeScript core, C# geometry worker and Rust sandbox fit together, what a PicoGK model looks like, and what a project stores.",
      },
      {
        slug: "agent",
        icon: "bot",
        file: "docs/agent.md",
        name: "Agent",
        title: "AI agents, tools and model providers",
        description:
          "The design loop, the tools that an AI agent gets, and how Claude Code, ChatGPT plans, API keys, Codex and local models connect to Patina.",
      },
      {
        slug: "requirements",
        icon: "file-sliders",
        file: "packages/requirements/README.md",
        name: "requirements.yaml",
        title: "Reference for requirements.yaml",
        description:
          "Every check, unit, load, support, heat entry and fluid that requirements.yaml can hold, with examples and error messages.",
      },
      {
        slug: "mcp",
        icon: "plug",
        file: "packages/mcp/README.md",
        name: "MCP server",
        title: "The MCP server for PicoGK and CAD agents",
        description:
          "patina mcp offers building, checking, rendering and estimates to any agent that speaks the Model Context Protocol.",
      },
      {
        slug: "desktop",
        icon: "app-window",
        file: "apps/desktop/README.md",
        name: "Desktop app",
        title: "The desktop app: Tauri window and 3D viewer",
        description:
          "How Patina's desktop window shows parts, stress colours, requirements and versions, and why only the window can approve.",
      },
      {
        slug: "terminal",
        icon: "square-terminal",
        file: "apps/tui/README.md",
        name: "Terminal app",
        title: "The terminal app for designing parts",
        description:
          "patina chat and patina watch: the conversation, requirements, results and part previews in a terminal.",
      },
      {
        slug: "security",
        icon: "shield",
        file: "docs/security.md",
        name: "Security",
        title: "Security: running code that an AI wrote",
        description:
          "What Patina protects you from when it runs generated models, its known limits, and what a review before the first release found.",
      },
      {
        slug: "security/reporting",
        icon: "shield-exclamation-point",
        file: "SECURITY.md",
        name: "Report a security problem",
        title: "How to report a security problem",
        description:
          "Report a security problem in Patina privately on GitHub: what to include, which versions get fixes, and what is known already.",
      },
    ],
  },
  {
    name: "Project",
    icon: "folder-open",
    tone: "ash",
    about: "Why it exists, what was decided and what comes next.",
    pages: [
      {
        slug: "product",
        icon: "target",
        file: "docs/product.md",
        name: "Product",
        title: "What Patina is for, and what is out of scope",
        description:
          "Who Patina is for, how it feels to use, which features are built, and what it deliberately doesn't do.",
      },
      {
        slug: "landscape",
        icon: "telescope",
        file: "docs/landscape.md",
        name: "Landscape",
        title: "AI and CAD tools compared",
        description:
          "Similar text-to-CAD, PicoGK and simulation projects, what Patina learned from each, and where it fits among them.",
      },
      {
        slug: "design",
        icon: "palette",
        file: "docs/design.md",
        name: "Design",
        title: "Logo, colours and interface design",
        description: "Patina's logo, colours, type and screens, and why a result is never shown by colour alone.",
      },
      {
        slug: "decisions",
        icon: "scale",
        file: "docs/decisions.md",
        name: "Decisions",
        title: "Every decision, and its reason",
        description:
          "The choices behind Patina with the reason for each, the error limits set before the first result, and the questions still open.",
      },
      {
        slug: "roadmap",
        icon: "milestone",
        file: "docs/roadmap.md",
        name: "Roadmap",
        title: "Roadmap and milestones",
        description:
          "Patina's milestones, what finishes each one, the main risks, and where the work on heat exchangers stands.",
      },
      {
        slug: "changelog",
        icon: "rotate-ccw-clock",
        file: "CHANGELOG.md",
        name: "Changelog",
        title: "Changelog, with every change to check results",
        description: "What changed in each release of Patina. Changes that can alter whether a part passes come first.",
      },
      {
        slug: "contributing",
        icon: "git-pull-request",
        file: "CONTRIBUTING.md",
        name: "Contributing",
        title: "Contribute a fix, a test case or a correction",
        description: "Set Patina up from source, run its tests, open a pull request, and see how a release is made.",
      },
    ],
  },
];

export const pages: Page[] = groups.flatMap((it) => it.pages);
