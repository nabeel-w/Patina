# A tour in pictures

What Patina looks like while you use it: first the [desktop window](#the-window), then the [terminal app](#the-terminal). The [user guide](guide.md) has the same steps in words.

> [!NOTE]
> **What is real here.** Every part was built and checked by Patina on a Mac on 1 and 2 January 2027, with the code of 0.1.0-beta.1, and every result is its own. The limits, the loads and the prices are made up. Where an agent talks, it is a real one: Patina's own agent with `gpt-6-luna`, on a ChatGPT plan. Its words are as it wrote them, mistakes included.

## The window

### Start without any AI

![The first screen, with two choices: "Try the example", and "Choose a folder…" to start or open a project](assets/window-welcome.webp)

**Try the example** opens a finished shelf bracket. It needs no account. A project is only a folder, so you can also open one of your own.

### Approve what the part has to do

![The review of the bracket's requirements: its material, load, screws and four limits on the left, and the file as it would be on the right, with Skip and Approve below](assets/window-review.webp)

Nothing counts until you have read it here and pressed **Approve**. That is the only place where a requirement can be approved.

### Read each result

![The bracket after a check: mass, size and single body passed. The safety factor is inconclusive and open, with the reason, the method and the voxel size](assets/window-result.webp)

Mass, size and single body passed. The safety factor is **inconclusive**: a wall of the lattice is only 1.57 mm thick, which is too few voxels for the simulation to be trusted. Patina says that, and which voxels would do, instead of showing a number that looks fine.

### See where it fails

![A print test with 2 of 5 requirements passed. The view has moved to a thin rib, marked in red, because the thinnest wall is 0.298 mm and has to be at least 1 mm](assets/window-failed.webp)

This is the [print test](../examples/print-test), which fails on purpose. The button beside a result turns the part to the place that it is about.

### Move a slider

![The bracket cut open at 15 mm, which shows the lattice inside. On the right are sliders for the plate, the screw hole, and the lattice's cell and wall](assets/window-sizes.webp)

The sizes come from the model. Move one, and Patina builds the part and checks it again, without any AI. The scissors cut the part open at any height, and solid material shows slanted lines there. The part stands on a grid in millimetres, with arrows at the origin.

### Talk to an agent

![A conversation in the window. The agent built, checked and changed sizes, and Patina says that every requirement passed. Asked what to look at, the agent answers that nothing checks the shelf's load. The bracket is copper, because it isn't saved yet](assets/window-chat.webp)

"Can you make it lighter and still keep every limit?" It went from 106 g to 85.4 g in about 40 seconds. The line marked **Patina** comes from the checks, and the agent's own words are below it. Once saved, it turned green:

![The same bracket saved as version 5, green with patina, with 4 of 4 requirements passed](assets/window.png)

### Put an agent on each shape

![Three agents at work on a shelf for hats: one has kept its shape, one builds and one checks. They have used 155,034 tokens together](assets/window-agents.webp)

This plain shelf bends too much. Patina asked the model for three ideas, and then [started an agent for each](agent.md#one-agent-for-each-shape), which don't see each other's work. All three had kept a shape after about a minute.

### Compare shapes

![Estimates for 150 designs of four shapes, by mass and movement. The lightest good one is chosen, two ribs with 78.2 g and 0.0459 mm, and shown from below](assets/window-shapes.webp)

Patina then tries sizes of each shape by itself, without any AI. Each point is an estimate, never a result. The best ones are in full colour, and the empty ones don't look good enough. Two ribs beat every good design of the others. The closed box has no point, because the simulation gave no number for it at any size.

**Good enough here isn't a pass.** Checked with finer voxels, the chosen design moved 0.0374 mm where 0.06 mm is allowed. But that number still depended too much on the voxels, so the result is inconclusive. [More about this run](simulation.md#comparing-shapes).

### See the stress

![The shelf from below, coloured by stress up to 20 MPa. It is brightest beside the two screws, and dark around the windows in the ribs](assets/window-shelf-stress.webp)

Another shelf for the same job, written by hand, with 6 kg on it. The stress is highest beside the screws, and low where the ribs have their windows. It moves 0.0414 mm.

### Watch it turn green

![The same shelf as a saved version, green with patina, with 4 of 4 requirements passed](assets/window-passed.webp)

Saving builds and checks the part once more. Only a saved version in which every requirement passed gets its patina. The line in amber stays: the requirements don't say where the load and the screws have to be, so a model could make it easier for itself by moving them.

### See the heat

![A heat sink from below, coloured by temperature from 42 to 152 °C. A square in the middle, where the chip is, is brightest](assets/window-temperature.webp)

A heat sink in stainless steel, with 25 W from a chip underneath. It gets to 152 °C where 90 °C is the limit, and the result is still inconclusive, not a fail. [Temperatures can't pass or fail yet](heat.md).

### Look inside a heat exchanger

![A heat exchanger cut open, which shows its fine channels. No leaks were found and the wall between the fluids passed. Two pressure drops and the heat transfer are inconclusive](assets/window-exchanger.webp)

The [heat exchanger](../examples/heat-exchanger) has no leaks, and 0.6 mm of metal between its two streams. Its pressure drops and its heat come from the channels measured on this part, and [are always inconclusive for now](heat.md#how-far-off-it-is).

### Keep every version

![The light block cut open, green, with four versions below it: version 1 didn't pass, the other three did](assets/window-versions.webp)

The [light block](../examples/light-block) in four versions. The first was too heavy, and stays bare copper. An agent made the last one, in [the terminal](#talk-to-an-agent-there).

![Versions 3 and 4 side by side, both cut open, with the result of each requirement for both. The mass went from 55.1 g to 53.1 g](assets/window-compare-cut.webp)

Any two can be put side by side, with every requirement for both. The agent made the cells of the lattice larger.

### Answer an agent

![The review of a change that an agent suggested, marked as stricter: the mass from at most 70 g to at most 50 g, with the agent's reason, and Skip, Reject and Approve](assets/window-review-change.webp)

An agent can suggest a limit and give a reason. The review says whether the change is stricter or looser, and shows the whole file as it would be.

**The agent made a mistake here.** It was asked for a limit with a little room to spare, and proposed 50 g for a block that weighs 53.14 g. Its own design would fail that. This is why only you can approve a requirement.

### Take it with you

![Export or report, for version 1: open it in a slicer, or save it as 3MF, STL, VDB, or a report as PDF or Markdown](assets/window-export.webp)

![An estimate for printing the shelf in metal: how much space supports would fill, about 9 h 51 min and 636.55 EUR, and how far off such an estimate can be](assets/window-print.webp)

The time and the cost come from your own numbers about your printer, which are made up here. Patina ships none, and says how far off such an estimate has been.

### Find anything

![The list of everything the window can do, with a box to search it](assets/window-palette.webp)

`Cmd+K` on a Mac, or `Ctrl+K`, lists everything the window can do.

## The terminal

`patina chat` opens the same project in a terminal, and `patina watch` follows the work of another agent.

### Start

![The terminal app's first screen: the logo in blocks, the model, and the keys to send, to review and to list every command](assets/terminal-start.webp)

### Talk to an agent there

![A conversation in the terminal. The agent changed sizes, and one build failed before the next one worked. Patina says that every requirement passed. Then the agent proposed at most 50 g, which waits. The requirements and three versions are on the right](assets/terminal-chat.webp)

A line runs down the side of everything that the agent says, so its words can't pass for Patina's. "Every requirement passed" comes from Patina. The line at the bottom says that a change waits for you. It is the 50 g from [above](#answer-an-agent).

### Read what waits

![The review in the terminal: who proposed the change, the reason, the whole file, and the mass marked as stricter. It says to approve it in the desktop app](assets/terminal-review.webp)

The review shows the agent's reason and the whole file as it would be. In the terminal you can reject a change or skip it, and this one is worth rejecting. Approving is done in the window.

### Open a version

![Version 4 in the terminal: five requirements passed, and what changed from version 3: a cell of 12 instead of 10, a wall of 1.5 instead of 1.4, a rim of 1.5 instead of 1.6, and 3.6% less volume](assets/terminal-version.webp)

The agent's design, saved as version 4. Anything that changed since the version before is listed.

### See the part

![The part's own window: the bracket cut open at 30 mm, on a grid numbered in millimetres, with arrows for x, y and z at the origin](assets/window-part.png)

`Ctrl+G` opens the part in a window of its own, to turn it and cut it open. So does `patina view`. The window shows each new build by itself.

![The shelf bracket drawn in grey blocks in the terminal, with its size, the values of its sliders, and the reason that no window can open](assets/terminal-part.webp)

Where no window can open, such as over SSH, Patina says why and draws the part in the terminal. Blocks work in every one. A terminal that can show images gets a sharper picture, though nobody has looked at that in a real one yet.

### Watch another agent work

![The terminal app without a conversation: three results passed, the safety factor is inconclusive with its reason, and no versions are saved yet](assets/terminal-watch.webp)

Leave `patina watch` open beside Claude Code or any other agent.

### Find a command

![Every command of the terminal app with its key, such as Ctrl+R to review and Ctrl+G to open the part in a window](assets/terminal-commands.webp)

## Try it yourself

[Install Patina](installing.md), and choose **Try the example**.

## How the pictures were made

- **The window** is the real app on macOS, built from this repository. Nothing was drawn in afterwards. The first screen was cut to its middle, and the terminal's first screen to its top left corner, because the rest showed an email address or the path of a temporary folder.
- **The terminal** pictures are the real `patina chat` and `patina watch`, in a terminal that [xterm.js](https://xtermjs.org) drew. A script typed the messages, and the answers came from the model. Your own terminal will use its own font. For the part in blocks, the script pretended to be connected over SSH.
- **The conversations** in the window and the work of the three agents are from 2 January 2027, as they came. Each was run once.
- **The shelf for hats and the heat sink** were made for these pictures and aren't among the [examples](../examples). The other parts are.
