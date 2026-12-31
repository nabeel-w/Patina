# Motor mount in AlSi10Mg: notes

- **Level:** Medium
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Load 58.84 N | 1.2 kg × 5 in the request × 9.80665 m/s² (standard gravity, defined by the 3rd CGPM, 1901) |
| Deflection 0.2 mm, safety factor 3, mass, size, wall, overhang | The request |
| The motor, 74 mm or more from the middle of the frame holes | 80 mm from the request, to the middle of the holes in the frame plate, so less half of its thickness. With room for a plate up to 10 mm thick, and 1 mm to spare |

### Material

| Property | Value | Source |
| --- | --- | --- |
| Density | 2.67 g/cm³ | density: EOS AlSi10Mg data sheet; stiffness and yield: Renishaw AlSi10Mg-0403 data sheet |
| Young's modulus | 66 GPa | density: EOS AlSi10Mg data sheet; stiffness and yield: Renishaw AlSi10Mg-0403 data sheet |
| Yield strength | 174 MPa | density: EOS AlSi10Mg data sheet; stiffness and yield: Renishaw AlSi10Mg-0403 data sheet |

Copied from `alsi10mg-lpbf-stress-relieved` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and full reference. The direction each value was measured in differs between values, so check its condition there before relying on it.

## Hand check

A horizontal arm with a flat underside would break the 45° overhang limit, since z is the build direction. So the arm is a square bar turned 45° on its axis, a diamond, whose faces all lie at 45°. Take a plate 4 mm thick, 30 mm wide and 50 mm tall, and an arm of 12 mm square section reaching 76 mm from it.

- M = 58.84 × 76 = 4,472 N·mm, Z = 12³ / (6√2) = 203.6 mm³, σ = 22.0 MPa, safety factor 174 / 22.0 = 7.9
- I = a⁴ / 12 = 1,728 mm⁴, which is the same about any axis for a square, so δ = 58.84 × 76³ / (3 × 66,000 × 1,728) = 0.075 mm, under 0.2 mm
- Volume: 76 × 12² + 4 × 30 × 50 = 16,944 mm³, mass 45.2 g, under 80 g

A solid bar works. A ribbed or lattice-filled arm should reach the stiffness needed with less mass, which is what the benchmark is for. The request asks for a downward load only, so sideways shaking is out of scope.

## Known workable design

[design.cs](design.cs). Two plates joined by a floor and two webs, with an opening for the motor's shaft. Lighter designs should be possible.

**Measured by Patina:** 70.5 g. Every check that Patina has passes, with 0.125 mm voxels. It passed again with voxels half that size.

**By hand,** because Patina can't check strength or movement yet:

- Floor and webs: I = 11,643 mm⁴, so the stress is 6.3 MPa.
- Frame plate: 75.9 N on each screw. The upper two are 11.5 mm above the webs: on a strip 19 mm wide, 75.9 × 11.5 / (19 × 4² / 6) = 17.2 MPa, so the safety factor is 174 / 17.2 = **10.1**.
- Movement: 0.01 mm from bending and 0.03 mm from the frame plate tilting, so about **0.04 mm**, under 0.2 mm. The motor plate's own bending is left out.
