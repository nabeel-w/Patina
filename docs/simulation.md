# Simulation-driven design

> **Status:** built. `patina check` simulates [stress and movement](#reading-stress-and-movement), [temperature](#reading-the-temperature), the [stress that heat causes](#stress-from-temperature), [how a part shakes and buckles](#how-a-part-shakes-and-buckles), and the [flow through a lattice](#flow-through-lattices).
>
> | Result | Can it pass or fail? |
> | --- | --- |
> | Safety factor, stress, movement, stiffness, lowest frequency | [Yes, where the number can be trusted](verification.md#when-a-simulation-passes-or-fails) |
> | Buckling | It can fail, and never passes for now |
> | Temperature, any load that counts it, repeated loads, pressure drop | No. Always inconclusive for now |
>
> Whether simulation helps an agent solve more problems [hasn't been measured](#building-it). [Heat and flow](heat.md) is a shorter way into the thermal parts, and [tests](testing.md) lists what proves each of them.

Finite Element Analysis (FEA) divides a part into small elements and calculates how it responds to loads. This page says how Patina uses FEA to improve a design, not only to approve or reject it, and how far off it is.

It adds detail to three other documents: the [design loop](agent.md#the-loop), [level 3 checks](verification.md#level-3-simulation) and the [architecture](architecture.md).

## The loop

```mermaid
flowchart LR
  REQ["Requirements<br/>loads, supports, limits"] --> GEN["Agent writes or<br/>edits the model"]
  GEN --> VOX["PicoGK builds voxels"]
  VOX --> FAST["Level 1 and 2 checks<br/>geometry and formulas"]
  FAST -- "fails" --> GEN
  FAST -- "passes" --> FEA["FEA at coarse size"]
  FEA --> EVAL["Compare with limits"]
  EVAL -- "fails: summary of<br/>what, where and by how much" --> GEN
  EVAL -- "passes" --> FINE["FEA at fine size"]
  FINE -- "agrees and passes" --> DONE["Version passes"]
  FINE -- "fails" --> GEN
  FINE -- "disagrees" --> INC["Inconclusive:<br/>finer voxels or a fillet"]
  INC --> GEN
```

1. **Generate.** The agent writes a model and PicoGK turns it into voxels.
2. **Filter.** Cheap checks run first, so FEA time isn't spent on a part that is already too heavy or too thin.
3. **Simulate** at the coarse voxel size.
4. **Evaluate.** Code compares the results with the requirements. The agent does not judge them.
5. **Feed back.** The agent gets a short summary: which limit failed, by how much, where, and what is nearby.
6. **Refine.** The agent changes parameters or geometry, and the loop repeats.
7. **Confirm** at the fine voxel size. Only this can mark a version as passed.

The best design so far is always kept, by Patina's code and for every agent: after each `check`, the model and its parameters go to `.patina/best.json` if they came closer to the requirements than any before. More passes is closer, then a smaller distance to the limits that failed. `check` says when an earlier design did better, and the `restore_best` tool goes back to it. What it replaces is kept in `.patina/replaced`, in a new folder each time. Other requirements start again. The loop stops under the [same rules](agent.md#the-loop) as the rest of the design loop.

### What the agent may change

| Allowed | Not allowed |
| --- | --- |
| Parameters within their limits | Loads, supports and requirement limits |
| Shape, thickness, ribs, fillets and lattice | Material |
| Voxel size, within the user's budget | Shrinking or moving a [region that the requirements hold in place](#holding-a-region-in-place) |

The last rule matters. Without it, an agent could lower the stress by quietly moving the load. As with every rule, it is [enforced in the tools](agent.md#what-this-means-for-the-design), so it also holds for external agents such as Claude Code. An agent can propose any of these changes, and only the user can approve them.

#### Holding a region in place

**Built** ([#89](https://github.com/nabeel-w/Patina/issues/89)). A model marks its own regions, so approving a load isn't enough: the place it acts on could still move. The [`regions` list](../packages/requirements/README.md#regions) of `requirements.yaml` gives a region's least area and the box that it has to stay in. The worker measures both in every build that is checked.

- **If a region doesn't keep to its limits, every result that depends on it is inconclusive,** without a number: those of a load on it, of every load if it is a support, of the temperature and of every load that counts it if heat goes in or out there, and of any check limited to it. The explanation gives what was measured and what was approved, and says to put the region back or ask the user.
- **The area counts up to the edges of the face.** Marks stay clear of the edges, so the marked area alone gets smaller with larger voxels: 49 mm² at 1 mm voxels and 72 mm² at 0.5 mm, for a face of 100 mm². The same correction as for a [pressure](#boundary-conditions) puts that right, to about 3% on a flat face. Where that says that it gives too much, a region could shrink by as much unnoticed.
- **The box has a voxel of room on each side,** and marks stay up to 1.5 voxels clear of the edges. So a move of up to about 2.5 voxels, 0.6 mm at 0.25 mm voxels, can go unnoticed.
- **Without limits, results still count, with a warning** for each region with a load, a support or heat on it and each one that a simulated check is limited to, in `check`, `patina check`, `patina save`, the report and the apps. After a simulation, `check` gives the agent the lines that would hold each region where it is now, with a tenth less area than was measured, to propose to the user.
- **It holds the place, not the size of the part.** Nothing here stops an agent from adding material beside a region.

### Agent or optimiser

The agent is best at changing the design's shape, such as adding a rib. Numerical search is better at tuning known parameters, and uses no tokens. M2 included the agent loop only.

#### The optimiser

**Built** ([#78](https://github.com/nabeel-w/Patina/issues/78)), as `patina optimise` and as "Make it lighter…" in the desktop app ([#259](https://github.com/nabeel-w/Patina/issues/259)). It looks for the lightest sizes that keep to `requirements.yaml`, by trying other values of the model's parameters. It makes no AI calls.

1. **It searches with larger voxels,** 0.5 mm unless the project says otherwise. If the present design has requirements without an answer there, and 0.25 mm gives one to more of them, it searches with those instead. That is slower, and usual for thin walls.
2. **It builds the 3 lightest designs again with 0.25 mm voxels,** or smaller where a check asks for it, until one holds. If none does, it leaves more room and searches on, at most 3 rounds in all.
3. **It gives you the command that saves the design.** It writes no result, no version and no parameters itself, so [only a save gives a verdict](decisions.md) (row 56).

| It ends with | When |
| --- | --- |
| Confirmed | Every requirement passed in that last build |
| A candidate, not confirmed | Nothing failed, but a requirement can't pass for any part yet, such as a temperature. Its number meets the limit without a doubt |
| Nothing lighter found | No design held, or none was lighter |

- **Parameters without limits stay as they are.** `--limit Width=10..40` gives limits for one run, and `--limit Hole=4.5..4.5` holds a size still.
- **It knows only the requirements.** If nothing in `requirements.yaml` asks for a hole of 4.5 mm, it may make that hole larger to save weight.
- **It can be stopped, with Ctrl+C or Stop, and goes on with the same command or limits.** The designs that it tried are in `.patina/optimise/journal.jsonl`. That file is in the project, where anything could change it, so it only saves builds: whatever is proposed was built and checked again in the same run.
- **If the present design can't be built with fine voxels,** such as for lack of memory, it proposes only something lighter, and says that nobody knows whether the present one is good enough.
- **It isn't sure to find the very lightest.** It tries 100 designs unless you say otherwise.

The search is a mesh adaptive direct search ([Audet and Dennis, 2006](https://doi.org/10.1137/040603371)). Before each round it tries the designs that look best in a model made from those it already knows ([Regis, 2014](https://doi.org/10.1080/0305215X.2013.765000)). The model only chooses what to build next. Tested against three design problems whose best answers are published, for 5 seeds with 1,000 trials each, all within 1%, against a limit of 5% that was set beforehand:

| Problem | Best published | Worst found |
| --- | --- | --- |
| Welded beam | 1.7249 | 1.7264, 0.1% above |
| Pressure vessel | 6059.71 | 6064.79, 0.1% above |
| Spring | 0.012665 | 0.012708, 0.3% above |

With real builds, it was compared with trying every step of the test strip's two sizes, at 25 designs, and found the same lightest one. It hasn't been compared with that for a part with more sizes, because there are too many to try.

On the benchmark's camera arm it found an arm 21.7% lighter in 5 minutes, but only without its safety factor. With it, the search stops after 20 designs, because the highest stress stays at the edge of a screw hole, where Patina doesn't trust it at any size. That is common for parts that are screwed on.

#### Comparing shapes

**Built** ([#79](https://github.com/nabeel-w/Patina/issues/79)), as `patina explore` and under **Shapes** in the desktop app. The optimiser finds the best sizes of one shape. This shows which of several shapes is better, and what a stiffer or lighter part costs.

1. **An agent makes the shapes,** in a conversation that you start. It keeps each one with `keep_concept`, at most 8, in `.patina/concepts/`. Patina can also start [one agent for each shape](agent.md#one-agent-for-each-shape). Your present design is compared too.
2. **Patina tries sizes of each shape,** without any AI, with 0.5 mm voxels unless the project says otherwise, or 0.25 mm where that answers more requirements. The shapes take turns, and one gets no more designs when others beat all that it has shown after four turns, which are 28 designs. One without a good design yet gets more turns before it is left out.
3. **You get the designs that no other one beats in both numbers.** One is mass. The other is a number that your approved requirements already ask for, such as stiffness.

- **Every point is an estimate and never a result** ([row 60](decisions.md)). A design counts as good by the same rule as in `patina optimise`. Only a save gives a verdict.
- **Selecting a design only shows it.** "Use this design" puts its model and sizes in the project, keeps what they replace in `.patina/replaced/`, and checks the part with 0.25 mm voxels.
- **It needs approved requirements,** and compares every shape by the same ones. If they change, start again.
- **It can be stopped and goes on from there,** also with more designs than before. The journal is `.patina/explore/journal.jsonl`, and only saves builds.
- **It builds one design after another.** One simulation already uses the whole processor.

The search finds the lightest design, then the best one for the other number, then the lightest for limits in between. That is the epsilon-constraint method ([Haimes, Lasdon and Wismer, 1971](https://doi.org/10.1109/TSMC.1971.4308298)) on the optimiser's search. Dropping a shape early follows [Hyperband](https://arxiv.org/abs/1603.06560). If a number spans a factor of 10 or more, it is compared by ratio, or most designs would crowd at one end.

It was tested on two problems whose exact trade-off is known, with 200 designs each and 5 seeds. The limit was set beforehand: the area that it covers may be at most 5% smaller than the exact one.

| Problem | Area covered, of the exact one |
| --- | --- |
| [Binh and Korn](https://pymoo.org/problems/multi/bnh.html) | 98.3% to 98.8% |
| Rectangular cantilever, volume against movement, from beam theory | 98.4% to 99.5% |

With real builds, three brackets written by hand took 9 min 54 s for 90 designs on an Apple Silicon Mac. Two ribs were best from 73 to 185 g, a lattice at about 250 g, and a solid web at both ends. In the window, a ribbed design with 87.1 g from an earlier run was put in the project, and passed its three requirements at 0.25 mm. That bracket had no safety factor, because its sharp corners never give one an answer.

**It can miss a shape's best designs.** In an earlier run, a lattice that had shown nothing good after 20 designs was left out. With 28 it held the place at 250 g. If a shape matters to you, compare it with fewer others or allow more designs.

**With shapes from real agents,** on 2 January 2027: three agents [made one each](agent.md#one-agent-for-each-shape) for a small shelf that may move 0.06 mm and weigh 150 g, and Patina compared them with the plain shelf. 150 designs took 8 min 30 s on the same kind of Mac.

| Shape | Designs tried | What came out |
| --- | --- | --- |
| The plain shelf | 13 | Two ribs beat all of them |
| Two diagonal ribs | 56 | No other shape beats the best of these, from 78.2 g up |
| A web, which became three small ribs | 28 | Two ribs beat all of them |
| A closed box | 53 | None good enough. The simulation gave no number for the movement |

**The best estimate didn't become a pass.** The design with 78.2 g looked good enough, with 0.0459 mm. Used in the project and checked with 0.25 mm voxels, it gave 0.0374 mm, but that differed by 22% from the number with 0.5 mm voxels, and 10% is allowed. So the movement is inconclusive. Four thicker ones, from 104 to 137 g, differed by 11% to 15.5% and were inconclusive too. They need voxels of 0.125 mm, which we didn't try.

## What gets evaluated

| Requirement | From the simulation | Milestone |
| --- | --- | --- |
| Maximum stress | Peak von Mises stress, with its location | M2 |
| Safety factor | Yield strength ÷ peak von Mises stress. Ductile materials only | M2 |
| Deformation | Largest movement, overall or for a named region | M2 |
| Stiffness | Load ÷ movement at the loaded region | M2 |
| Maximum temperature | Highest value on the surface, overall or for a named region. **Built**, always inconclusive for now | M2 |
| Stress from temperature | Stress and movement of a part that wants to grow as it gets warmer. **[Built](#stress-from-temperature)**, always inconclusive for now | M5 |
| Lowest frequency | The slowest way in which the held part shakes by itself, with what it carries. **[Built](#how-a-part-shakes-and-buckles)** | M5 |
| Buckling | How many times the load can grow before the part bends away sideways. **[Built](#how-a-part-shakes-and-buckles)**, can fail but not pass for now | M5 |
| Fatigue | Peak stress of a load that comes and goes ÷ a fatigue strength that the user gives. **[Built](verification.md#loads-that-repeat)**, always inconclusive for now | M5 |

Mass, wall thickness and printability come from [level 1 checks](verification.md#level-1-geometry-and-printability). Every refinement is judged on all requirements, so fixing stress by doubling the mass still fails.

**The first four are built** ([#44](https://github.com/nabeel-w/Patina/issues/44)). `patina check` gives the number, the place and the load, and the [validation cases](#validation-cases) show how far off it can be. They pass or fail [only where the number can be trusted](verification.md#when-a-simulation-passes-or-fails), with 10% to spare.

There is no number at all if:

- the material has no Young's modulus, Poisson's ratio or, for a safety factor, yield strength with a source
- a wall is thinner than four voxels, with a quarter of a voxel allowed because the surface measures a little thin, or a gap or hole narrower than three. The two sides of a narrower gap could stick together, which makes the part look stronger than it is
- another check needs smaller voxels first, because the part is then built again. The trials of the [optimiser](#the-optimiser) are simulated anyway
- a load pushes against itself, as a pressure all around does, and a stiffness is asked for
- the solver stops with an error, needs too much memory, or takes more than 80% of the time that is left. The other checks keep their results

### Reading stress and movement

The stress inside a single voxel at a stepped surface isn't the stress in the part. On a bar pulled at an angle, where it should be the same everywhere, the highest was up to 26% too high, and at corners of the steps it kept growing with finer voxels, up to 48%. So Patina does two things:

- **A voxel at the surface is as stiff as it is full.** Each is split into eight to see how much of it is inside the part. One that is less than 5% full is left out.
- **Stress is read on the real surface,** at the middle of each of its triangles, from a straight-line fit through the voxels within 2.5 voxels of it. Fits like this are usual (Zienkiewicz and Zhu, *The superconvergent patch recovery*, 1992). Voxels less than half full are left out, and so are those across a gap.

How the highest stress compares with the formulas:

| Case | Voxels | Difference |
| --- | --- | --- |
| Plate with a hole | 8, 16, 32 and 64 across the hole | −23%, −9%, −2%, +1% |
| Thick pipe under pressure | 10, 20 and 40 through the wall | −4%, +2%, +1% |
| Bars pulled at an angle | 4 to 12 across | Within 2.3% |

**With few voxels across a hole or a fillet, the stress reads too low,** which is the unsafe side. [Comparing two voxel sizes](#when-a-number-cant-be-trusted) catches that.

- **Safety factor** and **maximum stress** use the highest von Mises stress on the surface, or on the named region.
- **Deformation** is the largest movement of any voxel that is at least half full, or of the surface of the named region.
- **Stiffness** is the total force divided by the largest movement of the loaded region.

### When a number can't be trusted

**Built** ([#46](https://github.com/nabeel-w/Patina/issues/46)). Every load is solved twice: on the voxels that the part was built with, and on voxels twice that size, made from the same part. The finer one is the answer. A part that was [built again for another check](#when-another-check-needs-smaller-voxels) is solved on larger voxels than its own.

- **The two may differ by at most 10%.** That goes for the highest value of each, and for every place where the stress is within 10% of the highest, because two places can have the same number by chance. Otherwise the result says by how much they differ, and which voxel size to try.
- **If only the larger voxels fail,** as when a region is too small for them, the number is shown with the reason.
- **A stress beside a sharp inside corner is never trusted,** even if the two agree. In theory it has no limit there, so it grows for as long as the voxels get smaller. The result suggests [a fillet, and how large](#what-settles-a-stress-and-what-doesnt). An inside corner or a hole counts as sharp if its radius is under about three voxels.
- **The same holds at the edge of what a support holds,** where the surface goes on. There the simulation stops the part all at once, which no real screw does. A face that is only stopped from moving in or out has no such edge where the part ends there too.
- **Both count within three voxels of such a place, where the stress is at least 70% of the highest.** Half the voxel size gives 1.37 times the stress at a square corner (Williams, 1952), so anything lower can't become the highest next time.

Corners are found by how much of a small ball around a place is solid: half on a flat face, and three quarters in a square corner. On real PicoGK parts this found corners that turn by 45° or more, and never took the rim of a hole for one. **Shallower corners are left to the comparison.** By the same theory, stress grows by 25% each time the voxels are halved for a turn of 45°, 13% for 20° and 10% for 15°. A corner that turns by less than 15° can therefore look settled when it isn't.

How the 10% compares with the real error, on a plate with a hole and a thick pipe:

| Case | Voxels | The two differ by | Error of the finer |
| --- | --- | --- | --- |
| Hole | 12 across | 22% | −13% |
| | 16 | 17% | −5% |
| | 24 | 10.2% | −3% |
| | 32 | 3% | −2% |
| | 64 | 3% | +1% |
| Pipe | 8 through the wall | 10.2% | −8% |
| | 12 | 9% | −5% |
| | 20 | 10.2% | +3% |
| | 32 | 1% | +0.2% |

Wherever the two agreed, the finer was at most 6% off, also with the pipe loaded in another way. These shapes lie on the voxels, and only the highest stress of each was compared. In the [validation cases](#validation-cases) they lie off the voxels and are compared place by place, as real parts are, so the two sizes differ by more there. That is within the 10% allowed for these two cases, so the limit stays at 10%. A test checks this.

**The stress of most real parts is inconclusive under these rules.** In all five benchmark designs that we tried at 0.5 mm voxels, in titanium, the highest stress is beside a tight inside corner or at the edge of a held screw hole, although their safety factors are 25 to 271.

#### What settles a stress, and what doesn't

**Built** ([#297](https://github.com/nabeel-w/Patina/issues/297)): advice and one more number. Neither changes a result.

**A fillet has to be larger than you may think.** We bent two bars that meet at a right angle, 16, 24 and 32 voxels thick, on the voxels and half a voxel off them:

| Radius of the fillet | The two voxel sizes differ by |
| --- | --- |
| 3 voxels | 35% to 44% |
| 5 voxels | 35% to 42% |
| 10 voxels | 16% to 24% |
| 16 voxels | 8% to 12% |
| 20 voxels | 7% to 9% |

At most 10% is allowed, so the result now asks for a radius of 20 voxels: 5 mm for a part that is simulated with 0.25 mm voxels. Before, it said "as large as fits". `SettledStressTests.cs` checks that 20 is enough and 10 isn't.

**Away from sharp places, the stress is known.** Where it has settled, the result shows the highest one that is at least 6 voxels from every sharp place. The part's real highest stress is at least that much. So if it misses the limit too, a fillet alone won't do. If it meets the limit, that is no pass. On a held bar it was within 10% of the formula, a limit that we set before the first result.

**The edge of a support is harder.** We checked the 16 saved brackets from [our trials](findings.md) again, with 21 loads that ask for a safety factor. All 21 stay inconclusive: 16 beside an inside corner, and 5 at the edge of a support. Then we changed one of them as the advice says. With round holes and fillets of 5 mm, its stress was highest at the edge of a screw hole instead. With a plate of 6 mm in place of 4 mm it fell from 135 to 80 MPa, and it was still highest there. **So better advice alone won't get such a part an answer.**

#### Options that wait for a decision

Each would need a new rule, so the maintainer decides. Nothing here passes or fails anything today.

| Option | What speaks for it | What it gets wrong |
| --- | --- | --- |
| **Fail a part whose settled stress misses the limit,** whatever it is beside the corner | It can't fail a part wrongly for the stress at a sharp place, because it leaves that out | It would have decided none of our 21 loads |
| **Fail a clear miss at the sharp place itself,** such as a safety factor of 0.36 | The number only grows with smaller voxels | Part of it comes from a corner or a support that is sharper than any real one. Ductile metal yields a little there and holds. **Not safe** |
| **Read the stress at a fixed distance** (theory of critical distances) | With distances measured for each material, predictions were typically [within 20%](https://eprints.whiterose.ac.uk/102866/1/L_Eng.pdf) | It says when a part breaks, and a safety factor here is about yielding. With values from handbooks instead, it was up to 49% on the unsafe side for metals, in the same paper's 800 tests. Patina has no such distance for any printed material |
| **Work out the load at which the part gives way** (limit load), with a material that yields | The usual answer for ductile metal and a load that is applied once. It needs no stress at a point: any stresses that balance the load without passing the yield strength [prove that the part holds it](https://strathprints.strath.ac.uk/60871/2/Mackenzie_PVP2017_Stress_linearization_concepts_and_restrictions_in_elastic_design_by_analysis.pdf) | A new solver. It says nothing about brittle material, buckling or loads that repeat, and changes what "safety factor" means |
| **Model the screw,** as a ring or springs between it and the part | Rigid elements at a fastener [cause such false stresses](https://www.osti.gov/servlets/purl/1835507), and a ring of its own moves them out of the part | It needs the screw, its preload and the wall behind, which nobody gives. That paper compares vibration with tests, and not stress. Patina has nothing to test it with |

**Printed metal isn't always brittle at a notch.** Printed nickel alloy 625 took [1.4 to 1.5 times](https://pmc.ncbi.nlm.nih.gov/articles/PMC7663153) the stress with a sharp notch that it took without one. That is one alloy, pulled until it broke, so it says little about the printed aluminium and titanium here.

**What we suggest:** allow the first option, which is safe but rarely helps. Then build the limit load for ductile materials, tested against known answers, before anything may pass by it. That is the only one that could pass a part whose stress is highest at a screw.

### When another check needs smaller voxels

**Built** ([#293](https://github.com/nabeel-w/Patina/issues/293), [decision 69](decisions.md)). A check such as `overhang_angle` can need voxels of 0.125 or 0.0625 mm to be sure about a tiny strip, and Patina then [builds the whole part again](verification.md#when-the-voxels-are-too-large). A stress on those voxels would need 8 or 64 times the memory. So the simulation joins them into larger ones:

| Asked for | Built with | Simulated on, and compared with |
| --- | --- | --- |
| 0.25 mm | 0.125 mm | 0.25 and 0.5 mm |
| 0.25 mm | 0.0625 mm | 0.25 and 0.5 mm |
| 0.5 mm | 0.1 mm | 0.2 and 0.4 mm |
| 0.125 mm | 0.125 mm | 0.125 and 0.25 mm |

- **Never larger than what was asked for, or than 0.25 mm,** unless the part itself was built with larger ones. 0.25 mm is the most with which a version can pass. To simulate on smaller voxels, ask for them.
- **They come from the same part.** A joined voxel is as full as the 8, 64 or more that it is made of. Nothing from another build is used.
- **A wall still needs four voxels and a gap three.** If the part has a thinner one, the simulation uses voxels of half the size, down to the part's own. `min_frequency` needs six through a wall, so it can run on smaller ones than the loads.
- **The time and the memory of the computer don't count,** so the same part gets the same voxels everywhere.
- **Nothing else is allowed more.** The limits for two sizes, sharp corners and supports are the same, and count in the voxels of the simulation. A result says which size it used.

We checked the 12 parts again that Codex and Claude Sonnet had designed in our tries and that passed the overhang check. Before, none got a stress, because the time or the memory ran out. Now all 12 do, in 14 to 44 s for the whole check. None of these safety factors can be trusted, because each is highest beside a sharp corner or a support, so they stay inconclusive. Two of the three that ask for a largest movement now pass it.

It doesn't help where the smaller build itself needs too much time or memory. The results are then for the build before it. Patina builds that one once more to simulate it, but only if the failed build left enough time. It doesn't do that for the flow and the heat in a [lattice](#flow-through-lattices), which then keep the rough number from the formula for a pipe. Only walls and gaps are looked at when the voxels are chosen: if a marked region is too small for them, or a load and a support are too close together, that load has no answer. Asking for smaller voxels then helps.

## How it connects to PicoGK

The worker reads PicoGK's voxels through a small adapter, `PicoGKPart.cs` in `Patina.Geometry`, so the solver doesn't depend on PicoGK.

| Step | PicoGK feature | Use |
| --- | --- | --- |
| Find solid voxels | `Voxels.GetVoxelDimensions`, `GetVoxelSlice` | One solver element for each solid voxel |
| Attach loads and supports | `Voxels.mshAsMesh`, and `Voxels` for each named region | Find the part's surface inside a region |
| Direction of pressure | `Voxels.mshAsMesh` | Use the smooth surface, not the voxel steps |
| Store stress | `ScalarField.SetValue` | One value per voxel |
| Store movement | `VectorField.SetValue` | One vector per voxel |
| Save everything together | `OpenVdbFile.nAdd`, `SaveToFile` | Geometry and results [in one file](#what-is-stored) |
| Compare with another solver | `Voxels.mshAsMesh` | Surface mesh for a separate meshing tool |

LEAP 71's [simulation example](https://github.com/leap71/PicoGK_SimulationExample) stores geometry and physical fields in one VDB file in the same way.

### Size of the problem

The [example bracket](architecture.md#a-patina-model) has a volume of about 39,600 mm³:

| Voxel size | Elements | Voxels across a 1.6 mm lattice wall |
| --- | --- | --- |
| 0.5 mm | about 317,000 | 3.2 |
| 0.25 mm | about 2.5 million | 6.4 |

Halving the voxel size gives eight times as many elements. Under our own rule of [at least four voxels across a wall](verification.md#limits-to-be-honest-about), the coarse run could not give a trusted lattice stress for this part. It would only guide the search. See [speed and memory](#speed-and-memory).

## Validation cases

**Built** ([#47](https://github.com/nabeel-w/Patina/issues/47)). These are problems with an exact answer. The error allowed in each was set [before the first result](decisions.md), and is never raised. Tests in CI solve every row on macOS, Linux and Windows, and fail if a result is no longer the one published here.

| Case | Voxels | Off by | Two sizes differ by | Limit |
| --- | --- | --- | --- | --- |
| Patch test, stress | 4 along each side | Under 0.0001% | | 0.01% |
| Patch test, stress | 8 | Under 0.0001% | | 0.01% |
| Cantilever, movement | 2 through its depth | −0.4% | | 5% |
| Cantilever, movement | 4 | −0.3% | | 5% |
| Cantilever, movement | 8 | −0.2% | | 5% |
| Cantilever, stress | 2 through its depth | −0.4% | | 5% |
| Cantilever, stress | 4 | −0.2% | | 5% |
| Cantilever, stress | 8 | −0.1% | | 5% |
| Plate with a hole, highest stress | 8 across the hole | −37.5% | 36.7% | 10% |
| Plate with a hole, highest stress | 16 | −14.7% | 32.1% | 10% |
| Plate with a hole, highest stress | 32 | −6.2% | 18.4% | 10% |
| Plate with a hole, highest stress | 64 | −1.9% | 9.5% | 10% |
| Thick cylinder, highest stress | 8 through the wall | −7.5% | 42.4% | 10% |
| Thick cylinder, highest stress | 16 | +1.7% | 15.9% | 10% |
| Thick cylinder, highest stress | 32 | +2.9% | 10.3% | 10% |
| Thick cylinder, highest stress | 64 | +6.4% | 10.4% | 10% |
| Flat wall, temperature | 4 through the wall | Under 0.0001% | | 1% |
| Flat wall, temperature | 16 | Under 0.0001% | | 1% |
| Warm bar that can't get longer, stress | 2 voxels thick | Under 0.0001% | | 0.01% |
| Warm bar that can't get longer, stress | 8 | Under 0.0001% | | 0.01% |
| Warm bar that is free, stress | 2 voxels thick | Under 0.0001% | | 0.01% |
| Warm bar that is free, stress | 8 | Under 0.0001% | | 0.01% |
| Warm cylinder, highest stress | 8 through the wall | −24.9% | 49.7% | 10% |
| Warm cylinder, highest stress | 16 | −8.1% | 35.9% | 10% |
| Warm cylinder, highest stress | 32 | −0.8% | 14.5% | 10% |
| Warm cylinder, highest stress | 64 | +1.2% | 7.0% | 10% |

- **The highest stress in the warm cylinder is over the limit with 8 voxels through the wall,** 25% too low. The two sizes are then far apart, as for the hole. From 16 voxels it is within the limit, and at 64 the two sizes agree too.
- **Two sizes** are these voxels and the same part at twice the size, compared [as Patina does it](#when-a-number-cant-be-trusted). Over 10% apart, the stress is inconclusive.
- **With 16 voxels or fewer across a hole, the stress is over the limit,** 15% or more too low. The two sizes are then far apart, so Patina doesn't trust it. No row is over its limit where they agree, and the smallest voxels are always within it.
- **Patina is stricter than it needs to be here.** The cylinder is within its limit in every row, but would be inconclusive in all of them.
- **The highest stress in the cylinder doesn't get closer with smaller voxels.** The average around its inside does, from 12% too low to 1.5% too low. But the steps of the voxels scatter it by about 2%, and the highest is the top of that scatter. From 64 to 128 voxels through the wall it stayed 4% to 6.5% too high, which is the safe side.
- **No shape lies exactly on the voxels,** apart from the flat ones, because that would flatter it.

What each is compared with:

- **Patch test:** Hooke's law, in a block that is stretched and sheared evenly.
- **Cantilever:** beam theory, for a beam 20 times as long as it is deep.
- **Plate with a hole:** three times the pull, for a small hole in a large plate (Kirsch, 1898). The plate is cut off at three times the radius, and pushed there as the rest of it would.
- **Thick cylinder:** Lamé's formulas, with an outer radius twice the inner one.
- **Flat wall:** a straight line of temperatures.
- **Warm bar that can't get longer:** Young's modulus × expansion × how much warmer it is. It can get thicker.
- **Warm bar that is free:** no stress, both when it is evenly warm and when it is warmer at one end. The error is a share of the stress of the bar that is held.
- **Warm cylinder:** Timoshenko's formula (*Strength of Materials*, part II, page 234), as in case VM32 of the [Ansys verification manual](https://ansyshelp.ansys.com/public/views/secured/corp/v252/en/ans_vm/Hlp_V_VM32.html): 420.42 psi inside a long pipe that is 1 °C colder inside than outside. We worked the formula out again and got the same. The temperatures are those of Patina's own heat solver.

Two more go from a PicoGK model through the whole worker, at 0.5 mm voxels:

| Part | Voxels | Off by | Two sizes agree | Compared with |
| --- | --- | --- | --- | --- |
| Plate, 144 × 72 × 2 mm with a 24 mm hole | 48 across the hole | −1.4% | Yes | *Peterson's Stress Concentration Factors*, chart 4.1 |
| Pipe, 40 mm long with radii of 8 and 16 mm | 16 through the wall | +4.1% | No, so it is inconclusive | Lamé's formulas |
| Joined plate, built at 0.25 mm | The same | −1.4% | No, so it is inconclusive | The same |
| Joined plate, built at 0.125 mm | The same | −1.3% | No, so it is inconclusive | The same |
| Joined pipe, built at 0.25 mm | The same | +2.5% | No, so it is inconclusive | The same |
| Joined pipe, built at 0.125 mm | The same | +2.0% | No, so it is inconclusive | The same |

"Joined" are the same parts, built with smaller voxels that are [joined into 0.5 mm](#when-another-check-needs-smaller-voxels) for the simulation. They are at most as far off. A finer surface has more places to compare, so the two sizes of the plate differ by 10.7% and 10.8%, just over the 10% allowed, and it is no longer decided.

The tests allow 0.2 percentage points around all of these. The handbook's formula is for a long plate: one of 216 mm was 2.0% too low, and one of 90 mm 3.0% too high.

### Compared with CalculiX

Formulas exist only for simple shapes, and not for lattices. So for [#48](https://github.com/nabeel-w/Patina/issues/48) we also solved three whole parts with [CalculiX](http://www.dhondt.de/) 2.23, which works in another way: on tetrahedra that follow the surface, with ten nodes each. Both programs had the same part, load, support and titanium.

| Part | Voxels | Tetrahedra | Largest movement | Stress, half of the surface within | 95% within |
| --- | --- | --- | --- | --- | --- |
| Plate with a 24 mm hole | 0.5 mm | 119,896 | −1.3% | 0.1% | 0.5% |
| Benchmark's shelf bracket | 0.5 mm | 612,938 | +2.9% | 0.4% | 3.0% |
| | 0.25 mm | 246,771 | +1.0% | 0.2% | 1.3% |
| Example bracket with a gyroid lattice | 0.5 mm | 645,027 | +1.0% | 0.5% | 3.7% |

Minus means that Patina is lower. The differences in stress are a share of CalculiX's highest. They leave out places that Patina calls [sharp](#when-a-number-cant-be-trusted), places with a load, and everything within 3 mm of what is held.

Patina reads a stress from inside the part, [over 2.5 voxels](#reading-stress-and-movement), and CalculiX gives one for each point of its mesh. With CalculiX's stresses read over the same distance as Patina's, only the solvers differ:

| Part | Voxels | Surface compared | Highest stress | 95% within |
| --- | --- | --- | --- | --- |
| Plate with a 24 mm hole | 0.5 mm | 97% | +0.7% | 0.6% |
| Benchmark's shelf bracket | 0.5 mm | 76% | +0.2% | 3.5% |
| Example bracket with a gyroid lattice | 0.5 mm | 81% | −2.4% | 1.0% |

At 0.25 mm voxels the mesh was too coarse for this. What doesn't agree, and why:

- **Beside a held screw hole, Patina is lower,** which is the unsafe side. Counting those places too, except the sharp ones, its highest stress on the two brackets was 7% to 20% below CalculiX's, depending on the mesh and on how it was read. Stress rises steeply there, and depends on just which points are held. On both brackets Patina's own highest stress is at such a place or at a sharp corner, and it says that it can't be trusted.
- **On the surface itself, CalculiX finds higher peaks than Patina.** Voxels leave small steps on the exported surface, and CalculiX sees each as a notch: 50 MPa at the rim of the plate's hole, where the handbook says 34.7 and Patina 34.4. On the same plate with a smooth hole it gave 35.5. On the brackets such peaks were up to 32% above Patina's highest. We think the cause is the same, but haven't tried smooth ones. A real print is rough too, and neither number includes that.
- **On the shelf bracket the mesh matters little.** With three meshes at 0.5 mm voxels, from 74,948 to 612,938 tetrahedra, no number in its row of the first table changed by more than 0.6 percentage points. The lattice was solved on one mesh only, because it took CalculiX 27 minutes.

**What this doesn't show:** both programs treat the material as the same in every direction and perfectly elastic, so they would be wrong together about a print that isn't. No printed part was measured.

`worker/tools/Patina.CrossCheck` makes this comparison again, on Windows so far. It isn't part of CI. CalculiX and [fTetWild](https://github.com/wildmeshing/fTetWild), which makes the mesh, have to be installed by hand and are never shipped with Patina.

## How a part shakes and buckles

**Built** for `min_frequency` ([#261](https://github.com/nabeel-w/Patina/issues/261)) and `buckling_factor` ([#262](https://github.com/nabeel-w/Patina/issues/262)). Both look for the shapes in which a held part gives way most easily. They use the stress solver's voxels, supports and [larger voxels for guesses](#the-stress-solver).

- **Shaking.** The part has its stiffness and its mass, and Patina finds the lowest frequency at which the two balance. A voxel that is half full has half the mass.
- **What the part carries,** such as a motor, is one mass at the place that `requirements.yaml` gives. It follows the average movement and turning of its region, so it doesn't make the region stiffer. That the thing itself is hard to turn is left out, which makes the frequency a little too high: by 0.5% for a block of 20 mm on an arm of 100 mm.
- **Buckling.** The stress of the load makes the part softer where it is pressed and stiffer where it is pulled. Patina finds how many times the load has to grow until the part has a way to bend that nothing holds back. It looks up to 1,000 times.
- **The method** is LOBPCG ([Knyazev, 2001](https://doi.org/10.1137/S1064827500366124)). It improves four shapes at once, because one alone could settle on a higher frequency and miss the lowest. In 60 small random parts for each check, it found the same lowest answer as working out every one directly.

These are problems with a known answer. The limit of 5% was set [before the first result](decisions.md) (rows 57 and 58). Every wall lies half a voxel beside the grid, which is the worst place for it.

| Case | Voxels through its thickness | Off by | Limit |
| --- | --- | --- | --- |
| Beam, 20 times as long as deep | 4 | +9.1% | Too few voxels |
| Beam, 20 times as long as deep | 6 | +4.3% | 5% |
| Beam, 20 times as long as deep | 10 | +1.8% | 5% |
| The same with its own weight at the end | 4 | +9.2% | Too few voxels |
| The same with its own weight at the end | 6 | +4.3% | 5% |
| The same with its own weight at the end | 10 | +1.8% | 5% |
| Beam, 10 times as long as deep, with 10 times its weight beyond the end | 4 | +9.2% | Too few voxels |
| Beam, 10 times as long as deep, with 10 times its weight beyond the end | 6 | +4.5% | 5% |
| Beam, 10 times as long as deep, with 10 times its weight beyond the end | 10 | +1.9% | 5% |
| Beam, 3 times as long as deep | 4 | +8.3% | Too few voxels |
| Beam, 3 times as long as deep | 6 | +4.9% | 5% |
| Beam, 3 times as long as deep | 10 | +2.8% | 5% |
| Plate held along its edges | 4 | +8.7% | Too few voxels |
| Plate held along its edges | 6 | +3.8% | 5% |
| Plate held along its edges | 8 | +2.0% | 5% |
| Column pressed at its end, buckling | 4 | +19.1% | Too few voxels |
| Column pressed at its end, buckling | 6 | +8.7% | Too few voxels |
| Column pressed at its end, buckling | 10 | +3.4% | 5% |
| Column pressed at its end, buckling | 16 | +1.5% | 5% |
| Plate pressed from two sides, buckling | 6 | +3.5% | Too few voxels |
| Plate pressed from two sides, buckling | 10 | −1.5% | 5% |

- **Walls of 4 voxels missed the limit,** with up to 9% too high a frequency and up to 19% for a column. A voxel that is partly full counts as softer all the way through, although only its inner side is solid. For a wall that bends, that makes the outside count too much. Exactly on the grid, the same walls were well within 5%.
- **So Patina asks for more voxels, and the limit stayed.** A frequency passes or fails only if the thinnest wall is at least 6 voxels thick, which is 1.5 mm with 0.25 mm voxels. Below 10 voxels a buckling factor says that it can be too high. It can still fail, because too high a number can't make a good part fail.
- **Most errors are on the unsafe side.** Nearly all numbers are too high, so a real part shakes more slowly and buckles earlier. The 10% to spare covers that.
- **From a PicoGK model through the whole worker,** a bar of 60 × 10 × 10 mm shook 0.9% too slowly at 0.5 mm voxels, and 5.0% at 1 mm. With 0.5 kg at its end it was 0.8% and 4.4%. That is the safe side. The voxels at a held face are half full, so the part gives a little there. Movement under a load has the same error.

What each is compared with:

- **Beams:** Timoshenko's beam theory, solved exactly, with the mass at the end or a fifth of the beam's length beyond it. For a slender beam it gives the same as the usual formula with 1.8751.
- **Plate held along its edges:** 35.99, from Leissa's *Vibration of Plates* (NASA SP-160). We couldn't open the original, so we worked the number out in another way, and got 35.985.
- **Column:** Euler's formula, π² E I / (4 L²), with Engesser's correction for shear.
- **Plate pressed from two sides:** the usual formula with k = 4, for a square plate that can turn at its edges.

**Not tested:** neither was compared with CalculiX or on a printed part.

## Flow through lattices

Formulas for pipes are only a rough guide for a lattice. So for [#80](https://github.com/nabeel-w/Patina/issues/80) we wrote a solver that follows the flow itself, with inertia. `pressure_drop` uses it for a lattice. **The result stays inconclusive** ([decisions 48 and 61](decisions.md)).

### How the flow is solved

- **One repeat of the finished part is enough.** What flows out at one end comes in at the other, as in an endless row of the same piece. Across the flow the whole channel is there, because its sides matter: in a pipe less than two cells wide, they raised the pressure drop by about 45% in a first trial.
- **The method is lattice Boltzmann.** In each voxel, 19 numbers say how much fluid goes to each neighbour. They meet and move on in small steps of time. *The Lattice Boltzmann Method* by Krüger and others (2017) describes it. We wrote our own, because the open programs that we found have licences that don't fit Patina's.
- **Walls lie where the surface is,** between two voxels if need be (Bouzidi and others, 2001). With walls as steps, a channel turned by 45° was 5.9% off, and now it is 0.2%.
- **It stops once the pressure and the speeds have both settled.** The average speed is held, so the force that drives the flow hardly changes when the flow changes its pattern. In one cell of a gyroid at a Reynolds number of 100, with 24 voxels, the force had settled after 6,400 steps while the speeds went on changing, by 23% in all, and the pressure then came out 1.07% low ([#282](https://github.com/nabeel-w/Patina/issues/282)). So the speeds have to change by less than 1% of their size from one part of the run to the next, and not grow, because a change of pattern starts small. Part of what the method holds swings back and forth at every step, so the speeds of the last two steps of each part are taken together.
- **A flow that never settles is averaged.** In a gyroid, steady flow ends at a Reynolds number of about 70 to 210, depending on how open it is ([Vhora and others, 2025](https://www.cmff.hu/papers25/CMFF25_Final_Paper_PDF_108.pdf)). Water in a small cooler is often faster. The run then goes on until the averages of two halves of the time differ by 2% or less, unless the speeds are still settling.
- **There is no model for turbulence.** At high speeds the solver treats walls less exactly to stay stable, and coarse voxels then give too high a pressure drop. The result says so.

### Flow with a known answer

The error allowed was [set before the solver was written](decisions.md). The limit for the turned channel was missed at first. The maintainer then chose the exact walls above, and no limit was raised. Tests in CI solve every row.

| Case | Voxels | Off by | Limit |
| --- | --- | --- | --- |
| Square channel | 8 across | +0.1% | 2% |
| Square channel | 16 | Under 0.1% | 2% |
| Square channel, turned by 45° | 16 across | +0.2% | 5% |
| Square channel, turned by 45° | 32 | +0.3% | 5% |
| Round pipe | 8 across | +3.9% | 5% |
| Round pipe | 16 | +0.9% | 5% |
| Round pipe | 32 | +0.2% | 5% |
| Spheres, 0.4 of their distance wide | 16 in a cell | +6.2% | 5% |
| Spheres, 0.4 of their distance wide | 32 | +1.7% | 5% |
| Spheres, 0.6 of their distance wide | 16 in a cell | +2.9% | 5% |
| Spheres, 0.6 of their distance wide | 32 | +1.2% | 5% |
| Spheres, 0.8 of their distance wide | 16 in a cell | +6.1% | 5% |
| Spheres, 0.8 of their distance wide | 32 | +1.1% | 5% |
| Spheres, 0.95 of their distance wide | 16 in a cell | +6.7% | 5% |
| Spheres, 0.95 of their distance wide | 32 | +1.3% | 5% |
| One channel of a gyroid | 16 in a cell | +4.6% | 5% |
| One channel of a gyroid | 32 | −0.2% | 5% |
| One channel of a gyroid | 48 | −1.1% | 5% |
| Moving lid, strongest backflow | 32 across | −4.5% | 3% |
| Moving lid, strongest backflow | 64 | −1.4% | 3% |
| Moving lid, strongest backflow | 128 | +0.1% | 3% |

- **Voxels** are those across the channel or the box, and for spheres and the gyroid those along one cell.
- **With 16 voxels in a cell, some spheres are over the limit.** It holds from 32. For the moving lid it holds from 64.
- **Channels:** the friction factor × the Reynolds number is 56.91 in a square channel and 64 in a round one (Shah and London, 1978).
- **Spheres** in a cubic grid: [Sangani and Acrivos, 1982](https://arxiv.org/abs/cond-mat/0603394), as Jung and Torquato give them.
- **Gyroid:** one of its two channels, without a wall. [Jung and Torquato, 2005](https://arxiv.org/abs/cond-mat/0603394), by simulation. They say that their own number can be a little too high.
- **Moving lid:** a closed box whose lid drags the fluid round, at a Reynolds number of 100. This one is about inertia. The numbers are those of Ghia, Ghia and Shin (1982), table I. All 15 points of their profile are met within 1% of the lid's speed.

### Compared with printed gyroids

[Kim, Tran and Philip (2026)](https://doi.org/10.1017/jfm.2025.11097) measured the pressure drop of water through printed gyroids in a pipe of 20.6 mm. Both channels of the gyroid were open. We calculated the same at a Reynolds number of 100, taken with the speed in the empty pipe and the size of a cell. The limit is 25%.

| Sample | Voxels in a cell | Calculated against measured | |
| --- | --- | --- | --- |
| G1 | 24 | −3% | Within the limit |
| G2 | 32 | +16% | Within the limit |
| G3 | 32 | +23% | Within the limit |
| G4 | 32 | +6% | Within the limit |
| G4 in metal | 32 | −9% | Within the limit |
| G5 | 32 | −7% | Within the limit |
| 70% open | 32 | −40% | **Misses it** |
| 55% open | 32 | −67% | **Misses it** |

- **G1 to G5 are about 85% open,** with cells of 4 to 12 mm. G4 was printed in plastic and in metal.
- **The two denser gyroids lose much more pressure than calculated,** 1.7 and 3 times as much. A finer grid and another position in the pipe don't change that, and we don't know the reason. So a number for a lattice can be far too low.
- **"Measured" is the formula that the authors fitted through all their speeds.** At this speed the pressure is only about 2% of the highest one, so the formula is uncertain here. G3 and G4 show it: in the paper's figure 7 their points lie on top of each other, but their formulas differ by 10%.
- **At higher speeds the calculation needs finer voxels.** For G3 at a Reynolds number of 450, it was 28% too high with 32 voxels in a cell, and 24% with 48. This isn't part of the tests.

### Heat with a known answer

**Partly built** ([#267](https://github.com/nabeel-w/Patina/issues/267)). A second solver carries heat through the solved flow of one repeat, on the same voxels, to find how much heat the walls take ([Wang, Shang and Zhang, 2017](https://doi.org/10.1103/PhysRevE.95.063309)). Curved walls lie between voxels ([Li, Mei and Klausner, 2013](https://doi.org/10.1016/j.jcp.2012.11.027)). `heat_transfer` uses it for a lattice on a [finished part](#on-a-finished-part), and its result stays inconclusive (row 68 in [decisions](decisions.md)).

The errors allowed were set before this solver was run on a solved flow. Tests in CI solve every row, with a flow that carries heat 100 times as fast as it spreads over the hydraulic diameter.

| Case | Wall | Voxels | Off by | Limit |
| --- | --- | --- | --- | --- |
| Between plates | One temperature | 8 across | −0.6% | 5% |
| Between plates | One temperature | 16 | −0.1% | 2% |
| Between plates | One temperature | 32 | Under 0.1% | 2% |
| Between plates | The same heat along it | 8 across | +1.1% | 5% |
| Between plates | The same heat along it | 16 | +0.3% | 2% |
| Between plates | The same heat along it | 32 | +0.1% | 2% |
| Square channel | One temperature | 8 across | +0.4% | 5% |
| Square channel | One temperature | 16 | +0.2% | 2% |
| Square channel | One temperature | 32 | +0.1% | 2% |
| Square channel | The same heat along it | 8 across | +4.1% | 5% |
| Square channel | The same heat along it | 16 | +1.1% | 2% |
| Square channel | The same heat along it | 32 | +0.3% | 2% |
| Round pipe | One temperature | 8 across | −1.3% | 5% |
| Round pipe | One temperature | 16 | −0.4% | 2% |
| Round pipe | One temperature | 32 | −0.1% | 2% |
| Round pipe | The same heat along it | 8 across | +2.2% | 5% |
| Round pipe | The same heat along it | 16 | +0.4% | 2% |
| Round pipe | The same heat along it | 32 | +0.1% | 2% |

- **Voxels** are those across the channel, or between the plates.
- **The Nusselt numbers** are those of Shah and London (1978), far from the inlet: 7.541 and 8.235 between plates, 2.976 and 3.608 in a square channel, and 3.657 and 4.364 in a round one, for a wall at one temperature and for the same heat along it.
- **The heat in and out of a repeat** matched within 0.1% in every case, as the limit asks. For a wall at one temperature that is the heat through the two ends against what the walls take.
- **A flow whose fastest point carries heat more than 50 times as fast as it spreads over one voxel** gets no number. In a gyroid, at about 80, the temperatures blew up. In a round pipe the fastest point is twice the average, and in a gyroid about three times. Between plates, a wall at one temperature came out about 1% low when the average carried heat 22 times as fast, against 0.1% at 3.
- **Slower than about 10 times over the channel,** heat that spreads along the flow raises the number for a wall at one temperature, as it should. Those cases aren't compared with known answers.

#### One cell of a lattice

No answer is published for a lattice, so a second method, used only in the tests, solves the same problems: the steady temperature, solved directly by finite differences, with each wall where the shape itself crosses zero between two voxels (Shortley and Weller, Journal of Applied Physics 9, 334, 1938). It shares only the flow with the solver. Before it was used here, it met the answers for square and round channels within 2.9% with 8 voxels across and 0.2% with 32. Tests in CI solve every row, with 32 voxels in a cell and a flow that carries heat 50 times as fast as it spreads over the hydraulic diameter.

| Lattice | Wall | Off by | Limit |
| --- | --- | --- | --- |
| Gyroid | One temperature | Under 0.1% | 10% |
| Gyroid | The same heat along it | +0.4% | 10% |
| Spheres 0.6 across | One temperature | −0.6% | 10% |
| Spheres 0.6 across | The same heat along it | −0.4% | 10% |
| Spheres 0.8 across | One temperature | +0.1% | 10% |
| Spheres 0.8 across | The same heat along it | Under 0.1% | 10% |

- **The gyroid** is one of its two channels, with a wall of no thickness. **The spheres** are in a cubic grid, with their diameter as a share of the distance between them, and the fluid around them.
- **The second method moves** when its voxels are finer: with 64 in a cell, by under 0.1% for spheres 0.6 across and by 0.7% to 0.9% for the gyroid, and with 48, by 0.1% for spheres 0.8 across. Against those numbers, the solver with 32 voxels is off by at most 0.9%.
- **With a slower flow,** 20 times over the hydraulic diameter, spheres 0.6 across with a wall at one temperature differed by 2.9%, and the other cases by under 0.5%. Why that one differs more isn't known.

#### Iyer's gyroid

[Iyer and others (2022)](https://doi.org/10.1016/j.applthermaleng.2022.118192) simulated water (Prandtl number 6.97) coming in at one temperature through a gyroid 4 cells long whose wall, of no thickness, has another, and fitted Nu = 1.48 Re^0.57 for Reynolds numbers from 25 to 250, with the hydraulic diameter 0.65 of a cell. The limit is 25%. For this comparison the solver can also take an inlet, where the fluid comes in at one temperature, and an outlet, where its temperature stops changing along the flow. The flow of one cell is repeated along the 4, as theirs repeats, and the Nusselt number is found as they find it: the heat that each of 40 slices takes, for each degree between the wall and the mean of the mixed temperatures at its two ends, averaged over the slices. Between plates, set up the same way, the solver gave the same answer far from the inlet as for a repeat. Tests in CI solve the rows with 40 voxels in a cell. The others take many minutes each, so the tests solve them only when `PATINA_SLOW_TESTS` is set.

| Reynolds number | Voxels in a cell | Off by | |
| --- | --- | --- | --- |
| 25 | 40 | −13.4% | Within the limit |
| 25 | 60 | −13.4% | Within the limit |
| 50 | 40 | −13.8% | Within the limit |
| 50 | 60 | −13.4% | Within the limit |
| 100 | 80 | −25.6% | **Misses it** |

- **The number grows more slowly with the flow than theirs.** From a Reynolds number of 50 to 100 it grows as Re^0.35, against their Re^0.57, so at 100 it misses the limit. The limit stays. At 50, finer voxels changed the number by 0.4%, so the voxels don't seem to be the reason. So a number for a lattice with a fast flow can be too low.
- **At 100, the flow can settle in two ways.** Solved over all 4 cells, not one cell repeated, the speeds of the flow differed by about 40% at 100, with the same pressure loss, by 0.8% at 75, and not at all at 50. With that other flow the number was 21.9% low, inside the limit. Which of the two their steady simulation found isn't known, so the table keeps the flow of one cell, and part of the miss may come from this. That flow of one cell, with 80 voxels, lost 0.9% less pressure than the 4 cells. Since the solver also waits for the speeds to settle ([#282](https://github.com/nabeel-w/Patina/issues/282)), it solves that flow for 53,320 steps instead of about 34,700, but the pressure loss changed by less than 0.01% and the number was still 25.6% low, so the miss doesn't come from a flow that hadn't settled. What causes the rest, and the 13% at slower flows, isn't known.
- **The flow's pressure loss agrees with theirs.** Their friction factor, 15.5 Re^−0.58, was met within 4% at 25 and 50, and 7.8% lower at 100, with the same answer from 40 to 80 voxels in a cell. So the difference in heat doesn't seem to come from the flow as a whole.
- **Faster flows still can't be compared.** The solver gives no number when the fastest point carries heat more than 50 times as fast as it spreads over one voxel, and in a gyroid that point is about three times the average. So the voxels in a cell have to grow with the Reynolds number: 80 at 100, which took 25 minutes, and about 200 at 250, which is too many to solve here.
- **Their fit** is through simulations whose grids they made finer until the answer changed by less than 10%, so part of the difference may be theirs. Where their inlet lies in the gyroid isn't given. Here it is at x = 0 in the equation that the tests use, and moving it by up to a quarter of a cell changed the number by under 1% at 50.

### On a finished part

**Built**, for a `pressure_drop` requirement on a lattice ([#80](https://github.com/nabeel-w/Patina/issues/80)), and for a `heat_transfer` requirement where a fluid flows through one ([#267](https://github.com/nabeel-w/Patina/issues/267)). `patina check` and `patina save` run it.

1. **It looks for the repeat on the part,** not in what a block or the model says. It shifts the fluid's space along x, y or z until it covers itself, at least twice in a row. A plain channel matches after any shift, so that doesn't count as a lattice. The inlet also has to reach where the repeats begin, and the outlet where they end, without going through them. So a fluid that turns round and comes back gets no simulated number, which would be far too low.
2. **It cuts out one repeat** and solves it at the fluid's average temperature, with about 12 voxels across the channels and then with about 18. If the two differ by more than 10%, the result says so.
3. **The pressure drop is for the length that repeats,** and the result says how long that is. Headers, ports and bends come on top of it, and can lose more than the lattice does.
4. **For the heat, the temperature is solved in the same repeat,** through the flow with the smaller voxels, with every wall at one temperature. If the fastest point would carry heat more than 50 times as fast as it spreads over one voxel, the flow is solved again with voxels small enough, if they fit in memory. The Nusselt number that comes out takes the place of the pipe's in the formulas, which are otherwise the same. It is found at the average temperatures that the formulas gave first, and kept when they move. The check doesn't wait for the number to settle as the tests above do. In built gyroid cores it levels off quickly and then creeps by 0.3 to 1.5% more, as heat evens out between slower and faster paths across the whole section, with each change a steady share of the one before. So the check predicts where it settles from the last three numbers (Aitken's extrapolation), and stops once that prediction, or the number itself, moves less than 0.1% for a while. In two such cores that landed within 0.3% of the settled number, in a quarter of the steps. Stopping early leaves the heat into and out of the repeat up to about 1% apart, against 0.1% in the tests, and the result says how far. Without the flow on the smaller voxels, there is no simulated heat, because the larger ones have too few voxels across the channels. With 75,000 to 160,000 open voxels, each fluid took 40 s to 2 minutes on a computer with 4 cores, more at faster flows, so the 2 minutes that a build has by default are often not enough for two fluids. A check that runs out of time falls back to the pipe's formula and says so.

**Without a simulated number, the result shows the formula for a pipe as before,** with the reason: no repeat, a fluid that turns back, too few voxels across, a flow that is too fast, or no time or memory left. If another check needs smaller voxels first, the flow waits for that build. Every fluid is solved with the larger voxels first, so that one can't take all the time. The flow comes after every other check, because it can't pass.

- **Compared with the drawing:** we solved both fluids of three built `GyroidCore` blocks, and the same pieces taken straight from the function that draws them. All six were within 4%, with a limit of 5%. The repeat was found to within 0.1%.
- **Time and memory:** `patina check` on the benchmark's [gyroid cooler](../bench/problems/16-gyroid-cooler/notes.md), with water on both sides and 0.25 mm voxels, on a Mac with an M5 chip:

| Water on each side | Whole check | Largest process | Voxels |
| --- | --- | --- | --- |
| 0.1 L/min | 58 s | 0.5 GB | Both sizes, for both fluids |
| 0.3 L/min | 97 s | 0.5 GB | Both sizes for one fluid, and only the larger ones for the other |
| 1 L/min | 97 s | 0.5 GB | Only the larger ones |

- **At 1 L/min the numbers are likely to be too high,** because the flow is fast for such voxels. The result says so. More time in `patina.yaml` (`limits`, `time_seconds`) allows the smaller voxels.
- **It takes the fluid to go straight along the lattice,** spread over all of it. Where long headers feed a lattice from the side, that is wrong, and Patina can't tell yet.
- **It leaves out** rough printed walls, a lattice whose cells change along the way or don't lie along x, y or z, and turbulence.
- **For the heat,** the walls of a real exchanger don't all have one temperature, and for a lattice the formulas still take all of a channel's surface to be as warm as the wall between the fluids. At a Reynolds number of 100, the number for [Iyer's gyroid](#iyers-gyroid) was 22 to 26% too low, and the result says so from there on. Below a Péclet number of 10 over the channels, heat that spreads along the flow counts too, which wasn't compared with known answers, and the result says that as well.

## Choosing a solver

**Decided:** our own voxel solver first, with CalculiX as an independent comparison.

| Option | Licence | Good for | Drawback for Patina |
| --- | --- | --- | --- |
| **Built-in voxel solver** | Apache-2.0, ours | Lattices, with no meshing step | We must write it and prove it correct |
| [CalculiX](http://www.dhondt.de/) | GPL-2.0 | Established stress and heat analysis | Needs a mesh, which is hard for lattices |
| [MFEM](https://github.com/mfem/mfem) | BSD-3-Clause | Fast, flexible C++ library | Large native dependency to build on three platforms |
| [FEniCSx](https://github.com/FEniCS/dolfinx) | LGPL-3.0 | Research and custom physics | Heavy to package in a desktop app |
| [SfePy](https://github.com/sfepy/sfepy) | BSD-3-Clause | Easy to read and modify | Adds a Python runtime |
| [VoxelFEM](https://github.com/MeshFEM/VoxelFEM) | MIT | Closest to our approach, a useful reference | No updates since 2022 |

Licences are as shown on each project's repository in December 2026. We have only run CalculiX. If our own solver proves too slow or inaccurate, MFEM is the first alternative to try, because its licence allows us to include it.

CalculiX's licence differs from ours, so it stays a separate program for development and is **not** shipped with Patina. Comparing against it needs a volume mesh, which [fTetWild](https://github.com/wildmeshing/fTetWild) (MPL-2.0) makes. [How they compare](#compared-with-calculix) is above.

### Solver interface

Solvers sit behind one small interface inside the geometry worker, so one can be replaced without changing the agent, the tools or saved projects.

- **In:** solid voxels, voxel size, material, loads, supports and accuracy settings
- **Out:** result fields, convergence details, solver name and version, time and memory used
- **Always:** progress, cancel, and a memory estimate before starting

### The stress solver

**Built**, as `Patina.Solver` ([#42](https://github.com/nabeel-w/Patina/issues/42)). `patina check` and `patina save` use it for requirements that name a load.

- **Each solid voxel is one eight-node brick.** A plain brick is too stiff when it bends, so ours can also bulge (Wilson, Taylor, Doherty and Ghaboussi, *Incompatible displacement models*, 1973). With two voxels through its depth, a cantilever is within 5% of beam theory.
- **The matrix of the whole part is never stored.** All bricks are the same, so one is enough. It solves with conjugate gradients, on every processor core, and gives the same answer for any number of them.
- **Larger voxels save most of the steps** ([#206](https://github.com/nabeel-w/Patina/issues/206)). Each step first guesses the movement on voxels of twice the size, four times the size and so on, which is called multigrid (Briggs, Henson and McCormick, *A Multigrid Tutorial*, 2000). A guess only saves time: the same forces have to balance in the end, and tests compare the answers with those found without it. If the guesses stop helping, or there isn't enough memory for them, it goes on without. Parts with fewer than about 1,000 voxels don't need them.
- **The part has to be held.** It checks every connected piece first, and stops if the supports let one slide or turn. Pieces that touch only along an edge count as separate, because they can turn there.
- **The forces have to balance,** to a hundred-millionth of the load, or to a hundred-thousandth in long, thin parts where rounding allows no better. If they don't, it stops with an error, which is not a judgement on the design.
- **Memory is estimated first,** and a run that needs more than is allowed doesn't start.

How long it takes is under [speed and memory](#speed-and-memory).

### The heat solver

**Built**, in the same library ([#45](https://github.com/nabeel-w/Patina/issues/45)). It finds the temperatures in a part once they no longer change. `patina check` and `patina save` run it for a `max_temperature` requirement and for a load that counts the [stress from temperature](#stress-from-temperature), with the [heat list in requirements.yaml](../packages/requirements/README.md#heat) ([#57](https://github.com/nabeel-w/Patina/issues/57)), always as inconclusive for now.

- **It shares the voxels, the steps and the refusals of the stress solver.** Each voxel is a plain eight-node brick, which is enough here.
- **Three things can happen at a region:** it is kept at a temperature, heat flows into it, or a fluid flows past it (convection). Surfaces that aren't named let no heat through.
- **Something has to set the temperature** of every connected piece: a given temperature, or a fluid. Pieces that touch only along an edge are refused, because the heat through such a joint would depend on the size of the voxels.
- **It leaves out** radiation, air inside the part, a conductivity that changes with temperature or direction, and the time it takes to warm up.

How it compares with the formulas:

| Case | Difference |
| --- | --- |
| Heat through a flat wall, with a limit of 1% | Less than 0.0001% |
| A thick pipe, heated inside and cooled by a fluid outside, 0.125 to 1 mm voxels | At most 0.7% |
| A cooling fin, at 4 voxels through its thickness | Less than 0.5% |

#### Reading the temperature

- **On the real surface,** from the corners of the solid voxel that stands for each place, by how near each corner is (`TemperatureReader.cs`). The temperature changes smoothly, so it needs no fit like the stress does. The highest is on the surface, because heat goes in and out only there.
- **It runs at two voxel sizes,** like the stress. A temperature has no zero of its own, so the two are compared by how far each rises above the coldest temperature that the file gives, of a region or a fluid. More than 10% apart near the highest is a doubt, said in the result.
- **A material needs a thermal conductivity** with a source. Without one the result says so.
- **Tested** through a real worker on a bar of 60 × 10 × 10 mm at 0.5 mm voxels, kept at 20 °C at one end with 10 W going in at the other: the hottest place is within 2% of what conduction gives, 68.4 °C, and the top face's is within 3%.
- **The window and the agent see it too.** The worker saves the temperature on every triangle of the surface beside the part, and `results.json` lists the run under `heat`, with the hottest place and any doubts. Neither decides a result.
- **Not saved in a VDB file yet,** unlike the stress and the movement.
- **It can come out a little low.** It is read at the middle of each triangle, so the hottest corner of a voxel, as at the edge of a heated region, may lie between two readings. That is the unsafe side for a maximum, so it has to be dealt with before `max_temperature` may pass.
- **Heat taken out can cool the part below every given temperature.** The rise then counts from the part's coldest place instead.

### Stress from temperature

**Built** ([#75](https://github.com/nabeel-w/Patina/issues/75)). A part that gets warmer wants to grow. Where something holds it back, or where one side is warmer than the other, that causes stress. A load in `requirements.yaml` counts this when it says [at which temperature the part has no stress](../packages/requirements/README.md#stress-from-temperature).

- **The heat solver runs first,** once for all such loads and at both voxel sizes. The stress solver then takes the temperature of every corner of its voxels, which are the same ones.
- **Each voxel wants to grow by its expansion × how much warmer it is** than the temperature without stress, equally in every direction. That pushes on its corners, and whatever growth nothing holds back is taken off before the stress is worked out. Less than 0.01% of the stress of a bar that can't get longer counts as none, because the solver can't tell it from none. The [extra bending shapes](#the-stress-solver) of a voxel grow too. Without that, a free bar that is warmer at one end showed up to 31% of the stress of a bar that is held.
- **It is always inconclusive for now** ([decision 53](decisions.md)), with the number, the place and what was assumed. The same load without the temperatures passes or fails as before.
- **A material needs a [thermal expansion](#material-properties)** with a source, and a thermal conductivity. 316L, AlSi10Mg, as-built Ti-6Al-4V and PLA have both.
- **It leaves out** a stiffness, strength or expansion that changes with temperature, stress while the part is still warming up, stress left from printing, and bending for good.
- **`stiffness` can't use such a load,** because the part also moves without a force.

**Tested** through a real worker on a 316L bar of 60 × 10 × 10 mm at 0.5 mm voxels, 80 K warmer than without stress. Held at both ends, its top has 226.0 MPa, and the exact answer is 226.4. On the whole surface the highest is 1% above that, at the ends, where a pull without any heat is also a little uneven. Free to grow, it has no stress and gets longer by its expansion. A bar that is pulled and warm, but free to grow, has the stress of the pull. How far off the solver is alone is with the [validation cases](#validation-cases). How much longer it takes, and how much more memory, hasn't been measured.

### Speed and memory

Measured for [#49](https://github.com/nabeel-w/Patina/issues/49) and [#206](https://github.com/nabeel-w/Patina/issues/206), on three parts: an L-shaped bracket, the benchmark's camera arm without its fillets, and a lattice. These are the solver's own times for one load. Building the part, and solving it again with voxels twice the size, come on top.

| Stress | Voxels | Elements | Steps | macOS, 3 threads | Windows, 4 threads | Linux, 4 threads | Windows PC, 16 threads |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Bracket, 60 × 30 × 60 mm | 0.5 mm | 164,160 | 15 | 1.4 s | 1.3 s | 1.2 s | 0.4 s |
| | 0.25 mm | 1,313,280 | 16 | 9.1 s | 7.0 s | 6.7 s | 2.5 s |
| Camera arm, 70 × 30 × 30 mm | 0.5 mm | 130,336 | 18 | 1.2 s | 0.9 s | 0.9 s | 0.4 s |
| | 0.25 mm | 1,041,888 | 20 | 7.0 s | 6.5 s | 6.3 s | 2.2 s |
| Lattice, 30 mm cube | 0.5 mm | 144,648 | 29 | 3.3 s | 1.9 s | 1.8 s | 0.7 s |
| | 0.25 mm | 1,019,808 | 32 | 15 s | 12 s | 12 s | 4.0 s |

The first three are GitHub's computers, which are slower than most people's and shared with others, so their times vary. The last has an AMD Ryzen 7 5700X. At 1 mm voxels, every part took at most 0.7 s.

- **Halving the voxels takes 4 to 8 times as long.** There are eight times as many elements, but hardly more steps.
- **Before multigrid, the parts at 0.25 mm took 9 to 20 times as long,** up to 148 s for one load, and 1,184 to 2,757 steps in all of these rows. The usual time limit for a whole check is 120 s.
- **Stress needs more memory than it did.** At 0.25 mm it was 270 to 370 MB, about twice as much as before multigrid. In every run it was at most 13 MB more than the estimate.
- **More threads soon stop helping.** With 3 or 4 threads the bracket at 0.5 mm was 1.5 to 1.9 times as fast as with one, and with 16 threads 2.9 times.
- **Heat takes about as long as stress,** although it doesn't use multigrid. At 0.25 mm it took 7 to 13 s on GitHub's computers and 3 to 4 s on the PC, with 82 to 121 MB.

**Shaking and buckling take longer,** because they improve four shapes at once. So far they were measured only on a Mac with an M-series chip and 10 threads:

| At 0.25 mm voxels | Elements | Shaking | Buckling | Memory |
| --- | --- | --- | --- | --- |
| Bracket | 1,313,280 | 7.4 s | 61 s | 0.7 GB |
| Camera arm | 1,041,888 | 7.2 s | 38 s | 0.5 GB |
| Lattice | 1,019,808 | 10 s | 17 s | 0.6 GB |

At 0.5 mm shaking took at most 1.6 s and buckling 5.5 s. **Buckling can run out of the usual 120 s at 0.25 mm,** on a slower computer or with a larger part. It did on the Mac for the [example bracket](../examples/bracket/README.md) with a solid web, which has 3.8 million elements. The result then says so. Buckling runs after every other check, so that those keep their time.

**Flow through a lattice** was measured on a Mac with an M5 chip and 10 threads: one of the two channels of a gyroid with 8 mm cells, two cells wide and three high.

| Water | Reynolds number | 24 voxels in a cell | 36 voxels in a cell |
| --- | --- | --- | --- |
| 0.006 L/min | 2 | 0.7 s | 1.3 s |
| 0.12 L/min | 50 | 1.0 s | 4.0 s |
| 0.6 L/min, which never settles | 250 | 5.5 s | 24 s |

It needed at most 30 MB. The estimate was up to 5 MB lower.

**Decided: no GPU for now** ([decision 34](decisions.md)). A GPU makes each step faster, but takes as many.

`worker/tools/Patina.SolverSpeed` measures this again, and the **Solver speed** workflow runs it on all three systems when someone starts it. Of up to three runs it shows the middle one.

## Material properties

| Property | Unit | Needed for |
| --- | --- | --- |
| Density | kg/m³ | Mass, gravity |
| Young's modulus | MPa | Stress, deformation |
| Poisson's ratio | none | Stress, deformation |
| Yield strength | MPa | Safety factor |
| Thermal conductivity | W/(m·K) | Temperature |
| Thermal expansion | 10^-6/K | Stress from temperature |

The starter list is **built**, in [materials.yaml](../worker/src/Patina.Checks/Materials/materials.yaml). Users will add their own materials in a separate file with the same format:

```yaml
materials:
  - id: my-pla                # must not repeat a starter id
    name: PLA from our printer
    properties:
      yield_strength:
        value: 41             # example only
        unit: MPa
        condition: printed upright, 0.2 mm layers, 23 °C
        source: own tensile test, 5 samples
```

- **Every value needs a source and a condition.** A missing property makes the check inconclusive. Patina never guesses one.
- **Printed parts are weaker in some directions.** M2 treats materials as the same in all directions and uses the weakest published value. Direction-dependent materials would come later.
- **Units are converted in one place.** The solver works in mm, N and MPa, which makes its matching unit of mass the tonne. A density entered in kg/m³ must be multiplied by 10⁻¹². Mistakes here are easy to make and hard to notice, so this gets its own tests.

The starter list was added in [#26](https://github.com/nabeel-w/Patina/issues/26). All eight materials have a Poisson's ratio measured on printed material ([#227](https://github.com/nabeel-w/Patina/issues/227)). These are less certain than the others:

| Material | Value | What to know |
| --- | --- | --- |
| PETG | 0.33 | The mean of [five samples](https://doi.org/10.1016/j.ijsolstr.2025.113402) from 0.23 to 0.42, within a layer only. In the benchmark's coat hook, 0.23 gives 8.5% more stress than 0.33, and 0.42 gives 4% less. That can use up most of the 10% that Patina wants to spare. A robot arm that laid [2 mm layers](https://opus.lib.uts.edu.au/bitstream/10453/166023/2/Binder1.pdf) gave 0.37 to 0.46, depending on the direction |
| Ti-6Al-4V, heat treated | 0.30 | Read from a [graph](https://doi.org/10.3390/app16104652) in which all 27 sets of printing parameters lie between 0.293 and 0.304. Those samples had 2 hours at 800 °C, and the ones for its stiffness and strength had 4. [Another study](https://doi.org/10.1007/s40964-026-01545-7) gives 0.29 to 0.33 over several conditions in its summary |
| PLA | 0.3289 | Measured within a layer only |
| AlSi10Mg | 0.337 and 0.340 | Averages over all directions, which fit the source's own stiffness values |

Six of the eight have a thermal expansion measured on printed material near room temperature ([#248](https://github.com/nabeel-w/Patina/issues/248)). For 316L, AlSi10Mg and heat-treated Ti-6Al-4V the source doesn't say whether its sample was heat treated. Expansion grows with temperature, and Patina uses one value, so a hot part has more stress than it says: up to 13% for 316L at 400 °C, and up to 35% for AlSi10Mg at 300 °C, by the same data sheets. Heat-treated Ti-6Al-4V still has no number, because it has no thermal conductivity.

These two have none, so a load that counts the temperatures has no number for them. This is what we tried:

| Material | What we found |
| --- | --- |
| PETG | About 60 × 10⁻⁶/K from 25 to 80 °C, but for [pressed plates](https://doi.org/10.3390/app10093062). [Printed samples](https://doi.org/10.3390/ma15082764) were measured only with glass fibre in them, and without it only pressed. A [2022 paper](https://www.researchgate.net/publication/362431789_Thermal_Expansion_of_Plastics_Used_for_3D_Printing) seems to have a value for printed PETG, and so may [another](https://doi.org/10.1007/s00170-022-10657-7), but we couldn't open either |
| PA12 | Data sheets disagree by more than a factor of 2. 3D Systems gives [62.3](https://pantur.es/wp-content/uploads/2017/08/SLS-PA12.pdf) for sintered parts from 0 to 50 °C, exactly half of its next value. EOS gives [109](https://www.sculpteo.com/media/imagecontent/PA2200_Product_information_03-10_en.pdf) without a temperature, apart from its values for sintered parts. Stratasys gives [160](https://www.stratasys.com/contentassets/09b8f05c09914d40a96127cc609978cd/mds_saf_pa12_0724a.pdf) for another process |

We also left these out: 23.5 for as-built AlSi10Mg, because it is [one average up to 350 °C](https://doi.org/10.1557/jmr.2018.405), 24.3 for the stress-relieved one, which is [one average up to 500 °C](https://www.osti.gov/servlets/purl/1505439), and 9.16 for as-built Ti-6Al-4V, which is [one average up to 1000 °C](https://www.mdpi.com/1996-1944/19/24/5388). A [study of all three metals](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12526433/) has only graphs. For PLA, the first heating can also [deform a print](https://doi.org/10.5755/j02.ms.35076) for good, by 8% to 9% in one study, which Patina leaves out.

## Boundary conditions

Loads and supports attach to [**named regions**](architecture.md#named-regions) in the model, so they follow the geometry as it changes. They are written in `requirements.yaml` and approved by the user.

**Built** ([#43](https://github.com/nabeel-w/Patina/issues/43)): fixed supports, forces and pressure. How they are placed:

- **The part becomes cubes the size of a voxel.** Each is [as stiff as it is full](#reading-stress-and-movement), so a flat face on the voxel grid stays exactly where it is. Loose specks that rounding leaves are dropped, if together they are at most 0.1% of the part.
- **The load comes from the real surface.** Voxels turn a slope into stairs, which have more area. So each small patch of the real surface passes its share to the nearest voxel that is at least half full, and the total is the same at any voxel size.
- **A support holds the outer faces of the voxels** that stand for its region, in the directions you give.
- **Each load acts alone,** together with every support. A design has to pass all of them.
- **A pressure uses the region's area on the real surface.** Marks [stay a voxel away from the edges of a face](architecture.md#named-regions), so what lies between a mark and the edge is measured on the part's surface and added. On test shapes at 0.25 to 1 mm voxels, a flat face of 5 × 30 mm came out at most 3% off, and the wall of a hole at most 4% high, or 9% if it was only 5 voxels deep. The end of a boss with a hole in it was at most 6% low. Where a mark ends in the middle of a flat or wide curved face, or at a fillet or a chamfer, at most 6% was added, and 12% at the smallest fillet. Some places don't show just where a face ends, and there the area is less exact:
  - **Up to a voxel too much along an edge,** where a face ends in a slope, a small ledge or a groove, or less than 5 voxels beyond the mark. That is 20% on a face 10 voxels wide, and over 60% on one that is 3 voxels wide. Too much pressure is the safe side.
  - **Up to 1.5 voxels too little along an edge, which is the unsafe side,** where a face seems to go on: at a slope of 3° or less, a curve with a radius of more than about 40 voxels, or a groove only one voxel wide. That is 28% on a face 10 voxels wide, and 78% on one that is 3 voxels wide.
  - A mark less than 4 voxels wide in the middle of a curved face can get over twice its area, and one that ends partway round a pin with a radius of 3 to 4 voxels up to 39% too much.

  A force doesn't depend on any of this.

| Type | Example | Applied as | Status |
| --- | --- | --- | --- |
| Fixed support | Bolt hole | No movement in chosen directions | **Built** |
| Force | 500 N on a shelf face | Shared across the region by area | **Built** |
| Pressure | Fluid on a wall | Along the smooth surface normal | **Built** |
| Gravity or acceleration | Part's own weight | From density | Not built. Give the weight as a force if it matters |
| Fixed temperature | Cooled face | Set value | **Built** |
| Heat flow, convection | Heated face, air cooling | Across the region by area | **Built** |
| Bolt preload, contact | Clamped joint | Needs a more advanced solver | Not planned |

Checks before every run:

1. Every region exists and contains solid voxels. Up to 5% of it may be too small for the voxels, and its share goes to the rest.
2. Supports stop the part from sliding or spinning freely.
3. The total applied force equals the requested force at every voxel size. This matters because a stepped voxel surface has more area than the real one.
4. Loads and supports don't overlap. At most 5% of a load may land where a support holds the part in that direction, as along an edge that both share.

If one fails, the run stops with an error that says what to change.

**A wall or a gap thinner than a voxel or so may be missing** from the voxels that the model saves, so nothing can find it. It is then missing from the exported part too, because both come from the same voxels. So a result is right about the part that gets printed, as for every other check, but that part may not be the one the model describes. Look at it, or build with smaller voxels.

## Handling results

### Status

| Status | Meaning | Effect |
| --- | --- | --- |
| Pass, fail | Trusted result | Counts |
| Inconclusive | Ran, but the answer can't be trusted | Never counts as a pass |
| Error | Didn't finish: out of memory, didn't converge, bad setup | Not a judgement on the design. `patina check` shows it as inconclusive, with the reason |
| Out of date | Model, parameters or requirements changed since | Must be rerun |

### What is stored

**Built** ([#88](https://github.com/nabeel-w/Patina/issues/88)). `patina save` puts results in the existing [version folder](architecture.md#projects-on-disk):

```text
versions/0005/
  results.json         status, values, limits, locations, settings, input hash
  simulation/
    load-1.vdb         the part, its stress and its movement under one load
```

- **`results.json` lists each load** under `simulations`: the solver and its version, both voxel sizes, the steps, what was left unbalanced, the highest stress and the largest movement with their places, why either can't be trusted, and the name of its file. A load that couldn't be solved has an `error` instead.
- **Each VDB file has three fields:** `part`, `von_mises_mpa` and `movement_mm`. PicoGK and other programs that read OpenVDB can open them. The temperature isn't saved in one yet.
- **`results.json` lists the heat** under `heat`, when a `max_temperature` requirement or a load that counts the stress from temperature needed it, and `temperature.bin` beside the part holds the temperature on each triangle, for the window.
- **The stress in the file is rougher than the one in the results.** It is the average of the voxels around each corner, so at the surface it can differ from the [stress that checks use](#reading-stress-and-movement).
- **They never cost a result.** Only `patina save` writes them, after the checks of that load. Patina leaves the file out if 60% of the simulation's time or 80% of the memory is used.
- **They are large:** 19 MB for a cube of a million voxels. Git doesn't get them, and only the latest version and those that passed keep them. The numbers stay in `results.json`.

The input hash covers the model, parameters, requirements with their loads and supports, voxel size, and the versions of PicoGK and the worker, which the solver is part of. After a change to the model, its parameters or the requirements, `patina watch` and `patina chat` say that the latest results are out of date.

### What the agent sees

**Built** ([#88](https://github.com/nabeel-w/Patina/issues/88)). Full fields would be millions of numbers. With the result of each requirement, `check` gives an agent a few lines instead. The values here are invented:

```text
What the simulation found on the whole part, to show where to change it. These aren't results:
- shelf load: highest stress 143 MPa at (5.0, 20.0, 5.5) mm, 5.04 mm from region plate back; largest movement 0.21 mm at (60.0, 20.0, 6.0) mm, at region shelf top.
- side knock: error, no answer. This needs about 9.2 GB of memory [...] This says nothing about whether the design is strong enough.
Since version 4, saved last:
- safety_factor under "shelf load": 1.3 → 1.6
- volume: +4.1%
```

- **Where** names the nearest region, because coordinates alone mean little to a language model.
- **A number that can't be trusted says why,** with the same rules as the [checks](#reading-stress-and-movement), such as a sharp inside corner or two voxel sizes that disagree. If too much of the surface can't be read, there is no stress at all.
- **Change since the last version** shows whether the last edit helped. Only the same requirement is compared, under the same load, supports and material, so an easier one can't look like progress. The agent is told if the voxel size, or the version of PicoGK, the worker or the solver, is another one.
- **An error isn't a judgement on the design,** and the agent is told so.

Showing an agent where material could be removed, or pictures of the stress, isn't built yet.

People see the same data as [colours on the part in the desktop app](design.md#desktop).

## Building it

| Order | Work | Issue |
| --- | --- | --- |
| 1 | Named regions and materials (M1) | [#20](https://github.com/nabeel-w/Patina/issues/20), [#26](https://github.com/nabeel-w/Patina/issues/26) |
| 2 | Stress solver, loads and supports | [#42](https://github.com/nabeel-w/Patina/issues/42), [#43](https://github.com/nabeel-w/Patina/issues/43) |
| 3 | Stress, safety factor and movement | [#44](https://github.com/nabeel-w/Patina/issues/44) |
| 4 | Heat solver | [#45](https://github.com/nabeel-w/Patina/issues/45) |
| 5 | Two-resolution test and validation cases | [#46](https://github.com/nabeel-w/Patina/issues/46), [#47](https://github.com/nabeel-w/Patina/issues/47) |
| 6 | Result storage and agent summary | [#88](https://github.com/nabeel-w/Patina/issues/88) |
| 7 | Refinement loop | [#89](https://github.com/nabeel-w/Patina/issues/89) |
| 8 | CalculiX comparison, speed measurements | [#48](https://github.com/nabeel-w/Patina/issues/48), [#49](https://github.com/nabeel-w/Patina/issues/49) |

The solver must pass its validation cases before the refinement loop is used for real designs. An agent guided by a wrong solver would confidently produce a bad part.

**We will know it works** when the benchmark shows that simulation feedback solves more problems than the same agent without it, with no increase in false passes. `patina bench --without-simulation` [measures that](../bench/README.md#what-the-simulation-is-worth). Nobody has run it with a real model yet.

## Open questions

- Is a text summary enough, or do agents do noticeably better with stress images?
- How many attempts does a typical bracket need? This sets the default limit.
- Can the coarse run reliably rank designs, even when its stress values can't be trusted?
