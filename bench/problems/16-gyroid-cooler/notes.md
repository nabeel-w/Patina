# Gyroid oil cooler: notes

- **Level:** Hard
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| 60 × 25 × 35 mm, 80 g, 0.8 mm between oil and water | The request |

| Material property | Value |
| --- | --- |
| Density | 2.67 g/cm³ |

Copied from `alsi10mg-lpbf-as-built` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives its condition and source.

**It asks only about the shape,** because Patina has no formulas for the flow in a gyroid. So this is the one heat exchanger here in which every requirement can pass today.

## Hand check

A gyroid splits space into two halves that never meet. In a cube of one cell with a side of 1, its surface has an area of about 3.09.

- **Room:** a block of 60 × 24 × 32 mm with a rim of 2 mm and headers of 4 mm leaves 48 × 20 × 24 mm for the gyroid. Cells of about 8 mm fit six, two and a half, and three times.
- **Walls:** 1 mm thick, an eighth of a cell. That is over the 0.8 mm asked for, with 4 voxels of 0.25 mm across it.
- **Mass:** the gyroid is about 48 × 20 × 24 × 3.09 / 8 × 1 mm = 8,900 mm³ of metal. The block has 46,080 mm³ in all, so what is around the gyroid, 23,040 mm³ with its headers and ports, can add at most that much. Full, it would be 85 g. Two headers of 4 × 20 × 24 mm and two of 8 × 20 × 4 mm are empty, so it is about 72 g. This leaves out the walls that close the gyroid towards the other fluid's headers. Patina measures 73.5 g.

## Known workable design

[design.cs](design.cs). The block for a gyroid with two fluids, from the [building blocks](../../../worker/src/Patina.Sdk/GyroidCore.cs).

**Measured by Patina** at 0.25 mm voxels: a wall of 0.98 mm between oil and water at the thinnest place, no leak, 73.5 g, 60 × 24 × 32 mm. **Every requirement passes,** and again with voxels half that size.
