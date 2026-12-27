# @patina/mcp

Patina's tools over the [Model Context Protocol](https://modelcontextprotocol.io) (MCP), so that the user's own agent, such as Claude Code, can design with Patina ([#30](https://github.com/nabeel-w/Patina/issues/30)).

Start it with `patina mcp`, in a project folder or with `--project <folder>`. It talks over standard input and output, which is how agents start an MCP server. For example, Claude Code can add it with:

```sh
claude mcp add patina -- bun /path/to/patina/packages/core/src/cli.ts mcp --project /path/to/project
```

This has been tested with the MCP SDK's own client, not yet with Claude Code itself. `build` runs the model, so like `patina build` it works only on macOS for now. The tests use a stand-in for the geometry worker, so a build over MCP has not yet run with the real worker.

## Tools

| Tool | What it does |
| --- | --- |
| `read_docs` | Searches the [PicoGK reference](../reference/README.md). Give an example's name to read its code |
| `propose_requirements` | Saves a proposed `requirements.yaml` for the user to approve. It never changes the approved file, and no tool can approve it |
| `write_model` | Creates or changes the one C# file in `model/`, as a whole file or as exact edits |
| `build` | Compiles and builds the model, with progress and cancelling. Returns compile errors with real PicoGK names, or the volume and size. The part goes to `.patina/last-build.stl` |
| `set_params` | Changes values in `params.json`. `null` goes back to the model's default |
| `compare` | Reports what changed between two saved versions |

A successful reply ends with a suggested next step, and a refusal says what went wrong and what to change. A build only measures: nothing is checked against the requirements yet, and the reply says so.

Not offered yet: `check`, `estimate` and `render`. Some checks, the formulas and the preview images exist as C# libraries, but the geometry worker has no message to run them yet. Saving a version is done by the user with `patina save`.

## Rules the tools enforce

- They write only inside the project folder: `model/`, `params.json`, `.patina/proposals/` and `.patina/last-build.stl`. They refuse to read or write those, or `requirements.yaml`, through a link. Like `patina build`, a build also reads `patina.yaml` from the project or a folder above it, for its limits.
- Requirements change only when the user approves a proposal. There is no command for that yet.
- One build runs at a time.
- Text from the model is cleaned of control characters before it is returned.

The tools don't depend on how a build is started. `createServer` takes a `Core` with `build` and `compare`, and `packages/core` supplies the real ones.
