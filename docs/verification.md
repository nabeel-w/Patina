# Verification

> **Status:** partly built. The [mass, size, single body, minimum wall and minimum gap](#level-1-geometry-and-printability) checks run with [`patina check`](#checking-a-part). The structural [formulas](#level-2-formulas) are built as a library that nothing calls yet. See [what works today](../README.md#what-works-today).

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
- **`patina save` keeps each result** in the version's `results.json`, with its values, method and voxel size. It doesn't record that the version as a whole passed. That will need the check at the fine voxel size described in the [agent document](agent.md#the-loop).
- **The time and memory limits cover the checks too.** If the build runs out of either, there are no results.

## Level 1: geometry and printability

| Check | Method |
| --- | --- |
| Mass (built) | [Volume inside the surface](#how-volume-is-measured) × material density |
| Overall size (built) | Bounding box, compared with the space allowed or the printer's build volume |
| Single body (built) | Count disconnected pieces |
| Minimum wall (built) | [Distance straight through the solid](#minimum-wall-and-gap) to the opposite face |
| Minimum gap or channel (built) | The same through the empty space |
| Overhang | Angle between each downward-facing surface and the build plate |
| Trapped powder | Flood the empty space from outside. Anything not reached is sealed in |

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
