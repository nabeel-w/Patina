# @patina/optimiser

Looks for the design with the lowest objective that keeps to its limits, or for the best trade-offs between two objectives over several shapes, by trying designs ([#78](https://github.com/nabeel-w/Patina/issues/78)). [docs/simulation.md](../../docs/simulation.md#the-optimiser) describes what it does for a user, and how close it gets.

**Status:** built, and used by `patina optimise` ([optimise.ts](../core/src/optimise.ts)) and `patina explore` ([explore.ts](../core/src/explore.ts)). How close the second gets is under [comparing shapes](../../docs/simulation.md#comparing-shapes).

| File | What it does |
| --- | --- |
| `space.ts` | The sizes, their limits, and the grid of values that may be tried |
| `search.ts` | The search: rounds of moves around the best design, shorter each time, then again from somewhere else |
| `front.ts` | Two objectives: runs the search for the best of each and for limits in between, with the shapes taking turns |
| `guess.ts` | Guesses from the designs that were tried which one is worth trying next |

- **It knows nothing about parts, files or results.** It gets a function that measures a design, and gives back what it tried.
- **It is repeatable.** The same seed and the same answers give the same designs in the same order, and a longer run begins with those of a shorter one. A run that was stopped goes on that way: `patina optimise` answers from its journal what it already knows.
- **It never ends beside a better design that is one step away.** Before it leaves a design, it tries each size one step smaller and larger, unless its trials run out or the steps are too small to matter.
- **A design that can't be measured** is one of the answers. It is never called good.
