# Print test

A plate of 92 × 34 mm with 34 small pieces in steps, to find out what your printer can do. Patina's default limits are advice for metal, from one printing company, and there are none for plastic. Print this, measure it, and use limits of your own.

It **fails its checks on purpose**. The pieces lie on both sides of each limit, and Patina names exactly the ones that go past it: 13 undersides, 3 walls and 2 gaps.

| Row | From the cut corner on | Patina's default | Past it |
| --- | --- | --- | --- |
| Front, slopes | 20°, 25°, 30°, 35°, 40°, 45°, 50°, 55° and 60° to the build plate | At least 45° | The first 5 |
| Middle, bridges between two posts | 1, 1.5, 2, 2.5, 3, 4 and 6 mm long | Up to 2 mm | The last 4 |
| Back, ledges that stick out | 0.3, 0.5, 0.7, 1, 1.5 and 2 mm | Up to 0.5 mm | The last 4 |
| Back, walls | 0.3, 0.5, 0.8, 1, 1.2 and 1.5 mm thick | At least 1 mm | The first 3 |
| Back, gaps between fins | 0.2, 0.3, 0.5, 0.8, 1 and 1.5 mm wide | None. The 0.5 mm in `requirements.yaml` is made up | The first 2 |

## Print and measure it

1. Write it with `patina export 1`, or open it with `patina slice 1`. Print it flat on the plate, **without supports**, with the settings that you use for real parts.
2. Look at each piece. Write down the last one that came out well, and measure its thickness, gap or height.
3. Compare a scan of it with `patina compare-scan`, if you have a scanner.

| | Last good one | What it measured | What the next one looked like |
| --- | --- | --- | --- |
| Slope | | | |
| Bridge | | | |
| Ledge | | | |
| Wall | | | |
| Gap | | | |

Write down the printer, the material, the layer height and the date as well. The limits are then `overhang_angle`, its `bridge_mm` and `strip_mm`, `min_wall` and `min_gap` in your `requirements.yaml`. Leave some room, because one print isn't every print.

## What it doesn't tell you

- **Nobody has printed it yet,** as far as we know. If you do, please [tell us](https://github.com/nabeel-w/Patina/issues) what you found.
- **It follows no standard.** The idea of pieces in steps is common, and ISO/ASTM 52902 describes some for test parts. We haven't read that standard, so don't say that this part meets it.
- **The pieces are small.** A longer bridge next to a hot, thick part, or a tall thin wall, can come out worse.

[The user guide](../../docs/guide.md#examples-to-look-at) says how to run it. It needs voxels of 0.1 mm, and the check takes a few seconds.
