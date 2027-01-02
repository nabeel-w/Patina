# Counterflow plate in AlSi10Mg: notes

- **Level:** Medium
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| 1 l/min of water at 60 °C and at 15 °C | The request |
| 240 W, 500 Pa, 1 mm between the waters, 100 × 40 × 12 mm, 80 g | The request |
| Minimum wall 1 mm | The user's printing service, from the request |

Water's own properties come from IAPWS, as in [verification](../../../docs/verification.md#heat-transfer-and-pressure-drop).

### Material

| Property | Value |
| --- | --- |
| Density | 2.67 g/cm³ |
| Thermal conductivity | 168 W/(m K) |

Copied from `alsi10mg-lpbf-stress-relieved` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and source.

## Hand check

The most heat that could go across is what cools the warm water to 15 °C: 0.0164 kg/s × 4,184 J/(kg K) × 45 K = 3.1 kW. 240 W is 8% of that, so a small plate can do it.

Take eight channels of 3 × 3 mm for each water, 78 mm long, in two layers with 1.25 mm between them.

- The formulas in [verification](../../../docs/verification.md#heat-transfer-and-pressure-drop) give 1,955 W/(m² K) for the warm water, at a Reynolds number of 1,420, and 1,752 for the cold one, at 642. Both are laminar.
- With all of the surface as warm as the wall, U A = 6.7 W/K, which gives 277 W.
- **Heat, with cooler metal further from the wall.** Only the floor of a channel is as warm as the wall between the two waters. The rest is a fin: two side walls shared with the next channel, 1.25 mm thick, and half of the far side. Its efficiency is tanh(mL) / (mL), with m = √(2h / (k t)). That is 0.89 and 0.90 here, so 92% and 93% of the surface counts. U A = 6.2 W/K, and the heat is **257 W**, above 240. Patina finds 258 W.
- The channels take 97 Pa from the cold water, and 56 Pa from the warm one. The channels aren't all of it. Each water also turns and changes speed in two headers and two ports of 7 mm. For all of that we count three times ½ρv² in a port. At 0.43 m/s that is 281 Pa, so **378 Pa** in all, under 500. [Patina's own estimate](../../../docs/verification.md#ports-and-headers) adds the ends of the channels, and is 324 Pa.

## Known workable design

[design.cs](design.cs). The two layers above, with the ports for the warm water at the top and those for the cold water at the bottom.

**Measured by Patina** at 0.25 mm voxels: a wall of 1.25 mm between the waters, no leak, 56.1 g, 97 × 35.75 × 10.25 mm. Every check that can pass does, and again with voxels half that size. The formulas give 258 W, 56 Pa and 97 Pa on the measured channels. Those stay inconclusive.
