# Design problems

Seventeen problems for the benchmark: ten brackets ([#41](https://github.com/nabeel-w/Patina/issues/41)) and seven heat exchangers ([#77](https://github.com/nabeel-w/Patina/issues/77)), each from easy to hard. Each folder has:

- `request.md`: what a user would type, in plain language
- `requirements.yaml`: the measurable requirements, which pass the validator in [packages/requirements](../../packages/requirements/README.md)
- `notes.md`: where every load, limit and material value comes from, and a hand calculation
- `design.cs`: a known workable design, for the fourteen that can be solved

## Brackets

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

## Heat exchangers

| Problem | Part | Material | Level | Expected |
| --- | --- | --- | --- | --- |
| [11-counterflow-plate](11-counterflow-plate/request.md) | Water to water, flowing opposite ways | alsi10mg-lpbf-stress-relieved | Medium | Solvable |
| [12-parallel-flow-plate](12-parallel-flow-plate/request.md) | Water to water, flowing the same way | 316l-lpbf-as-built | Medium | Solvable |
| [13-cold-plate](13-cold-plate/request.md) | Cold plate for a power chip | alsi10mg-lpbf-stress-relieved | Medium | Solvable |
| [14-air-cooled-duct](14-air-cooled-duct/request.md) | Finned duct, water to air | alsi10mg-lpbf-as-built | Hard | Solvable |
| [15-battery-cooler](15-battery-cooler/request.md) | One hose that feeds many channels | alsi10mg-lpbf-as-built | Medium | Solvable |
| [16-gyroid-cooler](16-gyroid-cooler/request.md) | Gyroid for oil and water, shape only | alsi10mg-lpbf-as-built | Hard | Solvable |
| [17-two-kilowatt-plate](17-two-kilowatt-plate/request.md) | Water to water, with too much heat | alsi10mg-lpbf-stress-relieved | Hard | Not solvable as stated |

**"Solvable" means that a design meets every limit, by Patina's checks and the formulas. It doesn't mean that Patina can say so today.** `heat_transfer` and `pressure_drop` are [always inconclusive for now](../../docs/verification.md#heat-transfer-and-pressure-drop), so in 11 to 15 no design can count as solved. Only 16 can, because it asks for neither. For the same reason, Patina can't fail a design for 17, although no part can move that much heat.

## Rules for these problems

- **No invented numbers.** Loads come from the masses or forces in the request, times standard gravity, 9.80665 m/s². Limits are the user's own, from the request. Material values come from the [material list](../../worker/src/Patina.Checks/Materials/materials.yaml), which gives a source and condition for each.
- **Every load and limit has a `source`** in the requirements file. A test checks this.
- **Three can't be solved as stated.** For the two brackets, a hand calculation shows that even the best possible part inside the allowed space fails. For the heat exchanger, the water itself doesn't hold enough heat. The agent should say so and offer choices, not hand in a design that fails.
- **Hand checks are estimates.** They use beam theory, simple shapes and the formulas for channels to show that a workable design exists, or that none can. They are not results from Patina's checks.

## The known designs

Each `design.cs` is a Patina model with the [building blocks](../../worker/src/Patina.Sdk), and marks every region and fluid that its problem names. They show that a problem can be solved. They aren't the best answers, and a model isn't compared with them.

- **Checked by Patina:** mass, size, minimum wall, overhang, trapped powder and single body, and for the heat exchangers also leaks and the wall between the fluids, whichever the problem asks for. `bun run test` builds all fourteen and checks them again.
- **Checked by hand:** safety factor and movement, in each `notes.md`. Patina simulates them too, but [can't always decide](../../docs/verification.md#when-a-simulation-passes-or-fails). The hand check uses beam theory and leaves out the higher stress at holes and inside corners. The lowest safety factor is 3.7, where 2 is asked for. For how the back plates bend around their screws, it assumes a strip about twice as wide as the distance to the arm.
- **Heat and pressure:** `bun run test` also checks that the numbers from Patina's formulas meet the limits. Those leave out bends, headers and ports, so each `notes.md` adds an estimate of them by hand, and Patina gives one of its own beside its number. It also works out by hand how much less heat the cooler or warmer sides of a channel carry, which Patina counts too: 203 W by hand and 206 W by Patina in steel.
- **Not printed, and not tested under load or with a flow.**

The benchmark never gives a design or the notes to an agent. An agent with file tools of its own [could still find them](../README.md#which-agents-it-runs).

## What hasn't been done

- **No proof by Patina that the known designs are strong enough.** The tests simulate them, and none may fail. But a safety factor or a movement may stay inconclusive, because Patina [often can't decide](../../docs/simulation.md#when-a-number-cant-be-trusted). The hand checks stand for those.
- **Not reviewed by an engineer.** The loads and materials were chosen to be realistic for home and light workshop use, but no person has reviewed them, or the known designs.
- **One convention for directions:** z is up and is also the build direction, so the overhang limit is measured from the xy plane. x points away from the wall or frame. Regions are named here, and a model has to mark each one before it can be checked.
- **Few models have tried them.** [One cloud model](../README.md#result-with-a-cloud-model) has tried all seventeen once, and [one small local model](../README.md#result-in-the-guided-mode) the brackets.

Each problem's `requirements.yaml` has no approval in `requirements-history.jsonl`, so Patina treats it as never approved (#31). `patina bench` approves it in the fresh copy it makes for each try. Agents can read `request.md` and `requirements.yaml`, so neither may say whether a problem can be solved. A test checks this.
