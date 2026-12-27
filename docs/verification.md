# Verification

> **Status:** mostly planned. The structural [formulas](#level-2-formulas) are built as a library, but no check uses them yet. See [what works today](../README.md#what-works-today).

This is the part of Patina that has to be right. Every check runs as ordinary, tested code, and every result says how it was obtained.

## Three possible results

| Result | Meaning |
| --- | --- |
| **Pass** | The limit is met, and the answer holds when the voxel size changes |
| **Fail** | The limit is not met |
| **Inconclusive** | The check ran but its answer can't be trusted, for example because it changed too much between voxel sizes |

Simulated checks run at two voxel sizes. If the results differ by more than 10%, the check is inconclusive and Patina suggests a finer size. An inconclusive result never counts as a pass. The 10% figure is a starting point that we will tune against the validation cases.

## Level 1: geometry and printability

| Check | Method |
| --- | --- |
| Mass | Voxel volume × material density |
| Overall size | Bounding box, compared with the space allowed or the printer's build volume |
| Single body | Count disconnected pieces |
| Minimum wall | Shrink the part by half the limit, grow it back, and see what disappeared |
| Minimum gap or channel | The same test on the empty space |
| Overhang | Angle between each downward-facing surface and the build plate |
| Trapped powder | Flood the empty space from outside. Anything not reached is sealed in |

**Known issue with the wall check.** Shrinking and growing also rounds sharp corners. In our trial, a bracket with lattice walls of about 1.6 mm still lost about 2% of its volume when tested at 1 mm, which is consistent with corners and clipped lattice edges. When tested at 2 mm it lost 44%, because its lattice walls vanished. The check therefore has to look for whole features that disappear and ignore corner losses, instead of failing on any lost volume.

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
