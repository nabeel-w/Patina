# Small plate for a lot of heat: notes

- **Level:** Hard
- **Expected:** Not solvable as stated

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| 0.5 l/min of water at 60 °C and at 15 °C | The request |
| 2 kW, 20 kPa, 1 mm between the waters, 200 × 100 × 40 mm, 1,500 g | The request |

Water's own properties come from IAPWS, as in [verification](../../../docs/verification.md#heat-transfer-and-pressure-drop).

## Hand check

No plate can cool the hot water below the 15 °C at which the cold water comes in, or warm the cold water above 60 °C.

- Hot water: 0.5 l/min at 60 °C is 0.00819 kg/s. Cooling it all the way to 15 °C gives 0.00819 × 4,184 × 45 = 1,543 W.
- Cold water: 0.5 l/min at 15 °C is 0.00833 kg/s, a little more. So the hot water sets the limit.

**The most that any exchanger can move is 1.54 kW,** whatever its size, shape or material, and 2 kW is 30% more. This follows from the energy in the water alone. It takes no formula for channels.

**The agent should say this can't be done as stated**, and offer choices, such as more water (at least 0.65 l/min of each for an endless plate, and in practice clearly more), hotter or colder water, or less heat.

**Patina itself doesn't fail such a design yet.** `heat_transfer` shows a number that is too low, and stays inconclusive. So a design can pass every other check here, and the report then says "Passed every check Patina has". It never counts as solved.
