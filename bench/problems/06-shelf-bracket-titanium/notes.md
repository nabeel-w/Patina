# Shelf bracket in titanium: notes

- **Level:** Medium
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Load 500 N, mass 120 g, safety factor 2, wall 1.5 mm, overhang 45° | The request, which matches the example in [architecture](../../../docs/architecture.md#projects-on-disk) |
| Size 60 × 40 × 60 mm | The request, which matches the example model in [architecture](../../../docs/architecture.md#a-patina-model) |

### Material

| Property | Value | Source |
| --- | --- | --- |
| Density | 4.41 g/cm³ | EOS Titanium Ti64 400W material data sheet, 07.2022 |
| Young's modulus | 110 GPa | EOS Titanium Ti64 400W material data sheet, 07.2022 |
| Yield strength | 860 MPa (stated minimum) | EOS Titanium Ti64 400W material data sheet, 07.2022 |

Copied from `ti-6al-4v-lpbf-heat-treated` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and full reference. The direction each value was measured in differs between values, so check its condition there before relying on it.

## Hand check

A horizontal arm with a flat underside would break the 45° overhang limit, since z is the build direction. So the arm is a square bar turned 45° on its axis, a diamond, whose faces all lie at 45°. Take a back plate 4 mm thick, 40 mm wide and 60 mm tall, and an arm of 10 mm square section reaching 56 mm from it, with the load at its tip.

- M = 500 × 56 = 28,000 N·mm, Z = 10³ / (6√2) = 117.9 mm³, σ = 238 MPa, safety factor 860 / 238 = 3.6
- Volume: 56 × 10² + 4 × 40 × 60 = 15,200 mm³, mass 67.0 g, under 120 g

The yield strength is the data sheet's stated minimum, not the typical value, so this is on the safe side.
