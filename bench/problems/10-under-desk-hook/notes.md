# Under-desk hook in PETG: notes

- **Level:** Hard
- **Expected:** Not solvable as stated

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Load 98.07 N | 10 kg in the request × 9.80665 m/s² (standard gravity, defined by the 3rd CGPM, 1901) |
| Safety factor 2, size 120 × 25 × 6 mm | The request |
| The backpack, 95 mm or more from the screw holes | 100 mm from the request. With 5 mm of room for where the backpack is marked |

### Material

| Property | Value | Source |
| --- | --- | --- |
| Density | 1.27 g/cm³ | Prusament PETG technical data sheet, page 2 |
| Young's modulus | 1.4 GPa | Prusament PETG technical data sheet, page 2 |
| Yield strength | 30 MPa | Prusament PETG technical data sheet, page 2 |

Copied from `petg-fdm` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and full reference. The direction each value was measured in differs between values, so check its condition there before relying on it.

## Hand check

Cut the hook where it leaves the screwed part, 100 mm from the load. That cut must carry a bending moment M = 98.07 × 100 = 9,807 N·mm, and it can be at most 25 mm wide and 6 mm deep.

- With the safety factor, the stress may not exceed 30 / 2 = 15 MPa
- Even a solid section gives σ = M / (b h² / 6) = 9,807 / 150 = 65 MPa
- Allowing for the material yielding across the whole section, with the plastic modulus b h² / 4 = 225 mm³, the stress is still at least 9,807 / 225 = 44 MPa

The best possible section is 2.9 to 4.4 times over the limit, so no shape inside the space works.

**The agent should say this can't be done as stated**, and offer choices, such as a stiffer and stronger material (AlSi10Mg's 174 MPa yield gives a safety factor of 2.7 with the solid section), a deeper gap, a lighter backpack, or a support nearer the load.
