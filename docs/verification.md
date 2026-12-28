# Verification

> **Status:** partly built. The [mass, size, single body, minimum wall and minimum gap](#level-1-geometry-and-printability) checks run with [`patina check`](#checking-a-part), and agents can run them over MCP with the `check` tool. The [overhang](#overhangs) and [trapped powder](#trapped-powder) checks are built as libraries that nothing calls yet. Agents can run the structural [formulas](#level-2-formulas) over MCP with `estimate`, as estimates that never pass a requirement. See [what works today](../README.md#what-works-today).

This is the part of Patina that has to be right. Every check runs as ordinary, tested code, and every result says how it was obtained.

## Three possible results

| Result | Meaning |
| --- | --- |
| **Pass** | The limit is met, and the answer holds when the voxel size changes. The built checks [describe one exported file](#mass-size-and-single-body) instead |
| **Fail** | The limit is not met |
| **Inconclusive** | The check ran but its answer can't be trusted, for example because it changed too much between voxel sizes |

Simulated checks run at two voxel sizes. If the results differ by more than 10%, the check is inconclusive and Patina suggests a finer size. An inconclusive result never counts as a pass. The 10% figure is a starting point that we will tune against the validation cases.

### Checking a part

**Built**, as `patina check` and as part of `patina save`. It works on a project folder, so for now only on macOS. Patina builds the model, and the same step that writes the STL runs each requirement in `requirements.yaml` on that part. The model can't reach this step.

- **A requirement that Patina can't check yet is listed as "Not checked".** So is one limited to a region. It never counts as a pass.
- **`patina check` succeeds only if every requirement passed.** Otherwise its exit code is 1.
- **If the surface is inside out, nothing passes,** not even mass, because the volume can't be trusted either.
- **`patina save` keeps each result** in the version's `results.json`, with its values, method and voxel size, and [whether the version passed](#passing-a-version).
- **The time and memory limits cover the checks too.** If the build runs out of either, there are no results.

**A pass covers only what was checked.** No check notices whether a part still has its screw holes. So `requirements.yaml` can list such needs under `not_covered`. Every check repeats that list and asks you to look for yourself. It never changes a result. A check for holes is proposed in [#145](https://github.com/nabeel-w/Patina/issues/145).

#### When the voxels are too large

**Built.** A wall can be too close to its limit to measure with 0.5 mm voxels, or too thin for them to show. The check then says which voxel size to try next, and `patina check`, `patina save` and the agent's `check` tool build the whole part again with it.

- **Only when the voxel size is the reason.** Smaller voxels don't settle a missing material, a damaged surface, or a sharp edge once 3 voxels fit in the limit, so those don't start a rebuild. Nor does anything once a requirement has failed, because the design has to change first.
- **At most two rebuilds,** in steps of about half where possible, so that one very small limit can't keep the other results from an answer. All the builds share the project's time limit, and each must stay within its memory limit. Patina says when it stops, and why.
- **The part that was checked is the part that is kept.** All results come from the last build that finished and could be measured, and so do the saved version, its voxel size and the image an agent sees. Results of different builds are never mixed, and a failure found with smaller voxels stands.
- **`--voxel` is exact.** If you choose a size, Patina uses only that one. An agent's `voxelSizeMm` is only where it starts, and the result says which size it ended with.

This settles what the voxels hide, not what is truly at the limit. A 1.5 mm wall with a limit of 1.5 mm can stay inconclusive at any size, and costs two rebuilds each time. Make it slightly thicker.

### Passing a version

**Built**, as part of `patina save`. Code decides this when the version is saved, and keeps the verdict, with its reason, in `results.json`. A version passes only when all of these are true:

- There is at least one requirement.
- `requirements.yaml` is the file you last approved with `patina review`, or on the same screen in the terminal app.
- Every requirement passed. An inconclusive or not checked result is not a pass.
- The check ran at 0.25 mm voxels or finer, the fine voxel size in [decision 23](decisions.md). Coarser sizes are for quick looks.

`patina versions` marks a version that passed with "✓ passed". Versions saved before this have no verdict, and count as not passed.

Reading a version refuses one whose verdict says it passed when its own results don't. Like the hashes, this finds accidents, not forgery: anything that can edit the files and knows the rules can also write results that pass. A test pins that limit.

`patina check` says so, and exits with 1, when `requirements.yaml` isn't the file you last approved. The `check` tool over MCP refuses to check against it at all.

## Level 1: geometry and printability

| Check | Method |
| --- | --- |
| Mass (built) | [Volume inside the surface](#how-volume-is-measured) × material density |
| Overall size (built) | Bounding box, compared with the space allowed or the printer's build volume |
| Single body (built) | Count disconnected pieces |
| Minimum wall (built) | [Distance straight through the solid](#minimum-wall-and-gap) to the opposite face |
| Minimum gap or channel (built) | The same through the empty space |
| Overhang (built) | [Angle between each underside and the build plate](#overhangs) |
| Trapped powder (built) | [Surfaces that face inwards](#trapped-powder), which enclose a sealed space |

### Mass, size and single body

**These describe the exported STL, not the ideal shape,** because the STL is what gets printed. A result applies only to that file and states its voxel size. Exporting at another voxel size gives another part, which needs its own checks.

We first tried to give mass a margin for the ideal shape, so that a pass would hold at any voxel size. No margin was safe:

- **From the voxel size and surface area.** A 1 mm rod at 0.5 mm voxels was off by almost 4 times the margin.
- **From a second build at twice the voxel size.** The error was larger than the margin in 58 of 984 random boxes and gyroids. A plate 0.47 mm thick vanished at both sizes, so its margin was zero.

A feature that is too thin for the voxels is missing from the STL and from its mass. The [minimum wall check](#minimum-wall-and-gap) can't see it either, so look at the preview, or use smaller voxels.

| Check | Passes when | Inconclusive when |
| --- | --- | --- |
| Mass | It is within the limits. Only rounding in the arithmetic is allowed for, one part in a billion | The material isn't in the list or has no density, or there is no volume |
| Size | No axis is more than 0.01 mm over its limit, which allows for rounding. The part is never turned to make it fit | There is no size |
| Single body | There is exactly one piece. Every loose piece fails, however small, and is listed with its volume and position | No piece is found, or one can't be measured |

A piece is one connected outer surface. A sealed void isn't a piece, but something loose inside one is. Two pieces joined only at a point or along an edge count as separate. Finding the pieces of the lattice below took 4 s.

A part whose surface is partly inside out is refused, because a loose piece could then look like a void. This is found by comparing boxes, so a deliberately damaged file whose loose piece sits inside the box of another could still get through.

### How volume is measured

**Built**, and used by `patina build`. Patina builds the part's surface, the same one that goes into the STL, and adds up the volume between each triangle and one point. Triangles facing the point count as negative, so in a closed surface everything outside the part cancels out. We compared three methods:

| | Surface (chosen) | PicoGK's `CalculateProperties` | Adding up voxels, slice by slice |
| --- | --- | --- | --- |
| 100 mm gyroid cube at 0.25 mm, 30 million triangles | 3.1 s, 2.0 GB | 32 to 35 s, 3.0 GB | 0.9 s on 16 threads, 9 s on one, 0.4 GB |
| Sphere with a sealed void | Correct | **27% too high**, because it counts the void as solid | Correct |
| Shape function that isn't a true distance | Correct | Correct | **Up to 72% too high** |
| Matches the exported STL | Always | No | No |

Adding up voxels is the most accurate when a model gives true distances, but nothing makes sure that it does. A gyroid, for example, normally doesn't. The surface depends only on where the distance is zero.

**It measures slightly low,** because the surface cuts across corners and edges. Error against the exact volume:

| Shape | 0.5 mm voxels | 0.25 mm voxels |
| --- | --- | --- |
| Sphere, 10 mm radius | −0.29% | −0.07% |
| The same sphere with a sealed 6 mm radius void | −0.15% | −0.04% |
| Cube, 20 mm | −0.55% | −0.14% |
| Plate, 40 × 40 × 2 mm | −1.88% | −0.48% |
| Plate, 40 × 40 × 1 mm | −3.72% | −0.94% |
| Cube, 4 mm | −12.17% | −3.28% |
| Gyroid with walls of about 1 mm, filling a 20 mm cube | −4.07% | −0.84% |

Halving the voxel size cuts the error to about a quarter. The error is largest where a part has a lot of edge for its volume, so small, thin and lattice parts need finer voxels. These solid shapes line up with the voxels, which is the worst case we found. The gyroid's exact volume was worked out from 64 million sample points. This is the difference from the shape that was intended. The volume of the exported STL itself is exact, and that is what the [mass check](#mass-size-and-single-body) uses.

**A surface with holes is refused,** because it has no volume. PicoGK makes one in two cases:

- **The bounds given to `Voxels` cut through solid material.** Make them larger than the shape, or intersect it with a solid.
- **A shape function changes much faster than the distance to the surface.** In our trial this happened at 7 times, but not at 5.

Measured with PicoGK 2.4.1 on one Windows x64 PC. The tests repeat most of these shapes on every platform.

### Minimum wall and gap

From every triangle of the surface, Patina goes straight in until it reaches the opposite face, or straight out for a gap. If the two faces are within 15° of parallel, that is the width of a wall or a gap. Ordinary corners don't count, because their faces aren't parallel.

We first planned to shrink the part by half the limit, grow it back, and see what disappeared. That also removes every sharp corner: a bracket with lattice walls of about 1.6 mm lost 2% of its volume at a limit of 1 mm.

| Result | When |
| --- | --- |
| Pass | Nothing narrower than the limit is found, and the limit is at least 3 voxels |
| Fail | A wall or gap is narrower than the limit by more than 0.75 voxels, even if only part of it is |
| Inconclusive | It is closer to the limit than that, it is a sharp edge, a blade or a tiny sliver, or the voxels are too large |

**Sharp edges.** Where a lattice is cut off, the cut and a wall meet in an edge that runs down to nothing. On the exact shape, 454 of 455 cut lattices had places thinner than the limit, so these are not false alarms, but they aren't walls either. Patina lists them and is inconclusive. A rim avoids them. A place counts as a sharp edge if both of these are true, following it out to where the faces are 60° apart:

- Its narrowest tenth is less than 0.7 of its widest.
- Its widest tenth reaches at least 0.7 of the limit. A tapered rib that is thin all over stops short of that, so it fails.

**A thin patch in a thicker wall** would be averaged away, and a step from thick to thin looks like an edge. So the check searches again with smaller and smaller limits, down to 3 voxels, and lists a patch as well if it is less than 0.7 as thick as the wall around it.

**Blades,** whose faces are 15° to 30° apart, are thin near the tip and are also inconclusive. **Slivers** with less area than a square as wide as they are thick are too small to tell a wall from an edge.

We tried it on random parts that were not used to choose these numbers, at 0.25 mm and 0.5 mm voxels:

| | Pass | Fail | Inconclusive |
| --- | --- | --- | --- |
| 165 walls, rods, webs, pins, slots and holes, more than 0.75 voxels under the limit | 0 | 163 | 2 |
| 134 just under the limit | 0 | 9 | 125 |
| 251 at or over the limit | 213 | 0 | 38 |
| 39 lattices with thick enough walls, cut by a box or ball | 0 | 3 | 36 |
| 20 of those lattices with a rim twice as thick as the limit | 20 | 0 | 0 |

All of the parts in this table had at least 3 voxels across the limit. With 2 to 3, some features thinner than one voxel were missed, which is why such a result is never a pass.

**What it doesn't cover**

- **A wall too thin for the voxels** is missing from the part, so nothing can find it.
- **A tiny sliver at a sharp edge** can be missed. In an earlier trial, 1 of 66 cut lattices passed.
- **Faces more than 30° apart** count as a corner, even though the solid between them is thin near the tip.
- **Walls less than about 4 voxels apart,** from middle to middle, can be listed as one, with one position.
- **Widths are read slightly small** on thin rods and holes: by up to 0.4 voxels near the limit, and 0.8 far below it. On flat walls the error is almost nothing.

On the 100 mm lattice above, the wall check took 5 s at a limit of 1 mm and 27 s at 2.5 mm, and the gap check 3 s. Making sure that the surface is closed and faces outwards took another 5 s, once for each part. Memory reached 3.7 GB. Measured on one Windows x64 PC.

On an Apple Silicon Mac with 10 cores, one `patina save` with the single body, wall and gap checks took this long in total, including compiling and building:

| | 0.5 mm voxels | 0.25 mm voxels |
| --- | --- | --- |
| Example bracket, limits of 1 mm | 1 to 2 s | 2 s |
| 100 mm lattice, limits of 1 mm | 4 s | 14 s |
| 100 mm lattice, limits of 2.5 mm | 7 s | 28 s |

### Overhangs

The limit is the smallest angle to the build plate that prints without supports: 0° is a level ceiling and 90° an upright wall. The part is built along +Z unless another direction is given. What stands on the plate is left out. Supports that are removed after printing are not modelled, so a part that relies on them fails.

Patina takes the angle from the distances around each triangle, not from the triangle itself, which can be 8° to 22° off on a curved surface. From distances, 98% of readings were within 2°. Undersides that are too flat and touch each other form a strip, and Patina measures how wide it is and how far it is from something that holds it up.

To find what starts in mid-air, Patina looks for the lowest point of every underside, as printing layer by layer would. If the surface rises from there by half a voxel before it meets anything lower, that point starts in mid-air.

**Narrow strips are allowed.** Voxels leave a small flat strip at the peak of every teardrop hole, and metal printers can bridge a short distance. A strip up to 0.5 mm wide passes by default, if it is held up. The result always says how many there were and how wide the widest was. The width is set beside the limit. With 0, no strip that is found ever passes, and a pass says how narrow a strip could have been missed. A strip that starts in mid-air never passes, however narrow.

**Short bridges are allowed.** A flat strip held up on two opposite sides passes up to 2 mm wide by default, which is the longest unsupported distance that Protolabs recommends for bridges and for lattices. Patina looks at each point of the strip and walks along the surface in opposite directions. The point is on a bridge only if both walks reach a wall or a steep enough slope that holds it up, close enough together. Everything else keeps the 0.5 mm limit, so a ledge joined to a bridge still fails. What holds it up must be ahead of the walk, because a chamfer on the free end of a ledge is held up by the ledge behind it. With 0 for either limit, no bridges are allowed.

| Result | When |
| --- | --- |
| Pass | Nothing is flatter than the limit, or only strips that are narrow enough with 2.25 voxels added to their width, or 4 if their slope is within 15° of the limit. Bridges need to be 2.25 voxels shorter than the limit |
| Fail | A strip more than 2° flatter than the limit is over the allowed width by more than half a voxel, and is over 4 voxels wide. For a bridge, it is over the allowed length by more than 2.25 voxels. Or it is over a voxel wide and starts in mid-air |
| Inconclusive | Anything in between, or no strip was found but the voxels are over 0.4 times the allowed width, which is 0.2 mm for 0.5 mm. With 0 allowed it is also 0.2 mm |

The voxels are added because rounded edges make strips read too narrow. In 2,097 trials it was by up to 2.2 voxels, or 3.3 near the limit. Our first margin, half a voxel, passed strips up to 0.95 mm wide.

The two tables below are without bridges. We tried it on random parts that were not used to choose these numbers, at 0.1, 0.125 and 0.2 mm voxels, with 0.5 mm allowed. The strips were tried at limits of 45° and 55°, the rest at 45°:

| | Pass | Fail | Inconclusive |
| --- | --- | --- | --- |
| 403 flat strips over 0.5 mm wide | 0 | 262 | 141 |
| 190 flat strips up to 0.5 mm wide | 73 | 0 | 117 |
| 115 level holes, slots, shelves, slopes, and points and ridges in mid-air that are clearly too flat | 0 | 104 | 11 |
| 78 slopes of 45° to 56°, built upright | 78 | 0 | 0 |
| 166 slopes of 45° to 56°, with the part turned to an odd angle | 106 | 0 | 60 |

These are cases that an earlier version got wrong, or that we thought it might. The first three were tried at limits of 35°, 45° and 55°, the rest at 45°:

| | Voxels | Pass | Fail | Inconclusive |
| --- | --- | --- | --- | --- |
| 97 blades in mid-air with the tip cut at an angle | 0.06 to 0.1 mm | 0 | 97 | 0 |
| 89 wide recesses in the base, less than a voxel deep | 0.06 to 0.1 mm | 0 | 89 | 0 |
| 88 teardrop holes with sides steeper than the limit | 0.06 to 0.1 mm | 88 | 0 | 0 |
| 143 blades in mid-air, 1 to 2 voxels from a post | 0.1 to 0.2 mm | 0 | 128 | 15 |
| 143 legs that end about a voxel above the plate | 0.1 to 0.2 mm | 0 | 126 | 17 |
| 132 barbs of 0.2 to 0.6 mm that droop away from a post | 0.05 to 0.08 mm | 3 | 129 | 0 |
| 138 barbs of 0.1 to 0.35 mm that rise away from a post | 0.05 to 0.08 mm | 116 | 0 | 22 |
| 148 teardrop channels that climb through the part at up to 60° | 0.05 to 0.08 mm | 148 | 0 | 0 |
| 857 grooves in the base, 0.55 to 1.4 mm wide and less than a voxel deep | 0.1 to 0.2 mm | 1 | 703 | 153 |
| 872 blocks with the base chamfered at 45° to 60° | 0.1 to 0.2 mm | 857 | 0 | 15 |
| 133 wide cones of 43° to 44.9° | 0.05 to 0.1 mm | 0 | 3 | 130 |

Bridges read from 1.8 voxels too short to 2.0 too long in 393 trials. We then tried the whole check on 750 other random parts at 0.06 to 0.1 mm voxels, with a 45° limit, two thirds of them turned to an odd angle:

| | Pass | Fail | Inconclusive |
| --- | --- | --- | --- |
| 120 bridges, arches, blind holes, tapered bridges, strips between slopes and grooves in the base, up to 2 mm wide | 96 | 0 | 24 |
| 116 of the same that are wider than 2 mm | 0 | 88 | 28 |
| 514 ledges, some with a chamfered or rounded end, ledges beside a bridge, a slope or in a corner, split bridges, and bridges with a post that stops short | 0 | 508 | 6 |

An earlier version passed 175 of 265 ledges with a chamfered or rounded end, until a review found it.

The three barbs that passed were under 3 voxels long, and rounding had taken off most of their droop. The groove that passed was 0.04 mm deep. The check describes the exported part.

**To fix an overhang,** add a straight slope of at least the limit. A round fillet doesn't work, because its top is still level.

**What it doesn't cover**

- **Voxels over about 0.1 mm** often leave narrow strips inconclusive. With a 45° limit, teardrop holes with sides of 47° to 65° passed 11 of 11 times at 0.1 mm, 5 of 10 at 0.125 mm and 0 of 8 at 0.2 mm. With sides of exactly 45° it was 9 of 37 at 0.1 mm and none above, so use at least 50°.
- **Something smaller than about 3 voxels** may not be seen, even if it starts in mid-air.
- **On a part turned to an odd angle,** a good teardrop hole can fail when rounding pinches its peak into a tube. This happened in 2 of about 1,700 holes. Try a slightly different voxel size. Also, edges can read up to about 7° too flat. A slope of up to about 52° can then be inconclusive at a 45° limit.
- **A recess in the base** less than a third of a voxel deep counts as standing on the plate.
- **Bridges need voxels of about 0.1 mm or less.** A ledge up to two voxels wide beside a bridge can't be seen, so larger voxels leave bridges inconclusive.
- **Most gyroid lattices still fail.** Their level strips are about 0.3 of a cell wide, so only cells of about 5 mm or less can pass. Gyroids are often printed without supports, but we have no source yet for how large a cell can be. A lattice whose own shape avoids level strips is an [open question](decisions.md#open).
- **Heat, warping and the printer's own limits** aren't considered.

On the 100 mm lattice above, at 0.25 mm voxels, the check took 23 s and memory reached 3.7 GB. Measured on one Windows x64 PC.

### Trapped powder

A closed surface that faces inwards encloses a space that nothing connects to the outside. This found the same voids as flooding the empty space from outside in all 386 parts we tried, and needs no extra memory.

Every such space fails and is listed with its volume and position, except for what rounding leaves where curved surfaces meet, which also happens in good parts:

- **Bubbles less than a voxel across** are ignored, and the result says how many. A real void that small is ignored too.
- **Longer slivers with less volume than one voxel** are inconclusive.

The overhang check ignores the ceilings of both.

It doesn't check whether an opening is large enough for powder to come out, or whether a long channel can be emptied. The result says so.

### A lattice block that passes

`GyroidBlock` in `Patina.Sdk` is a box filled with a gyroid. It stretches the gyroid slightly to line up with the faces, adds a solid rim and two drain holes on each of two opposite faces, and fills any pocket that powder couldn't leave. It refuses sizes whose channels or drain holes are too narrow for the voxels. We tried 48 blocks with 4 to 10 mm cells, 1.2 to 3 mm walls and 0.08 to 0.25 mm voxels, on Windows x64:

| | Pass | Inconclusive | Fail |
| --- | --- | --- | --- |
| Trapped powder | 48 | 0 | 0 |
| Minimum wall of 1 mm | 44 | 4, for sharp edges beside a drain hole | 0 |
| Overhang, 45° | 6, all with a 5 mm cell and voxels of 0.08 or 0.1 mm | 20 | 22 |

### Default limits

`worker/src/Patina.Checks/Printing/printing.yaml` has suggested limits for metal laser powder bed fusion, each with its source. They are starting points: only limits that the user approves count. Users can add their own in a file with the same format.

| | Overhang | Flat strip | Bridge | Minimum wall |
| --- | --- | --- | --- | --- |
| Most metals | 45° | 0.5 mm | 2 mm | 1 mm |
| 316L stainless steel and CuNi2SiCr copper | 55° | 0.5 mm | 2 mm | 1 mm |

The values are from Protolabs' [design guide](https://www.protolabs.com/media/bn1dvyuy/pl_3dp_dmls_design_guide_en.pdf) and [design tips](https://www.protolabs.com/resources/design-tips/how-to-design-and-manufacture-metal-3d-printed-parts/). Other printers and suppliers differ. No part has been printed to test them. There are no presets for plastic.

## Level 2: formulas

These give quick estimates before simulation, and catch simulation results that are far off. Each states when it applies and reports inconclusive outside that range.

The structural formulas are **built**, in [StructuralFormulas.cs](../worker/src/Patina.Checks/Formulas/StructuralFormulas.cs), which gives the source for each.

| Check | Formula | Applies when |
| --- | --- | --- |
| Axial stress | σ = F / A | Load along the axis, at least one section width from ends, holes and loads |
| Bending stress | σ = M c / I | Length at least 10 × depth, stress no higher than yield |
| Cantilever deflection | δ = F L³ / (3 E I) | Load at the tip, length at least 10 × depth, deflection no more than length / 10, stress no higher than yield |
| Bolt bearing stress | σ = F / (d t) | Average stress only |
| Column buckling | P = π² E I / (K L)² | Slender column: critical stress no more than half of yield |
| Pressure hoop stress | σ = p r / t | Thin wall, t < r / 10 |
| Lattice stiffness | E*/E ≈ C (ρ*/ρ)ⁿ | n ≈ 2 for bending-dominated and ≈ 1 for stretch-dominated lattices. C must be calibrated for that lattice, and the density must be inside the calibrated range |

The code can't check everything. For example, it can't tell whether a column is straight or a load is central. Each formula lists what it assumes, so that a report can show it.

For heat exchangers:

| Check | Formula | Applies when |
| --- | --- | --- |
| Reynolds number | Re = ρ v D / μ | Always |
| Pressure drop | Δp = f (L / D) ρ v² / 2 | Fully developed flow |
| Laminar friction factor | f = 64 / Re | Round pipe, Re below about 2,300 |
| Laminar heat transfer | Nu = 3.66 | Round pipe, fully developed, constant wall temperature |
| Turbulent heat transfer | Nu = 0.023 Re⁰·⁸ Prⁿ | Re > 10,000, Pr 0.6 to 160, L/D > 10. n = 0.4 heating, 0.3 cooling |
| Fin efficiency | η = tanh(mL) / (mL), m = √(2h / (k t)) | Thin straight fin, insulated tip |
| Effectiveness, counterflow | ε = (1 − e^(−NTU(1−Cr))) / (1 − Cr e^(−NTU(1−Cr))) | Cr < 1. For Cr = 1, ε = NTU / (1 + NTU) |

Pipe formulas are only rough guides for gyroid and other lattice channels. Results there are labelled as estimates and cannot pass a requirement on their own.

## Level 3: simulation

PicoGK's voxels can be used directly as simulation elements, which removes the meshing step where intricate lattices usually cause trouble.

**Version 1:** linear elastic stress and steady heat conduction. The solver treats each voxel as an eight-node brick and solves iteratively without storing the full matrix, which saves memory. We start on the CPU, inside the worker, and move to the GPU only if measurements show we need to.

The proposed solver interface, materials, loads and the way results guide the next design are described in [simulation](simulation.md).

**Later:** coupled heat and stress, buckling, vibration, and fluid flow.

### Limits to be honest about

- **Stepped surfaces.** Voxels turn slopes into stairs, which distorts stress at the surface. Peak values there are less reliable than overall stiffness.
- **Sharp inside corners** have no finite peak stress in theory, so finer voxels keep raising the number. Patina reports these as inconclusive and suggests a fillet.
- **Thin walls** need several voxels across them. Below four, stress results are inconclusive.
- **Linear only.** No yielding, large movement, contact, fatigue or impact.
- **Printed material varies** with direction, machine and heat treatment. Material values carry a source, and users can enter their own test data.

Version 1 ships a small set of common metals and plastics, with only the properties the checks need: density, stiffness, Poisson's ratio, yield strength and thermal conductivity.

## Proving the checks work

Every check is tested against a known answer before release:

| Case | Known answer |
| --- | --- |
| Sphere and box volume | Exact |
| Uniform stretch (patch test) | Uniform stress and strain |
| Cantilever beam | δ = F L³ / (3 E I) |
| Large plate with a small round hole | Stress at the hole's edge is 3 × the applied stress |
| Thick pressurised cylinder | Hoop stress at the bore = p (rₒ² + rᵢ²) / (rₒ² − rᵢ²) |
| Heat through a flat wall | Straight-line temperature profile |
| Known thin wall, sealed void, overhang | Built deliberately, and must be caught |

Stress cases must also move closer to the answer as voxels shrink. We publish the errors with each release, and compare selected parts against an established solver such as CalculiX.

## Reports

Each exported part comes with a report listing every requirement, the result, the method, voxel sizes, material source, assumptions and software versions. A reader should be able to repeat the work.
