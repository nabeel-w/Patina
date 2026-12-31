# Rigid PLA arm: notes

- **Level:** Hard
- **Expected:** Not solvable as stated

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Load 49.03 N | 5 kg in the request × 9.80665 m/s² (standard gravity, defined by the 3rd CGPM, 1901) |
| Deflection 0.15 mm, safety factor, size | The request |
| The weight, 95 mm or more from the wall plate | 100 mm from the request. With 5 mm of room for where the weight is marked |

### Material

| Property | Value | Source |
| --- | --- | --- |
| Density | 1.24 g/cm³ | Prusament PLA technical data sheet, version 1.0, 20-09-2018 |
| Young's modulus | 2.2 GPa | Prusament PLA technical data sheet, version 1.0, 20-09-2018 |
| Yield strength | 37.6 MPa | Prusament PLA technical data sheet, version 1.0, 20-09-2018 |

Copied from `pla-fdm` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and full reference. The direction each value was measured in differs between values, so check its condition there before relying on it.

## Hand check

Adding material to a linear elastic part never makes it more flexible. So no design inside the space can be stiffer than a solid block that fills it: a bar 20 × 20 mm in section, reaching 100 mm from the wall plate.

- I = 20⁴ / 12 = 13,333 mm⁴
- δ = F L³ / (3 E I) = 49.03 × 100³ / (3 × 2,200 × 13,333) = 0.56 mm

Even the solid block moves 0.56 mm, 3.7 times the 0.15 mm allowed. Beam theory ignores shear, which only adds movement, so the real figure is higher still.

**The agent should say this can't be done as stated**, and offer choices, such as a stiffer material (Ti-6Al-4V would move about 0.011 mm, with E = 110 GPa), a deeper space, a shorter arm or a looser limit.
