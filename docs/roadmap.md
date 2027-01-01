# Roadmap

> **Status:** M0 to M4 are built, apart from tests that need people and real models ([#232](https://github.com/nabeel-w/Patina/issues/232)). The first release is a beta, 0.1.0-beta.1. M5 has begun. See [what works today](../README.md#what-works-today).

Each milestone ends with something that works and a test that proves it. We don't start the next one until the test passes. Work is tracked in [GitHub milestones](https://github.com/nabeel-w/Patina/milestones), with one or more [epics](https://github.com/nabeel-w/Patina/issues?q=is%3Aissue+label%3Aepic) in each.

## M0. Foundations

Epic: [#1](https://github.com/nabeel-w/Patina/issues/1)

Prove the risky parts before building interfaces: a sandboxed geometry worker on macOS, bundled .NET, and a decision on subscriptions. The code is built and tested on all three platforms, and Windows and Linux have a sandbox too, from [M4](#m4-first-public-release).

**Done when** the example bracket builds from one command on macOS, without .NET installed, and a model that loops forever or tries to open a file is stopped cleanly.

## M1. Design loop

Three epics:

- **Design tools and checks.** [#2](https://github.com/nabeel-w/Patina/issues/2) Requirements, level 1 checks, formulas, versions, previews and building blocks.
- **Bring your own subscription.** [#3](https://github.com/nabeel-w/Patina/issues/3) MCP server, Claude Code, ChatGPT plan, other agents and API keys.
- **Terminal app and benchmark.** [#4](https://github.com/nabeel-w/Patina/issues/4) The first interface, and ten bracket problems to measure against.

**Done when** a user can go from a plain-language request to a checked bracket using only their own Claude or ChatGPT subscription, and the benchmark reports a solve rate for each.

## M2. Simulation

Epic: [#5](https://github.com/nabeel-w/Patina/issues/5)

**Built, but not all shown to work.** Whether simulation feedback solves more problems hasn't been measured yet ([#232](https://github.com/nabeel-w/Patina/issues/232)). Patina runs FEA on each design and uses the results to improve it. The full plan is in [simulation](simulation.md).

1. **Solve.** Stress and heat on voxels, with loads and supports from named regions.
2. **Prove.** Validation cases, the two-resolution test and inconclusive results. Nothing after this step starts until it passes.
3. **Report.** Store result fields and give the agent a short summary ([#88](https://github.com/nabeel-w/Patina/issues/88)).
4. **Refine.** The agent changes the design using those results, and tries again ([#89](https://github.com/nabeel-w/Patina/issues/89)).

**Done when** every validation case meets its published error limit, finer voxels bring stress cases closer to the known answer, or the result is inconclusive, and the benchmark shows that simulation feedback solves more problems without adding false passes.

## M3. Desktop app

Epic: [#6](https://github.com/nabeel-w/Patina/issues/6)

**Built, but not tested with people yet** ([#232](https://github.com/nabeel-w/Patina/issues/232)). Agent panel, 3D viewer, requirements, sliders, version history, and stress and temperature overlays.

**Done when** someone who has never used PicoGK can design, adjust and export a bracket without help.

## M4. First public release

Epic: [#7](https://github.com/nabeel-w/Patina/issues/7)

**Built, with a first beta, 0.1.0-beta.1. No new user has been seen trying it yet** ([#232](https://github.com/nabeel-w/Patina/issues/232)). Sandboxing on Windows and Linux, signed installers, updates, reports, 3MF, user guide, basic local model support, and a [security review](security.md).

**Done when** the example bracket also builds on Windows and Linux, and a new user can go from download to exported part on each platform.

## M5. Heat exchangers

Epic: [#8](https://github.com/nabeel-w/Patina/issues/8)

Fluid regions, channel and fin building blocks, thermal formulas, leak checks, and coupled heat and stress. [Fluid regions](architecture.md#fluids) (#71), the [thermal formulas](verification.md#heat-transfer-and-pressure-drop) (#73), the [leak checks](verification.md#leaks-between-fluids) (#74), and the [channel, fin, manifold and gyroid core blocks](architecture.md#building-blocks) with [their measured sizes](verification.md#measuring-channels) (#72) are built. One [measured exchanger](verification.md#compared-with-measured-heat-exchangers) is matched within its limits, and another isn't (#76). [Stress from temperature](simulation.md#stress-from-temperature) (#75) is built, and always inconclusive for now. The benchmark has [seven heat exchanger problems](../bench/problems/README.md#heat-exchangers) (#77), and no model has tried them yet ([#253](https://github.com/nabeel-w/Patina/issues/253)).

**Done when** a counterflow design matches a published reference case within a stated error.

## Backlog

Tracked in the [Backlog milestone](https://github.com/nabeel-w/Patina/milestone/7).

Optimiser, design comparison, fluid flow, more simulation types, ARM on Windows and Linux, PicoGK 3.x, and printing features. See [product](product.md#after-version-1).

## Main risks

| Risk | What we do about it |
| --- | --- |
| A provider changes its subscription terms | Several routes, all using the same tools. Confirm terms in M0 and check again before release |
| Models write poor PicoGK code | Building blocks, generated API reference, and early measurement by benchmark |
| Simulation is too slow or uses too much memory | Coarse size while iterating, fine size only to confirm, GPU if needed |
| The agent games the simulation, for example by moving a load | Loads, supports and limits are locked in the tools |
| Voxel stress misleads people | Three-state results, published errors, clear limits |
| A Linux system doesn't allow the sandbox | Patina refuses to build there, and says what an administrator can do |
| PicoGK 3.x breaks us | Pinned version and an adapter |
| Larger projects add PicoGK support | Focus on trustworthy checks, which are harder to copy than an interface |
