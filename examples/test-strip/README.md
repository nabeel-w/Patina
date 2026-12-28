# Test strip

A strip of 100 × 10 × 5 mm in titanium, held at one end and pressed at the other with 20 N, like a small diving board. It is simple enough to work out by hand, so you can compare Patina's simulation with a formula.

| | How far the end moves |
| --- | --- |
| By hand, F L³ / (3 E I) with I = w t³ / 12 and E = 110 GPa | 0.582 mm |
| Patina, at 0.25 mm voxels | 0.584 mm |

- **The movement passes** its limit of 1 mm.
- **The safety factor is inconclusive,** although it reads 24. The stress is highest right where the strip is held. The simulation holds that end perfectly still, which no real clamp does, so the number there can't be trusted. No thicker strip would settle it.

Things to try: halve the force in `requirements.yaml`, and the movement halves. Make the strip thinner with `--param Thickness=4`, and it moves almost twice as far, because the thickness counts three times over. At 1.14 mm that is over the limit, but Patina calls it inconclusive, because it moves so far that the simulation is no longer sure.

[The user guide](../../docs/guide.md#three-examples-to-look-at) says how to run it. The load and limits are made up for the example.
