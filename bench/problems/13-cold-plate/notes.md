# Cold plate for a power chip: notes

- **Level:** Medium
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| 150 W, 40 × 40 mm, 45 °C | The request |
| 2 l/min of water at 25 °C, 2 kPa | The request |
| Size 60 × 50 × 10 mm, 45 g | The request |
| Minimum wall 1 mm | The user's printing service, from the request |

Water's own properties come from IAPWS, as in [verification](../../../docs/verification.md#heat-transfer-and-pressure-drop).

### Material

| Property | Value |
| --- | --- |
| Density | 2.67 g/cm³ |
| Thermal conductivity | 168 W/(m K) |

Copied from `alsi10mg-lpbf-stress-relieved` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and source.

**The temperature of the face isn't a requirement in the file,** although it is what the user cares about most. `max_temperature` needs to know how well the water cools, and that depends on the channels that the model chooses. `heat_transfer` needs a second fluid. So it is listed under `not_covered`, and checked by hand here.

## Hand check

Take twelve channels of 2.25 × 4 mm under the chip, 40 mm long, with 2 mm of metal over them.

- **Water:** it warms by 150 W / (0.0332 kg/s × 4,181 J/(kg K)) = 1.1 K.
- **From the metal to the water:** the Reynolds number is 996. The channels are too short for Patina's formula, which needs 87 mm at this speed. At 87 mm it gives 1,969 W/(m² K), and a shorter channel is better on average, so that is on the safe side. The walls between the channels are fins of 1.25 mm. They and half of the far side are 5.1 mm long, with an efficiency of 0.86. All twelve channels then carry 10.5 W/K, so the metal is 14.3 K warmer than the water.
- **Through the metal over the channels:** 150 W × 2 mm / (168 W/(m K) × 1,600 mm²) = 1.1 K.
- **The face** is at most about 25 + 1.1 + 14.3 + 1.1 = **41.5 °C**, under 45. This takes the chip to heat its face evenly.
- **Pressure:** the channels take 87 Pa. The water also turns and changes speed in two headers and two ports of 7 mm. For all of that we count three times ½ρv² in a port, which is an estimate. At 0.87 m/s that is 1,122 Pa, so **1.2 kPa** in all, under 2. [Patina's own](../../../docs/verification.md#ports-and-headers) adds the ends of the channels, and is 1,203 Pa. With ports of 6 mm it would be over.

## Known workable design

[design.cs](design.cs). The channels above, with the chip on top and both hoses below.

**Measured by Patina** at 0.25 mm voxels: no leak and no blocked channel, 32.1 g, 57 × 43.75 × 7.5 mm. Every check that can pass does, and again with voxels half that size. The formulas give 87 Pa on the measured channels, which stays inconclusive.
