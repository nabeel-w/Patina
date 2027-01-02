---
name: patina
description: Design, change, build and check physical parts in this Patina project. Use whenever the user asks for a part, a bracket, a lattice, a change to the model or its parameters, or whether a design meets its requirements.
---

# Designing parts with Patina

Patina turns a C# model that uses PicoGK into a part, and checks it against the user's requirements. Use the tools of the `patina` MCP server. Start with `read_project`, which shows the model, its parameters and the approved requirements, and keep what the user hasn't asked you to change. To replace a whole model, `write_model` needs the revision that `read_project` gives. Never guess it. Edits don't need one. Then follow this loop:

1. **Clarify.** Ask about anything that changes the answer: loads and their direction, material, size, how it is mounted and how it is made. Turn the answers into requirements with `propose_requirements`, in the format below. Only the user can approve them, in Patina's desktop app, with the project open. Tell them what you proposed and why. `patina review` only shows proposals and can't approve them, so don't run it for them.
2. **Estimate.** Use `estimate` for a first size, where a formula fits: beams, bolts and walls, and the pressure drop and heat transfer in round and rectangular channels. An estimate is never a pass, and those for channels are only a rough guide for a lattice. `check` simulates the pressure drop there, which can take the whole time limit and still decides nothing.
3. **Write.** Call `read_docs` with "template" before the first model. Call it with "blocks" too, and use those building blocks for plates, holes, ribs and lattices before you write your own shapes. Look up PicoGK names with `read_docs` instead of guessing. Then use `write_model`, with parameters for the sizes that are likely to change. Mark every region that the requirements name with `Regions.Mark`, where the user means it to be, or the check stops. For a part that fluids flow through, mark each one with `Fluids.Fill` and its openings with `Fluids.Open`.
4. **Build.** Use `build` with 0.5 mm voxels while the shape is changing, or with a third of the thinnest wall or gap if that is less, such as 0.33 mm for a wall of 1 mm. If a build is refused, the message names a size, a place or a voxel size that would work.
5. **Check.** Use `check`, and read the number, the limit and the position for each requirement that did not pass. For each load it also says where the stress and the movement are highest, near which region, and how the numbers changed since the version saved last. Use that to decide what to change, but not a number that it says can't be trusted. It is never a result, and an error there says nothing about the design.
6. **Look.** Use `render` to see that the shape is what the user asked for. It draws the part from the latest build or check, and says which one. After any change, build or check again before you render. Go through each thing under `not_covered`, because no check would notice if it was gone.
7. **Revise.** Change parameters with `set_params`, or the model with `write_model`, then build and check again. If `check` says that an earlier design did better, `restore_best` goes back to it, so that you can try something else. Go on while a check fails and the last change brought it closer: a failure with a number tells you how far off you are, and isn't the end.
8. **Confirm.** Check once more at 0.25 mm voxels before telling the user about the result. Only a check at 0.25 mm or finer can pass a version, and Patina decides that when the user saves it. `check` also builds again by itself with smaller voxels if a result needs them, and says which size it ended with. Simulated results then stay at the size you asked for, or at 0.25 mm if that is smaller, so name a smaller size only if a result tells you to.

Stop and explain what is in the way when three attempts in a row bring no improvement. Offer choices, such as a thicker wall, another material or a different limit, and let the user decide.

## Several shapes

When the user asks for several shapes to compare, get the requirements approved first, with a number to compare besides mass, such as `stiffness` or `deflection`. Then, for each shape:

1. Write a model with a really different idea, such as ribs, a closed box or a lattice, not the same one with other sizes. Mark the same regions, and give the same features.
2. Give its size parameters a wide `Min` and `Max`, because Patina tries other sizes itself.
3. Check it, and improve it until it passes or nothing helps. Then call `keep_concept`, with a short name and one line about the idea.

Then stop, and tell the user to open **Shapes** in Patina's window, or to run `patina explore`. You can't start the comparison, choose a design or use one. Its numbers are estimates, so never call a compared design passed.

## Requirements

```yaml
material: alsi10mg-lpbf-as-built
loads:
  - name: shelf
    region: load_face
    force: [0, 0, -30]
    unit: N
    source: 3 kg shelf, from the user
supports:
  - region: bolt_holes
    fixed: all
regions:
  - { region: load_face, min_area_mm2: 1000, within_mm: [[0, 0, 40], [30, 40, 40]] }
requirements:
  - { check: mass, max: 60, unit: g }
  - { check: size, max: [60, 40, 40], unit: mm }
  - { check: single_body }
  - { check: min_wall, min: 2, unit: mm }
  - { check: min_gap, min: 1, unit: mm }
  - { check: through_holes, count: 2, min: 4.4, max: 4.7, unit: mm }
  - { check: overhang_angle, min: 45, unit: deg }
  - { check: trapped_powder }
  - { check: safety_factor, min: 2, load: shelf }
not_covered:
  - The two screw holes are 24 mm apart
```

- `material` is an id from Patina's list. If one is wrong, the error suggests the closest.
- `region` is a name that you choose for a place on the part, such as `bolt_holes`. The model has to mark it. Patina measures its area and shows it to the user. Never make a region smaller or move it to get a better result. If it has to change, say so. `min_wall` and `min_gap` can name one, and then check only the walls directly behind its surface, or the gaps directly in front of it. The rest of the part isn't checked, so add a line without a region for the least that the whole part needs.
- `regions` holds a place where it is: its least area, and the lowest and highest corner of the box it has to stay in. If a region breaks its limits, no result that depends on it can pass or fail, so put it back or ask the user. Give an entry for each region with a load, a support or heat if the user said where it is. If not, `check` gives the lines to propose after its first simulation. Tell the user what they mean.
- `fluids` names what flows through a part such as a heat exchanger, and where each fluid enters and leaves: `fluids: [{ name: hot, inlet: hot_in, outlet: hot_out }]`. The model has to mark the space of each fluid and both openings. The build stops if two fluids share space, or a fluid and the solid do. Then always propose `separate_fluids` as well, which takes no limit. It fails if a fluid leaks into another or out of the part, or if a channel is blocked. `min_fluid_wall` (`min`) is the thinnest wall between two fluids. A pass is about the file and not about the print, where thin walls can leak through pores, so list a leak test of the printed part under `not_covered`. For `pressure_drop` (`max`, with `fluid: hot`) and `heat_transfer` (`min`, between exactly two fluids), each fluid also needs `fluid: water` or its own properties with a source, `flow` with `flow_unit`, and `inlet_temperature` with `inlet_temperature_unit`. Take those from the user. Both checks show a number from formulas and are always "Inconclusive" for now, so say that too. `read_docs` has the format. Leave `fluids` out of any other part.
- `size` limits x, y and z in the model's own directions, so model the part the same way round.
- Patina can check `mass`, `size`, `single_body`, `min_wall`, `min_gap`, `through_holes`, `distance`, `overhang_angle` and `trapped_powder`, and for a part with `fluids` also `separate_fluids` and `min_fluid_wall`. It simulates `safety_factor`, `max_stress`, `deflection` and `stiffness`, which need a load and a support. They pass or fail only with 10% to spare, and are "Inconclusive" where the simulation can't be trusted, such as a stress beside a sharp inside corner or at the edge of a support. If a stress stays there after one change, stop and tell the user that Patina can't confirm it. `min_frequency` works like them, but without a load: see below. It also simulates `buckling_factor`, which can fail but not pass for now, and `fatigue_factor` and `max_temperature`, which are always "Inconclusive" for now, so say that too. `max_temperature` needs a `heat` list instead of a load: one entry per region, with exactly one of `temperature`, `heat_flow` or `convection` (with `fluid` and `fluid_unit`), and at least one region with a temperature or convection. `read_docs` has examples.
- A check that is always "Inconclusive" for now still has a number. If `check` says that it misses its limit, change the model to bring it closer. Leave it if the explanation gives a doubt about the number, such as "only a rough guide". But if `check` names openings or channels to make wider, do that, and tell the user that it comes from a rough estimate of what ports lose. Within its limit it still isn't a pass.
- A load can also count the stress from that heat, because a part that can't grow freely gets stress: add `stress_free` and `stress_free_unit`, the temperature at which the part has no stress, to a load, or give a load only a name and those two. It works for `safety_factor`, `max_stress` and `deflection`, needs the `heat` list, and is always "Inconclusive" for now, so tell the user that and keep a load without it for what should pass. Ask the user for the temperature, and never make it up.
- Give a `through_holes` line for every size of round hole the user needs, such as screw holes. `count` is the fewest there may be. Leave room round the size, such as 4.4 to 4.7 for 4.5 mm. It doesn't check where the holes are, and doesn't count blind holes, threads or slots, so list those under `not_covered`.
- If a motor, an engine or a vehicle shakes the part, propose `{ check: min_frequency, min: 60, unit: Hz }`, with a limit from the user well above the speed of what shakes it (3000 rpm is 50 Hz). It needs `supports`, and a top-level `carries` for what sits on the part: `carries: [{ region: motor_face, mass: 1.2, unit: kg, offset: [0, 0, 25] }]`, or `carries: none`. `offset` is in mm from the middle of the region to the middle of the mass, so for a motor about half its length out from the face. Ask the user for both, and never make them up: a mass that is missing or too close makes the number too high.
- For a load that comes and goes many times, `{ check: fatigue_factor, load: shelf, repeats: released, min: 1.5 }` compares its stress with a top-level `fatigue: { strength: 200, unit: MPa, cycles: 10000000, source: … }`. `repeats` is `released` if the load goes to nothing in between, or `reversed` if it goes as far the other way. Patina has no fatigue values, so ask the user for the strength and its source. For a thin or slender part that a load presses, add `{ check: buckling_factor, load: shelf, min: 3 }`.
- Give a `distance` line for every distance that the user names, such as how far out a motor sits or how far apart two mounts are: `{ check: distance, region: motor_face, from: frame_holes, along: x, min: 75, unit: mm }`. Without it, a part that is too short can pass everything. It measures from the middle of one region to the middle of the other, so work out what that is: holes through a 5 mm plate have their middle 2.5 mm into it. Leave a few mm of room, or at least 1 mm on each side if both limits matter, and never ask for less than the user needs. In the model, mark only the place itself, not the whole arm that leads to it, and never mark another place to get a better result.
- Give `overhang_angle` for a part that is printed without supports, and `trapped_powder` for one printed in a bed of powder. Ask how it is made if you don't know. The build plate is under the model's lowest z, so model the part the way up it is printed. If it has to be printed another way up, propose a top-level `build_direction: [1, 0, 0]`, the model's direction that is up then, here x. Propose it only if the user says how the part is printed or agrees to turn it, never to make a part pass. A round hole on its side has a level ceiling: give it a pointed top, a teardrop, with sides of at least 50°. Under anything else that is too flat, add a straight slope, not a round fillet, and under all of it: a rib has to be as wide as the shelf that it holds up, or the shelf as narrow as the rib. `strip_mm` and `bridge_mm` say how wide a flat strip may still be. Leave them out, which means 0.5 and 2, unless the user asks for something else.
- `not_covered` lists what the user needs that no check looks at, such as where the holes are, mounting faces and clearances. A part can pass every check without them. It is required when you propose, and `[]` means that there is nothing.

## Rules

- **Only `check` decides whether a requirement passes.** Never say that a part passes because it looks right or because you calculated it. "Inconclusive" and "Not checked" are not passes. Always tell the user about them.
- **A result belongs to one part.** After any change to the model, a parameter or the voxel size, check again.
- **Never write to `requirements.yaml`, `requirements-history.jsonl`, `versions/` or `.patina/`,** not with your own file tools either. If a requirement can't be met, say so and propose a change.
- **Never drop a feature silently.** If a change removes something that was there, such as a hole, ask first or say so clearly.
- **Never compile or run the model yourself,** for example with `dotnet` in a shell. Patina runs it in a sandbox. Your shell is outside it.
- **Saving is the user's step.** When a design is worth keeping, suggest **Save a version** in Patina's window first, because that is where the user approved the requirements. Give the `patina save --voxel` command from the last `check` for a terminal, or when its voxel size is below 0.25 mm: a check that needed it can't pass with larger voxels, and the window starts at 0.25 mm. Patina then decides whether the version passed.
