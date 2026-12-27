# Guide for coding agents

Patina is an open-source AI workbench for computational engineering, built on PicoGK. A user describes a part, an agent writes a PicoGK model in C#, and ordinary code checks the result against the user's requirements.

This file is for agents working **on** Patina. For the design agent **inside** Patina, see [docs/agent.md](docs/agent.md).

## Current state

**Foundations.** `patina build` turns a model into a measured STL, with time and memory limits. It works only on macOS, which has a sandbox. Linux and Windows refuse to build until #61 and #62. The command and the client for the worker are in `packages/core`. `packages/protocol` defines the messages between the core and the worker. `worker/src/Patina.Worker` compiles, `Patina.Runner` is the separate process that runs generated code, `Patina.Sdk` is the only Patina code a model can reference, and `Patina.Geometry` is the only place outside those that uses PicoGK. `sandbox/` starts a program inside the macOS sandbox. There must never be an option to run a model without it, so tests that need that use `worker/tests/Patina.UnprotectedWorker`, which is never shipped. `worker/src/Patina.Checks` has the material list and the structural formulas, and must not depend on PicoGK or `Patina.Worker`. `worker/src/Patina.Preview` draws PNG images from an STL in plain C#. Nothing calls it yet, and it must not depend on PicoGK or a graphics library. `packages/requirements` reads, validates and approves `requirements.yaml`. `bench/problems` holds ten bracket problems for the benchmark, which nothing runs yet. `apps/` and `packages/ui` do not exist yet. Check that something exists before you refer to it, and update this file when you add it. Documents mostly describe **planned** work: never describe a planned feature as working. When you finish one, update "What works today" in the README.

## Read before you start

| Working on | Read |
| --- | --- |
| Anything | The issue, its parent epic, and [docs/decisions.md](docs/decisions.md) |
| Checks or formulas | [docs/verification.md](docs/verification.md) |
| Simulation (proposed, not built) | [docs/simulation.md](docs/simulation.md) |
| Worker, core, sandbox or file formats | [docs/architecture.md](docs/architecture.md) |
| Agent tools, MCP or model providers | [docs/agent.md](docs/agent.md) |
| Any interface | [docs/design.md](docs/design.md) |

If your work contradicts a document, stop and raise it. Don't quietly build something different.

## Rules that must not be broken

1. **Code decides pass or fail, never an AI model.** Don't add a path that lets a model set, edit or override a result.
2. **When unsure, report inconclusive.** Never turn a doubtful result into a pass.
3. **Every check ships with a test against a known answer,** and cites its source. Never loosen a tolerance just to make a test pass.
4. **Only the user can change a requirement.** Tools enforce this. Prompts are not enough.
5. **Treat generated models as hostile code.** They run in a separate, sandboxed process with no network. API screening is not a security boundary.
6. **Never read, store or log a Claude login.** Claude subscriptions work through the user's own, unmodified Claude Code.
7. **Never commit secrets,** and never pass keys or tokens to the geometry worker.
8. **Don't copy code from GPL projects** such as SOMA or CADAM. Patina is Apache-2.0.

## Languages

| Part | Language |
| --- | --- |
| Core, terminal app | TypeScript on Bun |
| Desktop app | Tauri 2, Next.js as a static export, shadcn, Tailwind |
| Geometry worker, checks, solver | C# on .NET 10 |
| Sandbox launcher | Rust |

The desktop interface has no API routes or server actions, because Tauri can't run them. That logic belongs in the core.

## Commands

```sh
bun run setup     # install .NET, Rust and packages into .tools
bun run check     # formatting, lint, types, changelog and links
bun run test      # every test
bun run build     # release builds
bun run format    # fix formatting
bun run patina build examples/bracket/model/Bracket.cs   # needs "bun run build" first
bun run generate  # rewrite the C# message types after changing packages/protocol
```

You need Bun and Node 22 or later. On macOS you also need the Xcode command line tools, on Linux a C compiler, and on Windows the Visual Studio C++ build tools. `scripts/dev.ts` lists what each command runs.

To run one tool yourself, use `bun scripts/tools.ts`, as in `bun scripts/tools.ts dotnet --version`. It uses the copy in `.tools` with the right variables.

Dependencies are locked. After changing C# packages, run `bun run setup` and commit the updated `packages.lock.json`.

## PicoGK notes

Confirmed by running PicoGK 2.4.1 on Apple Silicon:

- `using var lib = new Library(0.5f);` runs without a window. `Library.Go` opens the viewer, so don't use it here.
- The number passed to `Library` is the voxel size in millimetres. Halving it means up to 8 times the voxels.
- Pass `lib` to constructors, for example `new Voxels(lib, implicit, bounds)`.
- `voxels.CalculateProperties(out float volume, out BBox3 bounds)` gives volume in mm³.
- `BoolAdd`, `BoolSubtract`, `IntersectImplicit` and `Offset` change the object. Versions starting with `vox`, such as `voxOffset`, return a new one.
- `Voxels.voxFromVdbFile` opens a file of any voxel size and keeps the size it was saved with. Compare `fVoxelSize` yourself.
- Implicit shapes implement `IImplicit.fSignedDistance(in Vector3 p)`. Negative is inside.
- Shrinking and regrowing a part also rounds its corners, so lost volume alone doesn't mean a wall is too thin.

Don't guess at PicoGK methods. Look them up in the `PicoGK.xml` file inside the NuGet package.

PicoGK prefixes names by type, as in `fVolume` and `voxResult`. Use normal C# naming in our own code.

## Conventions

- Units are mm, N, MPa, kg, K, W and s. Put the unit in the name or type when it isn't obvious.
- Never show a result by colour alone. Use the icon and word as well.
- Error messages say what happened and what to do next.
- Write documents in plain English with British spelling. Say what has been tested and what hasn't.
- Add a dependency only when it clearly earns its place, and check that its licence is compatible.

## Local tools

`bun run setup` installs tools into `.tools/`, which Git ignores. Don't write outside the repository. Always run .NET through `scripts/tools.ts` or with the same variables, because its first run otherwise adds a certificate to the user's keychain.

## Making a change

1. Pick an issue whose blockers are closed.
2. Branch from `main`, for example `12-min-wall-check`. Nobody pushes to `main` directly.
3. Keep the change to that issue. Open a new issue for anything else you find.
4. Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) if users would notice the change.
5. Run the commands above, then open a pull request using the template and include `Closes #12`.
6. Report honestly what you ran and what you didn't.

Commit messages start with a verb: "Add minimum wall check". Give pull requests a title in the same style, because it can become the commit message.

Releases are described in [CONTRIBUTING.md](CONTRIBUTING.md#releases). Don't create version tags unless a maintainer asks.
