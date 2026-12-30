# Decisions

## Made

| # | Decision | Reason |
| --- | --- | --- |
| 1 | Build for engineers and advanced 3D-printing users first | They can judge the results, and simpler tools already serve beginners |
| 2 | Brackets and lattices first, heat exchangers second | Brackets have textbook answers to test against |
| 3 | Code decides pass or fail, never the AI model | A model marking its own work can't be trusted |
| 4 | Results can be inconclusive | A false pass is the worst thing we can produce |
| 5 | TypeScript core, C# worker, Rust only for the shell and sandbox | Fast development, with each language used where it is needed |
| 6 | Generated models are written in C# | It is PicoGK's own language, and its docs and examples use it |
| 7 | Tauri with a static Next.js interface, shadcn and Tailwind | Small app, familiar tools |
| 8 | OpenTUI for the terminal | Shares TypeScript code with the core. It is not yet at 1.0, so we pin the version |
| 9 | Launch on macOS ARM, Windows x64 and Linux x64 | PicoGK ships binaries for these |
| 10 | Pin PicoGK 2.4.1 behind an adapter | 2.x is in maintenance and 3.x is not ready |
| 11 | Subscriptions are the main way to connect. API keys come second, local models last | Most target users already pay for a frontier model, and those models write better geometry code |
| 12 | Claude works through the user's own Claude Code, never a Patina login | Anthropic's terms don't allow third-party apps to offer Claude login |
| 13 | Rules are enforced in the tools, not the prompt | With an external agent, Patina doesn't control the prompt |
| 14 | Apache-2.0 licence | Matches PicoGK and includes a patent grant |
| 15 | Dark, rust-toned theme with the voxel P logo | See [design](design.md) |
| 16 | Working name "Patina" | Fits the theme. May change |
| 17 | Printing features wait until after version 1 | We are not printing parts ourselves yet, so we could not test them |
| 18 | Local models target a 16 GB laptop | A backup route, so it should need no special hardware |
| 19 | Use .NET 10 | .NET 9 support ended on 10 November 2026. .NET 10 is supported until November 2028 |
| 20 | Build the subscription routes without waiting for replies from Anthropic and OpenAI | Both follow the published documentation. We change course if an answer requires it |
| 21 | Suggested print limits cover metal powder bed fusion only, and users can change them | That is the focus for now. See [default limits](verification.md#default-limits) |
| 22 | Flat strips held up on two opposite sides may be up to 2 mm wide | Protolabs gives this limit for bridges and for lattices. Strips held on one side only keep the 0.5 mm limit. See [overhangs](verification.md#overhangs) |
| 23 | The fine voxel size is 0.25 mm. A version passes only when every approved requirement passes at that size or finer, and this is recorded in its results | Chosen by the maintainer. It is the finest size the documents measure, and the example bracket built in 1.0 s at it. Coarser sizes are for quick looks. See [passing a version](verification.md#passing-a-version) (#31) |
| 24 | OpenTUI stays at 0.8.0 for now | It is the last version under MIT alone. Later ones include FFmpeg, under LGPL-2.1, for video that Patina doesn't use. Chosen by the maintainer (#38) |
| 25 | The through hole check asks for at least a number of holes within a range of diameters that the user gives | Patina doesn't assume a tolerance, because we couldn't confirm the values in the current ISO 2768. "At least" is enough to notice a lost hole. Positions aren't checked. See [through holes](verification.md#through-holes) (#145) |
| 26 | Flat strips up to 0.5 mm wide, and bridges up to 2 mm, are allowed unless `requirements.yaml` says otherwise. An agent can only propose other widths, and wider is shown as looser. The part is built along z | Chosen by the maintainer. The default widths are advice for metal, and are used for every material because we have no source for plastic. The model can be turned instead of the build direction. See [overhangs](verification.md#overhangs) (#135) |
| 27 | The benchmark runs only what a provider allows without a person there: local models, API keys with a cost limit, and Codex | Chosen by the maintainer (#40). A Claude plan waits for Anthropic's answer. See [the benchmark](../bench/README.md#which-agents-it-runs) |
| 28 | A region is the part's surface inside a shape that the model marks. Patina measures it and shows its area every time. A region that `requirements.yaml` names but the model doesn't mark stops `patina check` and `patina save` | Chosen by the maintainer. A load on a place that doesn't exist would mean nothing, and an agent could shrink a load face unseen. It also stops older projects whose model marks nothing. See [named regions](architecture.md#named-regions) (#20) |
| 29 | The reviewer runs only when the user asks for it, and code measures it with gaps that code plants | Chosen by the maintainer (#37). Every review costs tokens, and a model can't be trusted to mark another. See [a second look](agent.md#a-second-look-at-the-design) |
| 30 | Build our own voxel solver behind a replaceable interface | Confirmed by the maintainer (#5). Lattices are hard to mesh, and the interface limits the risk. See [simulation](simulation.md#the-stress-solver) (#42) |
| 31 | FEA results feed back to the agent, which refines the design. It can't change loads, supports or the regions that carry them | Confirmed by the maintainer (#5), and built (#89). A pass or fail alone doesn't tell the agent what to change, and it could otherwise pass by changing the problem (#89) |
| 32 | The error allowed in each validation case was set before the first result: patch test 0.01%, flat wall 1%, cantilever 5%, plate with a hole and thick cylinder 10% | Chosen by the maintainer. A limit chosen afterwards proves nothing. A case that misses it stops the work, and the limit stays (#47) |
| 33 | The desktop app talks to a core it starts itself, `patina serve`, over standard input and output in the messages of `packages/app-protocol`, and `patina serve` refuses to approve. Where approving is done instead was first `patina review` in a terminal, and is now decision 36 | Chosen by the maintainer (#50, #54). Anything with a shell, such as Claude Code, can start `patina serve` and write to it, so an approval there could come from an agent. No port is opened |
| 34 | No GPU for now. The stress solver first gets multigrid, on the processor | Chosen by the maintainer after [measuring](simulation.md#speed-and-memory) (#49). Time is the problem, because the number of steps doubles when the voxels are halved. A GPU makes each step faster but takes as many, and Apple's Metal has no double precision, which the solver uses. Multigrid (#206) then brought one load at 0.25 mm voxels from 37 to 148 s down to 2 to 15 s. If that isn't enough one day, the question comes back |
| 35 | A minimum wall or gap in one region counts only what is directly behind or in front of the marked surface. Within about a voxel of the region's edge it is inconclusive, and outside it doesn't count | Chosen by the maintainer (#170). A thin place that reaches less than about a voxel into the region can be missed. Counting a voxel outside too would mean that a region ending where a thinner wall starts could never pass |
| 36 | For now, requirements are approved only in the desktop window. `patina review`, `/review` in `patina chat` and the terminal app's review show each change and can reject or skip it. When the person presses Approve, the window's own shell asks a one-off core for a plan of what approving would write, which writes nothing, and writes it itself | Chosen by the maintainer (#205), "for now". An agent with a shell could approve by running `patina review` in a terminal it imitates. This stops that, and any Patina command, message or tool from approving. It doesn't stop a program running as the user from writing `requirements.yaml` and `requirements-history.jsonl` itself, or from pressing Approve: any program can on Linux, and on macOS one with Accessibility permission. Stopping those needs a key that only Patina can use, with Touch ID or a password, which the maintainer chose not to add yet. #205 stays open for them |
| 37 | The product is called Patina, and the command is `patina`. Downloads, packages and the app's identifier are called `patina-cad`. The repository keeps its name | Chosen by the maintainer (#70). `patina` and `patina-cli` are taken on npm. On 28 December 2026 `patina-cad` was free on npm, crates.io, PyPI and Homebrew. The identifier is `io.github.nabeel-w.patina-cad`, because we don't own a domain, and it shouldn't change after a release |
| 38 | Releases are signed with minisign only. The maintainer makes the key and keeps it, and GitHub gives it only to a job that runs for a version tag and builds nothing | Chosen by the maintainer (#64). It costs nothing and works for all three systems, and can sign updates later. Without paid certificates macOS and Windows still show a warning (#211) |
| 39 | Bun is inside the installers, with the notices that JavaScriptCore and TinyCC need under the LGPL | Chosen by the maintainer (#64). Their source is public, and Patina's is too, so anyone can build the command again with their own version of them |
| 40 | A simulated safety factor, stress, movement or stiffness passes or fails only if the limit is met or missed with 10% to spare, the two voxel sizes agree within 10%, and nothing speaks against the number, such as a sharp corner or the edge of a support. A pass also needs the highest stress anywhere to stay 20% below yield. A fail also needs the part to move by at most a quarter of its thinnest wall. Neither counts if it moves more than 10% of its longest side. A simulated temperature stays inconclusive | Chosen by the maintainer (#218), after the [validation cases](simulation.md#validation-cases) and the [comparison with CalculiX](simulation.md#compared-with-calculix). The 10% covers the simulation only, where trusted stresses were at most 6% off, and not how printed material varies. Beside a held hole Patina can be 20% too low, so those places never count, whatever the margin |
| 41 | A user can hold a region in place: `requirements.yaml` gives its least area and the box it stays in. If a region doesn't keep to that, every result that depends on it is inconclusive. Without limits, results still count, with a warning | Confirmed by the maintainer (#89). A model marks its own regions, so an agent could otherwise get a pass by shrinking or moving the place a load acts on. A failure isn't given either, because the question isn't the one the user approved. Refusing to give results without limits would make every first check inconclusive |
| 42 | The desktop app looks for updates only after the person agrees, and installs one only after they press Install, showing first which checks give different results. On Linux it only downloads the package | Fixes to checks have to reach people (#65), but looking tells GitHub an internet address, and a changed check can change what passes. Tauri's updater checks our minisign key and the signed version. On Linux it can ask for the person's password itself, which Patina shouldn't |
| 43 | On Windows, models run in a "less privileged" AppContainer without access to the registry. Patina gives its own program folders a lasting permission for it, and switches off the manifest in its copies of PicoGK's libraries, which can't load otherwise | It comes with Windows and needs no administrator. The registry holds people's environment variables, and so their keys. It leaves the files in `C:\Program Files` readable, which only changing the permissions of every installed program would prevent (#62) |
| 44 | On Linux, models run in Bubblewrap with a filter for system calls. On Ubuntu 24.04, an AppArmor rule allows Patina's launcher to make a sandbox, and not Bubblewrap itself | Bubblewrap is small, widely used and in every distribution, and needs no administrator. A rule for Bubblewrap would open what Ubuntu closed to every program (#61) |
| 45 | The desktop app has a conversation of its own with Patina's agent, drawn by the page and run by the core over the same messages as everything else. The user's own Claude Code stays in its terminal | A terminal 41 columns wide was the first thing people saw. It is the same agent, tools, limits and saved conversations as `patina chat`, so it can't approve, decide a result or save a version. The model's text is drawn without HTML, links or a result's colours. Keys and sign-ins are still typed only into Patina's own command (#235) |
| 46 | The window may move and celebrate a little: short transitions, a message for a project's first part, version and pass, and verdigris that spreads over the copper part when a saved version passes | It makes the window friendlier. It only repeats the core's verdict on a saved version, always beside the word "Passed", never on a check or a part that isn't saved, and never on a result, a limit or a review. All of it stops with the system's reduced-motion setting (#235) |

## Proposed

These are not final. Each is confirmed or changed when its work begins.

| Proposal | Reason | Confirm by |
| --- | --- | --- |
| MFEM is the first fallback | Its BSD licence allows us to include it | After speed tests in M2 |

## Alternatives we set aside

- **Everything in Rust.** Smaller and faster, but AI provider support is thinner and two interfaces would take longer.
- **Electron.** Easier in places, but larger, and Tauri was the preference from the start.
- **WebAssembly PicoGK instead of .NET.** Attractive for ARM and isolation. Too new to depend on today, and it lacks ShapeKernel.
- **CalculiX as the main solver.** Well proven, but needs a mesh, which is hard for lattices. We will use it to cross-check.
| 47 | `requirements.yaml` can name the fluids that flow through a part, each with one inlet and one outlet, and the model marks their spaces and openings. A build stops if two fluids share any point of the voxel grid, or if a fluid and the solid share one where either surface is a voxel or more away | Approved by the maintainer on 2026-12-30 (#71). Which fluids there are is the user's to say, so an agent can only propose it. Rounding to voxels never puts one point into two fluids that only touch, but two surfaces that should be the same can end up about a voxel apart, so the solid needs that room and the fluids don't. It stops the build, like a missing region, because a flow or a leak worked out from spaces that overlap would mean nothing. Flow, the kind of fluid and its temperature aren't accepted until something uses them (#73) |

## Open

| Question | Current leaning | Decide by |
| --- | --- | --- |
| May we use the name Patina? A US trademark for PATINA ([registration 4886553](https://trademark.justia.com/863/15/patina-86315164.html)) covers drawing software. Nobody has taken legal advice, or looked outside the US | Keep the name, and ask a lawyer | Before the first public release |
| Can we use ChatGPT plan sign-in? OpenAI's pages disagree on who has access | Build it now and ask OpenAI. Fall back to Codex over ACP or MCP | First public release |
| Does opening Claude Code inside Patina meet Anthropic's terms? The docs don't cover this exact case | Build it now and ask Anthropic. Fall back to the user adding our MCP server themselves | First public release |
| May a Claude plan be used for the benchmark? Anthropic's page says limits assume "ordinary, individual usage" | Ask Anthropic. Until then, Claude is measured with an API key only | Before we publish solve rates |
| Is the CPU solver fast enough? | Measure first | Milestone 2 |
| Which lattice prints without supports at any cell size? An ordinary gyroid has level strips about 0.3 of a cell wide | `BeamLattice` passes the overhang check with cells of 4 to 10 mm (#21), but hasn't been printed. A gyroid would still need a modified shape | Not decided |
| Light theme? | Dark only at launch | After release |
| How will the project be funded, if at all? | Not decided | Not urgent |
