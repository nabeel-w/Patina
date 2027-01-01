# Architecture

> **Status:** built, apart from what a section calls planned. Generated code runs in a sandbox on macOS, Windows and Linux. See [what works today](../README.md#what-works-today).

## Overview

Patina is three programs that talk to each other. Splitting them this way means a crash in generated code cannot take down the app.

```mermaid
flowchart TB
  GUI["Desktop app<br/>Tauri · Next.js · shadcn"]
  TUI["Terminal app<br/>OpenTUI"]
  MCP["User's own agent<br/>Claude Code and others"]
  CORE["Core<br/>TypeScript on Bun<br/>agent loop · providers · projects"]
  WORKER["Geometry worker<br/>C# / .NET<br/>compile · checks · solver"]
  RUN["Sandboxed run<br/>one process per build<br/>generated code + PicoGK"]
  LLM["AI models<br/>ChatGPT plan, API key or local"]

  GUI --> CORE
  TUI --> CORE
  MCP -- "Patina tools over MCP" --> CORE
  CORE <--> LLM
  CORE --> WORKER
  WORKER --> RUN
```

| Part | Language | Why |
| --- | --- | --- |
| Core | TypeScript, Bun | Best coverage of AI providers. Shares types with both interfaces |
| Terminal app | TypeScript, OpenTUI | Used in production by OpenCode, with binaries for all our platforms |
| Desktop app | Tauri 2, Next.js, shadcn, Tailwind | Small native shell around a web interface |
| Geometry worker | C#, .NET 10 | PicoGK's own language, so the agent can use its API, docs and examples directly |
| Sandbox launcher | Rust | Direct access to each system's isolation features |

## What we have tested

A small trial on an Apple Silicon Mac with PicoGK 2.4.1 and .NET 9. The sphere test was repeated on .NET 10 with the same result:

| Question | Result |
| --- | --- |
| Does PicoGK run without opening a window? | Yes, using `new Library(voxelSize)` |
| Is volume accurate? | A 10 mm radius sphere at 0.5 mm voxels measured 4182.4 mm³. Exact is 4188.8, so the error is 0.15% |
| Can we compile generated C# while running? | Yes. A small script compiled and ran in 383 ms |
| Are compile errors useful to an agent? | Yes. An invented method returned its position, error code and a clear message |
| How long does a lattice bracket take? | An earlier version of the example below built in 0.24 s at 0.5 mm voxels and 1.0 s at 0.25 mm |

These are single runs on one machine. The sphere test also runs on macOS ARM64, Windows x64 and Linux x64 for every pull request, which prints the measured volume for each.

## A Patina model

The agent writes a class that builds a part. Fields marked `[Param]` become sliders. This is [the example](../examples/bracket/model/Bracket.cs), a little shortened. `Voxels` and `Library` are PicoGK's. The rest is ours, in `Patina.Sdk`.

```csharp
[MaxSize(60, 40, 60)]   // the largest it can ever be, in mm
public sealed class Bracket : IDesign
{
    [Param("Plate thickness", Unit = "mm", Min = 3, Max = 10)] public float Plate = 5f;
    [Param("Screw hole",      Unit = "mm", Min = 3, Max = 8)]  public float Hole  = 4.5f;

    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        var shelf = new Plate(new(0, 0, 0), new(60, 40, Plate));
        var part = shelf.Build(lib);
        part.BoolAdd(new Plate(new(0, 0, 0), new(Plate, 40, 60)).Build(lib));

        // Lattice-filled web. It starts 1 mm inside the plates, because shapes that only touch stay separate pieces.
        var web = new Plate(new(Plate - 1, 0, Plate - 1), new(35, 40, 35));
        part.BoolAdd(new GyroidInfill(cell: 10, wall: 1.6f).Fill(web.Build(lib)));

        foreach (var y in new[] { 10f, 30f })
        {
            var hole = new BoltHole(new(0, y, 48), Vector3.UnitX, Hole, Plate) { Teardrop = true };
            part.BoolSubtract(hole.Build(lib));
            Regions.Mark("bolt_holes", hole.Wall(lib));
        }
        Regions.Mark("load_face", shelf.Face(lib, Vector3.UnitZ));
        return part;
    }
}
```

### Building blocks

**Built** (#21): `Plate`, `BoltHole`, `Boss`, `Rib`, `Fillet`, `GyroidInfill`, `GyroidBlock` and `BeamLattice`, and for heat exchangers `Channels`, `Fins`, `Manifold` and `GyroidCore` (#72). Sizes are in mm, and each documents its valid range. A size outside it stops the build with an error that says what to change. Walls need at least 3 voxels. Tests compare the volumes and faces of the new blocks with hand calculations, most of them at 0.5, 0.25 and 0.125 mm voxels. Agents get the list from `read_docs "blocks"`, which a test compares with the C# code.

`BeamLattice` passes the [overhang check](verification.md#overhangs) for 45° in tests with cells of 4, 5 and 10 mm and its beams at about 50°. Nobody has printed one yet.

`Channels` is a row of equal straight channels, `Fins` a row of flat fins, and `Manifold` the space that joins the ends of a row to one port. Exchangers made with them pass the [leak checks](verification.md#leaks-between-fluids), in 60 random ones of two layers and 20 with fins, and in 40 random gyroid cores. No check relies on that: each part is followed and [measured](verification.md#measuring-channels) as if nobody had said how it was made.

`GyroidCore` is a whole block with two fluids in it. A gyroid's walls part space into two that never meet, and each gets one fluid. The first flows along x, through headers at both ends. The second enters and leaves through headers at the top, near the ends, and flows past the first between those two. In front of a header, the space of the other fluid is closed by as much solid as the walls have. Half cells fit exactly between all the places where a space is closed, because a gyroid that is cut anywhere else leaves pockets where nothing flows. Walls can be at most a sixth of a cell: with thicker ones, 3 of 30 random cores still had such a pocket. The thinnest wall between the fluids measured 1% to 5% less than drawn.

### Named regions

**Built** (#20). A region is a named place on the part, such as `bolt_holes` or `load_face`, that `requirements.yaml` can refer to. The model marks it with a shape, and the region is the part's surface inside that shape. It therefore follows the model when a parameter changes.

- **Patina measures it,** in the same step and on the same surface as the volume. The model gives only the name and the shape. Every build, check and saved version shows each region's area and the middle of the box around it, and `patina compare` shows what changed, so a load face can't shrink unseen. The user can also [hold a region in place](simulation.md#holding-a-region-in-place).
- **An empty region stops the build.** So does a region that `requirements.yaml` names but the model doesn't mark, in `patina check` and `patina save`.
- **The area is off by up to 1.5 voxels along each edge,** low at the ends of a face, and high where something stands on it.
- **It takes little time.** Six whole faces of a 100 mm lattice at 0.25 mm voxels added about 1.5 s to 19 s.

[Loads and supports](simulation.md#boundary-conditions) act on regions, and a stress or a movement can be read on one. `min_wall` and `min_gap` can be [limited to one](verification.md#in-one-region), and `distance` measures [how far one is from another](verification.md#distance-between-two-regions).

### Fluids

**Built** (#71), as the first step towards [heat exchangers](roadmap.md#m5-heat-exchangers). A model can say where fluids flow through the part. The solid is what `Build` returns. Each fluid has a space, which is the whole inside of its channels, and openings through which it enters and leaves:

```csharp
public Fluids Fluids { get; } = new();                 // in the class

part.BoolSubtract(hot);                                // in Build: the channel, ended where it leaves the part
Fluids.Fill("hot", hot);
Fluids.Open("hot_in", "hot", mouth.Build(lib));        // a shape across the mouth of the channel
```

`requirements.yaml` can [name the fluids](../packages/requirements/README.md#fluids) that the part is for. As with regions, the model gives only names and shapes, and Patina looks at the saved voxels itself. The build stops, with the names and a place in mm, when:

- **Two fluids share space.** Any point of the voxel grid inside both is enough. They may touch.
- **A fluid and the solid share space,** by more than rounding to voxels explains: a point inside both where either surface is a voxel or more away. A baffle 1.5 voxels thick across a channel is found, and so is a space drawn 2 voxels larger than its channel. One drawn up to about 0.9 voxels too large isn't, or about 0.7 voxels where it has a sharp corner, because the distance counts diagonally there. Between one and two voxels, it depends on where the voxels fall.
- **An opening doesn't reach its own fluid,** or also reaches another one.
- **A space is empty,** or holds less than a voxel.
- **The model doesn't mark a fluid or an opening that `requirements.yaml` names,** or marks the opening for another fluid.

A shape function whose numbers are far smaller than the real distance can't hide an overlap. Patina doesn't go by those numbers alone: it looks for where the surface crosses the lines between a point and its neighbours, which is the same whatever the scale. Tests cover a baffle 1.5 voxels thick, and two fluids that share 1.1 voxels, with functions that give from 0.001 to 4 times the distance.

Every build shows the volume of each space, as far as the part leaves it empty, and saved versions keep it with the box around each space and opening. A round channel of 8 mm and one of 6 × 10 mm, both 30 mm long, measured at most 1.9% low at 0.5 mm voxels and 0.5% low at 0.25 mm, in five places relative to the voxels. The tests allow 3%. For two gyroid channels in a 60 mm cube at 0.25 mm, 14 million voxels, this took 2.1 s on a Linux machine with 4 processor cores, and 9.7 s for a 100 mm cube.

**Whether the fluids stay apart is a check of its own,** which `requirements.yaml` has to ask for. [`separate_fluids`](verification.md#leaks-between-fluids) finds leaks, blocked channels and openings that don't lead out of the part, and `min_fluid_wall` the thinnest wall between two fluids. Neither trusts the marks. `FluidSearch.cs` in `Patina.Geometry` follows each fluid through the empty points of the part, `FluidSky.cs` says how far into a mouth the outside reaches, `FluidMouths.cs` checks that each is one simple mouth, `FluidRoutes.cs` finds dead ends, and `FluidWalls.cs` measures the walls. `FluidChannels.cs` [measures the channels](verification.md#measuring-channels), only when a requirement needs them. `FluidChecks.cs` in `Patina.Checks` decides what passes.

**What nothing checks yet:** whether channels that no fluid names are left open, if no marked fluid reaches them, and whether the flow shares evenly between channels. `requirements.yaml` can say [what flows](../packages/requirements/README.md#fluids), how much and how warm. [The checks that use it](verification.md#pressure-drop-and-heat-transfer-of-a-part) show a number from formulas, or for the pressure drop of a lattice from a simulated flow, and are always inconclusive for now. What a space holds outside the part counts in its volume too.

## The geometry worker

**Built.** For each build, the worker:

1. **Compiles** the file. The model can use .NET, PicoGK and `Patina.Sdk`, and nothing else of ours. Reference assemblies are copied into `refs/` next to the worker. Calls that a model has no use for are [refused here](#running-generated-code-safely).
2. **Reads the parameters** from the compiler's view of the code, and checks names and limits. Nothing has run yet, so a model can't misreport them. This is why a parameter must start with a constant.
3. **Runs** the model in a new `patina-runner` process, which saves the voxels to a VDB file, and the shapes of its [named regions](#named-regions) and [fluids](#fluids) to two more. That process starts with an almost empty environment, so it can't see keys or tokens.
4. **Measures** those files in a second, short-lived copy of the worker, which also writes the STL and [checks the part](verification.md#checking-a-part) against any requirements. They come from generated code and are read by native code, so a corrupt one could crash whatever opens it. Links are refused, and so are regions with a bad name, another voxel size or more than 100 of them. The same goes for fluids, with at most 8 and 32 openings. Only our code runs in that copy, so a model can't report its own results.

### Limits

A build is stopped after 2 minutes, or when a process it started uses more than 4 GB. A project can change both in `patina.yaml`, and the voxel size that `patina check` and `patina save` start from when no `--voxel` is given, 0.5 mm unless it says otherwise. A version still passes only when it was checked at 0.25 mm or finer (decision 23).

```yaml
limits:
  time_seconds: 300
  memory_mb: 8192
voxel_mm: 0.4
```

New projects made by Patina, such as the example in the desktop app, start from the person's own defaults, which the desktop app's settings keep in the system keychain beside the keys. A project's `patina.yaml` always wins over them.

- **Time** covers the whole build, from compiling to the finished STL.
- **Memory** is checked every 25 ms, or every 100 ms on Linux, so a fast allocation can go over the limit briefly before it is stopped. On macOS and Linux it includes programs that the model starts. On Windows it covers only the model's own process, which can't start others. Memory that is set up for sharing counts too on Windows, and can't be made on Linux. Before Windows 11 22H2, the part of it that isn't in use at that moment isn't counted.
- **Everything stops together.** On macOS and Linux the runner has its own process group, which is stopped whenever a build ends, for any reason. A program that moves itself to another group, and whose parent has already ended, would escape that. The sandbox prevents it by not allowing new programs at all. On Linux, everything in the sandbox also ends when the launcher does. On Windows, the launcher waits beside the model and Windows stops the model whenever the launcher ends. After a stop, the launcher first takes away the permissions that it gave.
- **Size is checked first.** Each model declares the largest box it can fill with `[MaxSize(x, y, z)]`. Before running anything, the worker works out how many voxels that box could hold. It refuses only if they could not fit even in a part that is mostly empty, at half a byte each, and suggests a voxel size with more room, at 40 bytes each. Anything else is tried, and the memory limit stops it if needed. A solid cube of 320 or 600 mm at 0.25 mm was stopped after 9 s. A finished part larger than its declared size is an error.

Peak memory for each voxel in the largest box, at 0.25 mm unless it says otherwise, on one Apple Silicon Mac:

| Part | Building | Measuring | Measuring, with the wall and gap checks |
| --- | --- | --- | --- |
| Solid cube, 100 mm | 10.2 bytes | 7.5 | |
| Solid cube, 200 mm | 9.1 | 5.5 | |
| Sphere, 100 mm across | 1.7 | 2.6 | |
| Sphere, 200 mm across | 0.7 | 1.4 | |
| The same at 0.125 mm | 0.3 | 0.6 | |
| Gyroid cube, 10 mm cells and 1.6 mm walls, 100 mm | 15 | 34 | 54 |
| The same with 5 mm cells and 1 mm walls | 15 | 61 | 94 |
| Four gyroids joined together, 100 mm | 41 | 30 | |

A sphere needs memory for its surface and not its inside, so each voxel costs less as it gets larger. A solid block or a detailed part that passes the first check may still reach the memory limit. The error then names a larger voxel size to try, which isn't sure to fit.

What a model prints is returned as a log and is never treated as a result.

| Earlier example bracket, `Plate` = 6 mm | 0.5 mm voxels | 0.25 mm voxels |
| --- | --- | --- |
| Compile, first build of a worker | 0.48 s | |
| Compile, later builds | 0.02 s | 0.02 s |
| Build | 0.09 s | 0.26 s |
| Measure and write the STL | 0.26 s | 1.0 s |

Measured on one Apple Silicon Mac, two or three builds each.

## Preview images

**Built**, `Patina.Preview`. The worker's `render` message uses it, and agents reach it over MCP with the `render` tool.

It reads the STL from a build and draws a PNG in plain C#, without PicoGK or a graphics library. It therefore needs no window, display or graphics card, and works the same on every platform.

- **Angles:** six named sides, an isometric view, or any direction. There is no perspective, and each image comes with its scale in mm per pixel.
- **Section cuts:** one flat cut across X, Y or Z. The side nearer the viewer is removed, and solid material is shown in copper.
- **Failed areas:** striped, with a ring and a cross. If an area is hidden, its ring is dashed and the result says so, so that nobody mistakes a hidden failure for a clean part.

An image has no text, so whatever shows it must add the word "Fail" and the numbers. Images are only for looking at: no check uses them.

| Earlier example bracket, `Plate` = 6 mm | 0.5 mm voxels | 0.25 mm voxels |
| --- | --- | --- |
| Triangles | 324,168 | 1,331,840 |
| Draw at 800 × 600 | 0.15 s or less | 0.2 s or less |

Measured on one Windows 11 x64 PC, three images each.

## Exporting a part

**Built**, as `patina export <version>` (#67). It writes the part of a saved version, because its results are recorded and an edited one is noticed. Any version can be exported. If it hasn't passed, the command says so, and so does a file that has room for it.

| Format | What it holds | Unit | Version and results |
| --- | --- | --- | --- |
| `3mf` (default) | The surface that was checked | mm, stated in the file | Yes, as text named `patina:…` and in the description |
| `vdb` | The original voxels | mm | Yes, as text named `patina_…` |
| `stl` | The surface that was checked | None. The sizes are in mm | No room for them |

- **The text repeats what Patina recorded when the version was saved:** the verdict, each result, what no check covers, the voxel size and the software versions. Anyone can edit an exported file, so it proves nothing. The project is the record.
- **The note isn't included,** because an agent can write one that looks like a result. Text that a model stored in its own voxels is removed for the same reason.
- **A surface or voxels that changed since the version was saved are never exported.** They may also be missing, because Git doesn't keep them. `patina rebuild` puts both back.
- **The VDB text is added in a sandboxed copy of the worker,** because the voxels come from generated code and a native library reads them. The worker's `annotate` message does this.
- **A 3MF can have at most 20 million triangles.** Writing that many took 13 s and 1.1 GB of memory on an Apple Silicon Mac.

**Tried** with the example bracket at 0.25 mm voxels, which has 1.4 million triangles. PrusaSlicer 2.9.8 and OrcaSlicer 2.5.5 on macOS both read it as 60 × 40 × 60 mm and closed, from their command lines. OrcaSlicer is based on PrusaSlicer's code, so we also read it with the 3MF Consortium's own library, lib3mf 2.5.0, which gave no warnings. Nobody has printed from an export yet.

**With a [build direction](verification.md#another-way-up),** the 3MF turns the part so that this direction is up. The VDB and STL files keep it as it was modelled. PrusaSlicer 2.9.8 read turned parts at the right height.

### Opening it in a slicer

**Built**, as `patina slice <version>` ([row 65](decisions.md)). It writes the 3MF into `.patina/slicer` and starts the slicer with that one file, without waiting for it.

- **The list is fixed:** PrusaSlicer, OrcaSlicer and Bambu Studio, in that order, or the one named with `--with`. None is bundled.
- **Where it looks:** the Applications folders on macOS, `C:\Program Files` on Windows, and the PATH on Linux, without what lies in the project.
- **Nothing comes back.** Patina reads no time and no settings from a slicer.

**Tried** with the real PrusaSlicer 2.9.8 on macOS. The other two, and every path on Windows and Linux, are only tested with stand-ins.

## The part's own window

**Built**, as `patina view`, and as Ctrl+G in the terminal app ([#276](https://github.com/nabeel-w/Patina/issues/276), [row 66](decisions.md)). `view.ts` in `packages/core` starts `patina-desktop --view --project <folder>`. That window runs a core of its own, as the whole desktop app does, and draws only the part.

- **Where it looks:** beside the `patina` program, where every installer puts the desktop app. From a source checkout, it is the release build in `apps/desktop/src-tauri/target/release`. The folder that `bun run package` writes has no desktop app.
- **When no window can open:** over SSH on macOS and Windows, on Linux without a display, without the desktop app, or when it ends within about a second. `patina view` then says why, and the terminal app draws the part itself.
- **One window for each terminal app.** Ctrl+G again writes one word to the window's standard input, which brings it to the front. The window stays when the terminal app ends.

**Tried** on one Mac with Apple Silicon. Windows and Linux are only tested with stand-ins.

## Comparing a scan

**Built**, `Patina.Scan`, in plain C# without PicoGK. `patina compare-scan <version> <scan.stl>` reaches it through the worker's `compareScan` message. [Verification](verification.md#compared-with-a-scan) has the method and its errors.

- **A scan is a file from outside,** so a second copy of the worker reads it, in the sandbox. It can have at most 10 million triangles.
- **Both surfaces are only triangles.** The version's own is the one that its hash covers, and one that changed is refused.
- **What it finds is kept in `.patina/scans`,** with a difference for each of the part's triangles. The desktop app draws those as it draws a temperature. The version itself never changes.

A made-up scan of a bracket with 343,000 triangles took 5 s on one Apple Silicon Mac.

## Projects on disk

A project is an ordinary folder that works with Git and can be opened without Patina.

```text
bracket/
  patina.yaml            name, process, voxel sizes, build limits
  requirements.yaml      material, limits and load cases, approved by the user
  requirements-history.jsonl  every approved or rejected change
  model/Bracket.cs       the current model, one file
  params.json            parameters that differ from the model's defaults
  printer.yaml           your printer and its prices, for estimates (optional)
  versions/
    0005/
      model/             exact code for this version
      params.json        every parameter value
      requirements.yaml  as it was when the version was saved
      results.json       measurements, every check, and how they were made
      part.vdb           voxels (not committed)
      part.stl           the surface, for exports and the desktop app (not committed)
      stress-1.bin       each load's stress on every surface triangle, for the desktop app (not committed)
      simulation/        the part with each load's stress and movement, as load-1.vdb and so on (not committed)
      stress.json        which load each stress file is for
      preview.png        planned
  .patina/session.db     chat and tool history (not committed)
  .patina/proposals/     requirement changes waiting for approval (not committed)
  .patina/last-check.json  results of the latest check, only for the terminal app to show (not committed)
  .patina/best.json      the best design so far, to go back to (not committed)
  .patina/replaced/      what was there each time an agent went back to it, or you used a compared shape (not committed)
  .patina/last-build.*     the last part built, its record and its stress, only for showing (not committed)
  .patina/agent-work.json  what an agent or the optimiser is doing now, only for the desktop app to show (not committed)
  .patina/optimise/        the designs that `patina optimise` tried, so that it can go on (not committed)
  .patina/concepts/        the shapes that an agent kept to compare, as 1.json and so on (not committed)
  .patina/explore/         the designs that `patina explore` tried, so that it can go on (not committed)
  .patina/shown-design/    the design selected in the comparison, only for showing (not committed)
  .patina/scans/           how the last scan of each version differs from it, only for showing (not committed)
  .patina/slicer/          the files that `patina slice` opened (not committed)
```

Requirements are plain text:

```yaml
loads:
  - name: shelf load
    region: load_face
    force: [0, 0, -500]
    unit: N
supports:
  - region: bolt_holes
    fixed: all
requirements:
  - { check: mass,            max: 120, unit: g }
  - { check: safety_factor,   min: 2.0, load: shelf load }
  - { check: min_wall,        min: 1.5, unit: mm }
  - { check: overhang_angle,  min: 45,  unit: deg }
```

The format, its checks, units and errors are described in [packages/requirements](../packages/requirements/README.md).

Each result records the PicoGK version, voxel size, solver version and a hash of the inputs. Two results are comparable only when those match.

### Versions

**Built**, as `patina save`, `versions`, `compare`, `restore` and `rebuild`. Saving also [checks the part](verification.md#checking-a-part) against `requirements.yaml` and keeps each result in `results.json`, with [whether the version passed](verification.md#passing-a-version). A mistake in `requirements.yaml` stops the save. `save` and `rebuild` run the model in the sandbox, like `patina build`.

- **Saving** builds a copy of the model, then keeps that copy with its parameters, requirements, measurements and voxels. A version appears only when it is complete, and Patina never changes it afterwards.
- **The input hash** covers the model, parameters, requirements, voxel size, and the PicoGK and worker versions. A second hash covers the results. Both are checked every time a version is read, so one that was edited by hand is refused. They find accidents, not forgery: anyone who can edit the files can also write new hashes.
- **Rebuilding exactly** is checked with a hash of the STL. The example bracket, built three times each at 0.5 mm and 0.25 mm on Windows x64, gave identical STL files every time. The VDB files differ only by a random identifier, which is left out when they are compared. We have not compared platforms with each other, so a rebuild on another one may be reported as different.
- **Restoring** brings back the model and parameters. It refuses if that would lose changes that no version has. It **never changes `requirements.yaml`**, because only the user can change a requirement. It says so when the version was made for different ones.
- **Git.** The first save adds lines to `.gitignore` and `.gitattributes`. Voxels are left out because they are large, at 2 MB and 14 MB for the example, and so is the surface. `patina rebuild` puts both back. Line ending conversion is turned off for saved files, or every version would look edited on Windows.

## Simulation

**Built.** The [stress solver](simulation.md#the-stress-solver) and the [heat solver](simulation.md#the-heat-solver) are in `Patina.Solver`, and so are [loads and supports](simulation.md#boundary-conditions). `patina check` [reads stress and movement](simulation.md#reading-stress-and-movement) from the first, which [can pass or fail](verification.md#when-a-simulation-passes-or-fails), and [the highest temperature](simulation.md#reading-the-temperature) from the second, always as inconclusive for now. A third solver follows [the flow through a lattice](simulation.md#flow-through-lattices), for its pressure drop.

FEA runs in the geometry worker, next to the voxels it needs. Generated code never runs in the same process as the solver.

```mermaid
flowchart LR
  RUN["Sandboxed run<br/>builds the voxels"] -- "part and regions, as VDB" --> SOLVE["Solver<br/>behind one interface"]
  REQ["Requirements and materials"] --> SOLVE
  SOLVE -- "fields, as VDB" --> STORE["Version folder"]
  SOLVE -- "values" --> CHECK["Checks<br/>pass, fail or inconclusive"]
  CHECK -- "short summary" --> CORE["Core and agent"]
  STORE --> VIEW["Viewer overlays"]
```

- **The solver can be replaced.** The first is our own voxel solver. The interface allows others.
- **Long runs behave.** They report progress, can be cancelled and estimate memory before starting.
- **Large data stays on disk.** The agent only receives a summary.

Solver options, materials, loads, result formats and PicoGK integration are in [simulation](simulation.md).

## Running generated code safely

Patina compiles and runs code written by an AI model, on your computer. That code could be wrong or, if a prompt was tampered with, hostile. So:

1. **Separate process. Built.** Every build runs in its own process, which is stopped if it exceeds its time or memory limit.
2. **System sandbox. Built** on macOS with Seatbelt, on Windows with AppContainer, and on Linux with Bubblewrap. No network, and write access only to one folder inside that version's folder.
3. **Code screening. Built.** The compiler step allows only the [namespaces a model needs](agent.md#what-a-model-can-use). A call that touches files, the network, other programs, threads, reflection or a viewer window is refused before anything runs, and the error names the call and says what to do instead. This catches mistakes early. It is **not** a security boundary: C# has many ways to hide a call, so the sandbox is what provides the safety. The sandbox tests run with screening off, to prove that it isn't needed.
4. **No fallback.** Where the system sandbox is unavailable, Patina refuses to run the model. It never offers to run one unprotected.

[Security](security.md) covers the rest: agents, projects from other people, keys and known limits.

### The macOS sandbox

`patina-sandbox` applies the profile in `sandbox/src/macos.sb` to itself, checks that it is on, and is then replaced by the program it was asked to run. The profile refuses everything it doesn't list:

| A model can | A model can't |
| --- | --- |
| Read .NET, PicoGK, the worker's own program folder, macOS system libraries and its own compiled code | Read or list anything else, including your home folder and temporary folders |
| Write to its own build folder | Write anywhere else, including through a link |
| Use as much time and memory as the limits allow | Use the network, look up names, start or copy programs, or see or signal other programs |

- **It can't be turned off.** If the launcher is missing, or macOS refuses the sandbox, the build fails and nothing runs. macOS doesn't allow one sandbox inside another, so Patina can't build when it was itself started in one.
- **The measuring step uses it too,** because it reads a file that generated code wrote.
- **Tests try to escape.** Each attack in `SandboxTests.cs` must work without the sandbox and fail inside it.

**What it doesn't cover:** a model can still fill the disk through its own build folder until it reaches the time limit. It can see whether the folders that contain its files exist, and facts about the machine such as the macOS version and number of cores. Seatbelt has no public documentation from Apple, so a macOS update could change how it behaves. A fault in macOS itself could also let a model out.

| Earlier example bracket, median of 21 builds | Sandboxed | Not sandboxed |
| --- | --- | --- |
| Build at 0.5 mm | 0.097 s | 0.095 s |
| Measure at 0.5 mm | 0.271 s | 0.274 s |
| Build at 0.25 mm | 0.281 s | 0.275 s |
| Measure at 0.25 mm | 1.079 s | 1.075 s |

Measured on one Apple Silicon Mac, so differences this small may be noise.

### The Windows sandbox

`patina-sandbox` starts the program in an AppContainer that is made for that one run and deleted after it. Windows then refuses everything that doesn't name this AppContainer. It is the stricter kind, "less privileged", which is also shut out of most of what Windows opens to every app, such as the registry.

| A model can | A model can't |
| --- | --- |
| Read .NET, PicoGK, the worker's own program folder, its own compiled code, Windows' own files, **and the programs installed in `C:\Program Files`** | Read or list anything else, including your home folder, other disks, temporary folders, `C:\ProgramData` and the registry |
| Write to its own build folder | Write anywhere else, including through a link, or load a library that it wrote |
| Use as much time and memory as the limits allow | Use the network, look up names, start or copy programs, see or stop other programs, or read the clipboard |

- **It can't be turned off.** If the launcher is missing, or Windows refuses any part of the sandbox, the build fails and nothing runs. The launcher checks that the program is in the AppContainer before its first instruction.
- **It changes who may read some folders.** Patina's own program folders, and .NET's, get a lasting permission that lets only Patina's sandbox read them. The folder above each shows only that it exists. The build folder and the model's compiled code get one that ends with the run. No other file of yours is changed. Builds that start together take turns at this, and a first build that was stopped halfway is finished by the next. So these folders must be yours, on a disk formatted as NTFS.
- **The registry stays shut,** because it holds your environment variables, where people keep keys. Windows then refuses to load a library with a manifest, so the build switches off the manifest in Patina's copies of PicoGK's two libraries (`worker/Directory.Build.targets`). Their code is unchanged.
- **A model that crashes ends at once,** except when it crashes on a thread that it started itself. Windows can then wait for an answer to a message box, so the build may last until the time limit.
- **In a Windows container,** PicoGK only loads if it may see that there is a screen. So where nobody can look at the screen, a model gets that right for the run. It gets no right to draw, or to read other windows or the clipboard.
- **Tests try to escape** here too, with the same attacks as on macOS and ones that only Windows has, such as junctions, pipes and the registry.

**What it doesn't cover:** a model can still fill the disk through its own build folder until it reaches the time limit. It can read files that Windows opens to every sandbox: its own, such as the `hosts` file, and those in `C:\Program Files`. So it can see which programs are installed for everyone, and any settings that they keep there. The macOS sandbox is stricter in this. Patina could only prevent it by changing the permissions of all those programs. With no network, a model could pass such things on only in what it prints, which goes to you and to the AI model that you chose. It can also see facts about the machine such as the Windows version and number of cores. A fault in Windows itself could also let a model out.

| Example bracket, median | Sandboxed | Not sandboxed |
| --- | --- | --- |
| Build at 0.5 mm | 0.435 s | 0.398 s |
| Measure at 0.5 mm | 0.360 s | 0.324 s |
| Build at 0.25 mm | 1.092 s | 1.060 s |
| Measure at 0.25 mm | 0.763 s | 0.703 s |

Measured on one Windows 11 PC, with 21 builds at 0.5 mm and 11 at 0.25 mm. The first run after installing takes about 0.1 s longer, to set the lasting permission.

### The Linux sandbox

`patina-sandbox` starts [Bubblewrap](https://github.com/containers/bubblewrap), which gives the program "namespaces" of its own: an almost empty copy of the system, in which nothing else exists. Bubblewrap then starts `patina-sandbox` again inside. That checks that the sandbox is there, tells the one outside, and is replaced by the program.

| A model can | A model can't |
| --- | --- |
| Read .NET, PicoGK, the worker's own program folder, its own compiled code and the system's libraries, in `/usr/lib` | Read or list anything else, including your home folder, `/etc`, temporary folders and other disks |
| Write to its own build folder | Write anywhere else, including through a link and in memory, such as `/dev/shm` |
| Use as much time and memory as the limits allow | Use the network, look up names, start or copy programs, or see or signal other programs |

- **It can't be turned off.** If the launcher or Bubblewrap is missing, or Linux refuses any part of the sandbox, the build fails and nothing runs. Patina uses only `/usr/bin/bwrap`, so another program called `bwrap` can't take its place. The launcher inside checks that each namespace is a new one and that the filter is on.
- **A filter refuses system calls that a model has no use for,** because the kernel is all that is left to attack. It refuses new processes, sockets, tracing, mounts, `io_uring`, `bpf` and others with "not permitted", and ends a program that uses the call numbers of another architecture. The process that Bubblewrap keeps inside has the filter too. The list is in `sandbox/src/linux.rs`.
- **Memory outside the program counts, or is refused.** Memory that a program can fill and let go of, such as a file in memory, wouldn't count as its own, so the filter refuses the ways to make it that we know of. Many Linux systems keep `/tmp` in memory. There, what that disk grows by during a build counts towards the limit.
- **Ubuntu 24.04** lets only programs with a rule make such a sandbox, and has none for Bubblewrap, unlike Ubuntu 26.04. `sandbox/allow-on-ubuntu.sh` adds one for the launcher, and for nothing else ([installing](installing.md#linux)). Where the rule is missing, the error gives the command.
- **Tests try to escape** here too, with the same attacks as on macOS and ones that only Linux has, such as `/proc`, abstract sockets and shared memory.

**What it doesn't cover:** a model can still fill the disk through its own build folder until it reaches the time limit. It can replace itself with another program that it can read or that it wrote, because the filter can't tell that from how the model itself was started. That program is then in the same sandbox, with the same limits. A model can see the names in `/usr/lib`, so some of what is installed, the full path of its own folders, and facts about the machine such as the kernel version, the number of cores and how much memory is free. A fault in the Linux kernel itself could also let a model out.

| Example bracket, median | Sandboxed | Not sandboxed |
| --- | --- | --- |
| Build at 0.5 mm | 0.355 s | 0.325 s |
| Measure at 0.5 mm | 0.311 s | 0.276 s |
| Build at 0.25 mm | 0.870 s | 0.860 s |
| Measure at 0.25 mm | 0.681 s | 0.644 s |

Measured in Ubuntu 24.04 under WSL 2, on the same PC as the Windows sandbox, with 21 builds at 0.5 mm and 11 at 0.25 mm.

API keys are stored in the system keychain and never reach the geometry worker.

## How the parts communicate

- The core and the geometry worker exchange JSON-RPC 2.0 messages over standard input and output, one message per line. `packages/protocol/src/messages.ts` is the only definition, and the C# types are generated from it. The first message carries a protocol version, and a mismatch is refused.
- The interfaces and the core exchange JSON-RPC messages. The desktop app starts the core as a bundled Tauri sidecar and talks to it over standard input and output, so no network port is opened. The window's conversation with Patina's own agent uses the same messages: the core runs the agent, and sends what it writes and does as it happens ([decision 45](decisions.md)).
- The user's own agent runs as a separate program. Patina starts it, passes it the address of Patina's MCP server, and never reads its login.
- Meshes and simulation results are written to files and loaded by path. They are too large to send as messages.
- A print estimate and a scan are each worked out in a second, sandboxed copy of the worker (`SecondCopy.cs`), like the measuring of a build. They read voxels and files that Patina didn't write.
- Preview meshes are simplified for display. Checks always use the full voxels.

## Packaging

- PicoGK, .NET and the core are bundled. Users don't need to install .NET.
- The desktop interface is a static Next.js export, which Tauri requires. It therefore has no API routes or server actions, and that logic lives in the core.
- Generated C# needs .NET's reference assemblies at run time, so the worker ships as a folder rather than a single file.

### Installers

**Built** ([#64](https://github.com/nabeel-w/Patina/issues/64)). `bun run installer` makes the one for the system it runs on: a `.dmg`, a setup `.exe` or a `.deb`. [Installing](installing.md) is the page for users.

| Inside | What it is |
| --- | --- |
| `patina-desktop` | The window |
| `patina` | The whole core, compiled into one program with Bun. The window starts it as `patina serve`, and it is also the command for the terminal |
| `worker`, `dotnet`, `patina-sandbox` | The folder that `bun run package` writes, described below |
| `licences` | The notices of everything above. `scripts/licences.ts` collects them from what was really built in, and stops at a licence that nobody has agreed to |

- **The command looks for the worker only in fixed places:** beside itself on Windows, in the app's `Resources` on macOS, and in `/usr/lib/patina-cad` on Linux. There is deliberately no setting for it, because that could be used to replace the sandbox launcher.
- **Each installer is installed and used on CI before a release can be published.** `.github/workflows/installers.yml` installs it without questions, runs the command with none of our tools in reach, opens the window, and uninstalls it. It also builds the example bracket, saves it, exports it as 3MF and VDB, and writes its report. On Linux this runs in containers, and once on Ubuntu 24.04 itself, with Ubuntu's limit on sandboxes switched on.
- **Release files are signed with [minisign](https://jedisct1.github.io/minisign/),** in a job that builds nothing. There is no Apple or Windows certificate yet ([#211](https://github.com/nabeel-w/Patina/issues/211)). On macOS the app has only an "ad hoc" signature, which Apple Silicon needs to run it at all, and Apple's hardened runtime is off.

| System | Installer | Making it on CI, with nothing compiled before |
| --- | --- | --- |
| macOS ARM64 | 99 MB | 3 to 4 min |
| Windows x64 | 111 MB | 6 min. With LZMA it was 83 MB and took 8 min |
| Linux x64 | 110 MB | 3 min |

The three are made at the same time. The [cache workflow](../.github/workflows/cache.yml) keeps the compiled Rust parts of the app on `main`, so a release doesn't compile them again.

### Updates

**Built** ([#65](https://github.com/nabeel-w/Patina/issues/65)), and not used for a real update yet: the first release is a pre-release, which isn't offered as one. [Installing](installing.md#updating-and-removing) says what the person sees, and row 42 in [decisions](decisions.md) why.

- **The list.** After signing, `release.yml` writes `latest.json` with `scripts/latest.mjs`: the version, its notes, each file's signature, and what every release so far says under "Check results" in the changelog. The window reads it from GitHub's newest release that isn't a pre-release.
- **The check.** `updates.rs` in the window's shell uses Tauri's updater, with the key in `minisign.pub`. It requires the version in the signature's signed comment, so an old release can't be passed off as a new one. The list itself isn't signed: someone who could change it at GitHub could change the notes, but not install anything of theirs.
- **The page can only ask.** It can't name an address or a file, and only the version that was shown can be installed. The core has no part in it, so an agent can't start an update through Patina.
- **Installing.** The shell stops the core and the panels first. macOS swaps the app for the one in `.app.tar.gz`, and Windows runs the new installer. On Linux the package is only saved.
- **Tests.** The shell's tests refuse a changed file, another key, an older release under a newer number, and a signature without a version. `scripts/try-update.ts` lets a real copy update itself, on CI for macOS and Windows, when something that updates depend on changes.

### The worker's folder

`bun run package` writes `dist/patina-<system>/`, which holds the worker, the .NET runtime it was tested with, the sandbox launcher and the licences. The worker's own folder and the .NET folder look the same inside as in a source checkout, so the sandbox rules don't change. The folder can be moved anywhere. In a source checkout, `patina` always uses the checkout's own worker.

| System | To download | Unpacked | Also needs |
| --- | --- | --- | --- |
| macOS ARM64 | 50 MB | 138 MB | macOS 15 or later |
| Linux x64 | 46 MB | 120 MB | glibc 2.34 or later, `libstdc++`, OpenSSL (`libssl`) and Bubblewrap |
| Windows x64 | 49 MB | 120 MB | Nothing. It has its own copy of the Microsoft Visual C++ runtime, which a new computer may not have |

The macOS and Linux needs are what PicoGK's files ask for, and .NET needs OpenSSL to compile a model on Linux. The tests copy the folder elsewhere, and check that .NET and PicoGK are loaded from it. They run on GitHub's computers, which have many tools installed.

So when the package's contents change, `.github/workflows/clean-computer.yml` also unpacks the download where neither .NET nor our other tools are present, and builds the example bracket. It gives the same volume everywhere:

| Tried on | Result |
| --- | --- |
| Ubuntu 22.04 and AlmaLinux 9, as bare containers with no network | Builds, in the sandbox, once `bubblewrap` is installed, the only thing missing |
| Debian 12 slim, in the same way | The same, once `libssl3` is installed too |
| Windows Server Core 2022, as a container with no network and no Visual C++ runtime | Builds, in the sandbox, with the copy of the runtime that Patina brings, three times, each from a new copy |
| A GitHub Mac, with Xcode, Homebrew and .NET moved away | Builds, in the sandbox |

**On Windows, the runtime is beside PicoGK's own file, and Patina loads it by its full path** (`NativeFiles.cs`). Left to Windows, the first build from a new copy failed 23 times out of 24 on a computer without the runtime, and later ones mostly worked. We don't know why Windows misses the files. Loaded by path, 72 builds from 24 new copies all worked.

An ordinary container doesn't allow a sandbox inside it, so there Patina refuses to build, which the same job checks. For the build, the container gets the rights that a program has outside one. **Not tried:** a new Mac or a home edition of Windows.

### PicoGK's memory timer

PicoGK 2.4.1 counts the memory of every shape each 10 seconds, on another thread, and tells .NET, which then frees shapes that nobody uses. It also counts a shape that is being changed at that moment, and that can end the process. In CI, 6 of 186 repeated builds of one part ended like that, on macOS and Windows ([#230](https://github.com/nabeel-w/Patina/issues/230)). With the timer set to every 10 ms or less, all 12 tries of a test program on a Mac ended like that, and without it none of 6 did.

So `KernelLibrary.cs` turns that timer off, for the models and for the worker. Every 2 seconds it tells .NET about the memory of the whole process instead, without touching a shape. In a test that made shapes for 30 seconds and kept none, the most memory in use was 1,251 MB, against 1,582 MB with PicoGK's timer and 1,653 MB with neither. That was one run each. With `KernelLibrary.cs`, the same repeats in CI made 127 builds, and none ended early.

## Depending on PicoGK

PicoGK 2.x has moved to [maintenance mode](https://github.com/leap71/PicoGK.Legacy). Its successor, [PicoGK.Core](https://github.com/leap71/PicoGK.Core), currently says "do not use yet". So:

- we pin PicoGK 2.4.1
- checks and the solver read voxels through a small adapter instead of calling PicoGK directly
- we revisit the move to 3.x when it has a stable release

[picovoxel](https://github.com/taucad/picovoxel), a community build of PicoGK in WebAssembly, is worth watching. It could bring ARM support and stronger isolation, but it is new, unofficial and does not include the C# ShapeKernel library.

## Repository layout

```text
apps/desktop/        Tauri and Next.js
apps/tui/            terminal app
packages/bench/      benchmark runs, scores and reports
packages/optimiser/  the searches behind `patina optimise` and `patina explore`
packages/core/       agent loop, providers, projects
packages/protocol/   shared message types
packages/app-protocol/ messages between the interfaces and the core
packages/ui/         shadcn components and theme
worker/              C# worker, checks and solver
sandbox/             Rust launcher
bench/               design problems for the benchmark
examples/            five projects to try
scripts/             setup, builds, packages and releases
site/                the website, made from these documents
docs/
```
