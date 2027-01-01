# @patina/mcp

Patina's tools over the [Model Context Protocol](https://modelcontextprotocol.io) (MCP), so that the user's own agent, such as Claude Code, can design with Patina ([#30](https://github.com/nabeel-w/Patina/issues/30)).

Start it with `patina mcp`, in a project folder or with `--project <folder>`. It talks over standard input and output, which is how agents start an MCP server. To connect Claude Code, use [`patina connect claude`](../../docs/agent.md#connecting-your-own-claude-code). For another agent, give it this command:

```sh
bun --cwd=/path/to/patina /path/to/patina/packages/core/src/cli.ts mcp --project /path/to/project
```

Keep `--cwd`. Without it, Bun runs what a `bunfig.toml` in the project names, outside the sandbox. An installed `patina mcp` doesn't need it.

For example, with OpenAI's Codex:

```sh
codex mcp add patina -- bun --cwd=/path/to/patina /path/to/patina/packages/core/src/cli.ts mcp --project /path/to/project
codex mcp remove patina
```

Codex adds it for all your projects, so add it again when you move to another. It doesn't get the design instructions that `patina connect claude` adds.
`codex exec` can't ask you to approve anything, so we ran it with `default_tools_approval_mode = "approve"` for this server.

The automated tests use the MCP SDK's own client and a stand-in for the geometry worker. `packages/core/src/mcp.e2e.ts` tests `estimate`, and `build`, `render` and `check` of the example bracket, with the real worker on every system.

It was also tried by hand on an Apple Silicon Mac with the real worker, on 27 and 28 December 2026:

- **Claude Code 2.1.345** designed several parts, from the request to a passed check. Between them, the sessions used every tool except `compare`, which was called only through Codex. New sessions read an existing model with `read_project` before changing it. One that was told to write straight away was refused, read the model, and then told the user which holes its plate had lost. Models long enough to come in parts were tried only in the automated tests.
- **Codex 0.180.0-alpha.5.1** did the same with a ChatGPT plan and its default model. It proposed requirements, gave the user the right command to approve them, saw a plate fail on mass, made it thinner and passed at 0.5 mm. `compare`, `estimate` and `set_params` were called only through its MCP client, without a model. Progress and cancelling weren't tried, and `read_project` didn't exist yet.

Codex also showed two weaknesses. It needed five tries to write the requirements, because no tool explained the format then. `read_docs` does now ([#144](https://github.com/nabeel-w/Patina/issues/144)). And when asked for a plain plate, it dropped the four screw holes without saying so, and every requirement still passed. The `through_holes` check now fails such a plate, if the requirements ask for the holes ([#145](https://github.com/nabeel-w/Patina/issues/145)). It can't tell whether they are in the right place. **Look at the part yourself before you rely on it.**

## Tools

| Tool | What it does |
| --- | --- |
| `read_project` | Shows the values in `params.json`, `requirements.yaml` with whether you approved it as it is, and the model's code. A long model comes in parts |
| `read_docs` | Searches the [PicoGK reference](../reference/README.md). Give an example's name to read its code. Ask for "blocks" to see the building blocks, regions and fluids. Ask for "template", or about `IDesign` or `Param`, to learn how a Patina model is written, with the example bracket. Ask for "requirements" to learn how `requirements.yaml` is written |
| `propose_requirements` | Saves a proposed `requirements.yaml` for the user to approve. It never changes the approved file, and no tool can approve it. The file must say what the user needs that no check covers, under `not_covered` |
| `write_model` | Creates or changes the one C# file in `model/`, as a whole file or as exact edits. To replace a whole model, the agent must give the revision that `read_project` ended with, so a model it hasn't read, or that you have changed since, is safe. Edits need no revision, and with the right one the reply gives the next |
| `build` | Compiles and builds the model, with progress and cancelling. Returns compile errors with real PicoGK names, or the volume and size. The part goes to `.patina/last-build.stl` |
| `check` | Builds the model and checks it against the approved `requirements.yaml`, with progress and cancelling. Each requirement passes, fails, is inconclusive or isn't checked yet, as Patina's code decides. If a result needs smaller voxels, it [builds again by itself](../../docs/verification.md#when-the-voxels-are-too-large), and says which size the results are for. It saves no version, but keeps the part for `render` |
| `set_params` | Changes values in `params.json`. `null` goes back to the model's default |
| `restore_best` | Goes back to the design that came closest to the approved requirements so far, which Patina keeps after each `check`. What it replaces goes to a new folder in `.patina/replaced` |
| `keep_concept` | Keeps the current model and its sizes as one of the shapes that the user will compare, with a name and one line about the idea. Only a model that was just built can be kept, and at most 8. It can't choose or use one, or start the comparison |
| `compare` | Reports what changed between two saved versions |
| `estimate` | Runs a formula from the verification library, such as `AxialStress` or `PressureDropRound`, with its valid range, assumptions and source. With no formula, lists them all. An estimate never passes a requirement, and it's inconclusive outside the formula's range. It may then still show what the formula would give, marked as not to be relied on |
| `render` | Draws the part from the latest `build` or `check` as PNG images, from named views or angles, with an optional section cut. Up to 6 images, returned in the reply. It says which part it drew, and whether the model or `params.json` has changed since |

A successful reply ends with a suggested next step, and a refusal says what went wrong and what to change. After a failed build, the advice depends on why: real PicoGK names for a compile error, what a model may use for `PATINA006`, the message itself for `PATINA009`, and `params.json` for a parameter the model no longer has. After an inconclusive check, it depends on whether smaller voxels could help, and on why Patina stopped trying them. The server also gives connecting agents a short note on how to start. `build` only measures, and its reply says nothing was checked. `check` gives each requirement's outcome, for the voxel size it was built at.

`estimate` and `render` use the geometry worker's `estimate` and `render` messages. Neither runs model code, so unlike `build` they work on every system. The `LatticeStiffness` formula isn't offered, because it needs a calibration that isn't a plain number. `check` builds the model and runs the checks against the approved `requirements.yaml`, through `check` on `ProjectVersions` in `packages/core`, the same as `patina check`. Saving a version is done by the user with `patina save`.

## Agents that Patina starts

For [one agent for each shape](../../docs/agent.md#one-agent-for-each-shape), `fixedRequirements` leaves out `propose_requirements` and `compare`, and the instructions say that the requirements are fixed. `patina mcp` doesn't offer it. A core can also report that a build waits for another one, so that the call doesn't time out meanwhile.

## The guided mode

For small local models ([#68](https://github.com/nabeel-w/Patina/issues/68)), used by `patina chat --guided` and `patina bench --guided`. `patina mcp` doesn't offer it. [guided.ts](src/guided.ts) holds the blocks.

| Tool | What it does |
| --- | --- |
| `put_bracket` | Makes a whole wall bracket from its sizes: wall, arm, slope and 2 or 4 screw holes. Patina places everything |
| `put_plate`, `put_post`, `put_rib`, `put_lattice`, `put_gyroid`, `put_cut`, `put_hole` | Adds one named piece, or replaces it |
| `remove_piece` | Takes a piece away |
| `requirements_format` | Explains how `requirements.yaml` is written |

`read_project`, `propose_requirements`, `check` and `restore_best` stay, with shorter descriptions. The others aren't offered.

- **Code writes the C#,** from inputs that are checked first. The pieces are kept as JSON in a comment in the model. A model that was edited by hand is never changed.
- **Each reply lists the pieces with their corners,** and says what to correct, such as a hole that meets nothing.
- **After a failed `check`, code says which size would help,** from the worker's numbers. It does the same for a wall or gap that is too close to its limit to confirm, with room for the check's own error. That is advice, and never changes a result.

`packages/core/src/guided.e2e.ts` builds every kind of block with the real worker.

## Rules the tools enforce

- They write only inside the project folder: `model/`, `params.json`, `.patina/proposals/`, `.patina/last-build.stl` and `.patina/last-build.json`. They refuse to read or write those, or `requirements.yaml`, through a link. Like `patina build`, a build also reads `patina.yaml` from the project or a folder above it, for its limits.
- Requirements change only when the user approves a proposal, in [the desktop app](../../docs/agent.md#approving-requirements).
- One build runs at a time.
- Text from the model is cleaned of control characters before it is returned.

The tools don't depend on how a build is started. `createServer` takes a `Core` with `build` and `compare`, and `packages/core` supplies the real ones.
