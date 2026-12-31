# Camera arm in PA12: notes

- **Level:** Medium
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Load 17.65 N | 0.6 kg × 3 in the request × 9.80665 m/s² (standard gravity, defined by the 3rd CGPM, 1901) |
| Deflection 1 mm, safety factor, mass, size | The request |
| Minimum wall 0.8 mm | The print bureau's limit, from the request |
| The camera, 54 mm or more from the middle of the frame holes | 60 mm from the request, to the middle of the holes in the frame's plate, so less half of its thickness. With room for a plate up to 10 mm thick, and 1 mm to spare |

### Material

| Property | Value | Source |
| --- | --- | --- |
| Density | 0.93 g/cm³ | density: EOS PA 2200 data sheet; stiffness and yield: Polymers 16 (2024) 2241 |
| Young's modulus | 1411.1 MPa | density: EOS PA 2200 data sheet; stiffness and yield: Polymers 16 (2024) 2241 |
| Yield strength | 21.4 MPa | density: EOS PA 2200 data sheet; stiffness and yield: Polymers 16 (2024) 2241 |

Copied from `pa12-sls` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and full reference. The direction each value was measured in differs between values, so check its condition there before relying on it.

## Hand check

A cantilever 60 mm long, 20 mm wide and 10 mm deep, on a 30 × 30 × 4 mm mounting plate.

- M = 17.65 × 60 = 1059 N·mm, Z = 333.3 mm³, σ = 3.2 MPa, safety factor 21.4 / 3.2 = 6.7
- Tip deflection: δ = F L³ / (3 E I), with I = 20 × 10³ / 12 = 1667 mm⁴, gives 17.65 × 60³ / (3 × 1411.1 × 1667) = 0.54 mm, under 1 mm
- Volume: 30 × 30 × 4 + 60 × 20 × 10 = 15,600 mm³, mass 14.5 g, under 20 g

Stiffness, not strength, sets the size here. Beam theory slightly underestimates deflection for a beam this short, so the margin to 1 mm matters.

## Known workable design

[design.cs](design.cs). A flat arm, 20 × 10 mm, on a mounting plate with four screws, and a hole for a 1/4 inch camera screw.

**Measured by Patina:** 15.1 g. Every check that Patina has passes, with 0.25 mm voxels. It passed again with voxels half that size.

**By hand,** because Patina can't check strength or movement yet:

- Arm: 17.65 × 56 / 333 = 3.0 MPa.
- Mounting plate: 25.2 N on each screw, over 5.5 mm, on a strip 10 mm wide: 5.2 MPa, so the safety factor is 21.4 / 5.2 = **4.1**.
- Movement: 0.44 mm from the arm bending, 0.01 mm from shear and 0.11 mm from the plate tilting, so about **0.56 mm**, under 1 mm.
