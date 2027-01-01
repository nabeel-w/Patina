# Product

> **Status:** the features of version 1 are built, and tested by code more than by people. See [what works today](../README.md#what-works-today) for each of them, and [how we will know it works](#how-we-will-know-it-works) for what nobody has shown yet.

## In one sentence

Patina is a workbench where an AI agent designs parts in PicoGK and has to prove, with calculated results, that each part meets its requirements.

## Who it is for

**First: engineers and advanced 3D-printing users.** They know what a load case and a safety factor are, and they may write some code. They lack the time to learn PicoGK's API, wire up simulation, and keep track of dozens of variants.

**Later: students and makers.** They need more guidance and stronger defaults. We will not simplify the first version for them.

## The problem

PicoGK is good at shapes that conventional CAD struggles with, such as lattices, gyroids and organic channels. Using it today means:

- writing C# against an API that AI models have seen little of
- checking results by eye, or exporting to separate simulation software
- tracking parameters, versions and results by hand

## How it feels to use

1. **Describe.** "A bracket holding 500 N at 60 mm, printed in AlSi10Mg, under 120 g."
2. **Agree on requirements.** Patina turns that into a table of limits and asks about anything missing, such as the direction of the load. You approve it.
3. **Watch it work.** The agent writes the model, compiles it, builds the voxels and runs the checks. Failures go back to it as numbers.
4. **Adjust.** Drag a slider, edit the code, or ask for a change. Checks rerun.
5. **Export.** You get STL or 3MF, plus a report showing each requirement, the result, and the method used.

## Features

### Version 1

| Feature | Done when |
| --- | --- |
| Requirements sheet | Every limit has a value, a unit and a check. The agent cannot loosen one without your approval |
| Design loop | The agent writes, compiles, builds, checks and revises until it passes or reaches your attempt or cost limit |
| Three levels of checks | See [verification](verification.md) |
| Simulation-driven refinement | The agent uses FEA results to improve a part, and the benchmark shows that this helps. See [simulation](simulation.md) |
| 3D viewer | Orbit, section cut, and stress or temperature overlay |
| Parameter sliders | Generated from the model code. Moving one rebuilds the part without an AI call |
| Version history | Each version stores code, parameters, requirements and results, and can be compared or restored |
| Terminal interface | The same loop, projects and results as the desktop app |
| Bring your own subscription | Works through the user's own Claude Code or ChatGPT plan, with no API key |
| API keys | Major providers supported, with cost shown for each session |
| MCP server | Any agent that supports MCP can use Patina's tools |
| Local models | Basic support through Ollama and compatible servers. A backup, not a focus |
| Export and report | STL, 3MF and VDB, plus a report another engineer can follow |

### After version 1

Ordered by how much we expect each to help:

1. **Optimiser.** Searches parameters automatically, for example "lightest version that still passes". It uses ordinary numerical search, so it costs no tokens. **Built** as [`patina optimise`](simulation.md#the-optimiser). The desktop app starts it from the sizes.
2. **Model benchmark.** `patina bench` runs a fixed set of design problems and reports which AI models solve them, and at what cost. **Built** as [`patina bench`](../bench/README.md). [One cloud model](../bench/README.md#result-with-a-cloud-model) has been measured so far.
3. **Design comparison.** Explore several concepts at once and plot mass against stiffness. **Built** as [`patina explore`](simulation.md#comparing-shapes) and in the desktop app, for shapes that an agent makes in a conversation that you start, or that Patina's own agents make, [one for each shape](agent.md#one-agent-for-each-shape).
4. **Fluid flow simulation** for heat exchangers. **Built** for the [pressure drop in a lattice](simulation.md#flow-through-lattices), always inconclusive for now. So is the [heat in a lattice](simulation.md#heat-with-a-known-answer).
5. **Fatigue, buckling and vibration checks** by simulation. **[Built](simulation.md#how-a-part-shakes-and-buckles).** Only the lowest frequency can pass for now.
6. **Shared model library.** Reusable, verified building blocks.
7. **Printing features.** **Built:** the [direction a part is printed in](verification.md#another-way-up), [time and cost estimates](verification.md#time-and-cost-of-a-print), [opening a slicer](architecture.md#opening-it-in-a-slicer) and [comparing a scan](verification.md#compared-with-a-scan). Nobody has printed or scanned a part with them yet.

## Out of scope

- **General CAD.** No sketching, constraints or drawings. Other tools do this well.
- **STEP export.** PicoGK works in voxels and meshes, so it has no exact surfaces to export.
- **Printing itself.** Version 1 ends at a checked, exported file. Printability checks stay, because they shape the design.
- **Certification.** Patina supports an engineer's judgement and does not replace it.
- **A hosted service.** Patina runs on your machine. Only the prompts you send to a cloud model leave it.

## How we will know it works

These are measured with [the benchmark](../bench/README.md) from the first milestone onward. So far [one cloud model](../bench/README.md#result-with-a-cloud-model) has been measured, which solved 1 of 14, and [one small local model](../bench/README.md#result-in-the-guided-mode), which solved none of 8:

- **Solve rate:** share of benchmark problems that end with every requirement passing
- **False pass rate:** share of reported passes that an independent, finer analysis overturns. This is the number we care about most.
- **Attempts and cost** per solved problem
- **Solve rate for each way of connecting,** so that subscription users get results as good as API users
