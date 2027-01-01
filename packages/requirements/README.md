# @patina/requirements

Reads, validates and approves `requirements.yaml`, the contract every design is measured against ([#19](https://github.com/nabeel-w/Patina/issues/19)).

The `propose_requirements` tool in [packages/mcp](../mcp/README.md) uses it to save an agent's proposals. The user approves them in the desktop app, and can reject them there or with [`patina review`](../../docs/agent.md#approving-requirements) and the terminal app. The window writes an approval itself, from the plan that `planApprove` and `planApproveAsIs` work out without writing.

## The file

```yaml
material: alsi10mg-lpbf-stress-relieved   # an id from the material list, never its properties
loads:
  - name: shelf load
    region: load_face             # a region the model names
    force: [0, 0, -500]           # total force on the region, x, y and z
    unit: N
    source: 50 kg shelf, rounded up to 500 N
supports:
  - region: bolt_holes
    fixed: all                    # or a list of directions, such as [x, z]
requirements:
  - { check: mass,            max: 120, unit: g }
  - { check: safety_factor,   min: 2.0, load: shelf load }
  - { check: min_wall,        min: 1.5, unit: mm }
  - { check: overhang_angle,  min: 45,  unit: deg }
  - { check: through_holes,   count: 4, min: 3.9, max: 4.3, unit: mm }
build_direction: [0, 0, 1]        # optional: which way is up when the part is printed
not_covered:                      # optional
  - The holes are 5 mm from the corners
```

- A load has either `force: [x, y, z]` or `pressure: …`, with a `unit`. It can also count the [stress from temperature](#stress-from-temperature), or be nothing else. A positive pressure pushes into the surface, and a negative one pulls outwards, like suction.
- Every limit has a `unit`, except a safety factor, which is a plain number.
- `source` is optional free text on loads, supports and requirements, saying where a value came from.
- `build_direction` is the direction in the model that is [up when the part is printed](../../docs/verification.md#another-way-up), as `[x, y, z]` of any length. Left out, it is z. It changes what `overhang_angle` looks at and how a 3MF file is turned, never a load or a region. Every change is unclear, because a turned part can pass more easily or less easily.
- `not_covered` lists what the part needs that no check looks at, such as where the holes are, one short line each. It never changes a result. `patina check`, `patina save` and the `check` tool repeat it, so that nobody forgets to look. An agent must give it when it proposes a file, as a list or as `[]`.
- Regions and materials are names only. A model has to mark every region that the file names, or `patina check` and `patina save` stop. A region's name has at most 64 characters. A material is referred to by its id in the [material list](../../worker/src/Patina.Checks/Materials/materials.yaml). When the model's regions or the material ids are passed in, unknown names are errors, with the closest real names suggested.

### Checks

| Check | Limit | Unit | Needs a load case | Can name a region |
| --- | --- | --- | --- | --- |
| `mass` | `min`, `max` | mass | No | No |
| `size` | `max: [x, y, z]` | length | No | No |
| `single_body` | none | | No | No |
| `min_wall` | `min` | length | No | Yes |
| `min_gap` | `min` | length | No | Yes |
| `through_holes` | `count`, `min` and `max` | length | No | No |
| `distance` | `min`, `max` | length | No | Needs two: `region` and `from`. Also `along`, which is x, y or z |
| `overhang_angle` | `min`, over 0 and at most 90. Also `strip_mm` and `bridge_mm` | angle | No | No |
| `trapped_powder` | none | | No | No |
| `separate_fluids` | none | | No, but needs a fluid in [`fluids`](#fluids) | No |
| `min_fluid_wall` | `min` | length | No, but needs two fluids in [`fluids`](#fluids) | No |
| `safety_factor` | `min`, at least 1 | none | Yes | No |
| `max_stress` | `max` | stress | Yes | Yes |
| `deflection` | `max` | length | Yes | Yes |
| `stiffness` | `min` | stiffness | Yes | No |
| `buckling_factor` | `min`, at least 1 | none | Yes | No |
| `fatigue_factor` | `min`, at least 1 | none | Yes. Also `repeats`, and needs [`fatigue`](#loads-that-repeat) | No |
| `min_frequency` | `min` | frequency: Hz, kHz or rpm | No, but needs `supports` and [`carries`](#what-the-part-carries) | No |
| `max_temperature` | `max`, above absolute zero | temperature | No, but needs `heat` | Yes |
| `pressure_drop` | `max` | pressure | No, but needs `fluid`, the name of [one that flows](#fluids) | No |
| `heat_transfer` | `min` | heat flow | No, but needs [exactly two fluids that flow](#fluids) | No |

This is what the file accepts. `through_holes` needs all three numbers: at least `count` [round holes that go right through](../../docs/verification.md#through-holes), each between `min` and `max` wide. It can be listed again for another size, as long as the sizes don't overlap.

`distance` asks [how far one region is from another](../../docs/verification.md#distance-between-two-regions), as in `{ check: distance, region: motor_face, from: frame_holes, along: x, min: 75, unit: mm }`. It measures between their middles, whichever is further along.

`overhang_angle` can also say how wide a flat strip may still be, always in mm: `strip_mm` if something holds it up, and `bridge_mm` if it is held up on two opposite sides. Left out, they are 0.5 and 2. A bridge is a flat strip too, so `bridge_mm` can't be less than `strip_mm`. `strip_mm: 0` allows neither. See [overhangs](../../docs/verification.md#overhangs).

**`max_temperature` can't pass yet.** It is [simulated](../../docs/simulation.md#reading-the-temperature), and always inconclusive for now. `pressure_drop` and `heat_transfer` can't either: they [show a number from formulas](../../docs/verification.md#pressure-drop-and-heat-transfer-of-a-part), or for the pressure drop of a lattice from a [simulated flow](../../docs/simulation.md#flow-through-lattices). `buckling_factor` [can fail but not pass](../../docs/verification.md#buckling), and `fatigue_factor` can do [neither](../../docs/verification.md#loads-that-repeat). `safety_factor`, `max_stress`, `deflection`, `stiffness` and `min_frequency` are simulated too, and pass or fail [only where the simulation can be trusted](../../docs/verification.md#when-a-simulation-passes-or-fails). `min_wall` and `min_gap` can be limited to [one region](../../docs/verification.md#in-one-region). See [verification](../../docs/verification.md) and [simulation](../../docs/simulation.md) for when each is planned.

### What the part carries

`min_frequency` asks how the held part shakes by itself, so it needs to know what sits on it:

```yaml
supports:
  - { region: bolt_holes, fixed: all }
carries:
  - { region: motor_face, mass: 1.2, unit: kg, offset: [0, 0, 25], source: The motor's data sheet }   # source is optional
requirements:
  - { check: min_frequency, min: 60, unit: Hz }
```

- `offset` goes from the middle of the region to the middle of the mass, in mm. It is required, because a motor that sticks out makes the part shake more slowly. It can be `[0, 0, 0]`.
- `carries: none` says that the part carries nothing. Without `carries` the check shows its number, and stays [inconclusive](../../docs/verification.md#lowest-frequency).
- It counts only for how the part shakes. Its weight isn't a load: add one if it matters.
- A lighter mass, or one that is removed, is looser, and the opposite stricter. A mass that moves is unclear.

### Loads that repeat

```yaml
loads:
  - { name: shelf, region: load_face, force: [0, 0, -30], unit: N }
supports:
  - { region: bolt_holes, fixed: all }
fatigue: { strength: 200, unit: MPa, cycles: 10000000, source: "The printer's data sheet, machined surface" }
requirements:
  - { check: fatigue_factor, load: shelf, repeats: released, min: 1.5 }
```

- `strength` is the stress that the material takes again and again when it goes as far one way as the other, and `cycles` how many times. Both and `source` are required, because Patina has no such values of its own.
- `repeats` is `released` if the load goes to nothing in between, or `reversed` if it goes as far the other way.
- A load with `stress_free` can't be used, and not for `buckling_factor` either.

### Heat

`max_temperature` needs a `heat` list, which says what happens to the heat at each region, all at once. Surfaces that aren't named let no heat through, like a part wrapped in insulation.

```yaml
material: alsi10mg-lpbf-as-built
heat:
  - { region: heater, heat_flow: 15, unit: W }        # heat going in, spread over the region. Negative takes it out
  - { region: base, temperature: 25, unit: degC }     # kept at this temperature
  - { region: fins, convection: 25, unit: W/(m^2*K), fluid: 20, fluid_unit: degC }   # air or a liquid flowing past
requirements:
  - { check: max_temperature, max: 80, unit: degC }
```

- Each region has exactly one of `temperature`, `heat_flow` and `convection`, and is listed once.
- Something has to set the temperature: at least one region kept at a `temperature` or cooled by `convection`. Otherwise the part could be at any temperature.
- Changes to the list are described like other changes. Less heat going in, or a colder place or fluid, is looser, and the opposite stricter. A changed heat transfer coefficient is unclear, because it cools the part with a cold fluid and heats it with a hot one. So is an entry added or removed, or one that changes kind, because it can warm one place and cool another.

### Stress from temperature

A load can count how much the part wants to grow or shrink because of the `heat` list. It gives the temperature at which the part has no stress:

```yaml
material: 316l-lpbf-as-built
loads:
  - { name: warm, stress_free: 20, stress_free_unit: degC }   # the temperatures alone. They act on the whole part, so no region
  - { name: warm and full, region: inlet_wall, pressure: 0.5, unit: MPa, stress_free: 20, stress_free_unit: degC }
supports:
  - { region: bolt_holes, fixed: all }
heat:
  - { region: hot_side, temperature: 90, unit: degC }
  - { region: cold_side, temperature: 20, unit: degC }
requirements:
  - { check: max_stress, max: 200, unit: MPa, load: warm }
  - { check: deflection, max: 0.1, unit: mm, load: warm and full }
```

- Which temperature that is depends on how the part is made and mounted. It is often the one it is mounted at. Patina never fills it in.
- The file needs a `heat` list, and the material a thermal expansion and a thermal conductivity with a source.
- `safety_factor`, `max_stress` and `deflection` can use such a load, and are then [always inconclusive for now](../../docs/simulation.md#stress-from-temperature). `stiffness` can't.
- Every change to such a load is unclear, because a force can work against what the temperatures do. So is a change to the supports or the `heat` list as long as a load counts it: a part that is held less can grow more freely, and has less stress.

### Fluids

A part that fluids flow through, such as a heat exchanger, can name them, with the opening where each enters and leaves:

```yaml
fluids:
  - { name: hot,  inlet: hot_in,  outlet: hot_out, source: The pump circuit }   # source is optional
  - { name: cold, inlet: cold_in, outlet: cold_out }
requirements:
  - { check: separate_fluids }
  - { check: min_fluid_wall, min: 1, unit: mm }
```

- The names follow the same rules as a region's. The model has to [mark each fluid and both openings](../../docs/architecture.md#fluids), or `patina check` and `patina save` stop.
- A name can be there once, and so can an opening, whichever fluid or end it is for. A part can have at most 8 fluids.
- `separate_fluids` and `min_fluid_wall` need only this. They check that no fluid [leaks](../../docs/verification.md#leaks-between-fluids), that each gets from its inlet to its outlet, and how thick the thinnest wall between two is.
- Every change to the list is unclear: another opening, another fluid or more flow is another problem, not an easier or a harder one.

A fluid can also say what flows, which `pressure_drop` and `heat_transfer` need:

```yaml
fluids:
  - name: hot
    inlet: hot_in
    outlet: hot_out
    fluid: water
    flow: 2
    flow_unit: l/min
    inlet_temperature: 60
    inlet_temperature_unit: degC
  - name: cold
    inlet: cold_in
    outlet: cold_out
    fluid:                          # or its own properties, the same at every temperature
      density_kg_m3: 1060
      heat_capacity_j_kg_k: 3400
      viscosity_pa_s: 0.004         # dynamic, not kinematic
      conductivity_w_m_k: 0.41
      source: The coolant's data sheet, at 20 °C
    flow: 0.05
    flow_unit: kg/s
    inlet_temperature: 15
    inlet_temperature_unit: degC
requirements:
  - { check: pressure_drop, max: 20, unit: mbar, fluid: hot }
  - { check: heat_transfer, min: 1.5, unit: kW }
```

- `flow` is the total through all of the fluid's channels. It is a volume or a mass over time. A volume is taken at the temperature of the inlet, because a fluid takes up more room as it warms.
- `fluid: water` is liquid water from 0 to 100 °C, with [properties from IAPWS](../../docs/verification.md#heat-transfer-and-pressure-drop). Other fluids need all four properties, in the units that their names say, and a `source`.
- `pressure_drop` names its fluid, and can be there once for each. `heat_transfer` is for the whole part, so the file has to name exactly two fluids, at different temperatures.
- A lower largest pressure drop is stricter, and so is a higher least heat transfer.

### Regions

A model marks its own regions, so an agent could get a better result by shrinking or moving the place that a load acts on. The `regions` list holds a region where it is:

```yaml
loads:
  - { name: shelf load, region: load_face, force: [0, 0, -500], unit: N }
supports:
  - { region: bolt_holes, fixed: all }
regions:
  - region: load_face
    min_area_mm2: 2100                      # the least surface it may have
    within_mm: [[0, 0, 50], [60, 40, 50]]   # the lowest and the highest corner of the box it stays in
    source: The drawing                     # optional
requirements:
  - { check: safety_factor, min: 2, load: shelf load }
```

- The numbers are always in mm² and mm, along the model's own x, y and z. A flat face can have a box without thickness.
- Give a little less than the real area, such as a tenth. [How it is measured](../../docs/simulation.md#holding-a-region-in-place) isn't exact.
- Every region in the list has to be used by a load, a support, a heat entry or a requirement. Otherwise a limit with a spelling mistake would do nothing.
- If a region doesn't keep to its limits, every result that depends on it is inconclusive.
- The list is optional. Without it, results count, and Patina warns that nothing holds the regions.
- Less area or a larger box is looser, and the opposite stricter. A box that moves is unclear.

### Units

Values are converted to Patina's working units in one place, [`units.ts`](src/units.ts), using exact factors from NIST Special Publication 811. Temperatures are kept in °C, as the heat solver takes them, so K and °F are converted with an offset as well as a factor.

| Dimension | Working unit | Also accepted |
| --- | --- | --- |
| Length | mm | µm (either way of typing µ), um, cm, m, in |
| Mass | kg | mg, g, lb |
| Force | N | kN, lbf |
| Stress or pressure | MPa | Pa, kPa, N/mm^2, N/mm², GPa, bar, psi, ksi |
| Angle | deg | rad |
| Stiffness | N/mm | kN/mm, N/m, lbf/in |
| Temperature | degC | °C, K, degF, °F |
| Heat flow | W | mW, kW |
| Heat transfer coefficient | W/(m^2*K) | W/(m²·K), W/m^2K, W/m²K |
| Pressure drop | Pa | kPa, MPa, mbar, bar, psi |
| Mass flow | kg/s | g/s, kg/min, g/min, kg/h |
| Volume flow | m^3/s | m³/s, m^3/h, m³/h, and l, L, ml or mL per minute, and l or L per second or hour |

Units are case sensitive, so `Mpa` is an error that suggests `MPa`.

## Errors

Every mistake gives a line, a column, the problem and a suggested fix. All mistakes are reported at once, in line order.

```text
requirements.yaml:6:14: There is no check called "mas". Did you mean "mass"?
requirements.yaml:8:29: "1.5 mm" isn't a number. Write the number and the unit separately, as in "min: 1.5, unit: mm".
requirements.yaml:9:35: This limit can't be met: for "overhang_angle", an angle to the build plate is at most 90 deg, an upright wall. Correct the value (in deg), or check that the unit is right.
```

Errors include unknown checks, keys, units and load cases, missing units, limits that can't be met (zero walls, a minimum above the maximum, a safety factor below 1), loads with no supports, duplicates, and YAML that doesn't parse.

## Proposals and approval

An agent can only **propose** a new file. Proposals are kept apart from the approved file, and only a separate **approve** step applies one.

```text
requirements.yaml               approved by the user. Only approve() writes it
requirements-history.jsonl      one line per approval or rejection: who, when, why and what changed
.patina/proposals/<id>.json     waiting for the user's decision
```

- Each change is described in words and marked **looser**, **stricter** or **unclear**, so a loosened limit or a smaller load stands out. A load that moves to another region or turns is unclear, because it may make the part easier to pass.
- Approval names the hash of the proposed text the user was shown, and is refused if the proposal has changed since. It is also refused if the approved file has changed since the proposal was made, so it can't undo a newer edit.
- Approval works out the changes again from the two files, and refuses a proposal whose stored changes don't match. A damaged proposal file gives a clear error and can still be rejected.

Keeping `approve` out of the agent's reach is the job of the tools ([#31](https://github.com/nabeel-w/Patina/issues/31)). This package only makes the two steps separate.

## Tested

`bun test packages/requirements` covers parsing, every error above, unit conversion against NIST values, change descriptions, and the store on a temporary folder. `patina check`, `patina save`, the review and the agent tools all use it, and [have tests of their own](../../docs/testing.md#the-core-and-the-agents).
