# Parallel flow plate in 316L: notes

- **Level:** Medium
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| 0.5 l/min at 80 °C, 1 l/min at 20 °C | The request |
| 180 W, 300 Pa, 500 Pa, 1 mm between the waters, 110 × 45 × 12 mm, 250 g | The request |

Water's own properties come from IAPWS, as in [verification](../../../docs/verification.md#heat-transfer-and-pressure-drop). The sample is "mostly water", so it counts as water.

### Material

| Property | Value |
| --- | --- |
| Density | 7.97 g/cm³ |
| Thermal conductivity | 14.1 W/(m K) |

Copied from `316l-lpbf-as-built` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and source.

## Hand check

In parallel flow both waters end at nearly one temperature at best. That is 40 °C here, which would take 1.4 kW. 180 W is far from it.

Take six channels of 5.5 × 2.5 mm for each water, 90 mm long, in two layers with 1.25 mm between them.

- The formulas in [verification](../../../docs/verification.md#heat-transfer-and-pressure-drop) give 1,385 W/(m² K) for the sample, at a Reynolds number of 902, and 1,598 for the cooling water, at 728. Both are laminar.
- With all of the surface as warm as the wall, U A = 5.4 W/K. That gives 288 W by hand.
- **Heat, with cooler metal further from the wall.** Only the floor of a channel is as warm as the wall between the two waters. The rest is a fin: two side walls shared with the next channel, 1.25 mm thick, and half of the far side. Its efficiency is tanh(mL) / (mL), with m = √(2h / (k t)). **Steel carries heat badly, so this matters here:** the efficiency is only 0.47 and 0.44, and 65% and 63% of the surface counts. U A = 3.7 W/K, and the heat is **203 W**, above 180.
- Patina finds 206 W. Until [#295](https://github.com/nabeel-w/Patina/issues/295) it took all of the surface to be as warm as the wall, and gave 294 W.
- The channels take 15 Pa from the sample and 71 Pa from the cooling water. The channels aren't all of it. Each water also turns and changes speed in two headers and two ports of 7 mm. For all of that we count three times ½ρv² in a port. That is 68 and 281 Pa, so **83 and 352 Pa** in all, under 300 and 500. [Patina's own estimate](../../../docs/verification.md#ports-and-headers) adds the ends of the channels, and is 76 and 314 Pa.

## Known workable design

[design.cs](design.cs). The two layers above, with both inlets at the same end.

**Measured by Patina** at 0.25 mm voxels: a wall of 1.25 mm between the waters, no leak, 194.8 g, 109 × 42.25 × 9.25 mm. Every check that can pass does, and again with voxels half that size. The formulas give 206 W, 15 Pa and 71 Pa on the measured channels. Those stay inconclusive.

**Which way the waters flow isn't a requirement,** because no check looks at it. It is listed under `not_covered`. Patina says "in parallel flow" in how it got the heat.
