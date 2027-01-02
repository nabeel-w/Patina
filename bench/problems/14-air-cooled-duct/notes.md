# Air cooled duct in AlSi10Mg: notes

- **Level:** Hard
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| 1 l/min of water at 60 °C, 200 l/min of air at 25 °C | The request |
| 50 W, 120 Pa, 1 kPa, 1 mm between water and air, 100 × 60 × 25 mm, 200 g | The request |
| Minimum wall 1 mm | The user's printing service, from the request |

Water's own properties come from IAPWS, as in [verification](../../../docs/verification.md#heat-transfer-and-pressure-drop).

### Air

Dry air at 35 °C, which is between its temperature at the inlet and at the outlet, and at 101,325 Pa. Worked out with the equations of the *U.S. Standard Atmosphere, 1976*. At 15 °C they give its own values for sea level: 1.225 kg/m³, 1.7894 × 10⁻⁵ Pa s and 0.025326 W/(m K).

| Property | Equation, with T in K | Value |
| --- | --- | --- |
| Density | p / (287.053 T) | 1.146 kg/m³ |
| Heat capacity | 7/2 × 287.053 | 1,005 J/(kg K) |
| Viscosity | 1.458 × 10⁻⁶ T^1.5 / (T + 110.4) | 1.89 × 10⁻⁵ Pa s (1.884, rounded up) |
| Conductivity | 2.64638 × 10⁻³ T^1.5 / (T + 245.4 × 10^(−12/T)) | 0.0268 W/(m K) (0.02688, rounded down) |

Patina also takes this density for the flow of 200 l/min. At 25 °C air is 3% denser, so a little more flows than it counts.

### Material

| Property | Value |
| --- | --- |
| Density | 2.67 g/cm³ |
| Thermal conductivity | 124 W/(m K) |

Copied from `alsi10mg-lpbf-as-built` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and source.

## Hand check

The most that the air could take up is 0.00382 kg/s × 1,005 J/(kg K) × 35 K = 134 W, so 50 W needs an effectiveness of 37%.

Take 16 fins of 1.25 mm with gaps of 2 mm, 14 mm high and 96 mm long, over seven flat water channels.

- The formulas in [verification](../../../docs/verification.md#heat-transfer-and-pressure-drop) give 51 W/(m² K) for the air, at a Reynolds number of 1,486, and 1,449 for the water, at 1,035. Both are laminar. The air has 0.052 m² of surface.
- With all of the surface as warm as the wall, U A = 2.27 W/K, which gives 59.3 W.
- **The fins are cooler further from the water.** Their efficiency is tanh(mL) / (mL), with m = √(2h / (k t)), and L is the fin and half of the roof over a gap. That is 0.95, so 96% of the surface counts. On the water's side it is 87%. U A = 2.14 W/K, and the heat is **56.8 W**, above 50. Patina finds 56.9 W.
- **Air:** the gaps take 67 Pa. Where it goes in and out it loses at most 1.5 times ½ρv² more. At 7.0 m/s that is 42 Pa, so **109 Pa** in all, under 120.
- **Water:** the channels take 15 Pa. For the headers and two ports of 6 mm we count three times ½ρv² in a port, which is an estimate. That is 512 Pa, so **527 Pa** in all, under 1 kPa. [Patina's own](../../../docs/verification.md#ports-and-headers) is 42 Pa for the air and 550 Pa for the water.

## Known workable design

[design.cs](design.cs). An open duct with the fins above, and the water under its floor, the other way.

**Measured by Patina** at 0.25 mm voxels: a wall of 1.25 mm between water and air, no leak, 155.4 g, 98 × 57 × 21.25 mm. Every check that can pass does, and again with voxels half that size. The formulas give 56.9 W, 67 Pa and 15 Pa on the measured channels. Those stay inconclusive.
