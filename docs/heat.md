# Heat and flow

> **Status:** built, and **every result here is inconclusive for now**. Patina gives a number for the highest temperature, the stress that heat causes, the heat between two fluids and the pressure that each fluid loses. None of them can pass or fail a part yet ([decisions 40, 48, 53 and 61](decisions.md)).

This page follows heat and fluids through Patina, from what you write in `requirements.yaml` to the number that you see. The details, the formulas and every measured error are in [simulation](simulation.md) and [verification](verification.md). The tests are in [tests](testing.md#heat-and-flow).

## Two kinds of question

| You want to know | Check | Where the number comes from |
| --- | --- | --- |
| How hot does a solid part get? | `max_temperature` | The [heat solver](simulation.md#the-heat-solver), on the part's voxels |
| Does the heat stress it or move it? | `max_stress`, `safety_factor` or `deflection`, with a load that has `stress_free` | The heat solver, then the [stress solver](simulation.md#stress-from-temperature) on the same voxels |
| How much heat goes from one fluid to another? | `heat_transfer` | [Formulas](verification.md#heat-transfer-and-pressure-drop), with channels and walls measured on the finished part |
| How much pressure does a fluid lose? | `pressure_drop` | The same formulas, or a [simulated flow](simulation.md#flow-through-lattices) if the fluid runs through a lattice |

The two don't know about each other. `max_temperature` takes the temperature or the cooling of each surface from you. It doesn't read them from the fluids in the same file.

```mermaid
flowchart LR
  REQ["requirements.yaml<br/>heat, fluids, limits"] --> PART["Finished part<br/>voxels and surface"]
  PART --> HEAT["Heat solver<br/>temperatures"]
  PART --> MEASURE["Measured channels<br/>and walls"]
  PART --> FLOW["Flow solver<br/>one repeat of a lattice"]
  HEAT --> STRESS["Stress solver"]
  HEAT --> RESULT["Number, place<br/>and doubts"]
  STRESS --> RESULT
  MEASURE --> FORMULA["Formulas<br/>films, wall, friction"]
  FORMULA --> RESULT
  FLOW --> RESULT
```

## Heat through a solid part

### What you give

The [`heat` list](../packages/requirements/README.md#heat) says what happens at each marked region: heat going in or out, a temperature that it is kept at, or a fluid that flows past it.

```yaml
material: alsi10mg-lpbf-as-built
heat:
  - { region: heater, heat_flow: 15, unit: W }
  - { region: base, temperature: 25, unit: degC }
requirements:
  - { check: max_temperature, max: 80, unit: degC }
```

Surfaces that you don't name let no heat through. Something has to set the temperature, or there is no answer.

### What Patina does

1. **It builds the part** and turns each solid voxel into one small brick that conducts heat.
2. **It solves for the temperatures** that no longer change, until the heat going in and the heat going out balance.
3. **It does that twice,** with the part's voxels and with voxels of twice the size. More than 10% apart is a doubt, and the result says so.
4. **It reads the surface,** and names the hottest place and its temperature. The desktop window can colour the part by it.

### Stress from heat

A part that gets warmer wants to grow. If something holds it, or one side is warmer than the other, that causes stress without any force. A load counts it when it says at which temperature the part has no stress:

```yaml
loads:
  - { name: warm, stress_free: 20, stress_free_unit: degC }
```

The stress solver then takes the temperature at every corner of every voxel. [Stress from temperature](simulation.md#stress-from-temperature) has the details, and which materials have the values that it needs.

## Heat between two fluids

### What you give

The [`fluids` list](../packages/requirements/README.md#fluids) names each fluid, its openings, how much flows, and how warm it enters. The model marks where each one runs.

### What Patina does

1. **It makes sure that the fluids stay apart.** If they [leak](verification.md#leaks-between-fluids) or a channel is blocked, there is no number.
2. **It [measures the channels](verification.md#measuring-channels)** on the finished part: how many, how long, how large and of which shape. What the model says about them isn't used.
3. **It works out how well each fluid passes its heat to the wall,** with a formula for slow or fast flow. Where a fluid enters a channel, it counts that the [flow is still settling](verification.md#flow-that-is-still-settling).
4. **It works out what the wall lets through.** For straight channels it cuts the part across and solves how heat [spreads in the metal](verification.md#heat-through-the-metal-between-channels) between them.
5. **It takes off the heat that runs [back along the wall](verification.md#heat-along-the-wall),** from its hot end to its cold end.
6. **It puts these together** and starts again with the new average temperatures, until they stop changing.

### Pressure

In a plain channel, the pressure drop comes from the friction formula for its shape. Bends, ports and headers come on top. For ports and headers the result gives [an estimate](verification.md#ports-and-headers) beside that number, and says so if it takes the fluid over its limit.

In a lattice such as a gyroid, a pipe formula says little. So Patina looks for the piece that repeats along the way, and [follows the water through one repeat](simulation.md#flow-through-lattices) in small steps of time. That is the pressure drop of the lattice alone.

**For the heat in a lattice,** Patina also [simulates how warm the fluid gets](simulation.md#heat-with-a-known-answer) in the same piece, with all of its walls equally warm. That says how well the walls take heat, and takes the place of the pipe's formula in step 3. It takes a minute or two more for each fluid. Without the time or the memory for it, the result says so and uses the formula. The number is only a rough guide, and can be too low in a fast flow.

## How far off it is

Each limit was set before its first result, apart from the first measured exchanger's, and none was raised afterwards. This is a selection. The links have every row.

| Compared with | Limit | Off by | Met? |
| --- | --- | --- | --- |
| [Flat wall, temperature](simulation.md#validation-cases) | 1% | Under 0.0001% | Yes |
| [Warm bar that can't get longer, and one that is free, stress](simulation.md#validation-cases) | 0.01% | Under 0.0001% | Yes |
| [Warm cylinder, highest stress](simulation.md#validation-cases), from 16 voxels through the wall | 10% | 8.1% low to 1.2% high | Yes |
| The same, with 8 voxels | 10% | 24.9% low | **No,** and the two voxel sizes disagree there |
| [Published worked examples](verification.md#heat-transfer-and-pressure-drop) for channels, fins and exchangers | 1% | Under 0.2% | Yes |
| [Heat through the metal between channels](verification.md#heat-through-the-metal-between-channels) | 3% | At most 2.4% | Yes |
| [Sizes of straight channels](verification.md#measuring-channels), from 8 voxels across | 3% | At most 1.4% | Yes |
| [Flow with a known answer](simulation.md#flow-with-a-known-answer), with enough voxels | 2% to 5% | At most 3.9% | Yes |
| [Printed gyroids that others measured](simulation.md#compared-with-printed-gyroids), about 85% open | 25% | 9% low to 23% high | Yes |
| The same, 70% and 55% open | 25% | 40% and 67% low | **No** |
| [Heat in one cell of a lattice](simulation.md#one-cell-of-a-lattice), against a second method | 10% | At most 0.6% | Yes |
| [Heat in a gyroid that others simulated](simulation.md#iyers-gyroid), slower flows | 25% | 13.4% to 13.8% low | Yes |
| The same, at a Reynolds number of 100 | 25% | 25.6% low | **No** |
| [Measured exchanger 1](verification.md#compared-with-measured-heat-exchangers), effectiveness | 10% | 1.4% to 3.6% low | Yes |
| [Measured exchanger 2](verification.md#compared-with-measured-heat-exchangers), heat | 15% | 5.8% low to 23.1% high | **No,** in 6 of 85 cases |
| The same, pressure drop | 20% | 38.3% low to 32.5% high | **No,** in 38 of 84 points |

## Why nothing passes yet

- **The misses above come without a warning.** In the second exchanger, the formulas cover every flow that was measured, so nothing in the result says that it could be that far off.
- **No printed part has been measured.** Both exchangers were machined. Printed channels are rough, which raises the pressure drop and the heat of a fast flow.
- **A temperature can read a little low.** It is read at the middle of each surface triangle, so the hottest corner can lie between two readings.

So Patina shows the number, says what speaks against it, and leaves the result inconclusive. A number without a doubt can still show an agent that its design [comes closer to a limit](decisions.md) (row 54). That never counts as a pass.

## What is left out

| | Left out |
| --- | --- |
| **Temperature** | Radiation, air inside the part, warming up over time, and a conductivity that changes with temperature or direction |
| **Stress from heat** | Stress left from printing, bending for good, and values that change with temperature |
| **Heat between fluids** | Heat through covers and ribs, dirt on the walls, heat lost to the outside, boiling, and flow that isn't shared evenly |
| **Pressure drop** | Bends, rough walls, and turbulence in a lattice. Ports and headers have only [an estimate](verification.md#ports-and-headers) |

## Try it

- [Heat exchanger](../examples/heat-exchanger) is a small project with two streams of water, like one that others measured.
- The [benchmark](../bench/problems/README.md#heat-exchangers) has seven heat exchanger problems. [One AI model has tried them](../bench/README.md#result-with-a-cloud-model), once each. It solved the gyroid cooler, and its counterflow plate had the heat and pressure drop that were asked for.
- The [user guide](guide.md#what-flows-through-it) explains the same checks in plain words.
