# Shelf bracket in PLA: notes

- **Level:** Easy
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Load 49.03 N | 5 kg in the request × 9.80665 m/s² (standard gravity, defined by the 3rd CGPM, 1901) |
| Safety factor 2, mass 40 g, size 60 × 30 × 60 mm | The request |
| Minimum wall 1.2 mm, overhang 45° | The user's printer, from the request |

### Material

| Property | Value | Source |
| --- | --- | --- |
| Density | 1.24 g/cm³ | Prusament PLA technical data sheet, version 1.0, 20-09-2018 |
| Young's modulus | 2.2 GPa | Prusament PLA technical data sheet, version 1.0, 20-09-2018 |
| Yield strength | 37.6 MPa | Prusament PLA technical data sheet, version 1.0, 20-09-2018 |

Copied from `pla-fdm` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and full reference. The direction each value was measured in differs between values, so check its condition there before relying on it.

## Hand check

A horizontal arm with a flat underside would break the 45° overhang limit, since z is the build direction. So the arm is a square bar turned 45° on its axis, a diamond, whose faces all lie at 45°. Take a back plate 5 mm thick, 30 mm wide and 60 mm tall, and an arm of 12 mm square section reaching 55 mm from it, with the whole load at its tip, which is the worst place.

- Bending moment at the root: M = F L = 49.03 × 55 = 2,697 N·mm
- Section modulus of a square about its diagonal: Z = a³ / (6√2) = 12³ / 8.485 = 203.6 mm³
- Stress: σ = M / Z = 13.2 MPa, so the safety factor is 37.6 / 13.2 = 2.8, above 2
- Volume: 55 × 12² + 5 × 30 × 60 = 16,920 mm³, so the mass is 16.92 cm³ × 1.24 g/cm³ = 21.0 g, under 40 g
- The diamond is 17 mm across its corners, so it fits the 30 mm width.

A simple bracket meets every limit with room to spare. This uses beam theory and ignores the corner, where a fillet will be needed.

## Known workable design

[design.cs](design.cs). A back plate with a wedge under the shelf, and four screws at two heights.

**Measured by Patina:** 26.2 g. Every check that Patina has passes, with 0.125 mm voxels. It passed again with voxels half that size.

**By hand,** because Patina can't check strength or movement yet:

- Wedge: the bending stress is highest about 8 mm from its end, where it is 10 mm deep. With the whole load at the end, 6 × 49.03 × 4 / (10 × 9.96²) = 1.2 MPa.
- Back plate: the load tips the bracket with 49.03 × 46 = 2,255 N·mm. Screws 34 mm apart in height hold that with 66 N, or 33 N each. A strip of plate 10 mm wide carries it over the 5 mm from the screw to the wedge: 33.2 × 5 / (10 × 5² / 6) = 4.0 MPa, so the safety factor is 37.6 / 4.0 = **9.4**.
