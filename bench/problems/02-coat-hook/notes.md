# Coat hook in PETG: notes

- **Level:** Easy
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Load 78.45 N | 8 kg in the request × 9.80665 m/s² (standard gravity, defined by the 3rd CGPM, 1901) |
| Safety factor, mass, size, wall, overhang | The request |

### Material

| Property | Value | Source |
| --- | --- | --- |
| Density | 1.27 g/cm³ | Prusament PETG technical data sheet, page 2 |
| Young's modulus | 1.4 GPa | Prusament PETG technical data sheet, page 2 |
| Yield strength | 30 MPa | Prusament PETG technical data sheet, page 2 |

Copied from `petg-fdm` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and full reference. The direction each value was measured in differs between values, so check its condition there before relying on it.

## Hand check

A horizontal arm with a flat underside would break the 45° overhang limit, since z is the build direction. So the arm is a square bar turned 45° on its axis, a diamond, whose faces all lie at 45°. Take a back plate 5 mm thick, 20 mm wide and 50 mm tall, and an arm of 12 mm square section reaching 35 mm from it, so the whole hook sticks out 40 mm.

- M = 78.45 × 35 = 2,746 N·mm, Z = 12³ / (6√2) = 203.6 mm³, σ = 13.5 MPa, safety factor 30 / 13.5 = 2.2
- Volume: 35 × 12² + 5 × 20 × 50 = 10,040 mm³, mass 12.8 g, under 35 g
- The diamond is 17 mm across its corners, so it fits the 20 mm width.

A plain hook passes, with a little margin on strength. The tip needs a lip so the bag doesn't slide off, which doesn't change the result.
