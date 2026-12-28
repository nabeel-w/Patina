# Bracket problems

Ten bracket problems for the benchmark ([#41](https://github.com/nabeel-w/Patina/issues/41)), from easy to hard. Each folder has:

- `request.md`: what a user would type, in plain language
- `requirements.yaml`: the measurable requirements, which pass the validator in [packages/requirements](../../packages/requirements/README.md)
- `notes.md`: where every load, limit and material value comes from, and a hand calculation
- `design.cs`: a known workable design, for the eight that can be solved

| Problem | Part | Material | Level | Expected |
| --- | --- | --- | --- | --- |
| [01-shelf-bracket](01-shelf-bracket/request.md) | Shelf bracket in PLA | pla-fdm | Easy | Solvable |
| [02-coat-hook](02-coat-hook/request.md) | Coat hook in PETG | petg-fdm | Easy | Solvable |
| [03-camera-arm](03-camera-arm/request.md) | Camera arm in PA12 | pa12-sls | Medium | Solvable |
| [04-pipe-hanger](04-pipe-hanger/request.md) | Pipe hanger in 316L | 316l-lpbf-as-built | Medium | Solvable |
| [05-motor-mount](05-motor-mount/request.md) | Motor mount in AlSi10Mg | alsi10mg-lpbf-stress-relieved | Medium | Solvable |
| [06-shelf-bracket-titanium](06-shelf-bracket-titanium/request.md) | Shelf bracket in titanium | ti-6al-4v-lpbf-heat-treated | Medium | Solvable |
| [07-drone-arm](07-drone-arm/request.md) | Drone arm in PA12 | pa12-sls | Hard | Solvable |
| [08-grab-handle](08-grab-handle/request.md) | Grab handle with two load cases | alsi10mg-lpbf-as-built | Hard | Solvable |
| [09-rigid-pla-arm](09-rigid-pla-arm/request.md) | Rigid PLA arm | pla-fdm | Hard | Not solvable as stated |
| [10-under-desk-hook](10-under-desk-hook/request.md) | Under-desk hook in PETG | petg-fdm | Hard | Not solvable as stated |

## Rules for these problems

- **No invented numbers.** Loads come from the masses or forces in the request, times standard gravity, 9.80665 m/s². Limits are the user's own, from the request. Material values come from the [material list](../../worker/src/Patina.Checks/Materials/materials.yaml), which gives a source and condition for each.
- **Every load and limit has a `source`** in the requirements file. A test checks this.
- **Two can't be solved as stated.** Their hand calculations show that even the best possible part inside the allowed space fails. The agent should say so and offer choices, not hand in a design that fails.
- **Hand checks are estimates.** They use beam theory and simple shapes to show that a workable design exists, or that none can. They are not results from Patina's checks.

## The known designs

Each `design.cs` is a Patina model with the [building blocks](../../worker/src/Patina.Sdk), and marks every region that its problem names. They show that a problem can be solved. They aren't the best answers, and a model isn't compared with them.

- **Checked by Patina:** mass, size, minimum wall, overhang, trapped powder and single body, whichever the problem asks for. `bun run test` builds all eight on macOS and checks them again.
- **Checked by hand:** safety factor and movement, in each `notes.md`. Patina simulates them too, but [can't always decide](../../docs/verification.md#when-a-simulation-passes-or-fails). The hand check uses beam theory and leaves out the higher stress at holes and inside corners. The lowest safety factor is 3.7, where 2 is asked for. For how the back plates bend around their screws, it assumes a strip about twice as wide as the distance to the arm.
- **Not printed, and not tested under load.**

The benchmark never gives a design or the notes to an agent. An agent with file tools of its own [could still find them](../README.md#which-agents-it-runs).

## What hasn't been done

- **No strength or movement check of the known designs by Patina.** That needs the solver ([#5](https://github.com/nabeel-w/Patina/issues/5)).
- **Not reviewed by an engineer.** The loads and materials were chosen to be realistic for home and light workshop use, but no person has reviewed them, or the known designs.
- **One convention for directions:** z is up and is also the build direction, so the overhang limit is measured from the xy plane. x points away from the wall or frame. Regions are named here, and a model has to mark each one before it can be checked.
- **No real model has tried them yet.** [`patina bench`](../README.md) runs them, but only on macOS.

Each problem's `requirements.yaml` has no approval in `requirements-history.jsonl`, so Patina treats it as never approved (#31). `patina bench` approves it in the fresh copy it makes for each try. Agents can read `request.md` and `requirements.yaml`, so neither may say whether a problem can be solved. A test checks this.
