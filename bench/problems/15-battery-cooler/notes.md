# Battery cooler with one hose in and one out: notes

- **Level:** Medium
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| 2 l/min of water at 20 °C, 1.5 kPa | The request |
| Size 70 × 95 × 15 mm, 180 g | The request |
| Minimum wall 1 mm | The user's printing service, from the request |

Water's own properties come from IAPWS, as in [verification](../../../docs/verification.md#heat-transfer-and-pressure-drop).

### Material

| Property | Value |
| --- | --- |
| Density | 2.67 g/cm³ |
| Thermal conductivity | 124 W/(m K) |

Copied from `alsi10mg-lpbf-as-built` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and source.

**No check looks at how evenly the water spreads,** at the number of channels or at the side with the hoses. All three are listed under `not_covered`.

## Hand check

Water spreads evenly if the channels resist it much more than the space that feeds them does. Take 16 channels of 2 × 2 mm, 40 mm long, between two spaces of 10 × 10 mm.

- **Channels:** the water flows at 0.52 m/s. The formulas in [verification](../../../docs/verification.md#heat-transfer-and-pressure-drop) give 298 Pa.
- **Spaces:** where all of the water flows along one, it does so at 0.33 m/s, and ½ρv² is 55 Pa. The pressure along a space can't change by much more than that. With both hoses on the same side, it rises along both spaces in the same direction, so part of it cancels.
- **How even it is:** if none of it cancelled, the pressure over a channel would differ by 55 Pa of 298, or 19%. The loss grows a little faster than the flow, so the flow would differ by at most about 16% from the first channel to the last, or **8% to each side of the average**. This is an estimate. It leaves out friction along the spaces, and the jet from the hose.
- **Pressure:** for the spaces and two ports of 8 mm we count three times ½ρv² in a port, also an estimate. At 0.66 m/s that is 658 Pa, so about **1 kPa** in all, under 1.5. [Patina's own](../../../docs/verification.md#ports-and-headers) adds the ends of the channels, and is 874 Pa.

## Known workable design

[design.cs](design.cs). The channels and spaces above, with both hoses at the same narrow side.

**Measured by Patina** at 0.25 mm voxels: no leak and no blocked channel, 139.8 g, 63 × 88 × 13 mm. Every check that can pass does, and again with voxels half that size. The formulas give 298 Pa on the measured channels, which stays inconclusive.
