# Changelog

Notable changes to Patina. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org).

<!--
Add changes under Unreleased, in the pull request that makes them.
Write for users: say what they can now do, or what stopped going wrong.
End each line with the issue or pull request, for example (#12).

Use only the headings you need, in this order:

### Check results   A check, formula or solver now gives different answers. Say which, why and by how much.
### Added           New features
### Changed         Changes to existing features
### Deprecated      Features that will be removed
### Removed         Features that are gone
### Fixed           Bug fixes
### Security        Fixed vulnerabilities
-->

## [Unreleased]

### Check results

- `heat_transfer` now counts that the sides of a channel are cooler or warmer than the wall between the fluids. That gives less heat, most of all in steel: 206 W instead of 294 W for one design in 316L, where 203 W was worked out by hand. It stays inconclusive. For lattices, and channels that Patina can't cut across, nothing changes, and the result says so (#295)
- `overhang_angle` now gives an answer for a short bridge, such as a flat strip 1.4 mm wide at the top of a hole, when the check starts at 0.25 or 0.125 mm voxels. It tries 0.1 mm next, which is enough for a bridge. Before, it went on to 0.0625 mm, which could need more memory than there is. What passes is the same (#296)
- `safety_factor`, `max_stress`, `deflection`, `stiffness` and the other simulated checks now have an answer where another check, such as `overhang_angle`, needed smaller voxels. They are simulated on voxels of up to 0.25 mm made from the same part, or smaller if you ask for that. Before, they used the small ones and mostly ran out of time or memory. What a result needs to pass or fail is the same, but a part that could just be simulated on the smaller voxels can now get a slightly different number. If a build with smaller voxels fails, Patina builds the part before it once more to simulate it, if there is time left (#293).
- `pressure_drop` and `heat_transfer` in a gyroid or another lattice now wait until the speeds of the [simulated flow](docs/simulation.md#how-the-flow-is-solved) have settled, not only its pressure. Before, the flow could stop while it was still changing to another pattern: in one gyroid cell at a Reynolds number of 100, the pressure drop came out 1.07% low and the speeds 23% off, and at 75 it was up to 0.5% low. Such flows now take longer, up to about three times as many steps, and a fast flow that never settles, which could be called steady before, now says so (#282).

### Added

- Where a stress can't be trusted beside a sharp inside corner, the result says how large a fillet has to be. Beside a corner or a support, it also shows the highest stress away from there, if that has settled. Neither passes or fails anything (#297).
- `pressure_drop` gives a rough estimate for ports and headers beside the number for the channels, from published loss coefficients. If it takes a fluid over its limit, the result says which opening to make wider, and an agent is told to do that. It decides nothing. `estimate` has both formulas, for a channel that gets narrower or wider at once (#294).
- `patina check` and `patina save` take `--finer` with `--voxel`: they start with that size and use smaller voxels if a check needs them. After such a check, Patina gives the command that does the same again (#293).

### Changed

- `patina bench` confirms most passes now. The finer build checks only what had passed, may use up to half of the computer's memory, and tries voxels of 0.7 times the size when half needs too much. Before, 1 of 11 passes of the last tries could be confirmed, because simulating a stress that decided nothing took most of the memory. The report names the size that confirmed a pass (#298)
- When a check builds the part again with smaller voxels, Patina says which requirement needs them and where. It no longer says "use larger voxels" about ones that it chose itself (#293).
- An agent can send one edit of the model after another, each with the revision from the reply before. Until now, only a whole file gave the next revision, so the second edit was often refused, and the agent had to read the project again. An agent that never read the whole model still can't replace it (#284).
- The report of `patina bench` lists the numbers that Patina can't pass or fail yet, such as the heat that an exchanger carries, beside what was asked for, and says which miss it. It changes no result and no count, and doesn't compare a number that Patina has a doubt about (#287).
- When a build is refused, the message says what would fit: the largest port for a manifold and where its middle has to be, the voxel size that a thin wall needs, and how far a region without any surface is from the nearest one (#286).
- A failed `overhang_angle` says how far the flat place reaches, which the slope under it has to fill, and that a rib thinner than its shelf leaves the rest flat. The building block guide for agents shows a shelf that prints without supports. The check itself is the same (#285).
- After a failed check, an agent that you connect hears how far off each number is, where there is room to change, such as material that a strong part could do without, and to go on while its changes help. Before, one often stopped with a failure that it could still fix (#288).

## [0.1.0-beta.1] - 2027-01-02

### Check results

- `pressure_drop` in a gyroid or another lattice now comes from a [simulated flow](docs/simulation.md#flow-through-lattices) through the finished part, if the lattice repeats along the way. Before, it was the formula for a pipe, which can be far too low: 13.5 Pa instead of about 286 Pa in one gyroid cooler with 1 L/min of water. The check can take the whole time limit now. The result is still always inconclusive, leaves out ports and headers, and can be up to three times too low in a dense gyroid (#80).
- `heat_transfer` where a fluid flows through a gyroid or another lattice now takes how well its walls take heat from a [simulated temperature](docs/simulation.md#on-a-finished-part) in the same repeat as the simulated flow. Before, it was the formula for a pipe, which knows nothing of a lattice's shape. Each fluid can add a minute or two, so a build may need more than its default 2 minutes, and without the time the check says so and uses the pipe's formula. The result is still always inconclusive (#267).
- `heat_transfer` now counts the metal between neighbouring channels, into which a thick wall [spreads heat](docs/verification.md#heat-through-the-metal-between-channels). Before, only the metal straight between the channels counted. That changes little where the channels are close together: less than 1% more heat in three benchmark problems. In a thick plate with fine channels it was up to 43% too low. The result still says so where Patina can't cut across the channels, as in a gyroid (#247).
- `safety_factor`, `max_stress`, `deflection` and `stiffness` now have an answer for PLA, PETG, heat-treated Ti-6Al-4V, and AlSi10Mg as built and stress relieved. Before, they were always inconclusive for these materials, because the list had no Poisson's ratio for them: it is now 0.3289, 0.33, 0.30, 0.337 and 0.340, each measured on printed material. They can now pass or fail under the same rules as for other materials. The one for PETG [varied a lot](docs/simulation.md#material-properties) between samples, so leave more room there. Each simulated result now says how the stiffness was measured (#227).
- `safety_factor`, `max_stress`, `deflection` and `stiffness` can now pass or fail. Before, they were always inconclusive. The limit has to be met or missed with 10% to spare, and the simulation has to be [trusted](docs/verification.md#when-a-simulation-passes-or-fails) there, so a stress beside a sharp inside corner or a held screw hole stays inconclusive. `max_temperature` still can't pass or fail (#218).
- `min_wall` and `min_gap` can be limited to one named region, such as a thicker wall behind a load face. The result names the region and its area. These requirements were listed as "Not checked" before (#170).
- The volume of a part with a sealed void no longer counts the void as solid. A 10 mm radius sphere with a 6 mm radius void measured 27% too high (#101).
- Volume is now measured on the exported surface, so other parts measure slightly lower, by 0.1% to 0.6% for a sphere, cube or 2 mm plate at 0.5 mm voxels, and by up to about 4% for parts or walls only a few voxels thick. `patina rebuild` says so for versions saved earlier (#101).

### Added

- Patina has a [website](https://nabeel-w.github.io/Patina/) with its documents, screenshots and the downloads of the newest release, a search through every page that also marks the words on them, and a part to make pass yourself. A [tour in pictures](docs/tour.md) shows the window and the terminal app step by step. It is made from the same files as the documents here (#241).
- [Heat and flow](docs/heat.md) follows heat and fluids from the requirements to the number, with every miss in one table, and [Tests](docs/testing.md) lists every test and what it proves (#241).
- Patina can start [one agent for each shape](docs/agent.md#one-agent-for-each-shape) that you want to compare, so that no shape is led by another. The model suggests an idea for each, and you can change them first. Press **One agent for each…** under **Ask for shapes…** in the desktop app, or run `patina shapes`. It works with an API key, a local model or a ChatGPT plan. One limit on tokens holds for all agents together, and one on cost if you set it. Your design and your requirements stay as they are (#265).
- `patina view`, and Ctrl+G or `/view` in the terminal app, open the last part built in a window of its own, to turn it, cut it open and see a simulation's colours. It shows each new build by itself. It needs the desktop app. Without it, or over SSH, Ctrl+G draws the part in the terminal as before, and `/picture` always does (#276).
- The part stands on a grid in millimetres, with its origin and the directions of x, y and z. Seen from below, the part hides the grid. A button hides both (#276, #278).
- `requirements.yaml` can say [which way up the part is printed](docs/verification.md#another-way-up), with `build_direction`. The overhang check looks at the part that way, and a 3MF file has it that way up. Before, up was always z, and you had to turn the model with its loads. You approve it like any other change (#84).
- [`patina print-estimate`](docs/guide.md#print-it) shows how much space supports would fill under a saved version, and a time and a cost for a metal powder bed printer, from your own numbers in `printer.yaml`. It is an estimate and never a result: in five jobs that others timed, it was 2% to 27% too low (#84). The desktop app has it under **Printing…** (#272).
- `patina slice` opens a saved version in PrusaSlicer, OrcaSlicer or Bambu Studio, if you have one of them. So does the desktop app, under **Export or report…** (#269).
- [`patina compare-scan`](docs/verification.md#compared-with-a-scan) lays a scan of a printed part over a saved version and says where they differ. The desktop app colours the part by it, under **Printing…**. It decides nothing, and hasn't been tried with a real scan yet (#270).
- A new example, the [print test](examples/print-test): a small plate with slopes, bridges, ledges, walls and gaps in steps, to find out what your printer can do (#271).
- `min_frequency` asks for the [lowest frequency](docs/verification.md#lowest-frequency) at which the held part shakes by itself, so that it stays clear of a motor's speed. It can pass or fail. `requirements.yaml` can say what the part carries, with `carries`, and needs to for a pass (#261).
- `buckling_factor` asks [how many times a load can grow](docs/verification.md#buckling) before the part suddenly bends away sideways. It can fail, but not pass for now (#262).
- `fatigue_factor` compares a load that comes and goes with a [fatigue strength that you give](docs/verification.md#loads-that-repeat). It shows a number, and is always inconclusive for now (#263).
- [`patina optimise`](docs/simulation.md#the-optimiser) looks for the lightest sizes that keep to your requirements, by trying other values of the model's parameters, without any AI. It builds the best design again with fine voxels and gives you the command that saves it. It can be stopped and goes on where it was (#78).
- The desktop app looks for lighter sizes too, with "Make it lighter…" under Sizes ([#259](https://github.com/nabeel-w/Patina/issues/259)). You choose which sizes may change and how far, see what it tries, and put what it proposes on the sliders. Nothing is saved until you save a version.
- [Compare different shapes](docs/guide.md#compare-different-shapes) by mass and stiffness, or another number that your requirements ask for. Ask an agent for some, and it keeps each with the new `keep_concept` tool. `patina explore`, or **Shapes** in the desktop app, then tries their sizes without any AI and shows which designs no other one beats. Select one to see it, and use it if you like it. The points are estimates, and only a saved version says what passed ([#79](https://github.com/nabeel-w/Patina/issues/79)).
- A check for the distance between two places on the part, such as a motor that has to sit 80 mm out from the wall: [`distance`](docs/verification.md#distance-between-two-regions). Before, a motor mount with an arm of 45.8 mm passed every check. Agents are told to propose it when you name a distance (#256).
- AlSi10Mg, Ti-6Al-4V and PLA have a thermal expansion measured on printed material, so a load can count the stress from temperature for AlSi10Mg, as-built Ti-6Al-4V and PLA too. Heat-treated Ti-6Al-4V still lacks a thermal conductivity, and for PETG and PA12 we [found none](docs/simulation.md#material-properties) that we could trust (#248).
- Agents now see whether a design comes closer to a limit for heat, pressure drop and temperature, although those results stay inconclusive. Before, Patina's own agent stopped after three checks, however much better its design got. A number that Patina has a doubt about doesn't count, and no result changes (#251).
- `patina bench` has seven heat exchanger problems beside the ten brackets, and a run without `--problem` now does all seventeen. Six of the new ones ask for heat or a pressure drop, which Patina can't pass or fail yet, so they can't count as solved, and the report names them. The guided mode can't do heat exchangers (#77).
- A load in `requirements.yaml` can count the [stress from temperature](docs/simulation.md#stress-from-temperature): a part that gets warmer wants to grow, and gets stress where it can't. It needs the `heat` list and the temperature at which the part has no stress. `safety_factor`, `max_stress` and `deflection` then show a number, and are always inconclusive for now. Only 316L has a thermal expansion with a source so far (#75).
- `requirements.yaml` can ask for `separate_fluids`, which fails if a fluid leaks into another or out of the part, or if a channel is blocked, and says where. `min_fluid_wall` is the thinnest wall between two fluids. Both look at the finished part and not at what the model marked. In [trials](docs/verification.md#leaks-between-fluids), no hole of 2 voxels or more passed, unless it led outside and all but touched the edge of a channel's mouth. They say nothing about pores or cracks in printed metal (#74).
- New building blocks for heat exchangers: a row of channels, fins, a manifold that joins a row to one port, and a gyroid core for two fluids with its headers and ports. Patina measures straight channels on the finished part: how many there are, their flow area, wetted area and hydraulic diameter. In [trials](docs/verification.md#measuring-channels) these were within 3% from 8 voxels across (#72).
- Agents can estimate heat transfer and pressure drop with formulas, for round and rectangular channels, fins, and counterflow and parallel flow heat exchangers. They are tested against [published examples](docs/verification.md#heat-transfer-and-pressure-drop) within 1%, and inconclusive outside their range. For a lattice they are only a rough guide (#73).
- `requirements.yaml` can say what flows through a part: water, or a fluid with your own properties, with its flow and its temperature at the inlet. It can ask for a largest `pressure_drop` and a least `heat_transfer`. Both show a number from formulas, with the channels that Patina measures on the finished part, and are always inconclusive for now (#73, #72).
- The formulas for heat and pressure drop are [compared with two heat exchangers that others measured](docs/verification.md#compared-with-measured-heat-exchangers). One is within its limits. The other misses them, in the pressure drop and with slow flow also in the heat, so both checks stay inconclusive. The formulas now cover [short channels](docs/verification.md#flow-that-is-still-settling), where a flow is still settling, and count the [heat that runs back along the wall](docs/verification.md#heat-along-the-wall) between the fluids. A new [example project](examples/heat-exchanger) has the channels of the first (#76).
- A model can mark where fluids flow through a part, such as the hot and the cold side of a heat exchanger, and where each enters and leaves. Patina measures each space, and stops the build if two fluids overlap, or a fluid and the solid do. `requirements.yaml` can name the fluids and openings that the part must have, with a `fluids` list (#71).
- Patina can build, check and save parts on Linux. Models run in a sandbox there, made with Bubblewrap, with no network, no access to your files and no other programs. On Ubuntu 24.04, a source checkout needs [one command](docs/installing.md#linux) from an administrator first, which Patina shows. The package does it for you (#61).
- The desktop app has a conversation of its own with Patina's agent, instead of a small terminal. Replies are formatted, each step is one line that opens, and you can stop it, go back to earlier conversations or ask for a second look. It says where your messages go before the first one. Your own Claude Code has a tab beside it (#235).
- One line in the desktop app always says what comes next, with a button for it: describe, approve, check, save. Ctrl+K, or Cmd+K on a Mac, finds everything the window can do (#235).
- Limits can be edited as a form in the desktop app. They still wait for your approval (#235).
- Saved versions can be exported as 3MF, VDB or STL, or written up as a report, from the desktop app (#212).
- The desktop app opens projects with your system's folder dialog and remembers the ones you opened last (#235).
- When a saved version passes, its copper part turns green with patina (#235).
- Patina can build, check and save parts on Windows. Models run in a sandbox there with no network and no access to your documents, other disks or registry. They can still read the files of programs installed in `C:\Program Files`, as [the architecture document](docs/architecture.md#the-windows-sandbox) says (#62).
- A [user guide](docs/guide.md) takes you from installing Patina to a checked bracket, and explains each check and what it can't tell you in plain words. Two new example projects, a light block and a test strip, sit beside the bracket (#69).
- `patina chat --guided` lets a small local model put building blocks together instead of writing C#, and `--thinking` asks it to think less or more. Both work with `patina bench` too, and [the first results](bench/README.md#result-in-the-guided-mode) are published (#68).
- `requirements.yaml` can hold the places that carry loads and supports where they are, with a `regions` list of least areas and boxes. If a model shrinks or moves one, the results that depend on it are inconclusive, so an agent can't pass by changing the problem. Without the list, results count with a warning (#89).
- Patina keeps the best design so far, and an agent can go back to it with the new `restore_best` tool. What was there before is kept too (#89).
- `patina bench --without-simulation` keeps the simulated results from the agent, to measure what they are worth (#89).
- The desktop app can look for a new version, if you let it, and install it when you say so. It first shows which checks give different results. Every update is signed (#65).
- Installers for macOS, Windows and Linux, called `patina-cad`, with the desktop app, the `patina` command, .NET and PicoGK inside. Each file is signed with minisign. macOS and Windows still warn about them, because they have no paid certificate (#64, #70).
- `patina report` writes a saved version up as Markdown or PDF: every requirement with its result, method and voxel size, the material's values with their sources, the assumptions, and how to repeat it. Whatever isn't certain comes first (#66).
- [docs/simulation.md](docs/simulation.md#compared-with-calculix) shows how the stress simulation compares with CalculiX, an established program, on three whole parts, one with a lattice (#48).
- `requirements.yaml` can say where heat goes in and out, with a `heat` list of regions kept at a temperature, heated, or cooled by air or a liquid, and a `max_temperature` check. `patina check` and `patina save` simulate it and give the highest temperature, always as inconclusive for now, and the desktop app can colour the part by the temperature (#57).
- `patina export` writes a saved version as 3MF, VDB or STL. A 3MF states its unit, and 3MF and VDB files carry the version, its verdict and each result (#67).
- `patina save` keeps the stress and movement of each load in a VDB file, and how it was solved in `results.json`. `check` tells agents where the stress and the movement are highest, near which region, and what changed since the version saved last (#88).
- The errors of the stress and heat solvers on problems with an exact answer are published in the [simulation document](docs/simulation.md#validation-cases), and CI fails if they change (#47).
- A first desktop app, built from source: a window that runs Patina's core beside it over standard input and output, with no network port, and starts it again if it stops. It shows the requirements with each result's method, voxel size and source, the changes waiting for review, and the versions, in Patina's colours. Edited limits wait in the review like an agent's, and approving stays in `patina review` (#50, #51, #54).
- The desktop app shows the part in 3D, simplified so that large parts stay quick, with the standard views and a section cut. A failed or doubtful result can show where on the part its problem is (#52).
- The desktop app can colour the part by the simulated stress under each load, on the Inferno scale, with the value under the pointer and grey where the stress can't be trusted. The range can be locked to compare versions (#57).
- Parameter sliders in the desktop app: moving one builds the part roughly and checks it once you let go, and the values can be typed, reset and saved as a version (#55).
- Two saved versions can be compared side by side in the desktop app: both parts, each one's verdict, each requirement's result, the parameters and the model's changed lines (#56).
- An agent panel in the desktop app: your own Claude Code, connected to the project, or Patina's agent, each in a terminal in the window (#53).
- Settings in the desktop app: subscriptions, then API keys, then local models, with their state, and your own defaults for new projects. Keys and sign-ins are typed into Patina's own commands, in a terminal panel (#58).
- `patina example <folder>` makes a copy of the example bracket to try Patina without an AI model, and the desktop app offers it on a first run, with a button to build and check the part (#59).
- `patina.yaml` can set `voxel_mm`, the voxel size that `patina check` and `patina save` start from (#58).
- Results of the size, wall, gap, overhang, single body, trapped powder and simulation checks now say where on the part they are, and each saved version keeps its surface and simulated stress (#52, #57).
- The terminal app opens on the Patina logo, shows the model's Markdown formatted, lists every command in a searchable Ctrl+K menu with hints for slash commands, brings back earlier messages with Up, and shows which tool is running (#171, #174, #175, #176).
- `patina chat` with no `--model` lets you pick a local model, a cloud model for each key, or your ChatGPT plan from a list, and `/model` changes the model during a conversation. The next conversation starts with the model you picked last (#172).
- The terminal app can show the last part built, as an image in terminals that can show one and in block characters elsewhere, with Ctrl+G or `/view` (#173).
- Saved versions can be opened in the terminal app, with their results and what changed from the version before, with Ctrl+Y or `/versions` (#177).
- Product, architecture, agent, verification and design documents, with a roadmap from M0 to M5.
- Logo, colour palette, and mock-ups for the desktop and terminal apps.
- Contribution guide, issue forms, and guides for coding agents.
- Proposed plan for simulation-driven design, and a clear split between what works today and what is planned.
- Project structure for TypeScript, C# and Rust, with one command each to set up, check, test and build (#9).
- Messages between the core and the geometry worker, defined once and shared by TypeScript and C#. Mismatched versions are refused with a clear error (#11).
- Every pull request is built and tested on macOS ARM64, Windows x64 and Linux x64, and reports the PicoGK version and a measured volume for each (#10).
- Starter material list for AlSi10Mg, 316L, Ti-6Al-4V, PLA, PETG and PA12. Every value has a source and a condition, values without a trustworthy source are left out, and you can add your own (#26).
- Preview images of a part from any angle, with section cuts and failed areas marked. They need no window or display (#28).
- A check for undersides too flat to print without supports, with the angle, width and position of each. Narrow flat strips that are held up are allowed, 0.5 mm by default, and every result says how many. Bridges held up on two opposite sides are allowed up to 2 mm wide (#24, #121).
- A check for sealed spaces that would trap powder, with the volume and position of each (#24).
- Suggested overhang and wall limits for metal powder bed printing, each with its source. You can add your own in a file (#24).
- Models can use `GyroidBlock` for a box filled with a gyroid that lines up with its faces, has a rim and drain holes, and leaves no sealed pockets (#121).
- Checks for the thinnest wall and the narrowest gap, with the width and position of each place that is too narrow. Ordinary corners don't count, and sharp edges where a lattice was cut are listed as inconclusive. (#23).
- Checks for mass, size and a single body. Each result is pass, fail or inconclusive, with the value, how it was obtained, and what to change. Loose pieces are listed with their volume and position. (#22).
- Structural formulas for axial, bending, bearing and hoop stress, cantilever deflection, column buckling and lattice stiffness. Each has a source and a valid range, and is inconclusive outside it (#25).
- Geometry worker that compiles a C# model, builds it in a separate process, and measures its volume and size. Compile errors give the line, column and code, and a model that crashes does not stop the worker (#12).
- `patina build <model.cs>` writes an STL and prints the volume, size and time. Set the voxel size with `--voxel`, parameters with `--param` and the file with `--out` (#17).
- Builds stop after 2 minutes or 4 GB of memory, together with everything they started. Change either limit under `limits` in `patina.yaml` (#13).
- Models declare their largest size with `[MaxSize(x, y, z)]`. Patina uses it to refuse a voxel size that could not fit in memory, and suggests one that does (#13).
- `patina save` keeps a version with its model, parameters, requirements, measurements and voxels. `patina versions`, `compare`, `restore` and `rebuild` list versions, show what changed, go back to one, and check that it still builds exactly the same (#27).
- On macOS, models run in a sandbox with no network, no access to your files and no other programs. They can write only to their own build folder. Patina refuses to build if the sandbox can't start (#14).
- Models that use files, the network, other programs, threads, reflection or a viewer window are refused before they run, with the line, the call and what to do instead. The sandbox is still what provides the safety (#15).
- Large lattices are measured about 10 times faster. A 100 mm gyroid cube with 0.25 mm voxels takes 3 seconds (#101).
- A model whose surface has holes is refused with an explanation. Before, it gave a wrong volume and a broken STL (#101).
- `bun run package` puts the geometry worker, .NET and the sandbox launcher in one folder that needs no .NET installation. The command and the apps are not in it yet (#16).
- `patina check` builds a project's model and checks the part against `requirements.yaml`: mass, size, single body, minimum wall and minimum gap. Requirements that Patina can't check yet are listed and never count as passed. `patina save` keeps each result with the version, and now stops if `requirements.yaml` has a mistake (#112).
- `patina check` can check that a part has its round through holes, with `through_holes`, a count and the smallest and largest diameter. It lists the size and position of each, but doesn't check where they are. A part that lost a screw hole now fails instead of passing (#145).
- `patina check` and `patina save` build again with smaller voxels when that could settle an inconclusive result, up to twice and within the project's limits. The part that was checked is the part that is saved. With `--voxel` they use exactly that size (#122). The agent's `check` tool does the same, shows its progress, and gives a next step that fits why it stopped (#151).
- `patina check` and `patina save` run the overhang and trapped powder checks. `strip_mm` and `bridge_mm` in `requirements.yaml` set how wide a flat strip may still be, 0.5 mm and 2 mm if you leave them out. An overhang limit of 0° is now refused, because every part would meet it (#135).
- Models can use building blocks for plates, bolt holes, bosses, ribs, fillets, gyroid infill and a beam lattice. Each has a tested size and says what to change when a size can't work. Agents find them with `read_docs "blocks"` (#21).
- Models can name places on the part, such as `bolt_holes` or `load_face`. `patina build`, `check` and `save` show the measured area and position of each, and `patina compare` shows how they changed. If `requirements.yaml` names a region that the model doesn't mark, `patina check` and `patina save` now stop and say which, also for projects made earlier (#20).
- Release workflow that builds, checksums and publishes assets when a version is tagged.
- `requirements.yaml` is read and validated, with the line and a suggested fix for each mistake, units converted in one place, and agent proposals kept apart until the user approves them (#19).
- Ten bracket problems for the benchmark, from easy to hard, two of which can't be solved as stated. Every load, limit and material value has a source or a hand calculation (#41).
- Searchable PicoGK reference for agents, generated from the installed package, with compiled examples and suggestions for method names that don't exist (#29).
- `patina build` suggests real PicoGK names under a compile error about one that doesn't exist, and shows the real signatures when a method is called wrongly (#29).
- `patina mcp` offers Patina's tools to your own agent, such as Claude Code, over MCP: search the PicoGK reference, propose requirements for your approval, write the model, build it with progress and cancelling, set parameters, and compare versions. Successful replies end with a suggested next step, and refusals say what to change (#30).
- Agents connected over MCP can ask how to write a Patina model and get a working example, and a failed build now names `params.json` when a saved value no longer fits the model (#30).
- Agents connected over MCP can check the part against your requirements with `check`, run a structural formula with `estimate`, and see the latest build from any angle, with a section cut, with `render`. An estimate says when it applies and where it comes from, and never passes a requirement (#30).
- `patina connect claude` gives your own, unmodified Claude Code Patina's tools in one project, with instructions for designing a part. `patina disconnect claude` removes both. Patina never reads your Claude login (#32).
- `patina chatgpt sign-in` lets Patina's own agent use your ChatGPT plan, with "Continue with ChatGPT" in your browser, following OpenAI's flow for open-source apps. The sign-in stays in the system keychain, refreshes itself and is revoked by `patina chatgpt sign-out`. Use it with `patina chat --provider chatgpt` (#34).
- `patina chat --provider` runs Patina's own agent with your own API key for Anthropic, OpenAI, Amazon Bedrock, OpenRouter or Vercel AI Gateway. `patina keys set` tests a key and keeps it in the system keychain, never in a file. Each reply shows the tokens and an estimated cost, and `--max-cost` stops the conversation before it would likely go past a limit in US dollars (#35).
- `patina chat` runs Patina's own design agent in the terminal, with a local model through Ollama or another OpenAI-compatible server. It uses Patina's tools, stops when code says the part passes or a limit is reached, and saves each conversation so you can resume it. You approve requirements with /review (#33).
- `patina agent` starts Gemini CLI, GitHub Copilot CLI, OpenCode or Codex, if you have one installed, over the Agent Client Protocol with Patina's tools. The agent handles its own login, and you answer every permission request it makes (#36).
- `patina review` shows each change to the requirements that an agent proposed, and lets you approve or reject it. It works only for a person at a terminal, so an agent can't approve its own proposal by running it (#137).
- `requirements.yaml` can list what the part needs that no check looks at, such as screw holes, under `not_covered`. `patina check`, `patina save` and the `check` tool repeat the list, and agents must fill it in when they propose requirements (#145).
- Agents connected over MCP have a new tool, `read_project`, which shows the current model, its parameters and the requirements. To replace a whole model, `write_model` now needs the revision that `read_project` gave, so an agent can't replace a model it hasn't read, or one that you have changed since (#149).
- Agents connected over MCP can ask `read_docs` how requirements are written, with an example, every check and its units (#144).
- `patina save` says whether the version passed: every approved requirement passed, at 0.25 mm voxels or finer. `patina versions` marks the versions that did, and a pass that its own results don't support is refused (#31).
- A change to `requirements.yaml` made outside Patina now waits for your approval in `patina review`. Until then the `check` tool refuses to check against it, `patina check` warns and exits with 1, and no version can pass with it (#31).
- `patina chat` fills the screen when you are at a terminal. Replies appear as they are written, each tool step is one line that you can open, and `Ctrl+K` lists every command. You can stop the agent, switch between saved conversations, and approve proposals with `/review`. `--plain` keeps the lines of text, and `--colours` helps where the colours look wrong (#38).
- `patina chat` shows the requirements, with the latest result for each, and the saved versions beside the conversation. You can read and approve proposals without leaving the app (#39).
- `patina watch` shows the same while another agent, such as your own Claude Code, works on the project. It says when a change waits for you, and lets you approve or reject it (#39).
- Type `/concerns` in `patina chat` to have the model look for gaps in the design, such as a missing load, another material than you asked for, or a requirement that is missing. It gives a reason for each. It is only an opinion, and can't change a result or a limit. `patina bench reviewer` measures how many planted gaps a model notices (#37).
- `patina bench` gives an AI model ten bracket problems with nobody at the keyboard, saves every try, and reports what passed, false passes, checks, time and cost. `patina bench compare` puts two runs side by side. It works with local models, your own API key, Codex, and Claude Code with an API key, on macOS (#40).
- A stress solver that works directly on voxels, as a library with tests. It takes loads and supports from `requirements.yaml`, on the regions that the model marks. No command uses it yet (#42, #43).
- A solver for steady heat conduction on the same voxels, as a library with tests: temperatures, heat flow and convection at a surface. No command uses it yet (#45).
- `patina check` simulates requirements for a safety factor, stress, movement or stiffness, and shows the numbers and where they are (#44).
- Every simulation runs at two voxel sizes. The result says so if they differ by more than 10%, or if the highest stress is beside a tight inside corner or at the edge of a support, where it can't be trusted (#46).
- A Poisson's ratio for 316L stainless steel in the material list (#44).

- A [security policy](SECURITY.md) says how to report a problem privately, and [docs/security.md](docs/security.md) what Patina protects you from, what it doesn't, and what a review before the first release found (#63).

### Changed

- The part looks sharper and more like metal: soft shadows, darker corners and holes, smoother curves and finer edges. Where it is cut open, solid material is now drawn as solid, instead of as a hollow shell (#276).
- In the guided mode, Patina now says how far an arm may reach, how thin it may be or how high the wall plate must be when the slope under it is too flat or too close to its limit. Before, it only said to make the reach smaller (#228).
- The desktop app shows when an agent is building or checking the part, whichever tab is open (#240).
- After a check that passed, agents point to **Save a version** in the desktop app before the command for a terminal (#240).
- The desktop app is easier to read: requirements in plain words with rounded values, which open for the exact number and how it was found, versions as pictures, a review that takes the whole window, and settings that start from what you have (#235).
- The part in the desktop app looks better, with softer light, shadows, smoother curves and twice as many triangles. Stress and temperature colours now match their scale exactly (#235).
- The columns of the desktop app can be resized and folded away, and become tabs in a narrow window (#231).
- In the terminal app, `/clear` and Ctrl+L clear the screen, and saved conversations moved to Ctrl+S. It also has more room in a small terminal (#235).
- In the guided mode, a wall or a gap that is too close to its limit to confirm now comes with a size that would be enough (#223).
- Patina's own agent stops when the same error comes back four times in a row, instead of using up its limit (#68).
- Requirements are approved only in the desktop app's review. `patina review`, `/review` in `patina chat` and Ctrl+R in the terminal app show each change and can reject or skip it. An agent can no longer approve by running `patina review` in a terminal it imitates, but a program running as you can still edit the files itself, which is a [known limit](docs/security.md#known-limits) (#205).
- Stress is simulated 9 to 20 times as fast at 0.25 mm voxels, and 3 to 9 times at 0.5 mm, with the same answers. It needs about twice the memory, and works as before if that isn't there (#206).

### Fixed

- A model that sets an element of a vector by its index, as in `v[axis] = 1`, no longer builds. The error names the line and [says what to write instead](docs/agent.md#what-a-model-can-use). A fault in .NET 10 could set x instead of the axis, and give the part another shape without a word (#279).
- A building block can no longer refuse a correct direction, or mark the wrong side, because of a fault in .NET 10. It was seen only in a long test, where a plate refused to give its bottom face (#207).
- The part drawn in the terminal app no longer covers the ends of the conversation's lines beside it (#276).
- The guided mode for small models no longer refuses a bracket with a size that it named itself, and always says what to change (#255).
- A build that takes longer than 10 s no longer ends now and then with "The model ended its process before saving a part". PicoGK counted the memory of shapes while they were being changed, and Patina now stops it from doing that (#230).
- The desktop app no longer keeps a message about a check after an approval or a newer check made it untrue, and offers smaller voxels only where they can help (#240).
- The next step in the desktop app no longer says that 0.25 mm voxels are enough when a result may need smaller ones. Without a model, it says to ask the agent for one (#240).
- When you look at an older version in the desktop app, or compare two, the requirements say that their results are about the latest check. The words about a first pass no longer show over a version that didn't pass (#240).
- The desktop app shows the whole reason why an AI model isn't ready, says when proposed requirements wait for you, and no longer reports an error inside its page at every start (#240).
- Moving one slider in the desktop app no longer undoes a size that was changed outside the window. If both changed the same size, it asks which one counts (#235).
- `patina check` keeps the part it checked, so the desktop app no longer shows an older part beside newer results. A caption says which part is on screen (#235).
- Showing a place on a part that is cut open no longer marks empty space, because the cut is lifted first (#235).
- Ctrl+K and then Enter no longer leaves the terminal app. Leaving comes last in the list, and asks first (#235).
- Warnings from libraries no longer appear over the conversation in the terminal app (#235).
- A pass that allows narrow flat strips no longer reads like a failure (#235).
- The desktop window no longer scrolls away from its own header (#235).
- `patina rebuild` also puts back a version's surface if it is missing or damaged, so the desktop app can show versions from a cloned project again (#67).
- `patina check` no longer leaves a good teardrop hole inconclusive when it chooses the voxel size itself. For an overhang it now tries 0.5, 0.2 and 0.1 mm instead of 0.5, 0.25 and 0.125 mm. The last build has about twice as many voxels, so a large part reaches its time or memory limit sooner (#166).
- `patina agent` no longer leaves the agent running when Patina is ended from outside or its terminal window is closed, and a second Ctrl-C no longer hangs when the agent refuses to stop (#189).
- `patina agent codex` no longer lets Codex change files in the project without asking. Patina sets Codex to its read-only mode first, so it now also asks before it uses Patina's tools that change something (#188).
- `patina bench` with Codex in its read-only mode no longer refuses Patina's own tools (#188).
- A pressure in a round hole was simulated too high: by 8% in a deep one that lies exactly on the voxels, and by up to 27% in one only a few voxels deep. Patina now measures how much of a face a mark leaves out along its edges, instead of estimating it (#187).
- `patina agent` no longer hangs when an agent asks for permission for several steps at once. It asks about them one at a time (#190).
- `patina agent` shows the values a step would use when it asks for permission, also with OpenCode, which showed only `{}`. If the agent gives no details, the question says so (#157).
- When an agent such as Codex fails with only "Internal error", `patina agent` now also shows the reason it gave (#36).
- Large parts that are rounded or mostly empty are no longer refused although they fit in memory, such as a 200 mm sphere with 0.25 mm voxels. A solid that is too large is now stopped a few seconds into its build, and the error suggests a voxel size to try (#130).
- Saving or restoring a version while something else reads `params.json` no longer fails at random with "is not valid JSON", which happened mostly on Windows (#120).
- Solid parts that fit in the memory limit are no longer refused before they are built. With the usual 4 GB and 0.25 mm voxels, the largest cube is now about 194 mm instead of 177 mm (#109).
- The example bracket is one connected piece. Its lattice only touched the plates before. Agents connected over MCP are now told to make shapes overlap (#123).
- The wall and gap checks are about three times faster on macOS for large lattices, with the same results. A 100 mm lattice with 0.25 mm voxels takes 14 seconds instead of 45, including the build (#124).
- For contributors: the voxel file tests no longer fail at random on Windows with "being used by another process" (#105).
- `patina connect claude` says what to do when Claude Code can't start in a folder, such as one with "&" in its name on Windows (#63).

### Security

- On Windows, somebody else's project could run a program of its own outside the sandbox when you connected Claude Code, opened its panel or started another agent there, if that agent was installed with npm. Patina now starts agents so that Windows doesn't look for programs in the project. On every system, it also ignores folders such as `.` on the PATH (#63).
- When Patina runs from source, agents no longer load a project's `bunfig.toml` and `.env` with Patina's tools, which could run code that the project chose. The compiled `patina` never did. If you connected an agent by hand, connect it again with the [new command](packages/mcp/README.md) (#63).
- `patina connect claude` and the desktop app warn when a project already has instructions for Claude that Patina didn't write, and the lists of saved conversations no longer print control characters or line breaks from a project (#63).

[Unreleased]: https://github.com/nabeel-w/Patina/compare/v0.1.0-beta.1...HEAD
[0.1.0-beta.1]: https://github.com/nabeel-w/Patina/releases/tag/v0.1.0-beta.1
