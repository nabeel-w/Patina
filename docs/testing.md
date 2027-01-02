# Tests

> **Status:** built. This page lists every test file in Patina and what it proves. A test checks that none is missing here. What the tests found, with every error and every miss, is in [verification](verification.md) and [simulation](simulation.md).

Patina says whether a part meets its requirements, so the worst bug that it can have is a wrong pass. Most tests exist to prevent one. They compare Patina with answers that were known before: a formula, a textbook, a measurement that others published, or a shape whose size is exact.

## The rules

1. **Every check has a test against a known answer,** and the test names its source.
2. **The allowed error is set before the first result,** and written down in [decisions](decisions.md). A limit chosen afterwards proves nothing.
3. **A limit is never raised to make a test pass.** If a method misses it, the method changes, the check asks for more voxels, or the miss is published.
4. **Published numbers are tested too.** Where a test and a table give the same number, such as in the [validation cases](simulation.md#validation-cases), the test reads the table and fails if it is no longer true.
5. **A doubtful case has to come out as inconclusive,** never as a pass. Many tests check only that.

## Run them

```sh
bun run setup
bun run test              # everything
bun run test csharp       # one part
bun run check             # formatting, types, changelog and links
```

| Part | What runs |
| --- | --- |
| `code` | TypeScript: the core, agents, interfaces, requirements and scripts |
| `builds` | C#: what builds many parts through a real worker, such as the sandbox, regions and fluids |
| `csharp` | C#: everything else, with the solver, formulas and checks |
| `app` | The whole `patina` command with a real worker, the package, and the sandbox launcher in Rust |
| `designs` | The benchmark's fourteen known designs and the five example projects, built and checked |
| `desktop` | The desktop app's window and its Rust shell |

**Every pull request runs all of them on macOS ARM64, Windows x64 and Linux x64.** Each part has a computer of its own, and a test makes sure that none is left out on any system. A few tests are skipped where a system can't do what they need, such as making links on Windows.

## Stress and movement

These are in `worker/tests/Patina.Solver.Tests`, and run on plain voxels without PicoGK.

| File | What it proves |
| --- | --- |
| `BrickElementTests.cs` | One voxel takes no force when it moves or turns whole, and bends with the energy that beam theory gives |
| `VoxelStressSolverTests.cs` | An even pull gives even stress (the patch test), a bar has force over section, and a cantilever bends as beam theory says. Small irregular parts give the same answer as solving every equation directly |
| `ValidationTests.cs` | Every row of the [validation table](simulation.md#validation-cases) is true and within its limit, with the cases in `ValidationCases.cs` |
| `StressReaderTests.cs` | The stress read from a stepped surface is that of the real shape: tilted bars, a hole, a thick pipe. Where two voxel sizes agree, the finer one is within its limit |
| `SettledStressTests.cs` | The fillet that Patina advises settles a stress, and half of it doesn't. Away from the end of a held bar, the stress is that of the formula |
| `SharpPlacesTests.cs` | Sharp inside corners and the edges of supports are found, and outside corners aren't |
| `LoadCaseTests.cs` | A force keeps its total at any voxel size, a pressure uses the real surface, and a load that can't be placed is refused with the reason |
| `MultigridTests.cs` | The quicker method gives the same answer as the plain one, in few steps, and goes on without it where it doesn't help |
| `MemoryTests.cs` | The memory is estimated before a run starts |

These start from a PicoGK model and end at the result that a person sees. They are in `worker/tests/Patina.Worker.Tests`, and in `Patina.Checks.Tests` for the rules alone.

| File | What it proves |
| --- | --- |
| `Patina.Worker.Tests/ValidationTests.cs` | A plate with a hole has the handbook's stress, and a thick pipe that of Lamé's formulas, also on voxels that were joined for the simulation |
| `SimulationTests.cs` | On real parts, the supports push back with the whole load, and a part that isn't held says so |
| `SimulatedCheckTests.cs` | A cantilever passes and fails as beam theory says. A part that would bend for good or move very far doesn't pass. A missing material value is never guessed. A part that was built again with smaller voxels is simulated on larger ones, unless its walls or gaps are too thin for them |
| `SimulationChecksTests.cs` | The [rules for passing and failing](verification.md#when-a-simulation-passes-or-fails): a doubt never passes, whatever the number |
| `WholeAreaTests.cs` | A pressure gets the area of the whole face, for flat faces, fillets, bosses, holes and edges |
| `RegionLockTests.cs` | A load or a support that shrank or moved gives no result |
| `SimulationFileTests.cs` | What is saved of each simulation, and that saving never costs a result |

## Vibration, buckling and repeated loads

| File | What it proves |
| --- | --- |
| `VibrationTests.cs` | The [published table](simulation.md#how-a-part-shakes-and-buckles) for beams, plates and columns is true. In small random parts, the lowest frequency and the lowest buckling load are the same as when every one is worked out. The cases are in `VibrationCases.cs` and `BucklingCases.cs` |
| `SimulatedCheckTests.cs` | Through a real worker, a bar shakes as beam theory says and buckles as Euler says |
| `SimulationChecksTests.cs` | A frequency passes only by decision 57, buckling never passes, and a repeated load is never decided. The fatigue formula gives a published example within 1% |

## Heat and flow

[Heat and flow](heat.md) explains how these fit together.

**Temperature, and the stress it causes:**

| File | What it proves |
| --- | --- |
| `VoxelHeatSolverTests.cs` | The heat solver against formulas: a flat wall, a wall between two fluids, a thick pipe and a cooling fin. It says why when there is no answer |
| `TemperatureReaderTests.cs` | The surface of a flat wall reads the straight line that it should |
| `HeatCheckTests.cs` | Through a real worker, the hot end of a heated bar is within 2% of what conduction gives, and the result stays inconclusive |
| `WarmingTests.cs` | A free part grows without stress, a colder one is pulled as much as a warmer one is pushed, and a force and warmth add up |
| `WarmLoadTests.cs` | Through a real worker, a bar that can't get longer has the stress of its expansion, and nothing passes |

**Heat between fluids:**

| File | What it proves |
| --- | --- |
| `HeatFormulasTests.cs` | Published worked examples within 1%, and the tables against solutions that don't use them |
| `SettlingFlowTests.cs` | The formulas for a flow that is still settling, against flows followed step by step |
| `LiquidWaterTests.cs` | Water's properties against the values that IAPWS publishes for checking a program |
| `WallConductionTests.cs` | Heat that runs back along the wall, within 0.1% of the cases with an exact answer |
| `WallSectionTests.cs` | Heat that spreads in the metal between channels, within 3% of exact answers |
| `HeatChecksTests.cs` | The films, the wall and the fluids put together. Nothing passes or fails, and each doubt is named |
| `Patina.Checks.Tests/ReferenceDesignTests.cs` | The exchanger of García-Hernando and others is off by what the documents say, misses included |
| `Patina.Worker.Tests/ReferenceDesignTests.cs` | The exchanger of Dang and others, built by Patina, does what they measured, within its limits |
| `FluidFlowTests.cs` | Both checks give the number for the sizes that were drawn. Without a material, or with a leak, there is none |

**Flow through a lattice:**

| File | What it proves |
| --- | --- |
| `VoxelFlowTests.cs` | The flow solver against channels, pipes, spheres, a gyroid and a box with a moving lid, and against [printed gyroids](simulation.md#compared-with-printed-gyroids) that others measured. The tables in the documents have to match, with the two misses. The cases are in `FlowCases.cs` |
| `FlowHeatTests.cs`, `HeatCellTests.cs`, `HeatEntryTests.cs` | The heat that a flow carries through [channels](simulation.md#heat-with-a-known-answer), [one cell of a lattice](simulation.md#one-cell-of-a-lattice) and [a gyroid that others simulated](simulation.md#iyers-gyroid), with its miss. `HeatReference.cs` is the second method that the cells are compared with. Three slow cases run only when `PATINA_SLOW_TESTS` is set |
| `LatticeFlowTests.cs` | The repeat is found on the finished part, the pressure drop is within 5% of the drawing's, and a flow that turns back gets no number. The simulated heat decides nothing |

**Channels and leaks:**

| File | What it proves |
| --- | --- |
| `ChannelSizeTests.cs` | Channels are measured within 3% on the finished part. Bent, uneven or blocked ones are doubted |
| `ChannelBlockTests.cs` | The blocks for channels, fins and manifolds have the volumes worked out by hand. Heat spreads between channels as the heat solver says |
| `GyroidCoreTests.cs` | The two fluids of a gyroid core stay apart, and its sizes are right |
| `FluidPathTests.cs` | **No hole of two voxels between two fluids ever passes,** and blocked channels are found. Marks in a model can't hide a hole |
| `FluidChecksTests.cs` | What passes and fails once the fluids have been followed |
| `FluidSpaceTests.cs`, `FluidTests.cs` | Spaces that overlap stop a build, and what a model marks is never trusted |

## Shape and printing

| File | What it proves |
| --- | --- |
| `GeometryTests.cs` | Volume, pieces, walls, gaps, overhangs and voids on shapes with known sizes. A damaged surface is refused |
| `PartChecksTests.cs` | The rules for mass, size, single body, walls, gaps, overhangs and trapped powder |
| `HoleTests.cs`, `HoleChecksTests.cs` | Holes are found with their place and width, and blind, bent or doubtful ones never pass |
| `DistanceTests.cs` | Distances between regions are known to a voxel |
| `RegionTests.cs`, `RegionWidthTests.cs` | Named regions are measured, and a check in one region looks only there |
| `RequirementTests.cs` | Each requirement reaches the right check with the right numbers, and one without a check never passes |
| `BlockTests.cs`, `GyroidBlockTests.cs` | The building blocks have the sizes and volumes worked out by hand |
| `SupportSpaceTests.cs` | The space below overhangs against shapes worked out by hand |
| `PrintEstimateTests.cs`, `PrintMeasureTests.cs` | The time and cost of a print against jobs that others timed, misses included |
| `PrintPresetsTests.cs`, `PrintTestTests.cs` | The suggested limits match their source, and the test print has the sizes that it says |
| `ScanComparisonTests.cs`, `ScanFileTests.cs`, `SurfaceTests.cs`, `ScanWorkTests.cs` | Made-up scans with a known bump, dent and position. A bad file is refused |
| `StructuralFormulasTests.cs` | Each strength formula against a printed example from a textbook |
| `MaterialListTests.cs` | Every material value has a source and a condition, and a missing one isn't guessed |

## Building, limits and the sandbox

| File | What it proves |
| --- | --- |
| `SandboxTests.cs` | **Attacks that work without the sandbox fail inside it.** Nothing runs if the sandbox can't start |
| `ScreenTests.cs` | Calls that a model has no use for are refused before anything runs, with the line |
| `VectorElementTests.cs` | No code sets an element of a vector by its index, which [.NET 10 can get wrong](agent.md#what-a-model-can-use), and a model that does is refused |
| `LimitTests.cs` | Endless loops and models that use too much memory are stopped, also through programs that they start |
| `BuildTests.cs` | Models compile and run, errors say where, and a model can't see the worker |
| `ServerTests.cs`, `MessageTests.cs` | The worker answers its messages, refuses another version, and can be cancelled |
| `EstimateAndRenderTests.cs`, `PreviewRendererTests.cs` | Formulas and images on request. Areas in an image are within 1% of the exact ones |
| `KernelLibraryTests.cs`, `VoxelNotesTests.cs` | PicoGK's memory timer stays off, and text stored beside voxels changes no shape |
| `DocumentationIdTests.cs`, `ExampleTests.cs`, `ReferenceTests.cs` | The PicoGK reference for agents matches the library, and its examples run |
| `sandbox/tests/linux.rs`, `sandbox/tests/macos.rs`, `sandbox/tests/windows.rs` | The launcher on each system: what a program can read, write and leave open |

## The core and the agents

TypeScript, next to the code that each one tests.

| Folder | Files | What they prove |
| --- | --- | --- |
| `packages/core/src` | `cheating.test.ts` | **An agent has no tool to approve requirements, or to mark a version as passed** |
| | `verdict.test.ts`, `versions.test.ts`, `version-commands.test.ts`, `versions.e2e.ts` | A version passes only when every approved requirement passed with fine voxels. Saved versions can be restored and rebuilt |
| | `requirements.test.ts`, `review.test.ts`, `refine.test.ts`, `regions.test.ts` | Limits are converted and never rounded across, and a review shows every change. A check is built again with voxels that can settle it |
| | `build.test.ts`, `build.e2e.ts`, `sandbox.test.ts`, `project.test.ts`, `last-build.test.ts`, `cli.test.ts` | The `patina build` command, its limits and its messages |
| | `mcp.test.ts`, `mcp.e2e.ts`, `connect.test.ts`, `agent.test.ts`, `agent.e2e.ts`, `agent-work.test.ts` | The tools that agents get, and how other agents are connected |
| | `chat.test.ts`, `chat.app.test.ts`, `chat-models.test.ts`, `app-chat.test.ts`, `chatgpt.test.ts`, `keys.test.ts`, `settings.test.ts` | Conversations, sign-in and keys. A model's words can't pass for Patina's, and no key is shown |
| | `shape-agents.test.ts`, `app-agents.test.ts`, `shapes.test.ts` | [One agent for each shape](agent.md#one-agent-for-each-shape): each works in a copy, one builds at a time, and nothing in the project changes but the shapes that they keep. None starts before the person says so |
| | `optimise.test.ts`, `optimise.e2e.ts`, `explore.test.ts`, `explore.e2e.ts`, `best.test.ts`, `app-work.test.ts` | The searches propose and never decide, and find what trying every size finds |
| | `simulations.test.ts`, `part-mesh.test.ts`, `stl.test.ts`, `preview.test.ts`, `pictures.test.ts` | What people and agents are shown of a simulation. Simplifying a part never loses its peak |
| | `view.test.ts` | The part's own window starts only Patina's desktop app, from its fixed place, and says why when it can't open |
| | `export.test.ts`, `report.test.ts`, `slicers.test.ts`, `print-estimate.test.ts`, `compare-scan.test.ts`, `serve-printing.test.ts` | Files, reports, slicers and scans repeat what was recorded, and decide nothing |
| | `serve.test.ts`, `project-view.test.ts`, `line-diff.test.ts` | What the desktop window gets from the core |
| | `bench.test.ts`, `bench.e2e.ts`, `designs.e2e.ts`, `example.test.ts`, `examples.e2e.ts`, `guided.e2e.ts`, `package.e2e.ts` | The benchmark and its known designs, the examples against what their pages say, and the package |
| `packages/requirements/src` | `parse.test.ts`, `units.test.ts`, `changes.test.ts`, `limits.test.ts`, `regions.test.ts`, `store.test.ts`, `bench.test.ts`, `docs.test.ts` | `requirements.yaml`: mistakes are named, units are exact, looser changes are marked, and approvals are kept |
| `packages/optimiser/src` | `search.test.ts`, `front.test.ts` | The searches against problems whose best answer is published |
| `packages/agent/src` | `loop.test.ts`, `progress.test.ts`, `budget.test.ts`, `ideas.test.ts`, `reviewer.test.ts`, `providers.test.ts`, `local.test.ts`, `chatgpt.test.ts`, `catalogue.test.ts`, `prices.test.ts`, `secrets.test.ts`, `sdk.test.ts` | The built-in agent stops by code's rules, counts its cost and keeps keys out of sight. Several agents never go past their one limit together. Providers are stand-ins |
| `packages/mcp/src` | `server.test.ts`, `guided.test.ts`, `stdio.test.ts` | The tools over MCP, and the guided mode for small models |
| `packages/acp/src` | `session.test.ts`, `environment.test.ts` | Other agents ask before each step, and a project can't put its own program in their place |
| `packages/bench/src` | `bench.test.ts`, `reviewer.test.ts` | How runs are scored, and that a false pass is counted as one |
| `packages/app-protocol/src`, `packages/protocol/src` | `rpc.test.ts`, `messages.test.ts` | Messages that don't match their definition are refused |
| `packages/reference/src`, `packages/ui/src` | `index.test.ts`, `tokens.test.ts` | The PicoGK search, and colours that can be read |
| `scripts` | `changelog.test.mjs`, `latest.test.mjs`, `licences.test.ts`, `ci.test.ts`, `tests-listed.test.ts` | Releases, licences, that CI runs every part, and that this page lists every test |
| `site` | `site.test.ts` | The website: every link, picture and heading in it exists, the downloads are the newest release's, its search finds the right heading for real questions and misspelt words, its chart has the published errors, and its strip puzzle agrees with beam theory |

## The apps

| Folder | Files | What they prove |
| --- | --- | --- |
| `apps/desktop/src/components` | `components.test.tsx`, `interaction.test.tsx`, `markdown.test.tsx`, `updates.test.tsx` | A result always has an icon and a word, only a passed version turns green, and a model's text can't look like a result |
| `apps/desktop/src/lib` | `view.test.ts`, `window.test.ts`, `session.test.ts`, `sliders.test.ts`, `typed.test.ts`, `terminal.test.ts`, `search.test.ts`, `explore.test.ts`, `difference.test.ts`, `inferno.test.ts`, `normals.test.ts`, `shade.test.ts`, `dress.test.ts`, `ground.test.ts` | What the window draws and says, and how it follows the core. The grid's numbers and the origin are right wherever a part lies, the grid never crosses the part, and no light changes a simulation's colours |
| `apps/desktop/scripts` | `sidecar.test.ts` | The compiled core never loads a project's settings |
| `apps/desktop/src-tauri/src` | `approval.rs`, `core.rs`, `lib.rs`, `projects.rs`, `terminal.rs`, `updates.rs` | The shell approves only what was shown, runs only programs from a fixed list, and installs only signed updates |
| `apps/tui/src` | `app.test.ts`, `markdown.test.ts`, `preview.test.ts`, `logo.test.ts` | The terminal app at several widths, and that it can't approve |

## What runs at other times

| What | When | What it does |
| --- | --- | --- |
| [Installers](../.github/workflows/installers.yml) | Before every release, and when something that they depend on changes | Installs Patina on each system, builds, saves and exports the example, opens the window and removes it again |
| [Clean computer](../.github/workflows/clean-computer.yml) | When the package changes | Builds the example where no developer tools are installed |
| [Updates](../.github/workflows/updates.yml) | When updates change | Lets a real copy update itself on macOS and Windows |
| [Solver speed](../.github/workflows/speed.yml) | By hand | Measures the [time and memory](simulation.md#speed-and-memory) of the solvers |
| `worker/tools/Patina.CrossCheck` | By hand | Compares the stress solver with [CalculiX](simulation.md#compared-with-calculix), a separate program |

## What no test shows

- **No printed part has been measured,** for strength, leaks, heat or size ([#273](https://github.com/nabeel-w/Patina/issues/273), [#253](https://github.com/nabeel-w/Patina/issues/253)).
- **How well an AI model designs.** The [benchmark](../bench/README.md#result-with-a-cloud-model) measures that, by hand, and one cloud model has run it once. The tests use stand-ins for models, so they show only that the rules hold.
- **Nobody new to Patina has been watched using it** ([#232](https://github.com/nabeel-w/Patina/issues/232)).
- **Known answers are for simple shapes.** Between them and a real lattice there is only the comparison with CalculiX, of three parts.
