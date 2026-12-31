# Drone arm in PA12: notes

- **Level:** Hard
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Load 14.71 N | 1.5 kgf in the request. 1 kgf = 9.80665 N by definition |
| Deflection 2 mm, safety factor, mass, size, wall | The request |
| The motor, 144 mm or more from the middle of the centre plate holes | 150 mm from the request, to the middle of the holes in the flange, so less half of its thickness. With room for a flange up to 10 mm thick, and 1 mm to spare |

### Material

| Property | Value | Source |
| --- | --- | --- |
| Density | 0.93 g/cm³ | density: EOS PA 2200 data sheet; stiffness and yield: Polymers 16 (2024) 2241 |
| Young's modulus | 1411.1 MPa | density: EOS PA 2200 data sheet; stiffness and yield: Polymers 16 (2024) 2241 |
| Yield strength | 21.4 MPa | density: EOS PA 2200 data sheet; stiffness and yield: Polymers 16 (2024) 2241 |

Copied from `pa12-sls` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and full reference. The direction each value was measured in differs between values, so check its condition there before relying on it.

## Hand check

Mass and stiffness pull against each other, so a solid bar won't do. Try a round tube 24 mm across with a 2 mm wall, 150 mm long.

- I = π (24⁴ − 20⁴) / 64 = 8,432 mm⁴
- δ = 14.71 × 150³ / (3 × 1411.1 × 8,432) = 1.39 mm, under 2 mm
- The material list notes that thinner PA12 specimens were less stiff, 1252.5 MPa at 0.8 mm. With that value δ = 1.57 mm, still under 2 mm. Shear adds a few hundredths of a millimetre.
- M = 14.71 × 150 = 2,207 N·mm, Z = I / 12 = 703 mm³, σ = 3.1 MPa, safety factor 6.8
- Volume: π (24² − 20²) / 4 × 150 = 20,735 mm³, mass 19.3 g, under 25 g

A tube works, but a thinner one, such as 22 mm across, would fall within the material's scatter, so stiffness is the tight limit. The tube needs openings at its ends, or the powder inside is trapped. The mounting ends add mass the calculation leaves out.

## Known workable design

[design.cs](design.cs). A tube 24 mm across with a 1.8 mm wall, open at both ends, with a flange and a pad for the motor.

**Measured by Patina:** 22.1 g. Every check that Patina has passes, with 0.25 mm voxels. It passed again with voxels half that size.

**By hand,** because Patina can't check strength or movement yet:

- Tube: I = π (24⁴ − 20.4⁴) / 64 = 7,785 mm⁴, so the stress is 3.3 MPa.
- Flange: 48 N on each screw, over 4.3 mm, on a strip 8.5 mm wide: 5.8 MPa, so the safety factor is 21.4 / 5.8 = **3.7**.
- Movement: 1.36 mm from the tube bending, 0.07 mm from shear and 0.13 mm from the flange tilting, so about **1.6 mm**, under 2 mm. With the lower stiffness of thin specimens, 1252.5 MPa, it is about 1.75 mm. This is the tightest limit.
