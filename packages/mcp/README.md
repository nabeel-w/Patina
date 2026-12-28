# @patina/mcp

Patina's tools over the [Model Context Protocol](https://modelcontextprotocol.io) (MCP), so that the user's own agent, such as Claude Code, can design with Patina ([#30](https://github.com/nabeel-w/Patina/issues/30)).

Start it with `patina mcp`, in a project folder or with `--project <folder>`. It talks over standard input and output, which is how agents start an MCP server. To connect Claude Code, use [`patina connect claude`](../../docs/agent.md#connecting-your-own-claude-code). For another agent, give it this command:

```sh
bun /path/to/patina/packages/core/src/cli.ts mcp --project /path/to/project
```

`build` runs the model, so like `patina build` it works only on macOS for now. The automated tests use the MCP SDK's own client and a stand-in for the geometry worker. On 27 December 2026 it was also checked by hand on an Apple Silicon Mac, with Claude Code 2.1.345 and the real worker ([results](https://github.com/nabeel-w/Patina/pull/115#issuecomment-8132526201)). The changes since then, the model guide and the clearer advice after a failed build, have not been checked with Claude Code.

## Tools

| Tool | What it does |
| --- | --- |
| `read_docs` | Searches the [PicoGK reference](../reference/README.md). Give an example's name to read its code. Ask for "template", or about `IDesign` or `Param`, to learn how a Patina model is written, with the example bracket |
| `propose_requirements` | Saves a proposed `requirements.yaml` for the user to approve. It never changes the approved file, and no tool can approve it |
| `write_model` | Creates or changes the one C# file in `model/`, as a whole file or as exact edits |
| `build` | Compiles and builds the model, with progress and cancelling. Returns compile errors with real PicoGK names, or the volume and size. The part goes to `.patina/last-build.stl` |
| `set_params` | Changes values in `params.json`. `null` goes back to the model's default |
| `compare` | Reports what changed between two saved versions |

A successful reply ends with a suggested next step, and a refusal says what went wrong and what to change. After a failed build, the advice depends on why: real PicoGK names for a compile error, what a model may use for `PATINA006`, and `params.json` for a parameter the model no longer has. The server also gives connecting agents a short note on how to start. A build only measures: nothing is checked against the requirements yet, and the reply says so.

Not offered yet: `check`, `estimate` and `render`. `patina check` runs the checks, and `check` on `ProjectVersions` in `packages/core` is there for the tool to call. The formulas and preview images exist as C# libraries, but the geometry worker has no message to run them yet. Saving a version is done by the user with `patina save`.

## Rules the tools enforce

- They write only inside the project folder: `model/`, `params.json`, `.patina/proposals/` and `.patina/last-build.stl`. They refuse to read or write those, or `requirements.yaml`, through a link. Like `patina build`, a build also reads `patina.yaml` from the project or a folder above it, for its limits.
- Requirements change only when the user approves a proposal. There is no command for that yet.
- One build runs at a time.
- Text from the model is cleaned of control characters before it is returned.

The tools don't depend on how a build is started. `createServer` takes a `Core` with `build` and `compare`, and `packages/core` supplies the real ones.
