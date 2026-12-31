# Guide for coding agents

Patina is an open-source AI workbench for computational engineering, built on PicoGK. A user describes a part, an agent writes a PicoGK model in C#, and ordinary code checks the result against the user's requirements.

This file is for agents working **on** Patina. For the design agent **inside** Patina, see [docs/agent.md](docs/agent.md).

## Current state

**Foundations.** `patina build` turns a model into a measured STL, with time and memory limits. The command and the client for the worker are in `packages/core`. `packages/protocol` defines the messages between the core and the worker. `worker/src/Patina.Worker` compiles, `Patina.Runner` is the separate process that runs generated code, `Patina.Sdk` is the only Patina code a model can reference, and `Patina.Geometry` is the only place outside those that uses PicoGK. `sandbox/` starts a program inside the sandbox of each system. On Windows the launcher stays beside the program, so the limits look at the program through `LaunchedProgram.cs`. On Linux it stays too, so the memory limit follows everything that the launcher started. There it uses Bubblewrap and a filter for system calls in `linux.rs`: add no call to what a model may use without knowing what it opens, above all nothing that makes memory or processes that the limits can't see. `sandbox/allow-on-ubuntu.sh` may only ever name Patina's launcher, never Bubblewrap. `sandboxProblem` in `packages/core/src/sandbox.ts` says early that the sandbox can't start, before a model costs anything, and decides nothing. It gives no access to the registry, which holds people's keys: never add that. `worker/Directory.Build.targets` is why PicoGK loads without it. There must never be an option to run a model without it, so tests that need that use `worker/tests/Patina.UnprotectedWorker`, which is never shipped. `ModelScreen.cs` refuses calls a model has no use for, and that test worker skips it so the sandbox is tested on its own. `worker/src/Patina.Checks` has the material list and the structural formulas, and must not depend on PicoGK or `Patina.Worker`. It also has the formulas for heat transfer and pressure drop (`HeatFormulas.cs`), water's properties (`LiquidWater.cs`, copied from IAPWS), `WallConduction.cs`, which takes off the heat that runs back along the wall, `WallSection.cs`, which solves how heat spreads in the metal between the channels, in the cuts that `FluidChannels.cs` makes across the finished part, and `HeatExchanger.cs`, which puts them together for channels of known size. `HeatChecks.cs` turns that into results, which are always inconclusive (row 48 in docs/decisions.md): never let one pass or fail before the maintainer decides that, and never one for a lattice. `OpenBecause.Undecided` on such a result says only that there is no doubt about its number, so that an agent sees whether a design comes closer (row 54): never give it to a number with a doubt, and never decide anything by it. Their published examples have to be met within 1%: never raise it. `ReferenceDesignTests.cs`, in the tests of `Patina.Checks` and `Patina.Worker`, compares them with two measured heat exchangers. Those limits (row 52) must never be raised either, and the misses in docs/verification.md have to match. `FlowingFluids.cs` in `Patina.Worker` gives it the channels, which `FluidChannels.cs` in `Patina.Geometry` measures on the finished part, never from what a block or a mark says. In the trials they were within 3%: never raise that limit in `ChannelSizeTests.cs` or `ChannelBlockTests.cs`. `worker/src/Patina.Solver` has the stress solver, and the heat solver, which `max_temperature` uses, through `TemperatureReader.cs`. Both run on `ConjugateGradients.cs`, and `Multigrid.cs` saves the stress solver most of the steps. It must never change an answer. They work on a plain grid of voxels, and must not depend on PicoGK or `Patina.Geometry`. `Simulation.cs` in `Patina.Worker` gives the stress solver the part, the loads and the supports, at two voxel sizes. `StressReader.cs` reads its answer, and `SharpPlaces.cs` finds where a stress can't be trusted. `SimulationChecks.cs` in `Patina.Checks` turns that into results. Which of them may pass or fail is row 40 in docs/decisions.md, and `Decided` is the only place that does it: never loosen it, and never let a temperature pass or fail before the maintainer decides that, nor a load that counts what the temperatures do (`Warmth`, row 53): `Decided` answers those before anything can pass. `Warming` in `StressProblem.cs` gives the stress solver the temperatures from the heat solver, on the same voxels, and `BrickElement.cs` has to let its extra shapes grow too, or a free bar shows stress. `ValidationTests.cs`, in the tests of `Patina.Solver` and `Patina.Worker`, compares both with known answers. The errors in docs/simulation.md have to match, and their limits (rows 32 and 53 in docs/decisions.md) must never be raised. `worker/tools/Patina.SolverSpeed` measures time and memory for docs/simulation.md, and `.github/workflows/speed.yml` runs it on every system when asked. `worker/tools/Patina.CrossCheck` compares the stress solver with CalculiX, a separate program under the GPL that is never shipped or called by anything else. It has no sandbox, so it may only build the parts that are compiled into it. `worker/src/Patina.Preview` draws PNG images from an STL in plain C#. The worker's `render` message uses it, and it must not depend on PicoGK or a graphics library. The worker's `estimate` message runs the formulas whose inputs are all numbers. An estimate's `OutsideRange` is only for showing, never to hold against a limit. Its `annotate` message (`VoxelNotes.cs`) copies voxels with text beside them, for `patina export` (`export.ts`, with `three-mf.ts` and `zip.ts`), which only repeats recorded results and refuses files that changed since the version was saved. `patina report` (`report.ts`, drawn by `report-md.ts` and `report-pdf.ts`) does the same as a document. Whatever draws it must escape its text, which can come from a model. `packages/requirements` reads, validates and approves `requirements.yaml`. `bench/problems` holds ten bracket and seven heat exchanger problems, with a known design for the fourteen that can be solved, which `patina bench` (`packages/bench`, and `bench.ts` in `packages/core`) gives to an agent with nobody at the keyboard. Patina judges the final model itself, in `bench-judge.ts`. It approves the problems' own requirements, only in the fresh copies it makes, and must never be able to approve anything in a user's project. `reviewer.ts` in `packages/agent` is the reviewer behind `/concerns`. It gets no tools and its words are only an opinion, so keep it away from results and requirements. `patina bench reviewer` measures it with gaps that code plants (`reviewer.ts` in `packages/bench`). Before it runs another agent or account unattended, read that provider's terms and update [bench/README.md](bench/README.md). `packages/reference` is a searchable PicoGK reference for agents, generated by `worker/tools/Patina.ApiReference`; `patina build` uses it for hints under compile errors. `scripts/package.ts` bundles the worker with .NET, and `scripts/installer.ts` (`bun run installer`) adds the desktop app and the core for a `.dmg`, `.exe` or `.deb` called `patina-cad`, with notices from `scripts/licences.ts`. `.github/workflows/installers.yml` installs and uses each one with `scripts/try-installer.ts`, and `release.yml` signs them with `scripts/sign-release.sh`. `updates.rs` in the desktop app's shell looks for updates and installs one, in the list that `scripts/latest.mjs` writes: only after the person agrees, only the version shown, and only with a signature that names it. Never loosen that. Never ask for, open or replace the real signing key: the maintainer has it. `packages/mcp` offers the agent tools over MCP, started by `patina mcp`; `packages/core` gives it builds, versions, estimates and images. `packages/acp` starts other agents over the Agent Client Protocol with those tools, for `patina agent`. `packages/agent` is the built-in agent's loop, on the same tools, with adapters for local models and for API keys kept in the system keychain, and for ChatGPT plans, for `patina chat` (`chat.ts`), `patina keys` (`keys.ts`) and `patina chatgpt` (`chatgpt.ts`). `guided.ts` in `packages/mcp` is the guided mode for small local models (`--guided`): code writes the C# from blocks and sizes. Its advice after a check must never change a result, and it must never change a model that was edited by hand. `apps/tui` is the terminal app that `patina chat` opens at a terminal, and that `patina watch` (`watch.ts`) opens without a conversation, beside another agent. It draws what the core gives it (`project-view.ts`, the part from `preview.ts`, and the models to pick from `catalogue.ts` in `packages/agent`) and passes on what the user types. It must never approve or change anything itself, or read the project's files. `last-build.ts` keeps the part that was built or checked last, for both apps to show. `agent-work.ts` says in `.patina/agent-work.json` that an agent is building or checking, for the desktop window to show, and nothing may be decided or stopped by it. `.patina/last-check.json` holds the latest check for showing only, and must never decide whether a version passes. `patina connect claude` (`connect.ts`) adds it to the user's own Claude Code, with the instructions in `packages/core/src/claude-skill.md`. Update those when an agent tool changes. Find any other program with `findProgram`, never `Bun.which`, and start it in a project's folder with `environmentInProject`, both from `packages/acp` (`ONLY_ON_PATH` in `terminal.rs`), or Windows may run the project's own program instead, and keep `--cwd` in `serverCommand`, or Bun loads the project's `bunfig.toml`. `review.ts` holds the review, for `patina review`, the terminal app and the desktop window. Only the window approves, for now (decision 36): `planApproval` works out what approving would write without writing it, and `approval.rs` in the shell checks that it approves exactly what was shown and writes it when the user presses Approve. `apps/desktop/scripts/sidecar.ts` compiles the core so that it never loads a project's `bunfig.toml` or `.env`: keep it so. Never let `patina review`, the terminal app, `patina serve`, an MCP tool or any other command approve. `apps/desktop` is the desktop app: a Tauri 2 shell (`src-tauri`) that starts the core as a sidecar, `patina serve` (`serve.ts`, in the whole `patina` command, which `sidecar.ts` compiles into one program), and a static Next.js export that draws what the core sends. The messages between them are in `packages/app-protocol`, over standard input and output, never a port. `patina serve` must never accept an approval, because anything with a shell can start it (decision 36). `app-chat.ts` runs the built-in agent for the window's chat (decision 45), with the same tools and limits as `patina chat`, and words what Patina says for the window (`forWindow`). The page draws the model's Markdown with `markdown.tsx`: never add HTML, links or a result's colours to it. `guideFor` in `project-view.ts` decides which step comes next, and `version.detail` sends a version as data, never as text to take apart. Its slow work for the sliders, `app-work.ts`, checks and saves only as `patina check` and `patina save` do. The part comes from `part-mesh.ts`, which reads the STL (`stl.ts`), simplifies it and maps each load's stress, and the temperature, which the worker saves per surface triangle (`StressField` and `TemperatureField` in `SimulationChecks.cs`, recorded beside a kept part as `kept-fields.ts` and `KeptStress` in `mcp.ts` say), onto what is shown. It is for showing only, like the places that results carry (`CheckPlace` in `CheckResult.cs`), and must never decide a result. `Simulation.cs` also saves each load's part, stress and movement (`SaveWithFields` in `PicoGKPart.cs`), which `versions.ts` keeps in a version's `simulation` folder. `simulations.ts` in `packages/core` puts what each load did into a few lines for an agent. Neither may decide a result. `RegionLocks.cs` in `Patina.Worker` compares the regions with the limits that the user approved (row 41 in docs/decisions.md), and may only make a result inconclusive, never pass or fail it. `best.ts` in `packages/core` picks the best design so far, which `versions.ts` keeps and `restore_best` goes back to. It is never a version and must never touch `requirements.yaml`. `patina bench --without-simulation` hides the simulated results from the agent only, never from `bench-judge.ts`. `compareInApp` in `project-view.ts` compares two versions for the app, with `line-diff.ts`. The compiled core finds the worker with `installationFor` in `worker.ts`, from its own place, never from a setting. In one program there are no files beside the code, so import what it needs with `with { type: "text" }` or `"file"`, never through `import.meta.dir`. `terminal.rs` in the shell runs a short, fixed list of programs in terminal panels: the user's own Claude Code, and `patina keys` and `patina chatgpt` for the settings, so that a key or sign-in is only ever typed into Patina's own command. Never add a way for the page or the core to choose another program or its arguments, or to write to a panel the user didn't type into. Running `patina review` in a panel isn't needed, because the window approves itself. `projects.rs` in the shell shows the system's dialogs and runs `patina export` and `patina report` for a version number and a format from its own list: never let the page name a path. `scene.ts`, `studio.ts` and `normals.ts` in `apps/desktop/src/lib` draw the part. Simulation colours take no light there, so that they match their scale, and the patina is only for a saved version that the core says passed (decision 46). `settings.ts` in `packages/core` reads what the settings show, and never a key, and keeps the user's own defaults in the keychain. `docs/guide.md` is the user guide, which explains each check in plain words: keep it right when a check, a material or a button changes. `examples` holds its four projects, and `examples.e2e.ts` in `packages/core` rebuilds them and compares them with what their pages say. `example.ts` makes the example project for a first run, and never puts it over existing files or approves its requirements. `packages/ui` holds the colours (`tokens.ts`, which a test compares with docs/design.md and with `theme.css`, Tailwind's copy) and the shared components, such as `ResultBadge`. Take every colour from there. Check that something exists before you refer to it, and update this file when you add it. Documents mostly describe **planned** work: never describe a planned feature as working. When you finish one, update "What works today" in the README.

`packages/core` also saves, lists, compares, restores and rebuilds versions of a project, in `versions.ts`. `worker/src/Patina.Checks` also has the mass, size, single body, minimum wall, minimum gap, overhang and trapped powder checks and the distance between two regions (row 55 in docs/decisions.md: never raise `DistanceErrorVoxels`), in `PartChecks.cs`, and the through hole check, in `HoleChecks.cs`. `RequirementChecks.cs` in `Patina.Worker` runs them during a build, on the same part that is saved, for `patina check` and `patina save`. The wall and gap checks can be limited to a region: `RegionEdge.cs` finds the triangles too close to its edge to be sure about. A check that isn't listed there is reported as `not_checked`. The limits for metal printing in `Printing/` aren't used there: the core has a copy of the two default widths, in `packages/requirements/src/checks.ts`, and a test compares them.

`Patina.Sdk` has the building blocks for models, such as `Plate` and `BoltHole`, and `Regions`, with which a model names places on the part. The runner saves the regions as shapes, and `PicoGKPart.FindRegions` measures them. They come from generated code, so `RegionFile.cs` trusts nothing in them. `RegionProblems.cs` stops a build whose requirements name a region that isn't marked. `Fluids` is the same for spaces where fluids flow and their openings: `FluidFile.cs` reads them and trusts nothing, `FluidSpaces.cs` finds where they overlap, and `FluidProblems.cs` stops the build. How much may overlap is row 47 in docs/decisions.md: never loosen it. `FluidSearch.cs`, with `FluidGrid.cs`, `FluidSky.cs`, `FluidMouths.cs`, `FluidRoutes.cs` and `FluidWalls.cs` in `Patina.Geometry`, follows the fluids through the finished part, and `FluidChecks.cs` in `Patina.Checks` decides what passes for `separate_fluids` and `min_fluid_wall` (row 50). Only the part's own voxels may say what is open. A mark comes from generated code and may never hide a hole: a doubt about an opening is inconclusive. Where the outside begins is worked out from the part (`FluidSky.cs`), so nothing in a port may be left out as if it were outside. Never let a hole of 2 voxels pass in `FluidPathTests.cs`. When a block changes, update `packages/mcp/src/blocks-guide.ts`, which a test compares with the C# code.

## Read before you start

| Working on | Read |
| --- | --- |
| Anything | The issue, its parent epic, and [docs/decisions.md](docs/decisions.md) |
| Checks or formulas | [docs/verification.md](docs/verification.md) |
| Simulation (partly built) | [docs/simulation.md](docs/simulation.md) |
| Worker, core, sandbox or file formats | [docs/architecture.md](docs/architecture.md) |
| Agent tools, MCP or model providers | [docs/agent.md](docs/agent.md) |
| Any interface | [docs/design.md](docs/design.md) |
| Sign-in, keys, agents or files from a project | [docs/security.md](docs/security.md) |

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
bun run test      # every test. "bun run test code" runs one part: scripts/dev.ts lists them
bun run build     # release builds
bun run format    # fix formatting
bun run package   # worker, .NET and sandbox launcher in dist/. Needs "bun run build" first
bun run installer # the installer for this system, in dist/release
bun run patina build examples/bracket/model/Bracket.cs   # needs "bun run build" first
bun run generate  # rewrite the C# message types after changing packages/protocol
```

You need Bun and Node 22 or later. On macOS you also need the Xcode command line tools, on Linux a C compiler and Bubblewrap ([one more step on Ubuntu](CONTRIBUTING.md#setting-up)), and on Windows the Visual Studio C++ build tools. `scripts/dev.ts` lists what each command runs.

To run one tool yourself, use `bun scripts/tools.ts`, as in `bun scripts/tools.ts dotnet --version`. It uses the copy in `.tools` with the right variables.

Dependencies are locked. After changing C# packages, run `bun run setup` and commit the updated `packages.lock.json`.

## PicoGK notes

Confirmed by running PicoGK 2.4.1 on Apple Silicon:

- `using var lib = new Library(0.5f);` runs without a window. `Library.Go` opens the viewer, so don't use it here.
- The number passed to `Library` is the voxel size in millimetres. Halving it means up to 8 times the voxels.
- `new Library` starts a timer that counts the memory of every shape each 10 s, on another thread. While a shape was being changed, that ended 6 of 186 repeated builds in CI (#230), so open the library with `KernelLibrary.Open`, which turns the timer off and tells .NET about the memory in a safe way.
- Pass `lib` to constructors, for example `new Voxels(lib, implicit, bounds)`.
- `voxels.CalculateProperties(out float volume, out BBox3 bounds)` gives volume in mm³.
- `BoolAdd`, `BoolSubtract`, `IntersectImplicit` and `Offset` change the object. Versions starting with `vox`, such as `voxOffset`, return a new one.
- `Voxels.voxFromVdbFile` opens a file of any voxel size and keeps the size it was saved with. Compare `fVoxelSize` yourself.
- Implicit shapes implement `IImplicit.fSignedDistance(in Vector3 p)`. Negative is inside.
- Shrinking and regrowing a part also rounds its corners, so lost volume alone doesn't mean a wall is too thin.

Confirmed on Windows x64 with PicoGK 2.4.1:

- Bounds that cut through an implicit shape's solid material can leave holes in the surface. Make them larger, or intersect the shape with a solid.
- An implicit shape whose value changes about 7 times faster than the distance to its surface gives a surface with holes. At 5 times it was still closed.
- `CalculateProperties` took over 30 s on a part with 30 million triangles. Patina measures the surface instead, in 3 s.
- Reading a stored name or text, as with `bGetNameAt`, ends the process without a word ([PicoGKRuntime #32](https://github.com/leap71/PicoGKRuntime/issues/32)). Numbers can be read. Use `StoredText.cs` for text.
- Windows often misses the files beside `picogk.26.dll` the first time after they are copied, if they aren't in System32. `NativeFiles.cs` loads them by path first, in the runner and in `PicoGKPart.Open`.

Confirmed on Linux x64 with PicoGK 2.4.1:

- `CalculateProperties` counts a sealed void as solid, although `bIsInside` is false inside it. A hollow sphere, made with `voxShell` or by subtracting a smaller sphere, measures about the same as the full sphere until the void is opened. See `packages/reference/examples/ShellAndOffset.cs`.
- A VDB file with several fields gives them back in the order of their names, not in the order they were added.
- Distances are kept up to 3 voxels to each side of a surface. Deeper inside or further out, they stay at 3 voxels.

Don't guess at PicoGK methods. Search `packages/reference` (`search` and `suggest`), which lists every public member, including the ones `PicoGK.xml` leaves out.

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
