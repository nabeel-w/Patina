<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo.svg">
    <img src="docs/assets/logo-light.svg" alt="Patina logo" width="132">
  </picture>
</p>

<h1 align="center">Patina</h1>

<p align="center">
  <b>Describe a part. Get geometry that has been checked against your requirements.</b><br>
  An open-source AI workbench for computational engineering, built on <a href="https://picogk.org">PicoGK</a>.
</p>

<p align="center">
  <a href="https://nabeel-w.github.io/Patina/">Website</a> ·
  <a href="docs/tour.md">Tour in pictures</a> ·
  <a href="docs/guide.md">User guide</a> ·
  <a href="docs/product.md">Product</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/verification.md">Verification</a> ·
  <a href="docs/design.md">Design</a> ·
  <a href="docs/roadmap.md">Roadmap</a>
</p>

> [!NOTE]
> **Status: first beta, 0.1.0-beta.1.** [Download it](https://github.com/nabeel-w/Patina/releases) for macOS, Windows or Linux, and read [how to install it](docs/installing.md), because your computer will warn you. Expect rough edges: few people have used it, and no printed part has been measured. See [what works today](#what-works-today).

![Patina's window: a conversation with an agent on the left, a lattice bracket green with patina in the centre, its four passed requirements on the right, and its saved versions below](docs/assets/window.png)

*The desktop app on a Mac. The part is bare copper until a saved version passes every check, and then turns green. The bracket is a variation of [our example](examples/bracket), which Patina's agent made lighter on a ChatGPT plan, from 106 g to 85.4 g. The limits were made up for the picture. Patina's checks gave the results, and nothing here checks whether it holds the shelf.*

## The idea

AI models can write geometry code. They are much worse at knowing whether the part will hold.

Patina closes that loop. You state what the part must do, the agent writes a PicoGK model, and ordinary code measures the result. When a check fails, the agent gets the numbers and tries again.

```text
 requirements ──▶ agent writes C# ──▶ PicoGK builds voxels ──▶ checks measure the part
      ▲                  ▲                                               │
      │                  └──────────── fail: here are the numbers ◀──────┤
      └── you adjust                                                     └──▶ pass: export + report
```

**The model never marks its own work.** It can propose checks. It cannot decide that one passed.

## What works today

| | Status |
| --- | --- |
| Project structure, automated checks and release workflow | **Built** |
| `patina build`: turn a C# model into a measured STL, from a [source checkout](#try-it) | **Built** on macOS, Windows and Linux, with time and memory limits, a sandbox, and clear errors for calls a model can't use |
| Saving versions, and listing, comparing, restoring and rebuilding them | **Built**, as [commands](docs/architecture.md#versions). A saved version says [whether it passed](docs/verification.md#passing-a-version), which needs 0.25 mm voxels |
| Running PicoGK without a window, on macOS, Windows and Linux | **Built**, as a test only |
| Exporting a saved version as 3MF, VDB or STL | **Built**, as [`patina export`](docs/architecture.md#exporting-a-part). A 3MF or VDB says which version it is and what passed |
| A report of a saved version, as Markdown or PDF, that another engineer can follow and repeat | **Built**, as [`patina report`](docs/verification.md#reports) |
| Preview images from any angle, with section cuts and failed areas marked | **Built**. Agents can ask for them over MCP with `render` |
| Searchable PicoGK reference for agents, with compiled examples | **Built**. `patina build` uses it to suggest real names under compile errors |
| Starter material list, with a source for every value | **Built**, and used by the mass check |
| Mass, size, single body, minimum wall, minimum gap, [through hole](docs/verification.md#through-holes) and [distance](docs/verification.md#distance-between-two-regions) checks | **Built**, as [`patina check`](docs/verification.md#checking-a-part), which also lists the requirements that Patina can't check yet, and builds again with smaller voxels when a result needs them. |
| [Overhang](docs/verification.md#overhangs) and [trapped powder](docs/verification.md#trapped-powder) checks | **Built**, as part of `patina check`. You can change how wide a flat strip may be, and [which way up the part is printed](docs/verification.md#another-way-up). They have not been compared with a printed part |
| [Opening a version in your slicer](docs/architecture.md#opening-it-in-a-slicer) | **Built**, as `patina slice` and in the desktop app, for PrusaSlicer, OrcaSlicer and Bambu Studio. Tried with the real PrusaSlicer on macOS, and the rest only with stand-ins |
| [Time and cost of a print](docs/verification.md#time-and-cost-of-a-print) in metal, and the space that supports would fill | **Built**, as `patina print-estimate` and in the desktop app. An estimate from your own printer's numbers, never a result. It was 2% to 27% too low in five jobs that others timed |
| [Comparing a scan of a printed part](docs/verification.md#compared-with-a-scan) with the design | **Built**, as `patina compare-scan` and in the desktop app. It shows where they differ and decides nothing. Tested with made-up scans, and not yet with a real one |
| Suggested limits for metal powder bed printing | **Built**, as a library with tests. Only the default widths for flat strips are used so far |
| A gyroid block for models, with a rim and drain holes | **Built**, as `GyroidBlock` in `Patina.Sdk`. It passes the trapped powder check, and nearly always a 1 mm minimum wall. Cells over about 5 mm fail the overhang check |
| Building blocks for models: plates, bolt holes, bosses, ribs, fillets, gyroid infill, a beam lattice, and channels, fins, manifolds and a gyroid core for heat exchangers | **Built**, in [`Patina.Sdk`](docs/architecture.md#building-blocks), with tests against hand calculations. None has been printed |
| Named regions, such as "bolt holes" or "load face" | **Built**. Patina [measures and shows each one](docs/architecture.md#named-regions). A check refuses to start if the requirements name one that the model doesn't mark. The simulation puts loads and supports on them |
| Fluids and their openings, for parts such as heat exchangers | **Built**. A model [marks where each fluid flows](docs/architecture.md#fluids), and the build stops if two of them, or a fluid and the solid, share space. Patina [measures straight channels](docs/verification.md#measuring-channels) on the finished part, within 3% in our trials from 8 voxels across |
| [Leak checks between fluids](docs/verification.md#leaks-between-fluids) | **Built**, as part of `patina check`: whether a fluid leaks into another or out of the part, whether a channel is blocked, and how thick the thinnest wall between two fluids is. Tested on random parts with known holes and walls. No printed part has been tested for leaks |
| Formulas for strength, and for heat transfer and pressure drop in channels, tested against published examples | **Built**. Agents can run them over MCP with `estimate`. `requirements.yaml` can ask for a largest `pressure_drop` and a least `heat_transfer`, which show a number from the measured channels, or for the pressure drop of a lattice from a [simulated flow](docs/simulation.md#flow-through-lattices), and are [always inconclusive for now](docs/verification.md#pressure-drop-and-heat-transfer-of-a-part). They have not been compared with a printed part |
| Reading, validating and approving `requirements.yaml` | **Built**. `patina check` and `patina save` read it. Agents can propose changes over MCP. You approve them in the desktop app's review, and [`patina review`](docs/agent.md#approving-requirements) shows them in a terminal, to reject or skip |
| Agent tools over MCP, for Claude Code and other agents | **Built**. `patina mcp` offers all the tools in the agent document. Tried by hand on macOS with [Claude Code and with the client in Codex](packages/mcp/README.md) |
| Installers for macOS, Windows and Linux, with the app, the `patina` command and everything they need | **Built** and [tested on CI](docs/architecture.md#installers), for the first time in 0.1.0-beta.1. macOS and Windows [warn about them](docs/installing.md#your-computer-will-warn-you), because we have no paid certificates |
| Updates in the desktop app, signed, with your agreement, and saying first which checks give different results | **Built** and [tested](docs/architecture.md#updates) with a stand-in for GitHub. Nobody has updated from one release to another yet, and a pre-release isn't offered. On Linux it only downloads the package |
| Connecting your own Claude Code | **Built**, as [`patina connect claude`](docs/agent.md#connecting-your-own-claude-code). It never sees your login |
| Connecting Gemini CLI, Copilot CLI, OpenCode or Codex over ACP | **Built**, as [`patina agent`](docs/agent.md#connecting-other-agents) in the terminal. On macOS, [Codex and Copilot CLI have each taken a bracket from a request to a checked part](docs/agent.md#connecting-other-agents). OpenCode was tried on Windows, before Patina could build a part there. Gemini CLI was tried only up to its sign-in |
| Patina's own agent, with a local model or your own API key | **Built**, as [`patina chat`](docs/agent.md#patinas-own-agent) in the terminal, with Ollama, Anthropic, OpenAI, Amazon Bedrock, OpenRouter or Vercel AI Gateway. It [fills the screen](apps/tui/README.md) at a terminal, with the requirements and versions beside the conversation, a list to pick the model from, the last part drawn on request, and saved versions you can open. Keys stay in the system keychain, and each reply shows tokens and an estimated cost, with a limit. Code decides when it stops, and conversations can be resumed. [Tried on Windows with a small local model](docs/agent.md#patinas-own-agent), before Patina could build a part there. Small models can use a [guided mode](docs/agent.md#local-models) that puts building blocks together. API keys are tested only with stand-in providers |
| A desktop app | **Built**, in [apps/desktop](apps/desktop/README.md). One line always says what comes next: describe, approve, check, save. It shows the part in 3D, on a grid with the origin, with a section cut and the simulated stress or temperature, the requirements in plain words with where each problem is on the part, sliders for the sizes, limits to edit as a form, and the versions as pictures, two of which can be compared. Changes wait for you to [approve them in the window](docs/agent.md#approving-requirements), and versions can be exported or written up from it. It has a [conversation with Patina's own agent](docs/agent.md#patinas-own-agent), and your own Claude Code in a terminal tab. An example works without any AI model. Used by hand on one Mac, where its chat ran on a real ChatGPT plan, and on one Windows PC, with the real Claude Code. On Linux only a virtual display has shown it |
| Looking for the lightest sizes that keep to the requirements, without any AI | **Built**, as [`patina optimise`](docs/simulation.md#the-optimiser) and in the desktop app. It tries other sizes, builds the best design again with fine voxels, and leaves saving it to you |
| Comparing several shapes by mass and stiffness | **Built**, as [`patina explore`](docs/simulation.md#comparing-shapes) and in the desktop app. An agent makes the shapes when you ask it to, and Patina tries their sizes without any AI and plots them. The points are estimates until you use one and save it. Tried with brackets written by hand, and once with three shapes [made by real agents](docs/simulation.md#comparing-shapes) |
| One agent for each shape | **Built**, as [`patina shapes`](docs/agent.md#one-agent-for-each-shape) and in the desktop app, for API keys, local models and ChatGPT plans. The model suggests the ideas, you change them, and one limit holds for all agents together. Tried once for real, on a [ChatGPT plan](docs/agent.md#one-agent-for-each-shape) on macOS: three agents kept a shape each. API keys and local models are tested only with a stand-in |
| Watching a project while any agent works on it, and rejecting its proposals | **Built**, as [`patina watch`](docs/agent.md#watching-a-project) in the terminal. It needs no model. Ctrl+G, or `patina view`, opens the part in a window of its own, if the desktop app is there. Approving them is done in the desktop app |
| A second look at a design by the model, for gaps such as a missing load | **Built**, as [`/concerns`](docs/agent.md#a-second-look-at-the-design) in `patina chat`. It is only an opinion, and changes nothing. In [one run with a small local model](bench/README.md#result-with-a-small-local-model) it noticed 25 of 30 planted gaps, with no false alarms of the kinds that are counted |
| A benchmark that gives models ten bracket and seven heat exchanger problems, and compares them | **Built**, as [`patina bench`](bench/README.md). [One cloud model](bench/README.md#result-with-a-cloud-model), `gpt-6-luna`, solved 1 of the 14 problems that can be solved, and passed every check Patina could decide on 5. [A small local model in the guided mode](bench/README.md#result-in-the-guided-mode) solved 0 of the 8 brackets. A problem counts as solved only if everything passes, and a safety factor is often inconclusive, and heat and pressure drop always |
| ChatGPT plans for the built-in agent | **Built**, as [`patina chatgpt sign-in`](docs/agent.md#chatgpt), following OpenAI's flow for open-source apps. Tried on macOS with one account. OpenAI may limit it to selected partners |
| Safety factor, stress, movement and stiffness from a simulation | **Built**. `patina check` [finds them](docs/simulation.md#reading-stress-and-movement), and they pass or fail [only where they can be trusted](docs/verification.md#when-a-simulation-passes-or-fails), with 10% to spare. Stress is often inconclusive, because it is highest beside a sharp corner or a held screw hole. No printed part has been tested. How far off the solver is on [known problems](docs/simulation.md#validation-cases) is published and tested. `patina save` [keeps the stress and movement](docs/simulation.md#what-is-stored) of each load |
| Vibration, buckling and repeated loads | **Built**, with [tests](docs/simulation.md#how-a-part-shakes-and-buckles). `min_frequency` can pass or fail, `buckling_factor` can only fail for now, and `fatigue_factor` is always inconclusive ([#261](https://github.com/nabeel-w/Patina/issues/261), [#262](https://github.com/nabeel-w/Patina/issues/262), [#263](https://github.com/nabeel-w/Patina/issues/263)) |
| A heat solver on the same voxels | **Built**, with [tests](docs/simulation.md#the-heat-solver). `requirements.yaml` can say where heat goes in and out, and `patina check` gives the highest temperature for `max_temperature`, always as inconclusive for now ([#57](https://github.com/nabeel-w/Patina/issues/57)) |
| Stress from temperature | **Built**, with [tests](docs/simulation.md#stress-from-temperature). A load can count how much the part wants to grow as it gets warmer. Its results are always inconclusive for now, and PETG, PA12 and heat-treated Ti-6Al-4V lack a value that it needs ([#75](https://github.com/nabeel-w/Patina/issues/75)) |
| Refining designs from simulation results | **Built**, for the built-in agent and over MCP. The user can [hold the places in place](docs/simulation.md#holding-a-region-in-place) that carry loads and supports, and Patina keeps the best design so far. Nobody has measured yet whether it [solves more problems](bench/README.md#what-the-simulation-is-worth) ([#89](https://github.com/nabeel-w/Patina/issues/89)) |
| A [user guide](docs/guide.md) and five example projects | **Built**. Tests rebuild the examples on macOS, Windows and Linux and compare them with what their pages say |
| A [website](https://nabeel-w.github.io/Patina/) with these documents and the downloads | **Built** from the [same files](site/README.md), tested, and published after each merge to `main` |

## Install

[Installing](docs/installing.md) covers macOS, Windows and Linux. The files are on the [releases page](https://github.com/nabeel-w/Patina/releases). You can also [build from source](#try-it).

> [!NOTE]
> **Check each download with [minisign](https://jedisct1.github.io/minisign/) before you open it.** Every release file has a `.minisig` beside it, signed with this key, which is also in [minisign.pub](minisign.pub):
>
> ```sh
> minisign -V -P RWRZHoTHdwqcSR1K5RGcfGt2vtaRuPGt0HLBjYxrhSdRSKJP6QCWMe57 -m <the file you downloaded>
> ```

## Try it

You need [Bun](https://bun.sh) 1.4.4 or later, Node 22 or later, and a C compiler. [Contributing](CONTRIBUTING.md#setting-up) says which one for each system.

```sh
bun run setup
bun run build
bun run patina build examples/bracket/model/Bracket.cs --voxel 0.5 --param Plate=6
```

This writes `Bracket.stl` and prints its volume, size and build time. The exit code is 0 for success, 1 if the build failed and 2 if the command is wrong.

A model is a program, so Patina runs it in a sandbox with no network and no access to your files. If the sandbox can't start, the command refuses to build. That happens on macOS and Linux when Patina is started from inside another sandbox, as some coding agents do, and in most containers. **Linux needs [one more step](docs/installing.md#linux) first.**

## What it will do

- **Use the AI subscription you already pay for.** Work through your own Claude Code or ChatGPT plan. API keys for Anthropic, OpenAI, Amazon Bedrock, OpenRouter and Vercel AI Gateway also work, with local models as a backup.
- **Check designs at three levels.** Geometry and printability, engineering formulas, then stress and heat simulation run directly on the voxels.
- **Improve designs from simulation results.** The agent sees what failed, where and by how much, then refines the part and tries again.
- **Keep every version.** Code, parameters, requirements and results are saved together, so any part can be rebuilt.
- **Give you sliders.** Parameters in the model become controls, with no AI call needed to change one.
- **Run as a desktop app or in the terminal,** using the same projects and the same engine.

| Compare two versions | See the simulated stress |
| --- | --- |
| ![Version 3, which didn't pass, beside version 5, which did, with each requirement's result](docs/assets/window-compare.png) | ![A strip held at one end, coloured by stress from dark at the free end to bright at the held one, with its scale](docs/assets/window-stress.png) |

![The terminal app, with the same bracket's requirements, their results and its versions](docs/assets/terminal.png)

## Where it starts

Lightweight brackets and lattice parts first, because their behaviour can be checked against textbook answers. Heat exchangers come next.

## Platforms

macOS on Apple Silicon, Windows x64 and Linux x64. These are the platforms PicoGK ships native binaries for. ARM builds for Windows and Linux are planned for later.

## Read next

| Document | What it covers |
| --- | --- |
| [Tour in pictures](docs/tour.md) | The window and the terminal app, step by step |
| [User guide](docs/guide.md) | From installing to a checked bracket, and each check in plain words |
| [Product](docs/product.md) | Who it is for, features, and what is out of scope |
| [Installing](docs/installing.md) | Each system, checking a download, and removing it |
| [Architecture](docs/architecture.md) | Processes, languages, sandboxing, file formats |
| [Agent](docs/agent.md) | The design loop, tools, and model providers |
| [Verification](docs/verification.md) | Every check, its formula, and its limits |
| [Security](docs/security.md) | What isn't trusted, known limits, and the review before the first release |
| [Simulation](docs/simulation.md) | The FEA loop: solvers, materials, loads, results, and how far off they are |
| [Heat and flow](docs/heat.md) | Temperature, stress from heat, heat exchangers and pressure drop, from start to finish |
| [Tests](docs/testing.md) | Every test file, and what it proves |
| [Findings](docs/findings.md) | What happened when Codex and Claude Code designed parts, and what we changed |
| [Design](docs/design.md) | Logo, colours, screens and terminal layout |
| [Roadmap](docs/roadmap.md) | Milestones and what finishes each one |
| [Landscape](docs/landscape.md) | Similar projects and what we learned from them |
| [Decisions](docs/decisions.md) | Choices made, why, and what is still open |
| [Milestones](https://github.com/nabeel-w/Patina/milestones) and [epics](https://github.com/nabeel-w/Patina/issues?q=is%3Aissue+label%3Aepic) | Planned work, broken into issues |

## Safety

Patina's results are engineering estimates, not certification. Have a qualified engineer review and physically test any part whose failure could hurt someone.

Found a security problem? [Report it privately](SECURITY.md).

## Credits and licence

Patina is an independent project. It is not affiliated with or endorsed by LEAP 71, who created PicoGK. Licensed under [Apache-2.0](LICENSE).
