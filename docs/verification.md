# Verification

> **Status:** built, at all three levels: [geometry and printability](#level-1-geometry-and-printability), [formulas](#level-2-formulas) and [simulation](#level-3-simulation). They run with [`patina check`](#checking-a-part), and agents can run them over MCP with the `check` tool. Some results [can't pass yet](#three-possible-results). No printed part has been measured against any of them. See [what works today](../README.md#what-works-today).

This is the part of Patina that has to be right. Every check runs as ordinary, tested code, and every result says how it was obtained.

## Three possible results

| Result | Meaning |
| --- | --- |
| **Pass** | The limit is met, and the answer holds when the voxel size changes. The built checks [describe one exported file](#mass-size-and-single-body) instead |
| **Fail** | The limit is not met |
| **Inconclusive** | The check ran but its answer can't be trusted, for example because it changed too much between voxel sizes |

Simulated checks run at [two voxel sizes](simulation.md#when-a-number-cant-be-trusted). If the results differ by more than 10%, the check is inconclusive and Patina suggests a finer size. An inconclusive result never counts as a pass. Safety factor, stress, movement, stiffness and the lowest frequency [pass or fail only where they can be trusted](#when-a-simulation-passes-or-fails). [Buckling](#buckling) can fail but not pass for now. [Loads that repeat](#loads-that-repeat) and `max_temperature` are always inconclusive for now, and so are [`pressure_drop` and `heat_transfer`](#pressure-drop-and-heat-transfer-of-a-part), which come from formulas.

### Checking a part

**Built**, as `patina check` and as part of `patina save`. It works on a project folder. Patina builds the model, and the same step that writes the STL runs each requirement in `requirements.yaml` on that part. The model can't reach this step.

- **A requirement that Patina can't check yet is listed as "Not checked".** It never counts as a pass.
- **A region that `requirements.yaml` names has to be marked by the model.** Otherwise nothing is checked, and the error names what is missing. See [named regions](architecture.md#named-regions).
- **[Fluids](architecture.md#fluids) can't share space** with each other or with the solid, and every fluid and opening that `requirements.yaml` names has to be marked. Otherwise nothing is checked either.
- **`patina check` succeeds only if every requirement passed.** Otherwise its exit code is 1.
- **If the surface is inside out, nothing passes,** not even mass, because the volume can't be trusted either.
- **`patina save` keeps each result** in the version's `results.json`, with its values, method and voxel size, and [whether the version passed](#passing-a-version).
- **The time and memory limits cover the checks too.** If the build runs out of either, there are no results.

**A pass covers only what was checked.** The [through hole check](#through-holes) notices a lost screw hole, but not one in the wrong place, and only if a requirement asks for it. So `requirements.yaml` can list such needs under `not_covered`. Every check repeats that list and asks you to look for yourself. It never changes a result.

#### When the voxels are too large

**Built.** A wall can be too close to its limit to measure with 0.5 mm voxels, or too thin for them to show. The check then says which voxel size to try next, and `patina check`, `patina save` and the agent's `check` tool build the whole part again with it.

- **Only when the voxel size is the reason.** Smaller voxels don't settle a missing material, a damaged surface, or a sharp edge once 3 voxels fit in the limit, so those don't start a rebuild. Nor does anything once a requirement has failed, because the design has to change first.
- **At most two rebuilds,** in steps of about half where possible, or a little further if the check can't pass sooner, so that one very small limit can't keep the other results from an answer. All the builds share the project's time limit, and each must stay within its memory limit. Patina says when it stops, and why. If a smaller build fails, the part before it is built once more with the simulation that had waited, if there is time left.
- **The part that was checked is the part that is kept.** All results come from the last build that finished and could be measured, and so do the saved version, its voxel size and the image an agent sees. Results of different builds are never mixed, and a failure found with smaller voxels stands. A simulation can [join those voxels into larger ones](simulation.md#when-another-check-needs-smaller-voxels), and its result says so.
- **`--voxel` is exact.** If you choose a size, Patina uses only that one. With `--finer` as well, it starts there and goes on to smaller voxels as above. An agent's `voxelSizeMm` is only where it starts, and the result says which size it ended with.

This settles what the voxels hide, not what is truly at the limit. A 1.5 mm wall with a limit of 1.5 mm can stay inconclusive at any size, and costs two rebuilds each time. Make it slightly thicker.

### Passing a version

**Built**, as part of `patina save`. Code decides this when the version is saved, and keeps the verdict, with its reason, in `results.json`. A version passes only when all of these are true:

- There is at least one requirement.
- `requirements.yaml` is the file you last approved, in the review of the desktop app ([decision 36](decisions.md)).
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
| Through holes (built) | [Circles fitted to the wall](#through-holes) of each hole, followed from end to end |
| Distance (built) | [Between the middles of two regions](#distance-between-two-regions), along x, y or z |
| Overhang (built) | [Angle between each underside and the build plate](#overhangs) |
| Trapped powder (built) | [Surfaces that face inwards](#trapped-powder), which enclose a sealed space |
| Leaks between fluids (built) | [Search through the empty space](#leaks-between-fluids) from each fluid to the others and to the outside |
| Thinnest wall between fluids (built) | [Shortest straight line through the solid](#the-thinnest-wall-between-two-fluids) from one fluid to another |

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

#### In one region

**Built** (#170). A requirement can limit either check to one [named region](architecture.md#named-regions), such as a thicker wall behind a load face. Only the wall directly behind the region's surface counts, or the gap directly in front of it. Marking one side is enough.

| Where the thin place is | Result |
| --- | --- |
| In the region, more than a voxel from its edge | As in the table above |
| In the region, but only within about a voxel of its edge | Inconclusive, and Patina suggests smaller voxels |
| Outside the region | It doesn't count |

- **A thin wall that reaches less than about a voxel into the region can be missed.** The edge of a region is no more exact than that. If the voxel outside counted too, a region that ends where a thinner wall starts could never pass.
- **A region that is all edge can't pass.** If hardly any of it is more than about a voxel from its edge, the result is inconclusive.
- **More than a sliver has to be clear of the edge** for a fail: at least half the area of a square as wide as the wall is thick.
- **Whether it is a wall or a sharp edge** is still judged on the whole place, because a piece of an edge can look like an even wall.
- **The model marks the region, so an agent could shrink it.** The result therefore names the region and gives its area, and `patina compare` shows when the area changes. The user can [hold it in place](simulation.md#holding-a-region-in-place).

Tested at 0.5, 0.25 and 0.125 mm voxels on shapes with known widths. A region over the whole part gave the same results as no region.

**What neither check covers**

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

### Through holes

**Built**, as `through_holes`. It checks that a part has at least a number of round holes that go right through, each within a range of diameters that you give:

```yaml
- { check: through_holes, count: 4, min: 3.9, max: 4.3, unit: mm }
```

From every triangle of the surface, Patina goes straight out through the empty space to the opposite face. In a round hole, the points halfway all lie on its axis. From there it fits circles to the wall, slice by slice, until the wall ends or is no longer round. Then it checks that a pin of nearly the same width could go on past both ends, for as far as the hole is wide.

| Result | When |
| --- | --- |
| Pass | At least that many holes certainly count |
| Fail | There are too few, even if every doubtful hole counted |
| Inconclusive | It depends on doubtful holes, a wall is so thin that it could hide a hole, or fewer than 8 voxels fit across the smallest diameter |

A hole certainly counts only if all of these are true. Otherwise it is doubtful, or doesn't count at all:

- **Its diameter is within the range** by at least 0.15 voxels, plus twice as much as its wall is off a circle. In our trials the error was 0.12 voxels at most in walls of at least 6 voxels.
- **It is round** for at least 240° of the way, and within 0.9% of its diameter. A teardrop with sides of up to 63° counts, because the [overhang check](#overhangs) recommends that shape for sideways holes. A hexagon or an octagon is doubtful, and a slot is doubtful or doesn't count.
- **It is straight** for at least 85% of its length, and at least 8 voxels long. It isn't where it is wider than at its narrowest, or bent. A straight pin 0.75 voxels thinner all round must also fit through, which finds a rib or a pin across the hole. The openings in many lattices are round too, but widen towards both ends. We measured 40,853 openings in 10 kinds of lattice. Of those round enough and at least 8 voxels long, none was straight for more than 67%. Shorter ones can look just like a drilled hole.
- **It is open at both ends,** and doesn't lie in a sealed space. A blind hole doesn't count.
- **No other hole on the same line has been counted.** A hole drilled through both sides of a tube may be meant as one or as two.

We tried it on random plates that were not used to choose these numbers, with voxels of 0.15 to 0.5 mm, most of them turned at random. Most had other holes that were right.

| | Pass | Fail | Inconclusive |
| --- | --- | --- | --- |
| 360 with a hole that is missing, blind or narrower lower down | 0 | 353 | 7 |
| 240 with a hole clearly too small or too large | 0 | 234 | 6 |
| 400 with a hole up to 0.3 voxels outside the range | 0 | 88 | 312 |
| 240 with a rod or an open notch instead | 0 | 237 | 3 |
| 240 with a hexagon or an octagon | 0 | 0 | 240 |
| 540 with a slot, an oval or a hole with a flat, too wide or too narrow one way | 0 | 292 | 248 |
| 240 with a slit along the hole, or a taper that leaves the range | 0 | 65 | 175 |
| 200 with a skin 1.3 to 3 voxels thick across the hole | 0 | 200 | 0 |
| 300 with a rib across, a bend or a short neck | 0 | 123 | 177 |
| 120 tubes where two holes on one line would have to count as two | 0 | 0 | 120 |
| 360 with the right holes: plain, teardrop or countersunk | 270 | 0 | 90 |
| 300 with holes that cross, lie near an edge or have rounded rims | 285 | 0 | 15 |
| 120 with a range that leaves up to 0.2 voxels on each side | 11 | 0 | 109 |
| 220 with walls 1.5 to 6 voxels thick, or a round tube wall | 5 | 0 | 215 |
| 100 with a slight taper that stays within the range | 0 | 0 | 100 |

On a 100 mm gyroid with 0.25 mm voxels, which has no such holes, the search took up to 18 s on an Apple Silicon Mac. It took 10 s at 0.5 mm.

**What it doesn't cover**

- **Where the holes are.** The result lists the position of each, so compare them with your drawing. Four holes in the wrong place pass. A [distance](#distance-between-two-regions) can say how far apart two marked holes have to be.
- **Blind holes, threads, slots and square holes.** They aren't counted. List them under `not_covered`.
- **Tapered holes.** They are doubtful, even when both ends are within the range. A countersink above a straight hole is fine.
- **Holes nearly as wide as the tube they go into.** They are doubtful, because no part of the wall goes all the way round. If less than about 200° of it is left anywhere, the hole can be reported as missing.
- **Holes in thin walls.** They are doubtful with less than 8 voxels of wall. With less than 3, some weren't found at all, so nothing is reported as missing while a wall under 4 voxels is large enough to hide a hole. Smaller voxels help. A 2 mm plate needs about 0.2 mm voxels, and `patina check` [tries that by itself](#when-the-voxels-are-too-large).
- **Whether a screw head or a tool fits.** It looks only as far past each end as the hole is wide.

### Distance between two regions

**Built**, as `distance`. It checks how far one marked place is from another, along x, y or z, with a least, a most or both:

```yaml
- { check: distance, region: motor_face, from: frame_holes, along: x, min: 75, unit: mm }
- { check: distance, region: right_mount, from: left_mount, along: y, min: 99, max: 101, unit: mm }
```

Without it, a motor mount passed every check with an arm of 45.8 mm, where the request said 80 mm (#256). `size` limits how large the whole part is, and doesn't say where on it something sits.

Patina measures it on the finished part, from the middle of one [region](architecture.md#named-regions) to the middle of the other. The middle is weighted by area, so it is where a force on that region acts, and a speck of surface somewhere else hardly moves it. It counts the same whichever is further along.

| Result | When |
| --- | --- |
| Pass | The distance is more than one voxel inside every limit |
| Fail | It is more than one voxel outside one |
| Inconclusive | It is within one voxel of a limit, or a region breaks [the limits that hold it in place](simulation.md#holding-a-region-in-place) |

The voxel was decided before the first result (row 55 in [decisions](decisions.md)). We measured 84 distances that are known from the part's sizes, on four brackets at three voxel sizes: to faces, holes, a slope and half a hole, most of them between the voxels. The largest error was 0.35 voxels.

**Think of what the middle is.** Holes through a 5 mm plate have theirs 2.5 mm into it, so a motor 80 mm out is 77.5 mm from the middle of its holes. A limit also needs more than a voxel of room, so leave a few mm.

**What it doesn't cover**

- **Whether the model marked the right place.** Only the name comes from the requirements. Every result says where both middles are, and how large each region is. Unlike for a load, Patina doesn't suggest limits that hold them in place, but you can [give them](simulation.md#holding-a-region-in-place). Marking the whole arm of a bracket puts the middle halfway out, which is too short and fails.
- **A distance at an angle.** Give one line for each direction that matters.
- **The gap between two places.** It measures between middles, not between the nearest edges.

### Overhangs

**Built**, as `overhang_angle`:

```yaml
- { check: overhang_angle, min: 45, unit: deg }
- { check: overhang_angle, min: 45, unit: deg, strip_mm: 0.3, bridge_mm: 1 }   # stricter
```

The limit is the smallest angle to the build plate that prints without supports: 0° is a level ceiling and 90° an upright wall. The part is built along +Z, unless `requirements.yaml` has a [`build_direction`](#another-way-up). What stands on the plate is left out. Supports that are removed after printing are not modelled, so a part that relies on them fails.

Patina takes the angle from the distances around each triangle, not from the triangle itself, which can be 8° to 22° off on a curved surface. From distances, 98% of readings were within 2°. Undersides that are too flat and touch each other form a strip, and Patina measures how wide it is and how far it is from something that holds it up.

To find what starts in mid-air, Patina looks for the lowest point of every underside, as printing layer by layer would. If the surface rises from there by half a voxel before it meets anything lower, that point starts in mid-air.

**Narrow strips are allowed.** Voxels leave a small flat strip at the peak of every teardrop hole, and metal printers can bridge a short distance. A strip up to 0.5 mm wide passes by default, if it is held up. The result always says how many there were and how wide the widest was. You can change the width with `strip_mm`, always in mm. With 0, no strip that is found ever passes, and a pass says how narrow a strip could have been missed. A strip that starts in mid-air never passes, however narrow.

**Short bridges are allowed.** A flat strip held up on two opposite sides passes up to 2 mm wide by default, which is the longest unsupported distance that Protolabs recommends for bridges and for lattices. Patina looks at each point of the strip and walks along the surface in opposite directions. The point is on a bridge only if both walks reach a wall or a steep enough slope that holds it up, close enough together. Everything else keeps the 0.5 mm limit, so a ledge joined to a bridge still fails. What holds it up must be ahead of the walk, because a chamfer on the free end of a ledge is held up by the ledge behind it. You can change the length with `bridge_mm`. A bridge is a flat strip too, so this can't be less than `strip_mm`. With `strip_mm: 0`, no bridges are allowed either.

**Only you can change these widths.** An agent can propose others, like any limit, and `patina review` marks wider as looser. Both defaults are advice for metal. We have no source for plastic, so they are the same for every material.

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

**To fix an overhang,** add a straight slope of at least the limit. A round fillet doesn't work, because its top is still level. The slope has to be under all of it: beside a rib that is thinner than its shelf, the shelf is still flat. Make the rib as wide as the shelf, or the shelf as narrow as the rib. The result says how far the flat place reaches.

**What it doesn't cover**

- **Voxels over about 0.1 mm** often leave narrow strips inconclusive. With a 45° limit, teardrop holes with sides of 47° to 65° passed 11 of 11 times at 0.1 mm, 5 of 10 at 0.125 mm and 0 of 8 at 0.2 mm. With sides of exactly 45° it was 9 of 37 at 0.1 mm and none above, so use at least 50°. `patina check` tries 0.5, 0.2 and then 0.1 mm. Larger voxels in between are a wasted build, because nothing can pass with them. From 0.25 mm it goes straight to 0.1 mm if the strip may be a bridge.
- **Something smaller than about 3 voxels** may not be seen, even if it starts in mid-air.
- **On a part turned to an odd angle,** a good teardrop hole can fail when rounding pinches its peak into a tube. This happened in 2 of about 1,700 holes. Try a slightly different voxel size. Also, edges can read up to about 7° too flat. A slope of up to about 52° can then be inconclusive at a 45° limit.
- **A recess in the base** less than a third of a voxel deep counts as standing on the plate.
- **Bridges need voxels of about 0.1 mm or less.** A ledge up to two voxels wide beside a bridge can't be seen, so larger voxels leave bridges inconclusive. Patina asks for 0.1 mm then, and not for half the size, which can need more memory than there is (#296). A test follows a hole with a flat top 1.4 mm wide from 0.5, 0.25 and 0.125 mm to its pass.
- **Most gyroid lattices still fail.** Their level strips are about 0.3 of a cell wide, so only cells of about 5 mm or less can pass. Gyroids are often printed without supports, but we have no source yet for how large a cell can be. A lattice whose own shape avoids level strips is an [open question](decisions.md#open).
- **Heat, warping and the printer's own limits** aren't considered.

On the 100 mm lattice above, at 0.25 mm voxels, the check took 23 s and memory reached 3.7 GB, measured on one Windows x64 PC. On one Apple Silicon Mac, `patina check` took 19 s without this check and 45 s with it, and the largest process went from 3.0 to 3.3 GB. That was one run of each.

#### Another way up

A part often prints better lying down. Turning the model would turn its loads and regions too, so `requirements.yaml` can say which way is up instead, in the model's own coordinates:

```yaml
build_direction: [1, 0, 0]   # x is up when the part is printed. Any length will do
```

The pass rule stays the same. Only you can approve a direction, and a change is shown as unclear, because a turned part can pass more easily or less easily. In the tests, a part with a direction gets the same verdict as a copy of the model that was turned instead, in every case that isn't close to a limit. An exported 3MF has the part the way up that it is printed. The VDB and STL files keep it as it was modelled, and the command says so.

### Space for supports

**Built**, as part of `patina print-estimate` ([row 62](decisions.md)). It is an estimate, never a result.

It takes every underside that is too flat, or that the overhang check can't be sure about, and counts everything straight below it, down to the part or to the build plate. That is the space which supports would fill, not their material: real ones are mostly air, and a slicer may lean them or place fewer. A part that passes the overhang check needs none. Compared with shapes that can be worked out by hand, at 0.25 mm voxels:

| Shape | Error | Limit |
| --- | --- | --- |
| A shelf on a post | −3.5% | 5% |
| A table on one leg | −1.6% | 5% |
| A shelf above a step | −3.7% | 5% |
| A sealed box | −0.03% | 5% |
| A ball, and a ball above a slab | −0.6%, −0.3% | 10% |
| A level round bar | −1.9% | 10% |

### Time and cost of a print

**Built**, as `patina print-estimate` ([row 63](decisions.md)), for metal powder beds only. Nothing passes or fails by it, and no requirement can use it.

Time = volume of the parts and their supports ÷ scan rate + layers × time between layers + a fixed time. The formula is from [Schwerz and others, 2022](https://doi.org/10.1016/j.jmapro.2022.04.013), with the fixed time from Baumers and others, *Combined build-time, energy consumption and cost estimation for direct metal laser sintering*, Solid Freeform Fabrication Symposium, 2012. Every number about the printer comes from you. It leaves out the laser's jumps and the slower lines around the edges, so **real jobs take longer**:

| A job that others timed | Estimate | Limit |
| --- | --- | --- |
| Baumers, full plate with 85 parts | 8.9% too low | 10% |
| Baumers, one bearing block | 2.0% too low | 10% |
| Baumers, one turbine wheel | 8.1% too low | 10% |
| [A thesis at the Politecnico di Torino](https://webthesis.biblio.polito.it/35024), 27 blocks, layers of 0.04 mm | **27% too low** | None |
| The same with layers of 0.06 mm | **27% too low** | None |

- **The turbine wheel depends on a choice.** The paper gives its two single parts without their supports. Without any, the wheel came out 10.01% too low, over the limit. We then gave both the share of supports that the full plate has, 4.7%.
- **The two misses stay in the table.** The thesis gives its 12 s between layers only as an example, so part of the miss may be that number.
- **Cost** is time × price per hour, plus powder, plus a fixed cost. For the full plate, with the time and energy that the paper measured, it gives £3,218.90. The paper says £3,218.87.

Nothing here has been compared with a print of our own.

### Compared with a scan

**Built**, as `patina compare-scan` ([row 64](decisions.md)). It is data, never a result: it can't tell a bad scan from a bad print.

Patina turns and moves the scan until it lies over the part as well as it can, and never stretches it, so that shrinkage stays visible. Then it measures how far each place is from the other surface. These are made-up scans of parts of about 50 mm, each with its own triangles and in another position:

| Scan | Should be | Found | Limit |
| --- | --- | --- | --- |
| The part itself | 0 mm | At most 0.0001 mm off | 0.02 mm |
| With 0.05 mm of random noise | In the right position | 0.003 mm off | 0.02 mm |
| A box that is 0.2 mm larger on every side | 0.2 mm | 0.1999 to 0.2001 mm | 5% |
| A bump of 0.5 mm | 0.5 mm | 0.498 mm, 0.04 mm from its place | 5%, 1 mm |
| A dent of 0.5 mm | −0.5 mm | −0.496 mm, 0.05 mm from its place | 5%, 1 mm |
| The same bump and dent, without the underside | The same | 0.496 and −0.498 mm, up to 0.07 mm from their place | 5%, 1 mm |

- **A doubt is said,** such as a scan that fits about as well in another position, one that is far from the part, or one that covers less than half of it.
- **Places that weren't scanned** have no value. A wall behind a missing side never counts for it.
- **An STL file has no unit,** so a scan that looks like inches, cm or metres is refused, not converted.
- **An error in one place spreads.** The best fit moves the whole scan a little towards it.

**No real scan has been tried** ([#273](https://github.com/nabeel-w/Patina/issues/273)). A scanner's noise isn't random in the same way, and it can bend a whole part.

### Trapped powder

**Built**, as `trapped_powder`. It takes no limit.

A closed surface that faces inwards encloses a space that nothing connects to the outside. This found the same voids as flooding the empty space from outside in all 386 parts we tried, and needs no extra memory.

Every such space fails and is listed with its volume and position, except for what rounding leaves where curved surfaces meet, which also happens in good parts:

- **Bubbles less than a voxel across** are ignored, and the result says how many. A real void that small is ignored too.
- **Longer slivers with less volume than one voxel** are inconclusive.

The overhang check ignores the ceilings of both.

It doesn't check whether an opening is large enough for powder to come out, or whether a long channel can be emptied. The result says so.

### Leaks between fluids

**Built**, as `separate_fluids` and `min_fluid_wall`, for parts whose `requirements.yaml` [names fluids](../packages/requirements/README.md#fluids). They may pass and fail ([decision 50](decisions.md)).

```yaml
- { check: separate_fluids }
- { check: min_fluid_wall, min: 1, unit: mm }
```

**`separate_fluids` says whether each fluid stays apart from the others and from the outside, and gets from its inlet to its outlet.** Patina searches the empty points of the voxel grid that the STL is made from, starting from what the model marked for each fluid. Two empty points that share a face are connected. The solid between two that only share an edge or a corner is so thin that neither answer is safe, so that is inconclusive. This follows from [Rosenfeld, 1980](https://apps.dtic.mil/sti/pdfs/ADA091045.pdf), who shows that solid and empty need opposite kinds of connection.

| Result | When |
| --- | --- |
| Pass | None of what follows was found |
| Fail | A fluid certainly reaches another or the outside, can't get from its inlet to its outlet, or part of it leads nowhere: a pocket at least 3 times as long as its entrance is wide |
| Inconclusive | A way through, or a missing one, goes only over edges and corners of voxels. An opening covers anything besides one simple mouth of each channel. Two fluids meet in a recess in front of the part. A fluid reaches a space that the model marks for no fluid. A pocket is 1.75 to 3 times as long as its entrance is wide. A piece at least 3 times as long as it is wide is cut off, but is narrow beside the way through |

#### Where the outside begins

**The part decides that, not the model.** The marks come from generated code, so an opening only says where a mouth may be. From a point in it, Patina looks in 100 even directions. If at least 35 of them lead away without meeting the part, the point is outside. Beside a flat face it is 50, and in a channel next to none. On the axis of a round port that a channel ends in, the outside begins 0.3 radii behind the face, and beside its wall right at the face. A test compares this share with the exact one for a round hole.

Everything else that connects to a marked channel is the fluid's own space, whether it is marked or not. So a port, a counterbore or a bowl is searched like the channel behind it. Marked points count up to 47 directions, because the sides of a countersink see up to 42. A mark that goes on into the open air says nothing there, for its own fluid or for another.

**Then every place where that space ends has to be one simple mouth.** None is left out for being small or large.

- **A second one into the same channel, under the same opening,** is inconclusive, because Patina can't tell a leak from a second mouth. A row of separate channels can share an opening. Lead channels that are joined inside into a header first.
- **A hole that opens into the mouth itself** can look like one large mouth. But then a bridge of solid is left between the two. Patina counts the ways round something solid in the space in front of each mouth, with Euler's number for voxels ([Kong and Rosenfeld, 1989](https://doi.org/10.1016/0734-189X(89)90147-3)), and is inconclusive if there is one.
- **Two fluids that meet** fail if there is a way between them that keeps away from every place that the outside leads to, whatever the openings say. Otherwise they may only meet in front of the part, as between two flanges, in a pocket or in an inner corner. That is inconclusive.

#### What the trials found

We fixed one limit before the trials: a round hole of 2 voxels or more through a wall must never pass. The parts here were built with 0.2, 0.5 or 1 mm voxels, and most were turned and moved at random. The numbers are of the final code, on random parts that were not used to choose its limits, apart from the counterbores, which come from an independent review.

**Round holes** through walls of 2 to 8 voxels, at random places and angles, 200 of each size and wall:

| Width in voxels | Between two fluids: pass | Fail | Inconclusive | To the outside: pass | Fail | Inconclusive |
| --- | --- | --- | --- | --- | --- | --- |
| 0.5 | 188 | 2 | 10 | 190 | 0 | 10 |
| 0.75 | 168 | 1 | 31 | 171 | 2 | 27 |
| 1 | 66 | 10 | 124 | 67 | 9 | 124 |
| 1.25 | 5 | 53 | 142 | 3 | 62 | 135 |
| 1.5 | 0 | 172 | 28 | 0 | 166 | 34 |
| 1.75 | 0 | 200 | 0 | 0 | 196 | 4 |
| 2 | 0 | 200 | 0 | 0 | 200 | 0 |
| 2.5 | 0 | 200 | 0 | 0 | 198 | 2 |
| 3 | 0 | 200 | 0 | 0 | 200 | 0 |

A hole that passes here is mostly not in the exported file at all, because it falls between the points of the grid. No place is further than 0.87 voxels from a point, so every round hole of 1.75 voxels or more has points in it. A pass states that width in mm.

**Holes in ports.** Channels 6 to 9 voxels wide end in ports 12 to 26 wide: straight, stepped, square, tapered, countersunk by 82° to 120°, chamfered or round like a bowl. The holes are 2 to 16 voxels wide, in walls of 1.5 to 5 voxels, anywhere from half a voxel behind the face to the bottom of the port. In a third of them, the model marks neither the port nor its mouth, only the channel behind it:

| | Pass | Fail | Inconclusive |
| --- | --- | --- | --- |
| 140 between two marked ports | 0 | 137 | 3 |
| 70 between two that nobody marked | 0 | 0 | 70 |
| 70 of the same, with 1 voxel of solid between the hole and the face | 0 | 0 | 70 |
| 360 between two counterbores, 2 to 4 wide | 0 | 360 | 0 |
| 140 from a marked port to the outside | **7** | 35 | 98 |
| 70 from one that nobody marked | **2** | 2 | 66 |
| 360 from a counterbore to the outside, 2 to 4 wide | 0 | 23 | 337 |

**The holes that do pass join the mouth itself.** All 9 had a voxel of solid or less left between the hole and the face. So thin a bridge has gaps in the exported part. With holes this far behind the face:

| Solid between the hole and the face, in voxels | 0.5 | 1 | 1.5 | 2 | 3 |
| --- | --- | --- | --- | --- | --- |
| Holes to the outside | 42 | 70 | 70 | 70 | 70 |
| Pass | 22 | 9 | 1 | 0 | 0 |

What matters is the solid that is left, not the size of the port or how the model marked it. None of the holes that join two fluids passed. A pass gives the area of every mouth, so compare that with your drawing.

**Good parts.** None of 671 failed:

| | Pass | Fail | Inconclusive |
| --- | --- | --- | --- |
| 210 with ports of all these shapes, 70 of them not marked | 208 | 0 | 2 |
| 70 with ports on two raised blocks | 68 | 0 | 2 |
| 42 with a wall standing 12 to 24 voxels beside the ports | 41 | 0 | 1 |
| 120 with counterbores | 120 | 0 | 0 |
| 80 with two straight channels, walls of 3 to 6 voxels | 80 | 0 | 0 |
| 80 with a bent channel around another | 80 | 0 | 0 |
| 20 with two layers of ten channels between headers | 20 | 0 | 0 |
| 24 rows of six channels without headers | 23 | 0 | 1 |
| 25 with two fluids in a gyroid, walls of 3.2 voxels | 22 | 0 | 3 |

The gyroids that didn't pass have pockets of about 1.7 to 2 widths where the outer wall cuts the gyroid. Fill those in. Three of the parts with ports have a thin sliver right at the edge of a countersunk mouth, that hangs together only over corners. In 21 more parts, a wall stood on the face right beside both mouths. All were inconclusive, because the two fluids meet there. So is a slot whose pins reach its mouth: end them at least 2 voxels before it.

Those parts lie anywhere on the grid. In 576 more, every face of the mouths went exactly through its points, with channels 4 to 24 voxels wide, at 6 voxel sizes from 0.1 to 1 mm. All passed. In half of them, the model cut the channel to the part before it subtracted it. If rounding then leaves a skin without thickness over a mouth, that is inconclusive.

**Blocked channels and dead ends.** None of the blocked ones passed:

| | Pass | Fail | Inconclusive |
| --- | --- | --- | --- |
| 60 with one of ten channels blocked by a wall of 1.5 voxels, in the middle, at an end or anywhere | 0 | 36 | 24 |
| 15 with the same in the middle, 2 voxels thick | 0 | 15 | 0 |
| 100 with a skin of 1.5 voxels across the only channel | 0 | 49 | 51 |
| 60 with a skin of 2 voxels | 0 | 57 | 3 |
| 60 with a skin of 3 voxels | 0 | 60 | 0 |
| 12 with a gyroid that is blocked for one fluid | 0 | 4 | 8 |
| 24 rows of six channels without headers, one of them blocked | 0 | 18 | 6 |

A blind channel beside the way through, 10 of each length:

| Length in widths | 1, 1.5 or 2 | 2.5 | 3 | 3.5 | 4 | 4.5 | 5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Pass | 30 | 8 | 1 | 0 | 0 | 0 | 0 |
| Fail | 0 | 0 | 0 | 0 | 2 | 6 | 9 |
| Inconclusive | 0 | 2 | 9 | 10 | 8 | 4 | 1 |

The first width hardly counts, because the flow past the entrance reaches in there. That is why these need to be about a width longer than the limits above. A narrow channel that is sealed at both ends, beside a way 14 voxels wide, was inconclusive in 46 of 48 parts. The other 2 were 3 times as long as they are wide, and passed.

**Openings that are wrong or hide a hole,** 20 of each kind:

| | Pass | Fail | Inconclusive |
| --- | --- | --- | --- |
| 7 kinds that are fine: 2 voxels deep, far too deep, far too large outside, cut to the channel | 140 | 0 | 0 |
| Too small for the mouth, only inside the channel, or both at one mouth | 0 | 60 | 0 |
| Over a hole to the other fluid, in 3 ways | 0 | 60 | 0 |
| Over a hole to the outside, in 5 ways | 0 | 0 | 100 |
| Over a short channel from end to end, with a hole in it | 0 | 17 | 3 |
| The same without a hole | 0 | 0 | 20 |
| A leaking second channel beside a good one | 0 | 20 | 0 |

In 180 more, the hole was in the wide part of a funnel. None of 60 to the other fluid passed, and 3 of 120 to the outside did: about 11 voxels wide, with less than 1 voxel left to the face. In 24 rows of channels, the opening also covered a second hole into one of them. None passed.

**Parts built to confuse it,** 20 of each:

| | Pass | Fail | Inconclusive |
| --- | --- | --- | --- |
| A slit of 1 or 1.8 voxels through the wall | 0 | 40 | 0 |
| A slit of 0.5 voxels. In 20 others, 1 passed | 0 | 13 | 7 |
| A hole of 2 voxels, in shapes whose distances are 4 times too large or 1,000 times too small | 0 | 40 | 0 |
| A crack with no width, or steps that meet only at edges, on the grid | 0 | 0 | 40 |
| Holes from both fluids into a gap inside the wall | 0 | 20 | 0 |
| A hole from one fluid into such a gap | 0 | 2 | 18 |
| Only half of a channel marked, or one voxel of it | 0 | 0 | 40 |
| The same shapes without a hole, a sealed gap, or a mark up to a voxel too large or too small | 100 | 0 | 0 |
| A bubble of nearly 2 voxels in a wall of 3 to 6 | 15 | 0 | 5 |
| A mark that goes on outside the part | 20 | 0 | 0 |

A cube with 1.3 million gaps of a voxel each took 10 s. Two tanks that fill a cube of 240 voxels, with openings over a whole side, took 23 s and 1.2 GB more than the part itself.

**Time and memory.** On 4 cores of a Linux machine, a gyroid with about 11 million empty points took 26 s, and the whole process up to 2.6 GB. One with about 22 million took 45 s and up to 3.9 GB, close to the default memory limit of 4 GB. After 60 s, both checks stop and are inconclusive.

#### The thinnest wall between two fluids

**`min_fluid_wall` measures straight through the solid,** from each triangle and corner of the exported surface that one fluid touches to the nearest that another touches. A leak between two fluids fails it. It is inconclusive if there may be a hole beside a mouth, or if sealed space between any two fluids leaves less solid than the limit.

| 300 walls of 1.5 to 12 voxels, 100 of each kind | Error in voxels |
| --- | --- |
| Flat ones, between square channels | 0 |
| Between round channels side by side | 0.01 to 0.11 |
| Between round channels that cross at an angle | 0.01 to 0.1, and up to 2.2 voxels from the right place |
| Walls between ports, 1 to 3 voxels behind the face | -0.2 to 0.06 |

So a wall must be 0.15 voxels thicker than the limit to pass, and that much thinner to fail. It also needs 3 voxels to pass. A wall made exactly as thick as the limit is inconclusive at any voxel size.

**Close to a mouth, a thin wall is never a fail.** Voxels round the edge there, so between two straight ports the wall reads about 2 voxels too thin in the last voxel, up to 3 in the trials, and right again behind it. Between two countersunk mouths, it really is thinnest at the face, but the last voxel isn't seen.

| Within 3 voxels of the outside at a mouth | Result |
| --- | --- |
| One voxel or more behind it, the wall is under the limit | Inconclusive, with the number |
| Only in the last voxel, and by more than 3.5 voxels, or the wall gets thinner towards the face by more than a voxel for each step | The same |
| Only in the last voxel, by less than that | It can pass, and the pass gives the smaller number |

In 280 of the good parts above, the limit was half a voxel under the wall. With straight or tapered ports, 115 of 120 passed. With stepped or bowl-shaped ones, it was 51 of 80. With countersunk or chamfered ones it was only 2 of 80, because their walls really get thinner at the face. The rest were inconclusive, and none failed. With a limit one voxel over the wall, 1 of 280 passed, between two flat countersinks: there, a limit of up to 3.5 voxels over the wall at the face could pass.

#### What they don't cover

- **Printed metal.** Nobody has tested a printed part for this check. In a study of laser-printed 316L steel, only 11 of 23 and 18 of 23 walls about 0.2 mm thick [were tight](https://publikationen.bibliothek.kit.edu/1000151121/149375998) (Grinschek and others, 2022). Pores and cracks aren't in the file. List a leak test of the printed part under `not_covered`.
- **Holes under about 1.75 voxels,** and larger ones that leave less than 2 voxels of solid to the edge of a mouth. Smaller voxels help with both.
- **Very shallow recesses in the face.** One that is much wider than deep counts as outside. Holes and walls between two of them were still seen when they were 25 times as wide as deep, the most that we tried.
- **Short blockages.** A blocked piece up to 3.5 times as long as it is wide isn't seen. Nor is one that the fluid can flow round, as in a lattice or between cross-linked channels. Pockets with an entrance less than half as wide as the narrowest place on the way through are at most inconclusive.
- **Openings that aren't meant to be there.** A model could mark a hole as an extra channel of its own. The pass lists every mouth with its area, so look at that list.
- **Channels that no fluid names,** unless a marked fluid reaches them.
- **Pressure, flow and strength.** A wall that is tight can still be too weak.

**What a second review found.** Its reviewer built other parts, and got past the check in two ways. Marks for one fluid in the open air hid a hole from the other to the outside. A hole of 2 voxels between two shallow recesses that nobody marked passed when it lay exactly on the grid. Good parts also failed where two mouths share a half-closed space. All three are fixed, and are tests now.

**Why not the marks, or a ball.** The first version rolled a ball over the outside of the part and took what it reached in an opening for outside. In a port wider than its channel, that was the inside of the port. An independent review found that it passed walls of 0.6 mm between two ports with a limit of 2 mm, and holes of up to 14 voxels there, and failed good parts with counterbores. Its parts are in the trials and tests now.

**Why no simulated flow.** We first planned to find dead ends by solving for a flow and looking for places where nothing moves. In a trial, a good link of 72 voxels between two equal channels had only 0.00001 of the flow in them, as little as a real dead end, so no limit could tell the two apart. It was also slow: on 11 million points it hadn't finished after 100 s. Following the cross-sections of the channel instead took 1 to 2 s for each fluid.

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

The values are from Protolabs' [design guide](https://www.protolabs.com/media/bn1dvyuy/pl_3dp_dmls_design_guide_en.pdf) and [design tips](https://www.protolabs.com/resources/design-tips/how-to-design-and-manufacture-metal-3d-printed-parts/). Other printers and suppliers differ. No part has been printed to test them. There are no presets for plastic. The [print test](../examples/print-test) has pieces on both sides of each, to try on your own printer. A default only changes after a real print.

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

### Heat transfer and pressure drop

The formulas are **built** ([#73](https://github.com/nabeel-w/Patina/issues/73)), in [HeatFormulas.cs](../worker/src/Patina.Checks/Formulas/HeatFormulas.cs), which gives the source for each. Agents can run them with `estimate`, and [two checks](#pressure-drop-and-heat-transfer-of-a-part) use them with the channels that Patina measures on a part.

| Check | Formula | Applies when |
| --- | --- | --- |
| Hydraulic diameter | D = 4 A / P | Always |
| Reynolds number | Re = ρ v D / μ | Always |
| Friction factor, laminar | f = 64 / Re for a round pipe, and from 56.9 / Re for a square channel to 96 / Re for parallel plates | Re below 2,300 |
| Friction factor, turbulent | f = 1 / (1.82 log₁₀ Re − 1.64)² | Re above 10,000 and up to 5,000,000, smooth walls |
| Pressure drop | Δp = f (L / D) ρ v² / 2. For laminar flow, which loses more until it has settled, f Re = √(C² + 13.76² Re D / L), with C from the friction factor above | As the friction factor, in a straight channel more than 10 D long |
| Loss where a channel gets narrower at once | Δp = K ρ v² / 2, with K from 0.5 out of a wide space to 0 for no change, and v in the narrow part | Sharp edges, turbulent flow |
| Loss where it gets wider at once | Δp = (1 − A₁ / A₂)² ρ v² / 2, with v in the narrow part | The same |
| Laminar heat transfer, round pipe | Nu = 3.657 far along the pipe with a wall at one temperature, or 4.364 with an even heat flux, and more near its start | Re below 2,300, and more than 10 D long for the average along a pipe with a wall at one temperature. The speed no longer changes along the pipe |
| Laminar heat transfer, rectangular channel, walls at one temperature | Nu from 2.976 for a square to 7.541 for parallel plates in a long channel, and more in a short one, from [the formula below](#flow-that-is-still-settling) | Re below 2,300, Pr at least 0.1, and at least 0.005 Re Pr × D and more than 10 D long |
| The same, with an even heat flux | Nu from 3.608 to 8.235 | Re below 2,300, and at least 0.43 Re Pr × D long |
| Turbulent heat transfer | Nu = (f / 8)(Re − 1000) Pr / (1 + 12.7 √(f / 8) (Pr^⅔ − 1)) | Re above 10,000 and up to 5,000,000, Pr 0.6 to 2,000, more than 10 D long, smooth walls |
| Fin efficiency | η = tanh(mL) / (mL), m = √(2h / (k t)), or √(h P / (k A)) for any section | Thin straight fin, insulated tip, h t / (2 k) at most 0.1 |
| Effectiveness, counterflow | ε = (1 − e^(−NTU(1−Cr))) / (1 − Cr e^(−NTU(1−Cr))) | Cr < 1. For Cr = 1, ε = NTU / (1 + NTU). The formula itself has no [heat along the wall](#heat-along-the-wall), which the checks take off |
| Effectiveness, parallel flow | ε = (1 − e^(−NTU(1+Cr))) / (1 + Cr) | The same |

- **Between a Reynolds number of 2,300 and 10,000 every answer is inconclusive,** because the flow can be laminar, turbulent or change between them. Patina still shows the number for turbulent flow, marked as outside the range.
- **Turbulent heat transfer uses Gnielinski's formula.** This page used to list the older Nu = 0.023 Re⁰·⁸ Prⁿ. Our textbook calls formulas of that kind largely superseded, with errors of +25% to −40%. Gnielinski's gives more than 90% of the measurements for liquids to within 20%, and carries on down to where turbulence starts. The textbook allows it for Pr from 0.6 to 100,000, and Patina stops at 2,000.
- **The laminar numbers for a rectangular channel are read from published tables,** by the short side over the long side. Between two entries Patina draws a straight line, not over that ratio but over 4a / (1 + a)², which doesn't change when a channel is turned on its side.
- **Why the lengths.** 0.005 Re Pr × D is the shortest channel in which the authors of the formula for a [settling flow](#flow-that-is-still-settling) compared its heat. The 10 D come from the textbook's formula for turbulent flow, and we ask for them in laminar flow too, because a hole that is about as long as it is wide has no channel flow in it. The formula for an even heat flux is only for a settled flow. The temperatures then need 0.043 Re Pr × D, and Patina asks for ten times that. The checks don't use it.
- **Walls are taken to be smooth.** Printed ones aren't, and roughness raises both the pressure drop and the heat transfer of a turbulent flow, by about two times in one example in the textbook.
- **Water's properties** come from the [IAPWS equations](https://iapws.org/documents/release/LiquidWater) for liquid water at 0.1 MPa, from 0 to 100 °C.

**Pipe formulas are only rough guides for gyroid and other lattice channels.** They use the hydraulic diameter there, the result says so, and it can never pass or fail a requirement. For the pressure drop, Patina [solves the flow](simulation.md#flow-through-lattices) through the lattice instead if it can. That can't pass or fail either: two printed gyroids lost 1.7 and 3 times more pressure than calculated.

The formulas are compared with worked examples that others published, which have to be met within 1%:

| Example | Published | Patina |
| --- | --- | --- |
| Parallel flow, Lienhard 3.5 | ε 0.596, 655.6 kW | 0.5964, 656.0 kW |
| Area from the log mean difference, Lienhard 3.6 | 22.73 m² | 22.73 m² |
| Counterflow, [ME 375 lecture](http://www.csun.edu/~lcaretto/me375/09-heat%20exchangers.pdf), Northridge, 2007 | ε 0.895, 143 kW | 0.8952, 143.2 kW |
| Laminar flow at the start of a heated pipe, Lienhard 7.6 | Nu 4.27, 50.6 °C | 4.263, 50.57 °C |
| Turbulent flow in a square duct, Lienhard 7.7 | Nu 49.82, 23.3 °C | 49.82, 23.32 °C |
| Fin, Lienhard 4.8, worked out from its mL 0.8656 and tip 0.7150 | η 0.8077 | 0.8077 |
| Sudden widening, 75 to 180 mm and 200 to 400 mm, Ismail 2.4 and 2.5 | 6.42 m, 1.816 m | 6.420 m, 1.816 m |
| Sharp inlet and outlet, Ismail 2.8 and 2.9 | 0.1019 m, 0.1147 m | 0.1019 m, 0.1147 m |
| Inlet and sudden widening in one pipeline, Ismail 2.12 | 0.0518 m, 0.032 m | 0.0518 m, 0.0320 m |

Lienhard is Lienhard and Lienhard, [*A Heat Transfer Textbook*](https://ahtt.mit.edu/), 6th edition. Ismail is Ismail, Ariffin and others, [*Fluid Mechanics Vol. 2*](https://repositori.mypolycc.edu.my/bitstream/123456789/3162/1/Fluid%20Mechanics%20Vol%202.pdf), Politeknik Tuanku Syed Sirajuddin, 2022, which gives losses in metres of water. The tests also compare the effectiveness and the fins with a numerical solution, the friction in rectangular channels with the exact one (at most 0.11% off), and their Nusselt numbers with a numerical one (at most 0.5% off). **None of this says how close they are to a real part.** For that, see [measured heat exchangers](#compared-with-measured-heat-exchangers).

#### Flow that is still settling

Where a fluid enters a channel, its speed and temperature are still even across it. Until they settle, it loses more pressure and carries more heat. In short, fine channels that can be most of the length. Patina uses the formulas of Muzychka and Yovanovich, 2002: equation 43 of [Part I](http://www.mhtlab.uwaterloo.ca/pdf_papers/mhtl02-11.pdf) for the pressure drop, and equation 51 of [Part II](http://www.mhtlab.uwaterloo.ca/pdf_papers/mhtl02-12.pdf) for the heat:

> Nu = ((N⁵ + (0.6135 (F Gz)^⅓)⁵)^(m/5) + (2 p √Gz)^m)^(1/m)

Gz is Re Pr D / L, N the number for a long channel, and F a quarter of its f Re. p is 0.564 / (1 + (1.664 Pr^⅙)^4.5)^(2/9), and m is 2.27 + 1.65 Pr^⅓. For N and F, Patina uses the exact values from its tables and not the authors' fit to them, so a long channel gives the same number as before.

The authors state 10% for the pressure drop and 15% for the heat, against numerical solutions. We took those as limits before our first result, and compared both formulas with solutions of our own that use neither:

| Channel | Compared with | Limit | Off by at most |
| --- | --- | --- | --- |
| Round pipe, pressure drop | Flow followed along the pipe in small steps | 10% | 1.3% |
| Parallel plates, pressure drop | The same | 10% | 5.6% |
| Square, pressure drop | Shah and London's formula, from [arXiv 2502.07678](https://arxiv.org/pdf/2502.07678) | 10% | 3.0% |
| Parallel plates, heat, Pr 1 to 10 | Flow and temperature followed along them | 15% | 8.2% |
| Square, heat, thick oil | The temperature followed along it, with a settled speed | 15% | 7.2% |

For a round pipe, the heat still uses the textbook's formula, in which only the temperature settles. A short pipe carries a little more than that.

#### Heat along the wall

Between two fluids that flow against each other, the wall is hot at one end and cold at the other, so some heat runs back along it. In a short exchanger with a thick wall that costs several percent. [WallConduction.cs](../worker/src/Patina.Checks/WallConduction.cs) works out how much, by solving the energy balances of both fluids and the wall in 400 slices. The balances are Kroeger's of 1967, as equations 1 to 3, 11 and 12 of [Jiang and others, 2019](https://thermalscience.rs/pdfs/papers-2017/TSCI170627235J.pdf) give them. Kroeger also has a formula, but for unequal flows it only holds if one carries at most a quarter more than the other.

The limit of 0.1% was fixed before the first result:

| Case with an exact answer | Off by at most |
| --- | --- |
| Equal flows, by Kroeger's formula, from equations 6 and 7 of [arXiv 2504.03372](https://arxiv.org/pdf/2504.03372) | 0.004% |
| Any two flows, and a wall that conducts perfectly | 0.014% |

### Heat through the metal between channels

**Built** ([#247](https://github.com/nabeel-w/Patina/issues/247)), in [WallSection.cs](../worker/src/Patina.Checks/WallSection.cs). A thick wall spreads heat sideways, into the metal between neighbouring channels. Patina cuts the finished part straight across the channels of both fluids, at a quarter, half and three quarters of the length where they lie along each other. In each cut it solves how heat flows through the metal, from the edge of one fluid to the edge of the other. The outside of the part lets nothing through. The average gives the wall that counts, both for the heat through it and for the heat [back along it](#heat-along-the-wall).

The limit was fixed before the first result: **within 3%** of cases with an exact answer, as for the [sizes of channels](#measuring-channels).

| Known answer | Off by at most |
| --- | --- |
| Flat walls, by Fourier's law | below 0.001% |
| A pipe inside another, in the middle and off it (Incropera and others, *Fundamentals of Heat and Mass Transfer*, table 4.1, case 7) | 0.1% |
| Strips on both faces of a plate, from thin to thick, by elliptic functions ([DLMF 22.18](https://dlmf.nist.gov/22.18)) | 2.4% too low |

The strips are the hardest case, because all heat squeezes round their edges. The error halves whenever the samples lie twice as close. With 10 of them across the narrowest strip and plate it was 3.2%, which misses the limit, so Patina wants at least 12 across the thinnest wall and the narrowest channel. They are a quarter of a voxel apart, or more in a large part.

**On parts made of voxels** we compared 11 exchangers, turned channels and fins included. Two of them, with narrow channels far apart, were compared with the [heat solver](simulation.md) that `max_temperature` uses, on voxels half the size: 1.3% too low, with the channels opposite each other and shifted by half their distance. The other nine were compared with the same method on the sizes that they were drawn with: 0.2% to 2.2% too low.

**The sides of a channel are cooler or warmer than the wall between the fluids** ([#295](https://github.com/nabeel-w/Patina/issues/295)), and so is the side furthest away. The same cut shows by how much. Patina solves it a second time, with the heat also crossing a film of fluid on every surface. The share of the heat that is left then goes into the formulas. In a cut with over 200,000 samples it uses every second one for that, which is about 8 times as fast and changed the share by at most 0.4% in the three cuts that we compared. Steel, thin walls and fast flow make it matter: the known design for [problem 12](../bench/problems/12-parallel-flow-plate/notes.md) in 316L went from 294 to 206 W, and 203 W was worked out by hand.

For this too, the limit is 3%, fixed before the first result:

| Compared with | Largest error |
| --- | --- |
| A flat wall with a film on each side | below 0.001% |
| A pipe with a film inside and outside (Incropera and others, section 3.3.1) | 0.2% |
| Fins that are 31% to 99% as good as their root ([the formula](#heat-transfer-and-pressure-drop) from Lienhard's textbook) | 1.3% too low, for the thickest |
| The [heat solver](simulation.md) that `max_temperature` uses, on two parts made of voxels, with 2,000 to 20,000 W/(m² K) in steel and in an aluminium alloy | 0.5% too low |

Our first version missed this limit. It took the edge of the channels from the cut, where the corners of a channel 8 voxels wide come out rounded, and was 4.3% too low. So now only the share comes from the cut, and the edge is the one measured on the surface.

**Where it can't make these cuts, only the metal straight between the channels counts,** which can give far too little heat, and all of a channel's surface counts as warm as the wall, which can give up to twice too much. The result then says both. That is so for a gyroid or another lattice, for channels that turn or are more than about 11° apart, for those that lie beside each other over less than 4 voxels, where the wall is thinner than 3 voxels, for large parts with thin walls, and if it takes longer than 15 seconds.

### Pressure drop and heat transfer of a part

`requirements.yaml` can ask for `pressure_drop`, at most, of one fluid, and `heat_transfer`, at least, between two. See [how to give the flow](../packages/requirements/README.md#fluids).

**Both show a number and stay inconclusive,** until the maintainer has seen how far the formulas are from measurements ([decision 48](decisions.md)). `HeatChecks.cs` is the only place that decides it. Patina [measures the channels](#measuring-channels) on the finished part, and [HeatExchanger.cs](../worker/src/Patina.Checks/HeatExchanger.cs) does the rest:

1. It takes each fluid's properties at its average temperature. A volume flow becomes a mass flow with the density at the inlet.
2. It finds the heat transfer coefficient on both sides, and adds the resistance of the wall between them. From cuts across the channels it knows [how much less the cooler or warmer sides of a channel carry](#heat-through-the-metal-between-channels), and takes that off.
3. The effectiveness, less what runs [along the wall](#heat-along-the-wall), gives the heat and the temperatures at the outlets, and it starts again with those until they no longer change.

What the numbers leave out:

- **Bends, openings and headers,** which come on top of the pressure drop. For openings and headers the result gives [an estimate](#ports-and-headers) of its own.
- **Heat that runs along anything but the wall between the fluids,** such as covers and the ribs between channels. In a part from one block they can carry more than that wall, and so can its sides and thick metal between channels that are far apart. That makes the heat too high. We tried counting all metal that is as warm as neither fluid. For [the first exchanger below](#compared-with-measured-heat-exchangers), built in one block as in the example, the effectiveness then came out up to 11.5% too low instead of 3.6%. That misses the limit of 10%, but their part had plastic covers and other sides, so it doesn't settle which is right. The result always says that they aren't counted. It also says what the wall costs when k A / (L C) of the wall is 0.01 or more: its conductivity and section, the length, and the smaller mass flow × heat capacity. A [paper from NIST](https://trc.nist.gov/cryogenics/Papers/Heat_Transfer/2018-Heat_Transfer_Coefficient_Measurement_in_LN2_and_GN2_in_Microchannels.pdf) gives 0.01 as the usual limit.
- **Dirt on the walls, heat lost to the outside, and flow that doesn't share evenly** between the channels.
- **How warm the walls of a lattice are, or of channels that Patina can't cut across.** They are taken to be as warm as the wall between the fluids, which gives too much heat. With thick walls of a good conductor and slow flow it's little. With thin walls, a poor conductor or fast flow it can be twice too much. For straight channels that lie along each other it's [counted](#heat-through-the-metal-between-channels).
- **Viscosity that differs at the wall.** In one example in the textbook, with a wall 40 °C warmer than the water, that changes the friction by 13%.

### Ports and headers

**Built** ([#294](https://github.com/nabeel-w/Patina/issues/294)), in [PortLosses.cs](../worker/src/Patina.Checks/PortLosses.cs). A narrow port can lose far more pressure than all the channels behind it. In one plate that an agent made, the channels took 55 Pa and the ports about 1,060 Pa, where 500 Pa was allowed. So `pressure_drop` gives a second number beside the one for the channels, for showing only.

- **What it counts:** where a fluid squeezes into a narrow place it loses half of ρv²/2, and where it comes out again all of it. Patina does that for both openings, the ends of the channels, and the narrowest place in between if that is narrower still. The sizes are measured on the finished part, and v is the speed in the narrow place.
- **These are the largest values of two published formulas,** for sharp edges with much wider spaces before and after. The loss at a [sudden widening](https://repositori.mypolycc.edu.my/bitstream/123456789/3162/1/Fluid%20Mechanics%20Vol%202.pdf) is (1 − A₁/A₂)² ρv²/2, by Borda and Carnot. That at a sudden narrowing comes from [a table](https://gcp-web.sjsu.edu/people/nicole.okamoto/courses/me_115/Pipe%20Loss%20Experiment%20Procedure.pdf) of San José State University. Agents can use both with `estimate`, for a known width on both sides.
- **It can be too high:** with a hose as wide as the port nothing is lost outside the part, which halves the number for that port. Rounded edges lose less, too.
- **It can be too low:** bends and friction in ports and headers aren't in it, and a slow, laminar flow can lose more than these numbers for a turbulent one.
- **A bent tube or an open lattice whose openings are as wide as the rest counts once,** because the fluid goes in and out only once.
- **If it takes the fluid over its limit, the result says so** and names what to make wider, and an agent is told to do that. The number for the channels then no longer counts as one [without a doubt](decisions.md) (row 54). Channels that are over the limit by themselves keep their number. Nothing passes or fails by it.

Both formulas were compared with [published examples](#heat-transfer-and-pressure-drop), within 1%. [Another table](https://archive.nptel.ac.in/content/storage2/courses/112104118/lecture-14/14-7_losses_sudden_contract.htm) for the narrowing gives up to a seventh less than ours. The estimate for a whole part hasn't been compared with any measurement.

### Compared with measured heat exchangers

The formulas were compared with two exchangers that others built and measured ([#76](https://github.com/nabeel-w/Patina/issues/76)). The limits were fixed before the results of the second one. **The first meets them. The second still misses them: the pressure drop in 38 of 84 points, and the heat in 6 of 85 cases, all with slow flow.** That is with its whole plate as the wall. With the metal that `patina check` counts, 4 of 85 cases miss. Neither was 3D printed: their channels were machined. So this says nothing about the rough walls of a printed part, and the checks stay inconclusive.

| Exchanger | What is compared | Limit | Off by |
| --- | --- | --- | --- |
| 1. Dang and others, 2012 | Effectiveness, with the plastic side of each channel left out | 10% | **1.4% to 3.6% low** |
| | Pressure drop of both sides together | 20% | **10.6% to 16.6% high** |
| 2. García-Hernando and others, 2009, channels of 0.2 mm | Heat, from their overall heat transfer coefficient, with the whole plate as the wall | 15% | **5.8% low to 23.1% high.** 1 of 46 cases misses |
| | Pressure drop in the channels | 20% | **31.8% low to 32.5% high.** 11 of 32 points miss |
| 2. The same, channels of 0.1 mm | Heat, in the same way | 15% | **1.3% low to 17.8% high.** 5 of 39 cases miss |
| | Pressure drop in the channels | 20% | **38.3% low to 31.8% high.** 27 of 52 points miss |

**The formulas changed after the first comparison.** That one used formulas for a settled flow. They missed the heat of the second exchanger in 34 cases, and its pressure drop in 59 points, by up to 56%. So we added those for a [flow that is still settling](#flow-that-is-still-settling), which left 12 cases and 38 points, and then counted the [heat along the wall](#heat-along-the-wall), which left 6 cases. For both this is no longer a blind test: we chose them knowing what had gone wrong, though from the literature, and fitted nothing to the measurements. The limits stayed the same.

**1. Dang and others** ([open access](https://cdn.intechopen.com/pdfs/30769/InTech-Single_phase_heat_transfer_and_fluid_flow_phenomena_of_microchannel_heat_exchangers.pdf), chapter 11 of *Heat Exchangers - Basics Design Applications*) put 10 channels of 0.5 × 0.3 × 32 mm on each side of an aluminium sheet of 1.2 mm. Water flowed through at 0.2321 g/s, entering at 45 to 70 °C, and came back at 0.2043 g/s from 22.5 °C.

- **Patina built the part** at 0.05 mm voxels, from [the example](../examples/heat-exchanger), and measured its channels and the wall itself. They are 6 voxels deep, so in a real check the result would warn that this is too few.
- **Plastic closed their channels,** which lets hardly any heat through. Patina's part is all metal, so the comparison leaves that side of each channel out. With it, as `patina check` counts it, the effectiveness is 13% to 15% higher than they measured, which would miss the limit. That the sides of a channel are cooler or warmer costs 0.1% here, because aluminium carries heat well.
- **The two sides differ.** The hot side is 1.9% low to 3.3% high, and the cold side 19.3% to 32.2% high. The cold side alone would miss the limit.
- **We chose the limits after a first calculation with these measurements,** so this proves less than the second exchanger does. With the formulas for a settled flow, the effectiveness was 2.0% to 4.1% low, and the pressure drop 8.2% to 13.5% high, which is a little closer.
- They state 0.9% for the uncertainty of the effectiveness, and none for the pressure drop. We read the values from their figures 17 and 18, within about 0.002 for the effectiveness and 10 Pa.

**2. García-Hernando and others** ([*International Journal of Heat and Mass Transfer* 52, 5433](https://e-archivo.uc3m.es/bitstream/10016/13303/1/experimental_garciahernando_IJHMT_2009_ps.pdf)) cut square channels of 16 mm into both faces of a steel plate of 4 mm: 50 of 0.2 mm, or 100 of 0.1 mm. These are too fine for voxels, so only the formulas are compared, at the published sizes.

- **With fast flow, the heat now fits.** Above a Reynolds number of 350 on the cold side, every case is within 7%. Without the settling it was up to 26% too low.
- **`patina check` would count nearly the whole plate.** The comparison takes all 20 mm of its width as the wall, and the channels cover half of that. The plate is 18 to 38 times as thick as a channel is wide, so heat has plenty of room to spread. In a cut with their sizes, 99.1% of the plate counts at 0.2 mm and 99.6% at 0.1 mm, whether the channels of both sides are opposite or shifted, which the paper doesn't say. The sides of the channels are a little cooler or warmer than the plate, which costs 1.5% to 2% of what it lets through, and 1% to 1.1%. The heat is then 7.8% low to 22.1% high, with 1 of 46 cases missing, and 2.6% low to 16.8% high, with 3 of 39. Before those sides counted it was 6.3% low to 22.9% high, and 1.6% low to 17.6% high, with 5 of 39 missing. With only the metal straight between the channels, as before [#247](https://github.com/nabeel-w/Patina/issues/247), it was up to 42.7% low, and 78 of 85 missed.
- **With slow flow, they give too much heat.** All 6 misses are below a Reynolds number of 110 on the cold side. Heat that runs back along the thick plate is counted, and takes off up to 7.5%. We don't know the rest.
- **One side lost more pressure than the formulas say at any flow.** That is one side of the plate with channels of 0.1 mm, with hot water: our numbers are 16% to 38% too low there, and 22 of its 25 points miss.
- **No miss in the pressure drop comes with a warning.** The formulas cover all of these flows, so nothing in the result says that it could be this far off. That is one reason why the check stays inconclusive.
- **No formula could meet 20% everywhere.** The four measurements in channels of 0.2 mm differ from each other by almost 60% at the same flow, so a number within 20% of the highest can't be within 20% of the lowest. The width varied along the channels, by up to 8% at 0.2 mm and 22% at 0.1 mm.
- **What the paper doesn't give, we worked out from its figures.** The steel's conductivity, 26.6 W/(m K), follows from the resistance of the plate in figure 17. The temperatures at the inlets, about 54 and 33 °C, follow from the flows and Reynolds numbers in figures 9 and 11. They nearly cancel, because both the measured and the calculated heat use them. **The heat that the paper plots itself differs from this,** in the channels of 0.2 mm: it is about half with the slowest flow, and up to a fifth more with fast flow. Against that, our heat would be roughly twice too high with the slowest flow, and up to about 20% low with fast flow. For 0.1 mm the two mostly agree within 10%.
- They state 0.1 °C for the thermocouples, 1% for the flow and 1% of full scale for the pressure. The heat on the two sides differed by up to 15%. They call their heat transfer coefficients qualitative. They took the losses outside the channels off the measured pressure drop with formulas of their own. We read 85 cases for the heat, and a sample of 84 points for the pressure drop, within about 20 W/(m² K) and 2%. Markers that cover each other are left out. For the pressure drop, those are all the ones with slow flow in channels of 0.2 mm, and many in channels of 0.1 mm.

Shah's correlation of 1978, another formula for the pressure drop of a settling flow, does no better: about 32% low to 31% high at 0.2 mm, and 39% low to 32% high at 0.1 mm.

### Measuring channels

**Built** ([#72](https://github.com/nabeel-w/Patina/issues/72)), in `FluidChannels.cs`. It works on the finished part and the space that the [leak check](#leaks-between-fluids) followed. What a model or a building block says about its channels isn't used.

1. It looks for straight pieces that keep their section, from the way that every wall of such a piece is square to a cut across it.
2. It cuts across each piece many times, until the section moves by a voxel, or changes by more than 3% and a tenth of a voxel along its edge. That is about 6% for a square channel 12 voxels wide. In between it looks at every voxel, so that it doesn't jump over a thin plate with a hole. That gives the flow area, the length of the edge, and the length of the channel. The wetted area is the last two multiplied, and the hydraulic diameter is 4 × flow area / edge.
3. If a circle or a rectangle fits the cuts, the channel is round or rectangular. Its edge and area have to fit too, so a hexagon isn't round, and a channel with rounded corners isn't rectangular. A corner with a radius below about 2 voxels can still count as sharp, because voxels round it too. Its edge then comes out up to 7% too long in a channel 8 voxels wide, and the result can't warn of it. A channel that only twists isn't noticed either. Any other shape, such as those, a triangle or a channel with fins that end in the middle, has only a rough guide for a number.
4. Channels whose sizes are within 3% of each other count as equal. Their number and their average sizes go into the formulas.

Between two fluids it measures the wall straight through the solid from one to the other, and takes the area over which they face each other. Where the thickness differs, it uses the one thickness that would let as much heat through. Then it adds what [spreads into the metal beside the channels](#heat-through-the-metal-between-channels). The conductivity comes from the material. The two have to flow along each other, within about 25°.

We measured 320 parts with channels, turned and moved at random, against the sizes that they were drawn with. The limit of 3% was fixed before the first result:

| 40 parts each, voxels of 0.25 mm | Voxels across | Flow area | Wetted area | Hydraulic diameter |
| --- | --- | --- | --- | --- |
| Round | 12 to 24 | 0.6% low | 0.5% high | 0.3% low |
| Round | 8 to 12 | 1.4% low | 1.2% low | 0.7% low |
| Rectangular | 12 to 24 | 0.03% low | 0.5% high | 0.02% low |
| Rectangular | 8 to 12 | 0.1% low | 0.4% low | 0.1% low |
| Gaps between fins from side to side | 8 to 14 | 0.1% low | 1.2% high | 0.04% low |
| Fins that end in the middle | 8 to 14 | 0.1% high | 1.2% low | 1.4% high |
| Rectangular | 5 to 8 | 0.3% low | 0.7% low | 0.2% low |
| Round | 5 to 8 | **3.6% low** | 2.2% low | 1.8% low |

Each number is the furthest off. The number of channels and their shape were right every time. **Below 8 voxels across, the result says that the channels are too narrow to measure well.** We also measured 60 whole exchangers, each with two layers of channels, a manifold at every end, and ports: all passed the leak checks, and all sizes were within 3%.

**A gyroid is measured as a whole:** its volume and the surface that the fluid touches, headers included. The hydraulic diameter is 4 × volume / surface. We compared the 72 spaces of 36 random `GyroidCore` blocks with the functions that draw them, integrated on a grid of their own. Their cells were 4.5 to 11 mm, at 0.25 mm voxels. The volume was at most 1.1% low and the hydraulic diameter at most 3% high. The surface was up to 3.3% low, and up to 5.4% in earlier runs, because voxels round off the edges where the walls end. With 18 voxels or more across the channels, it was within 3% every time, so below that the result says that the surface can be about 5% too low.

It added 4 to 7 s to a leak check of 23 s, for 56 channels through a block of 70 × 56 × 56 mm at 0.25 mm voxels, 14 million of them, on a Linux machine with 4 processor cores. It stops after 15 s for each fluid and 15 s for the wall. Then there is no number, and the leak checks keep their answer.

When it can't be sure, the result says so:

- **No number at all** if the fluids leak or a channel is blocked, or the part couldn't be followed in time. The heat has no number either without a material, or if the fluids flow across each other.
- **Channels of different sizes side by side.** The flow doesn't share evenly between them, and only the equal ones that touch the most fluid are counted.
- **Channels one after another,** as where a fluid turns round and comes back.
- **No straight channels for most of the way,** as in a bent or tapered one or a gyroid. The sizes are then averages over the whole space, and the pressure drop and the heat are only a rough guide. A lattice that repeats along the way gets its pressure drop from a [simulated flow](simulation.md#flow-through-lattices).
- **A narrow place outside the channels,** such as a port, a header or a plate with a hole. It can lose more pressure than all the channels together, and isn't in the number. The result gives its size and how long the narrow part is. It is the least room that Patina found: a hole in a thin plate can be smaller than that. Patina looks for it by following the middle of the fluid, so it can miss one where the fluid spreads out or splits.
- **Channels for only part of the surface.** The result says how much of it isn't in them and isn't counted for the heat.

## Level 3: simulation

PicoGK's voxels can be used directly as simulation elements, which removes the meshing step where intricate lattices usually cause trouble.

**Version 1:** linear elastic stress and steady heat conduction. The solver treats each voxel as an eight-node brick and solves iteratively without storing the full matrix, which saves memory. We start on the CPU, inside the worker, and move to the GPU only if measurements show we need to.

**Built:** `patina check` simulates strength and movement, which can pass or fail, and temperature and the [stress that it causes](simulation.md#stress-from-temperature), which are always inconclusive for now. The solver interface, materials, loads and the way results guide the next design are described in [simulation](simulation.md).

It also finds [how a part shakes and buckles](simulation.md#how-a-part-shakes-and-buckles).

For the pressure drop in a lattice, it [follows the flow](simulation.md#flow-through-lattices) through one repeat. Flow through any other shape isn't simulated.

### When a simulation passes or fails

**Built** for `safety_factor`, `max_stress`, `deflection` and `stiffness` ([#218](https://github.com/nabeel-w/Patina/issues/218)). All of these have to be true, or the result is inconclusive and says why:

| Rule | Why |
| --- | --- |
| The limit is met, or missed, with 10% to spare. A stress of 91 MPa doesn't pass a limit of 100, because 10% more would be over it | Trusted stresses were at most 6% off [known answers](simulation.md#validation-cases) |
| Two voxel sizes agree within 10% | [Too few voxels](simulation.md#when-a-number-cant-be-trusted) make a stress read too low |
| The highest stress isn't beside a sharp inside corner or at the edge of what a support holds | It never settles there, and was up to [20% too low](simulation.md#compared-with-calculix) |
| The part moves by at most 10% of its longest side | The simulation assumes small movements. For a strip held at one end, the exact theory (Bisshopp and Drucker, *Large deflection of cantilever beams*, 1945) then moves 1% less, and 10% less at a third of its length |
| **For a pass only:** the highest stress anywhere on the part, sharp places included, is at least 20% below the yield strength | The simulation assumes that the part springs back. Past that it moves further than the number says. It is 20% because that is how far too low it was beside a held hole. A material without a yield strength never passes |
| **For a fail only:** the part moves by at most a quarter of its thinnest wall | A thin plate held all round gets stiffer as it moves. At a quarter of its thickness it moves 3% less than the simulation says, or 9% if its edge can turn, and at its whole thickness 24% or 41%. We solved von Kármán's equations for a round plate to find this. Such a part might still meet its limit |

**A load that counts the [stress from temperature](simulation.md#stress-from-temperature) never passes or fails yet,** whatever its number ([decision 53](decisions.md)).

**A pass says nothing about** how printed material varies, [buckling](#buckling), [repeated loads](#loads-that-repeat) or impact. The 10% covers only the simulation. For the rest, ask for a larger safety factor. A notch or a hole only a few voxels wide can also hide a higher stress than the one read, which can bend a small spot for good but hardly changes how far the part moves.

Patina doesn't build a part again with smaller voxels only for a simulation, because that takes at least 8 times as many. The result says which size to try. If another check needs smaller voxels, the simulation [keeps to the size that you asked for](simulation.md#when-another-check-needs-smaller-voxels), or to 0.25 mm if that is smaller.

### Lowest frequency

**Built** as `min_frequency` ([#261](https://github.com/nabeel-w/Patina/issues/261), [decision 57](decisions.md)). It passes if the lowest frequency at which the held part shakes by itself is at least 10% above the limit, and fails if it is at least 10% below. All of these have to be true, or the result is inconclusive and says why:

| Rule | Why |
| --- | --- |
| `requirements.yaml` says [what the part carries](../packages/requirements/README.md#what-the-part-carries), or that it carries nothing | A motor that nobody mentioned makes the real frequency lower |
| The thinnest wall is at least 6 voxels thick | With 4 the frequency was [up to 9% too high](simulation.md#how-a-part-shakes-and-buckles), and with 6 at most 5% |
| Two voxel sizes agree within 10% | As for stress |
| Every held or carrying region keeps to its limits | A region that moved or shrank is another part |

**Every result says that it takes the hold as rigid.** Screws and a wall that give a little make the real frequency lower, and so does a load that presses on the part. Patina can't know by how much, so ask for more than you need. The check says nothing about how far a part shakes, or about the frequencies above the lowest.

### Buckling

**Built** as `buckling_factor` ([#262](https://github.com/nabeel-w/Patina/issues/262), [decision 58](decisions.md)). It asks how many times a load can grow before the part suddenly bends away sideways. **It can fail, and never passes for now.**

- **It fails** if the factor is at least 10% below the limit, two voxel sizes agree within 10%, the regions keep to their limits, and the part moves by at most 10% of its longest side under the load itself.
- **It doesn't pass,** because the simulation takes the part as perfectly straight. A real one buckles earlier, and thin shells and lattices much earlier. So a number that is too low is safe to fail, and a good one isn't safe to pass.
- **Below 10 voxels through the thinnest wall** the result says that the number can be too high.

### Loads that repeat

**Built** as `fatigue_factor` ([#263](https://github.com/nabeel-w/Patina/issues/263), [decision 59](decisions.md)), and **always inconclusive for now.** It compares the highest stress of a load that comes and goes with the fatigue strength that `requirements.yaml` gives:

> 1 / factor = going up and down ÷ fatigue strength + middle ÷ yield strength

If the load goes to nothing and back (`released`), half of the stress goes up and down around the other half. If it goes as far the other way (`reversed`), all of it goes up and down around zero. This is Soderberg's line, which is more careful than Goodman's, because it uses the yield strength and not the tensile strength. The formula gives the 1.88 of [Norton's example 6-5](https://www.me.psu.edu/sommer/me360/n06_fatigue.pdf) (*Machine Design*) within 1%, with the tensile strength that the example uses.

**It never says how long a part lasts.** What is published for printed metal scatters widely with the surface and the heat treatment, and a small error in the stress is a large one in the life. So Patina ships no fatigue values of its own.

### Limits to be honest about

- **Stepped surfaces.** Voxels turn slopes into stairs, which distorts stress at the surface. Peak values there are less reliable than overall stiffness.
- **Sharp inside corners** have no finite peak stress in theory, so finer voxels keep raising the number. Patina reports these as inconclusive and suggests a fillet.
- **Thin walls** need several voxels across them. Below four, stress results are inconclusive.
- **Linear only.** No yielding, large movement, contact or impact.
- **Printed material varies** with direction, machine and heat treatment. Material values carry a source, and users can enter their own test data.

Version 1 ships a small set of common metals and plastics, with only the properties the checks need: density, stiffness, Poisson's ratio, yield strength, thermal conductivity and thermal expansion.

## Proving the checks work

Every check is tested against a known answer before release. [Tests](testing.md) lists every test file. These are the known answers:

| Case | Known answer |
| --- | --- |
| Sphere and box volume | Exact |
| Uniform stretch (patch test) | Uniform stress and strain |
| Cantilever beam | δ = F L³ / (3 E I) |
| Large plate with a small round hole | Stress at the hole's edge is 3 × the applied stress |
| Thick pressurised cylinder | Hoop stress at the bore = p (rₒ² + rᵢ²) / (rₒ² − rᵢ²) |
| Heat through a flat wall | Straight-line temperature profile |
| Warm bar that can't get longer, and one that is free | σ = E α ΔT, and no stress |
| Long cylinder with a colder inside | [Timoshenko's formula](simulation.md#validation-cases), as in Ansys VM32 |
| Heat exchangers, channels and fins | [Published examples](#heat-transfer-and-pressure-drop), within 1% |
| Known thin wall, sealed void, overhang, hole between two fluids, blocked channel | Built deliberately, and must be caught |
| Round, rectangular and finned channels | [Exact sizes](#measuring-channels), within 3% |
| Space for supports, and the time and cost of a print | [Worked out by hand](#space-for-supports), and [jobs that others timed](#time-and-cost-of-a-print). Two of five are misses |
| A scan with a known position, bump and dent | [Made for the test](#compared-with-a-scan) |
| Two measured heat exchangers | [Their experiments](#compared-with-measured-heat-exchangers). One is within its limits, and one isn't |

Stress cases must also move closer to the answer as voxels shrink, or stay within their limit. We publish the errors with each release, and compare selected parts against an established solver such as CalculiX.

## Reports

**Built**, as `patina report <version>` (#66). It writes Markdown with a picture beside it, or a PDF with `--format pdf`, for another engineer to follow and repeat.

- **It decides nothing.** It repeats the results that Patina recorded when the version was saved, and refuses a version whose results were edited since. Anyone can edit the report itself, so the project is the record.
- **What failed, is inconclusive or wasn't checked comes first,** then what no check covers, and only then everything that passed.
- **For each requirement:** its limit and where that came from, the value, the result, the method and the voxel size.
- **After that:** loads and supports, assumptions, material properties with their sources, parameters, regions, whether the requirements were approved, software versions, hashes and the command that builds the version again.
- **Material properties are recorded when a version is saved,** because the list may change later. For versions saved before that, the report says that they weren't.
- **Names and words from a model are only ever text,** so they can't look like a result of their own. A version's note is left out, because an agent can write one that does.

A PDF can't show every script, such as Chinese. It says so if a character is missing, and the Markdown has them all.
