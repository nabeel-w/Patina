# Example bracket

A shelf and a wall plate at a right angle, joined by a web filled with a light gyroid lattice. Two screws hold it to a wall. It shows parameters, building blocks, and the named regions that requirements use for loads and supports.

`patina example <folder>` makes a copy with requirements for you to approve, as the desktop app does on a first run. With those, mass, size and single body pass. The safety factor is **inconclusive,** because the lattice is too fine for the voxels: near the plates it leaves a gap of about 0.5 mm, whose two sides the simulation could join. It would need voxels of 0.157 mm or less.

[The user guide](../../docs/guide.md#2-try-an-example-without-any-ai) goes through it.
