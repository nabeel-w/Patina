# User guide

This takes you from installing Patina to a part that has been checked, and explains what each check can and can't tell you. No engineering degree is needed, but **Patina doesn't replace an engineer.** If a part could hurt someone when it breaks, have a qualified person look at it, and test a real one.

Would you rather look first? There is a [tour in pictures](tour.md).

> [!NOTE]
> **Patina is in beta.** The app has been used by hand on one Mac and one Windows PC, and on Linux only by automatic tests, so expect rough edges. No printed part has been measured yet.

## How it works

You describe a part in your own words. An AI model writes a program that makes the shape, and Patina runs it. Then **ordinary code, not the AI, checks the part against your requirements.** The AI can suggest a requirement, but only you can approve it, and nothing the AI says can turn a result into a pass.

A project is a normal folder on your computer:

| File | What it is |
| --- | --- |
| `requirements.yaml` | What the part has to do. Only you approve changes to it |
| `model/…cs` | The program that makes the shape |
| `params.json` | The sizes you changed, if any |
| `versions/` | Every version you saved, with its part and results |

## 1. Install

[Installing](installing.md) has the steps for each system. Check the download's signature first, because your computer will warn you about Patina: it has no paid certificate yet.

This guide writes commands as `patina …`. From source, that is `bun run patina …` in Patina's folder, with `--project <folder>` for your project. Installed on a Mac, it is `/Applications/Patina.app/Contents/MacOS/patina`, unless you [make it shorter](installing.md#using-the-command).

## 2. Try an example, without any AI

![Patina's window with a bracket that passed](assets/window.png)

The line at the top always says what comes next, with a button for it. In this picture somebody has talked to an agent, on the left. The example needs none.

1. Open Patina. Under **Look around first**, choose **Try the example**.
2. Press **Read it over**. Read the requirements, then press **Approve**.
3. Press **Check the part**. Each requirement on the right gets a result. Open one to see how it was found.
4. Open **Sizes**, move a slider, such as the plate thickness, and see what changes. Nothing is kept until you save a version.
5. Turn the part, or cut it open with the scissors above it. The grid under it is in millimetres, and the arrows stand at the origin. The grid button hides both.

Lost? `Cmd+K` on a Mac, or `Ctrl+K`, finds everything the app can do.

The safety factor will say "Inconclusive". That isn't an error: the bracket's lattice is too fine for the simulation at this voxel size, and Patina says so instead of guessing. [Reading the results](#5-read-the-results) says what to make of that.

## 3. Connect your subscription

| You have | What to do | Good to know |
| --- | --- | --- |
| **A Claude plan** | Install [Claude Code](https://code.claude.com) and sign in to it. In Patina, open the **Claude Code** tab and choose **Start Claude Code**. Or run `patina connect claude`, then start Claude Code in the project's folder | Patina uses your own Claude Code and never sees your login |
| **A ChatGPT plan** | Install Codex and its adapter, `codex-acp`, and sign in to Codex. Then run `patina agent codex` | Tried on macOS with a real plan |
| | Or choose **Settings → A ChatGPT plan → Sign in**, for the **Chat** tab | Tried on macOS with one account. OpenAI may not allow it for everyone |
| **A GitHub Copilot plan** | Install Copilot CLI and sign in to it, then run `patina agent copilot` | Tried on macOS |
| **An API key** | **Settings → An API key**, then add yours | You pay for each use. Not tried with a real key yet |
| **None of these** | [A model on your own computer](agent.md#local-models) | Free and private, but much weaker |

With a plan, a key or a model of your own set up, choose **Choose who to design with** under **Chat**. It says where your messages go before you send the first one.

An agent's own tools, such as its shell, run outside Patina's sandbox. **Read what it asks to run before you allow it.** Never let it approve requirements for you.

## 4. Make a first bracket

**Describe it.** Say what it holds, how it is fixed, how it is made, and how big it may be. For example:

> Design a bracket that holds a small shelf. It carries 3 kg on its top face. Two 4.5 mm screws hold it to the wall. It will be printed in Ti-6Al-4V, as built. It can be at most 60 mm out from the wall, 40 mm wide and 60 mm tall, and weigh at most 150 g. Safety factor 2.

**Approve what it has to do.** The agent turns that into requirements, and they wait for you. Choose **Read it over** in the app. Before you press **Approve**, ask yourself:

- **Is each number what I meant?** 3 kg pushes down with about 30 N. The review marks changes that make a limit looser with ▼.
- **Is anything missing?** A load that isn't listed isn't checked. Think of someone leaning on the part, or knocking it.
- **What is under "not covered"?** Those are things that you have to look at yourself.
- **Are the places held?** `regions` says where the load and the screws have to be, so that the AI can't move them to get a better result.

![The review of a change that an agent suggested: the mass from at most 70 g to at most 50 g, marked as stricter](assets/window-review-change.webp)

Here the agent's reason is wrong. It calls 50 g "about 3.14 g of margin" for a block that weighs 53.14 g, so its own design would fail. That is why you read it first.

**Let it work.** The agent writes the model, checks it and changes it. That usually takes a few rounds.

**Look at the part.** Turn it in the 3D view and cut it open. In a terminal, Ctrl+G or `patina view` opens it in a window. Are the holes where your screws go? Does it look like what you asked for? A part can pass every check and still be the wrong shape.

**Save it.** Choose **Save a version**, and keep **Check it finely** ticked, or run `patina save --voxel 0.25`. Patina builds the part again, checks it, and decides whether this version passed. It can pass only with voxels of 0.25 mm or smaller, and an inconclusive result can need smaller ones still: open it to see what would settle it. When the version passes, the copper part turns green.

**Compare.** Press a version to see its results and sizes, or put two side by side:

![Two versions side by side: version 3 didn't pass and is bare copper, version 5 passed and is green](assets/window-compare.png)

**Use it.** Choose **Export or report…**. **3MF** is the file for your slicer, as `patina export 1` writes. **Report, PDF** is what `patina report 1 --format pdf` writes: it puts down what was asked, what was found and how, for someone else to check. To print it, go on with [Print it](#print-it).

## 5. Read the results

| Result | What it means | What to do |
| --- | --- | --- |
| ✓ **Pass** | The part meets this limit | Nothing. But read below what the check can't see |
| ✕ **Fail** | It doesn't. The result says by how much and where | Change the part, or decide whether the limit was right |
| ? **Inconclusive** | Patina looked and can't be sure. **It isn't a pass** | Read the reason. It says what would settle it, if anything can |
| – **Not checked** | Patina has no check for this yet | Find another way to make sure |

![A result that is open: the safety factor is inconclusive, because a wall is too thin for voxels of 0.5 mm](assets/window-result.webp)

- **A version passes only if every requirement passed.** One inconclusive result is enough to stop that. You can still use the part, if you know why it is open and can judge that yourself.
- **Results belong to one part.** If you change anything, the old results no longer count, and the app says "Out of date".
- **"Voxels" are the small cubes that a part is made of here.** Smaller ones are more exact and slower. If a check needs smaller ones, Patina builds again by itself.
- **If you get stuck on "Inconclusive"** for the strength, that is common. Real screws hold a part more gently than the simulation does, so the highest stress is often at the edge of a screw hole, where the number means little.

## Make it lighter, without any AI

If the part keeps to its limits, Patina can look for sizes that make it lighter. It tries other values for the model's sliders, so the shape itself stays. It uses no subscription.

1. Check the part once, open **Sizes** and press **Make it lighter…**.
2. Untick every size that has to stay, and say how small and how large the others may get.
3. Press **Start looking**. The panel shows what it tried so far. **Stop** ends it, and starting it again with the same limits goes on from there.
4. Look at the sizes that it found. **Use these sizes** puts them on the sliders and checks the part. Nothing is kept until you save a version.

In a terminal it is one command, and goes on from what the window tried, and the other way round:

```sh
patina optimise --project ~/my-bracket
```

It tries 100 designs, or as many as fit in an hour, and ends with the sizes, how much lighter the part gets, and a command that saves it. Nothing in the project changes until you use that. Ctrl+C stops it.

- **Look at every size that it changed.** It knows only your requirements. It may make a screw hole larger to save weight, unless a requirement holds it, or you do, by unticking it or with `--limit Hole=4.5..4.5`.
- **"Confirmed" isn't a pass yet.** Save the design, and the version says whether it passed.
- **"Only a candidate"** means that Patina can't pass one of your requirements for any part yet, such as a temperature.
- **If it finds nothing,** it says which requirements the designs missed. A safety factor that stays inconclusive at a screw hole often stays so at every size.

## Compare different shapes

A rib, a solid web or a lattice can do the same job. Patina can show which is lighter for the stiffness that you need.

1. Approve your requirements. One of them has to be a number to compare besides mass, such as stiffness or movement.
2. Open **Shapes** and press **Ask for shapes…**. Say how many, and what you would like. Patina's chat starts on it. For Claude Code, you get a sentence to copy into your conversation. Or let Patina [start an agent for each shape](#one-agent-for-each-shape).
3. The agent writes each shape and keeps it. This part uses your model or subscription, and the next one doesn't.
4. Tick the shapes and press **Compare shapes**. Patina tries sizes of each one and draws every design as a point.
5. Choose a point to see that part. **Use this design** puts it in your project, keeps a copy of what it replaces, and checks it. Nothing is kept as a version until you save one.

![Estimates for 150 designs of four shapes, by mass and movement, with one chosen](assets/window-shapes.webp)

In a terminal, `patina explore --project ~/my-bracket` does step 4 and prints a table.

- **The points are estimates.** They come from rough builds. A filled marker looks good enough and an empty one doesn't, but only a check and a save tell.
- **Look at what the shape lost.** Patina knows only your requirements, so a hole that none of them asks for may be gone.
- **To go back,** choose a point of "Your design at the start". That works until you close the project or compare again. After that, the copy is in `.patina/replaced`. Save a version first if you want to be sure.
- **If no design is good,** it says which requirement most of them missed. A safety factor at a sharp corner or screw hole often stays inconclusive at every size.

### One agent for each shape

An agent that makes several shapes tends to repeat itself. Patina can start one for each instead, which don't see each other's work. That costs more.

1. In **Ask for shapes…**, say how many and what matters to you, and press **One agent for each…**.
2. Pick the model for all of them. It can be a local model, one with your API key, or your ChatGPT plan, but not your Claude plan. Where Patina knows the prices, you can set a limit in dollars for all agents together.
3. Press **Suggest ideas**. Change the ideas as you like, or remove one.
4. Press **Start**. **Shapes** then shows what each agent is doing. You can stop one or all, and what they kept stays.

![Three ideas that a model suggested for a small shelf, each with a name and a text to change, and below them the limits and where your data goes](assets/window-ideas.webp)

Your design and your requirements don't change. An agent can end without a shape, and then it says why. In a terminal, `patina shapes --model <name> --project ~/my-bracket` does the same.

## What each check tells you

"Limits" here means where the check stops being useful. [Verification](verification.md) has the methods and how each was tested. **No printed part has been measured against any of them yet.**

### Shape and weight

| Check | The question | What it can't tell you |
| --- | --- | --- |
| **Mass** (`mass`) | How heavy is it? The volume times the material's density | What your printer really makes. A part filled only partly in the slicer is lighter |
| **Size** (`size`) | Does it fit in the space you gave? | Whether it would fit if you turned it. Patina never turns the part |
| **Single body** (`single_body`) | Is it one piece? | Whether two parts of it are joined strongly enough. A thin neck counts as joined |
| **Through holes** (`through_holes`) | Are there enough round holes that go right through, of the right size? | **Whether they are in the right place,** or whether a screw head or a screwdriver fits. Threads, slots and blind holes aren't counted |
| **Distance** (`distance`) | Is one place on the part as far from another as you need, along x, y or z? Such as a motor 80 mm out from the wall | Whether the model marked the right places. The result says where they are. It measures between their middles, so the middle of a hole counts as halfway through the plate |

### Can it be printed?

| Check | The question | What it can't tell you |
| --- | --- | --- |
| **Thinnest wall** (`min_wall`) | Is anything thinner than your printer can make? | Anything thinner than the voxels, because it isn't in the part at all. Sharp edges are "Inconclusive", since every edge ends in nothing |
| **Narrowest gap** (`min_gap`) | Is any gap so narrow that it could close up? | The same, for gaps thinner than the voxels |
| **Overhang** (`overhang_angle`) | Is any underside too flat to print without supports? | Whether it warps. A part that you print *with* supports fails, so leave this check out then. Up is z, unless the file [says otherwise](#print-it) |
| **Trapped powder** (`trapped_powder`) | Is any space sealed, so that powder stays inside? | Whether an opening is large enough for the powder to come out. Look at long, narrow channels yourself |

A narrow flat strip of up to 0.5 mm and a bridge of up to 2 mm still pass the overhang check. Both widths come from advice for metal. We have none for plastic.

### Is it strong enough?

These come from a simulation of the forces that you listed. They need a load, a place that is held, and a material whose values have a source.

| Check | The question | In plain words |
| --- | --- | --- |
| **Safety factor** (`safety_factor`) | How far is the part from bending for good? | 2 means that it takes twice the load before it bends for good |
| **Highest stress** (`max_stress`) | How hard is the material pulled or pushed at the worst place? | The same, as a number in MPa |
| **Movement** (`deflection`) | How far does it move under the load? | A shelf that sags 3 mm may be strong enough and still be wrong |
| **Stiffness** (`stiffness`) | How much force does it take to move it by 1 mm? | Higher is stiffer |

**They pass or fail only with 10% to spare,** because the simulation can be off by several per cent. Otherwise they are inconclusive. The same goes for a stress that is highest beside a sharp inside corner or at the edge of a held screw hole, where the number keeps growing the closer you look. A rounded corner helps with the first. [Verification](verification.md#when-a-simulation-passes-or-fails) has the other rules.

**What a pass leaves out:**

- **How your print turned out.** Printed parts vary, and are weaker between layers. Patina treats the material as equally strong in every direction.
- **Loads that come again and again.** A part can break at a small load after many of them. [Repeated loads](#does-it-shake-or-buckle) shows a number for that.
- **Knocks, [heat](#does-it-get-too-hot), sunlight and time.** Plastic under a steady load goes on bending for months.
- **Long, thin parts that buckle,** which means that they suddenly fold to the side. [Buckling](#does-it-shake-or-buckle) looks for that.
- **The screws and the wall.**
- **A load you didn't mention.**

Ask for a larger safety factor to leave room for these.

**Leave more room with PETG and PLA.** A simulation needs to know how much a material gets thinner when it is pulled, its Poisson's ratio. For both it was measured only within a layer, not across the layers. For PETG the five samples also differed a lot, which can change the stress by almost 10%.

### Does it shake or buckle?

These come from a simulation too, and need a place that is held.

| Check | The question | Can it pass? |
| --- | --- | --- |
| **Lowest frequency** (`min_frequency`) | Does the held part shake by itself only well above the speed of your motor? | Yes, with 10% to spare |
| **Buckling** (`buckling_factor`) | How many times larger can the load get before the part suddenly bends away sideways? | Not yet. It can fail |
| **Repeated loads** (`fatigue_factor`) | How far is a load that comes and goes from the fatigue strength that you gave? | Not yet. It is always inconclusive |

**Lowest frequency.** Everything shakes most easily at a speed of its own. If a motor runs near it, the part shakes hard, and can break. A motor at 3,000 rpm shakes at 50 Hz, so ask for clearly more than that.

- **Say what sits on the part,** with its mass and where its middle is. A motor of 1 kg makes a part shake much more slowly, and more so if it sticks out. If the requirements don't say, the result stays inconclusive. If nothing sits on it, say that.
- **Patina takes screws and walls as rigid.** Real ones give a little, so the real part shakes a little more slowly. Leave room for that.
- **Thin walls need small voxels.** The thinnest wall has to be at least 6 voxels thick, which is 1.5 mm at 0.25 mm voxels.

**Buckling.** Press on a ruler from its ends, and it suddenly bends to the side long before it breaks. If the number is too low, the check fails. If it is high enough, it stays inconclusive, because a real part is never perfectly straight and buckles earlier.

**Repeated loads.** You give the stress that your material takes again and again, and where you have it from. Patina has no such values, because they depend on your printer, the surface and the heat treatment. The number says how much room there is, and nothing about how long the part lasts.

### Does it get too hot?

**Highest temperature** (`max_temperature`) simulates how heat spreads through the part. It shows a number, but is **always inconclusive** for now, because we haven't decided yet when it can be trusted.

![A heat sink from below, coloured by temperature, brightest where the chip is](assets/window-temperature.webp)

**Stress from heat.** Things grow as they get warmer. Where a part can't grow freely, or one side is hotter than the other, that causes stress, even without any load. A load can count this if it says at which temperature your part has no stress, which is often the one it is mounted at. Highest stress, safety factor and movement then show a number, but are **always inconclusive** for now. PETG, PA12 and heat-treated Ti-6Al-4V can't be simulated this way yet, because we found no value measured on printed material that we could check. PLA softens at about 60 °C, so don't trust it for a part that gets that warm.

### Does it keep its fluids apart?

For a part that fluids flow through, such as a heat exchanger. They need the fluids in `requirements.yaml`, each with the openings where it enters and leaves.

| Check | The question | What it can't tell you |
| --- | --- | --- |
| **Leaks** (`separate_fluids`) | Does each fluid stay apart from the others and from the outside, and get from its inlet to its outlet? | **Whether the printed part leaks.** Thin printed metal can have pores and cracks, so test the part itself. A hole narrower than about 2 voxels may not be in the file at all |
| **Thinnest wall between fluids** (`min_fluid_wall`) | Is any wall between two fluids thinner than you want? | The walls to the outside. Use the thinnest wall check for those |

If the first one fails, it says where the hole or the blocked channel is, and the window can show the place. A pass lists every opening and how large it is. Look at that list: an opening that you don't expect is a hole, and one that is larger than you drew may have a hole beside it.

"Inconclusive" often means that Patina can't tell one hole from another. Two holes into one channel beside each other, or pins that reach the mouth, do this. So do two mouths in one pocket, between the same two flanges or in one inner corner. The message says what to change.

A blocked channel shows up as a long pocket where nothing flows. A short one, less than about 3.5 times as long as it is wide, isn't seen, and neither is a blockage that the fluid can flow round. A wall that is almost exactly as thick as your limit is "Inconclusive", so make walls a little thicker than you ask for. Right at the face of the part, voxels round the edges, so between two countersunk mouths a wall needs a few voxels more.

### What flows through it?

For the same kind of part. A pressure drop needs its fluid in `requirements.yaml`, and the heat transferred needs both, with what each is, how much flows and how warm it enters.

| Check | The question | In plain words |
| --- | --- | --- |
| **Pressure drop** (`pressure_drop`) | How much pressure does a fluid lose on its way through? | The pump has to push at least that hard. Narrow and long channels lose more |
| **Heat transfer** (`heat_transfer`) | How much heat goes from the warmer fluid to the colder one? | In watts, for the whole part |

**Both show a number, and are always inconclusive for now.** Patina measures the channels on the finished part and puts them into formulas that we tested against textbook examples. We haven't compared the numbers with printed parts yet, so don't rely on them. Against [two exchangers that others measured](verification.md#compared-with-measured-heat-exchangers), the pressure drop came out between 38% too low and 33% too high, and the heat up to 23% too high. In a gyroid, or where the channels of both sides don't run along each other, Patina counts only part of the metal between them, which can give far too little heat. It also takes all walls of a channel to be equally warm there, which can give twice too much with thin walls and fast flow. The result says so.

**A narrow port can lose more pressure than all the channels.** So beside the number for the channels, the result has a rough estimate for the ports and headers. If that takes the fluid over your limit, the result says which opening to make wider.

The result lists what was measured: how many channels, how long, and how large. Compare that with what you wanted. Straight, equal, round or rectangular channels at least 8 voxels across work best. For any other shape the number is only a rough guide. For a gyroid or another lattice that repeats along the way, Patina simulates the water or oil flowing through it, which can take the whole time limit of 2 minutes. That gives the pressure drop of the lattice alone, without ports and headers, and it can still be up to three times too low in a dense gyroid. For the heat, it also simulates how warm the fluid gets in the same piece of the lattice, with all of its walls equally warm, and uses that instead of the formula for a pipe. That number is still only a rough guide: in one gyroid it came out 13 to 26% lower than another simulation's. It takes a minute or two more for each fluid, so with two fluids give the build more time. Without it, the result says so and uses the formula for a pipe. There is no number if the fluids leak, and none for the heat if they flow across each other or the file names no material.

## Print it

None of this changes a result. Everything here works on a saved version, and the app has it under **Printing…** and **Export or report…**.

**Say which way up it is printed.** Up is z, unless `requirements.yaml` has a line such as `build_direction: [1, 0, 0]`, which stands the part on its side with x up. The overhang check then looks at it that way, and the 3MF file has it that way up. You approve it like any other change.

**Open it in your slicer.** `patina slice 3` writes version 3 as 3MF and opens it in PrusaSlicer, OrcaSlicer or Bambu Studio, whichever it finds first. `--with orcaslicer` picks one. Patina brings no slicer. The print time that your slicer shows, for your own printer, is the one to go by for plastic.

**Estimate a print in metal.** `patina print-estimate 3` shows how much space supports would fill, and a time and a cost for a metal powder bed. Patina knows nothing about your printer, so write a `printer.yaml` in the project first. It takes only what you give it, and says what is missing:

```yaml
currency: EUR
layer_height: { value: 30, unit: µm, source: our build settings }
time_between_layers: { value: 10, unit: s, source: timed on our printer }
scan_rate: { value: 7.5, unit: mm3/s, source: speed × line distance × layer height }
fixed_time: { value: 1, unit: h, source: timed on our printer }
support_density: { value: 30, unit: "%", source: our slicer }
price_per_hour: { value: 60, source: our own price list }
powder_price: { value: 80, unit: per kg, source: the last invoice }
powder_lost: { value: 10, unit: "%", source: our records }
fixed_cost: { value: 25, source: our own price list }
```

These numbers are made up. **Expect it to take longer than the estimate:** in five jobs that others timed, it was [2% to 27% too low](verification.md#time-and-cost-of-a-print). `--copies 4` puts four on the plate. Patina doesn't know whether they fit.

**Compare a scan of the print.** `patina compare-scan 3 scan.stl` lays a scan over the version and says where there is more or less material than there should be. The app colours the part by it: blue is less, copper is more, and dark places weren't scanned. Save the scan as STL in mm, without the table it stood on. Patina can't tell a bad scan from a bad print, so [compare the numbers](verification.md#compared-with-a-scan) with how exact your scanner is.

**Find out what your printer can do.** The [print test](../examples/print-test) is a small plate with slopes, bridges, ledges, walls and gaps in steps. It fails its checks on purpose, and the window shows where:

![The print test with its thinnest rib marked in red](assets/window-failed.webp)

## Examples to look at

Each is a project of its own. Patina's tests build them and check that they still give the same results.

| Project | What it shows |
| --- | --- |
| [Bracket](../examples/bracket) | A shelf bracket with a light web. Sliders, regions, and a safety factor that stays inconclusive because the lattice is too fine for the voxels |
| [Light block](../examples/light-block) | A block with a lattice inside, 37% lighter than a solid one: thinnest wall and trapped powder |
| [Heat exchanger](../examples/heat-exchanger) | Fine channels for two streams of water, like one that was measured. Leaks, the wall between the two, and a pressure drop and heat that stay inconclusive. It needs voxels of 0.05 mm |
| [Print test](../examples/print-test) | Pieces in steps on both sides of the printing limits, to print and measure. It fails its checks on purpose. It needs voxels of 0.1 mm |
| [Test strip](../examples/test-strip) | A strip held at one end, simple enough to work out by hand. Patina's movement is within 1% of the formula, and the safety factor stays inconclusive at the held end |

To try one, copy its folder first, so that the original stays as it is. For the bracket, use `patina example <folder>` instead.

```sh
cp -R examples/test-strip ~/test-strip
patina check --project ~/test-strip --voxel 0.25
```

The results end with a note that you haven't approved the requirements, which is right: you decide that, in the app.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| "requirements.yaml has changed since it was last approved" | Open the project in the app and choose **Read it over**. If you didn't change it, find out who did before you approve |
| A build runs out of time or memory | Use larger voxels, or raise the limits in `patina.yaml` |
| The same result stays inconclusive | Read its reason. If the limit is met only just, make the part a little thicker. If it is at the edge of a screw hole, or the material can't be simulated, no change of shape will settle it |
| The agent goes round in circles | Tell it to go back to the best design so far. Patina keeps it |
| "Patina only runs models inside a sandbox, so nothing was run" | Read the rest of the message. On Ubuntu 24.04, an administrator may have to [allow the sandbox once](installing.md#linux). It can't start in most containers, or inside another program's sandbox |

Found a mistake in a check? Please [open an issue](https://github.com/nabeel-w/Patina/issues). A wrong pass is the most serious bug that Patina can have.
