# Light block

A spacer block with a solid rim and a gyroid inside, which is a wavy wall that leaves open channels. It shows how much weight a lattice saves, and two checks for metal printing: the thinnest wall and trapped powder.

At 0.25 mm voxels it weighs 61.5 g, where a solid block of the same size would weigh about 97 g. Every requirement passes, but **nothing here checks strength,** because the example has no load.

Things to try:

- Make the gyroid's cells 6 mm, its walls 1.6 mm and the rim 4 mm. The block then weighs 84 g, and the mass fails.
- Read what is under `not_covered`. The channels are open, so the trapped powder check passes, but it can't tell whether powder really comes out.

[The user guide](../../docs/guide.md#three-examples-to-look-at) says how to run it. The limits are made up for the example.
