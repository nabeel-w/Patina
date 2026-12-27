# Pipe hanger in 316L: notes

- **Level:** Medium
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Load 245.17 N | 25 kg in the request × 9.80665 m/s² (standard gravity, defined by the 3rd CGPM, 1901) |
| Pipe 25 mm across, centre 100 mm below the ceiling | The request |
| Safety factor 3, mass, size, wall, overhang | The request |

### Material

| Property | Value | Source |
| --- | --- | --- |
| Density | 7.97 g/cm³ | EOS StainlessSteel 316L data sheets |
| Young's modulus | 180 GPa | EOS StainlessSteel 316L data sheets |
| Yield strength | 480 MPa | EOS StainlessSteel 316L data sheets |

Copied from `316l-lpbf-as-built` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and full reference. The direction each value was measured in differs between values, so check its condition there before relying on it.

## Hand check

A ceiling plate 30 × 30 × 5 mm, a rod 8 mm across, and a loop around the pipe with a 12.5 mm inner radius, 4 mm thick and 12 mm wide. The loop's top is 100 − 16.5 = 83.5 mm below the ceiling, so the rod is 78.5 mm long, and the whole part is 116.5 mm tall, inside 130 mm.

- Rod: area 50.3 mm², stress 245.17 / 50.3 = 4.9 MPa, safety factor 98
- Loop: the rod pulls its top and the pipe pushes its bottom, like a ring loaded by two equal and opposite forces across a diameter. Roark's Formulas for Stress and Strain gives the largest bending moment, at the loads, as M = 0.318 W R = 0.318 × 245.17 × 14.5 = 1,132 N·mm, with R the mean radius.
- Loop stress: M / Z with Z = 12 × 4² / 6 = 32 mm³ gives 35.4 MPa, plus 245.17 / 2 / 48 = 2.6 MPa of tension, so 37.9 MPa and a safety factor of 12.7, above 3. The ring formula assumes a thin ring, and this one is fairly thick, so treat it as an estimate.
- Volume: 30 × 30 × 5 + 50.3 × 78.5 + π (16.5² − 12.5²) × 12 = 12,819 mm³, so the mass is 102 g, under 150 g

Strength is easy. The hard parts are the loop's inside top, which needs a pointed, teardrop shape to meet the 45° overhang limit, and keeping the mass down in a dense metal.
