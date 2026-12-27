# Drone arm in PA12: notes

- **Level:** Hard
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Load 14.71 N | 1.5 kgf in the request. 1 kgf = 9.80665 N by definition |
| Deflection 2 mm, safety factor, mass, size, wall | The request |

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
