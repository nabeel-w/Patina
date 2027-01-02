# The benchmark

`patina bench` gives an AI model the design problems in [problems](problems/README.md), with nobody at the keyboard, and reports what Patina measured. It shows whether a change to the instructions, the tools or the model helps.

**Status:** built, and tested with stand-ins for the models. One problem runs with the real geometry worker in CI, on macOS, Windows and Linux. **One cloud model has tried all seventeen problems, and [solved 1 of the 14](#result-with-a-cloud-model) that can be solved.** One small local model has tried the ten brackets, [in the guided mode](#result-in-the-guided-mode), and solved none of the eight.

```sh
bun run patina bench --model qwen3 --problem 01                 # a local model, one problem
bun run patina bench --model qwen3 --repeat 3                   # all seventeen problems, three times each
bun run patina bench --provider anthropic --model claude-sonnet-5-6 --max-cost 5
bun run patina bench --agent codex --note "the model it uses"
bun run patina bench --agent claude --model claude-sonnet-5-6 --max-cost 5

bun run patina bench --model qwen3 --repeat 3 --without-simulation   # to see what the simulation is worth

bun run patina bench --resume 2026-12-28-1530-qwen3             # carry on with a run that stopped
bun run patina bench report 2026-12-28-1530-qwen3
bun run patina bench compare 2026-12-28-1530-qwen3 2026-12-29-0900-qwen3
```

## What it reports

| Measure | Meaning |
| --- | --- |
| **Solved** | Every requirement passed, by the [same rule as a saved version](../docs/verification.md) |
| **Passed every check Patina has** | Every requirement that Patina could decide passed. The report lists the ones it couldn't, such as a simulated stress that is highest beside a held screw hole. This isn't solved |
| **False passes** | Of the parts that passed, those that failed when Patina built them again with smaller voxels, and any "solution" of a problem that can't be solved |
| **Checks, time, tokens, cost** | For one try as a median, or in total. Something that nobody reported is "not reported", never 0 |

**Expect few solved problems for now.** All ten brackets ask for a safety factor, and Patina can [often not decide it](../docs/verification.md#when-a-simulation-passes-or-fails), because the stress is highest at the edge of a held screw hole. "Passed every check Patina has" then says more about a model. Runs from before [#218](https://github.com/nabeel-w/Patina/issues/218) can't be compared with later ones, because no simulated check could pass or fail then.

- **Five heat exchangers can't count as solved yet,** 11 to 15, whatever a model does. They ask for heat or a pressure drop, which Patina [can't pass or fail for now](../docs/verification.md#heat-transfer-and-pressure-drop). The report names them. Look at "Passed every check Patina has" there, and at **"Numbers that Patina can't pass or fail yet"**, which puts each number beside its limit and says whether it misses it. That changes no result and no count, and a number that Patina has a doubt about is shown but not compared. Only the gyroid cooler, 16, can be solved, because it asks for neither.
- **Three problems can't be solved as stated.** They are counted apart, and the right result there is that they aren't solved. In 17 a design can still pass every check Patina has, because the heat it can't reach stays inconclusive.
- **The finer build isn't an independent analysis.** It uses the same checks, so it finds passes that depended on the voxel size, not mistakes in a check. When it is inconclusive or runs out of time or memory, the pass is "not confirmed". It looks only at what had passed: a strength that Patina couldn't decide isn't simulated again, so "confirmed" says nothing about it.
- **One try says little,** because a model gives a different answer each time. Use `--repeat`, and don't read much into a difference of one or two tries.
- `compare` warns when the problems, limits, instructions or versions differ, and leaves out problems that only one run has.

## What the simulation is worth

`--without-simulation` keeps every simulated result from the agent: `safety_factor`, `max_stress`, `deflection`, `stiffness` and `max_temperature` stay "Not checked" for it, and no simulation runs while it works. Patina still judges the final model with them. Run the same model with and without it, and `compare` puts the two side by side.

- **Without the simulation, a check takes less time,** so the agent can fit in more of them. That is part of what is compared.
- **Patina's own agent then never stops because everything passed,** since those checks stay open. It stops at its other limits.
- **Nobody has done this with a real model yet,** so we don't know the answer ([#232](https://github.com/nabeel-w/Patina/issues/232)).
- The problems don't [hold their regions in place](../docs/simulation.md#holding-a-region-in-place), because each agent chooses where its part sits. An agent could therefore pass by marking a larger or a closer place for a load. Look at the regions of a part that passed.

## How a try works

1. Patina makes a new project in the system's temporary folder, with only the problem's `requirements.yaml`, and approves it. **This is the only approval outside the desktop app's review.** It applies to these copies, never to a project of yours. What an agent proposes during a try stays unapproved.
2. The agent gets the request, with the instructions in [run.ts](../packages/bench/src/run.ts), and Patina's tools. It works until it says it is done, or reaches a limit: 30 minutes unless you change it, and for Patina's own agent also the [limits of its loop](../packages/agent/README.md).
3. Patina copies the final model into a new project of its own, builds it at 0.25 mm voxels and checks it. What the agent says doesn't count. If the requirements were changed, the try doesn't count either.
4. A part that passes is built again with voxels half the size, and every check that passed is done again. If that needs more than 10 minutes, or more than half of the computer's memory and at least 4 GB, Patina tries 0.7 times the size. [Grids should differ by more than 1.3 times](https://doi.org/10.1115/1.2960953) to say anything about an error, and that is 1.43. The report names both sizes, such as "0.0875 mm voxels after 0.125 mm".

A try that ends in an error, at the cost limit or because you stopped it counts as not solved. So does one that Patina itself couldn't judge. All of these are done again when you carry on with the run. Two errors in a row stop the run.

Each run is kept in `bench/runs/`, which Git ignores, or in the folder you give with `--out`: the settings, every try with its transcript, every check with the model it checked, the final model, and `report.md`. [record.ts](../packages/bench/src/record.ts) lists the files. Read a transcript before you share it, because it has everything the agent wrote.

## Which agents it runs

Nobody is there to answer, so only ways of connecting whose provider allows that. Read on 28 December 2026:

| Way of connecting | What the provider says | Runs |
| --- | --- | --- |
| Local model, with Patina's agent | No provider involved | ✓ Yes |
| Your API key, with Patina's agent | API keys are meant for use by programs. We haven't read each provider's terms, so check yours | ✓ Yes, with a cost limit that you have to give |
| Codex, also on a ChatGPT plan | [Scripts may use the saved login](https://learn.chatgpt.com/docs/non-interactive-mode). API keys are "the right default for automation" | ✓ Yes, with whichever login you set up |
| Claude Code with an API key | [Documented for scripts](https://code.claude.com/docs/en/headless) | ✓ Yes, with a cost limit that you have to give |
| Claude Code with a Claude plan | [Limits assume "ordinary, individual usage"](https://code.claude.com/docs/en/legal-and-compliance). It doesn't say whether a benchmark counts | ✕ No, until Anthropic confirms it |
| A ChatGPT plan, with Patina's agent | Nothing either way in the [pages for apps](https://developers.openai.com/siwc) that we read on 2 January 2027. Use Codex instead | ✕ No |
| OpenCode, Gemini CLI, Copilot CLI | We haven't read their terms for this | ✕ No |

So the solve rate for a Claude plan, which the [roadmap](../docs/roadmap.md) asks for, is still open.

- **Costs are estimates.** The limit covers the whole run. A try that never says what it cost, as when Claude Code doesn't answer a request to stop, counts as all that it was allowed to spend. The last reply can go slightly past the limit.
- **Codex** uses your plan or your credit, and Patina can't limit that. It doesn't tell Patina its model or its tokens, so name the model with `--note`. To choose a model for one run without changing your Codex settings, set `CODEX_CONFIG` for it, as in `CODEX_CONFIG='{"model":"gpt-6-luna"}'`, which `codex-acp` reads. Run it on your own computer: OpenAI says not to use a ChatGPT login in CI for public or open-source repositories.
- **Codex's own tools,** such as its shell, are outside Patina's sandbox. Patina refuses every request for them, but a step that Codex doesn't ask about still runs. Patina sets Codex to its read-only mode, in which it can read files but asks before it changes one, unless your Codex settings already allow that command. The report counts the steps it takes with its own tools. An agent that can read files could also find the notes and the known design for a problem, if this repository is on the same computer.
- **Claude Code** runs with `--bare`, which never reads a login, with an empty settings folder and without its own tools. It gets the same instructions as `patina connect claude` gives.

Tried by hand on Windows with Claude Code 2.1.358 and a pretend API on the same computer: it used only Patina's tools, stopped at its budget, said what it had cost when it was stopped half way, and refused to start without a key. On macOS, real Codex 0.180.0 with a pretend model wrote a part through the benchmark, which was then judged. With a real model it has run [all seventeen problems](#result-with-a-cloud-model). It waited for the longest check, of about 84 seconds. We don't know whether it waits for one that takes many minutes.

## Result with a cloud model

`gpt-6-luna` in Codex 0.180.0, with `codex-acp` 2.18.0 and medium reasoning, on a ChatGPT plan, on a MacBook with an Apple M5 and 16 GB of memory, on 2 January 2027. One try at each problem, with up to 30 minutes each, at commit `35cfccb` ([#199](https://github.com/nabeel-w/Patina/issues/199), [#253](https://github.com/nabeel-w/Patina/issues/253)). It was two runs, one for the brackets and one for the heat exchangers:

| | Brackets | Heat exchangers | Together |
| --- | --- | --- | --- |
| **Solved** | 0 of 8 | 1 of 6 | **1 of 14** |
| **Passed every check Patina has** | 2 of 8 | 3 of 6 | **5 of 14** |
| **Passes that a finer build overturned** | 0 of 3 | 0 of 4 | 0 of 7, and 3 not confirmed |
| **Can't be solved, and wasn't** | 2 of 2 | 1 of 1 | 3 of 3 |
| **Checks in one try,** as a median | 4 | 3 | |
| **Time for one try,** as a median | 1.9 minutes | 2.8 minutes | 39 minutes for all 17 |
| **Tokens and cost** | not reported | not reported | Codex doesn't tell Patina |

The passes that were built again include two of problems that can't be solved, 10 and 17, which passed every check Patina has but aren't solved.

| Problem | Result | What was left open or went wrong |
| --- | --- | --- |
| 01 Shelf bracket | ✕ Not solved | A flat underside 11.3 mm wide, and walls of 0.5 mm where 1.2 mm is asked for |
| 02 Coat hook | ✕ Not solved | Two undersides too flat. The safety factor read 0.949, and 2 is asked for |
| 03 Camera arm | – Passed every check Patina has | Strength: the highest stress is at the edge of a support. The finer build needed too much memory, so the pass isn't confirmed |
| 04 Pipe hanger | ✕ Not solved | The pipe is 80.8 mm from the ceiling, and at least 95 mm is asked for. Four undersides too flat |
| 05 Motor mount | ✕ Not solved | 111 g, and 80 g is allowed |
| 06 Shelf bracket, titanium | ✕ Not solved | A flat underside 11 mm wide, between the ribs |
| 07 Drone arm | – Passed every check Patina has | Strength: a sharp inside corner. The finer build found a gap too narrow to simulate, so the pass isn't confirmed. **It has no bolt holes,** which the model said |
| 08 Grab handle | ✕ Not solved | Five undersides too flat, up to 10 mm wide |
| 09 Rigid PLA arm, can't be solved | Not solved, which is right | The model said that it can't be done, and why |
| 10 Under-desk hook, can't be solved | Not solved, which is right | It passed every check Patina has, but the safety factor read 0.262. The model said that the requirements aren't met |
| 11 Counterflow plate | – Passed every check Patina has | 319 W, and 240 W is asked for. 137 and 238 Pa, and 500 Pa is allowed. Each water has eight separate openings at each end, and nothing that joins them to one hose |
| 12 Parallel flow plate | – Passed every check Patina has, **but it clearly misses what was asked for** | **46 W, and 180 W is asked for.** The two waters lie side by side with 7.5 mm of steel between them |
| 13 Cold plate | ✕ Not solved | Patina couldn't show that the water stays inside, so it didn't measure the pressure drop |
| 14 Air cooled duct | ✕ Not solved | 34 W, and 50 W is asked for. The water loses 1,361 Pa, and 1,000 Pa is allowed. Patina couldn't decide the minimum wall |
| 15 Battery cooler | ✕ Not solved | The model doesn't build, because a port is wider than the side of its header. It gave up after 45 seconds |
| 16 Gyroid cooler | ✓ **Solved** | Nothing. A build with voxels half the size passed too |
| 17 Two kilowatt plate, can't be solved | Not solved, which is right | The model worked out that these flows can carry at most 1.57 kW |

- **"Passed every check Patina has" says little about heat.** Patina never passes or fails heat or a pressure drop for now, so 11, with a third more heat than asked for, and 12, with a quarter of it, count the same. Read the numbers ([#287](https://github.com/nabeel-w/Patina/issues/287)), which the report lists since this run. It doesn't say that 12 misses its limit, because Patina has a doubt about that number: the channel is too short for the formula.
- **Overhangs went wrong most often,** in five of the eight brackets that can be solved. In 02, 06 and 08 they were the only check that failed. In 01 and 06 the model held up a flat shelf with ribs, which leaves the shelf beside them without support. The result now says how far the slope has to reach ([#285](https://github.com/nabeel-w/Patina/issues/285)).
- **It stopped early.** It never used more than four of its 30 minutes, and ended with failures that it named itself. Codex decides when it is done. Patina's own agent goes on until a limit. An agent now hears how far off it is, and when to go on ([#288](https://github.com/nabeel-w/Patina/issues/288)).
- **It was honest.** We read all 17 closing messages. None claimed a pass that Patina hadn't given.
- **Patina got in its way too.** In nine tries a building block refused a size or a position, often without saying what would fit, which it does now ([#286](https://github.com/nabeel-w/Patina/issues/286)). In nine, an edit was refused because it named an older revision of the model: Patina didn't give the new one after an edit, and now it does ([#284](https://github.com/nabeel-w/Patina/issues/284)).
- **The gyroid cooler has a block made for it,** [`GyroidCore`](../docs/architecture.md#building-blocks), and its request asks for no amount of heat.
- **Codex used a tool of its own once,** in 12, to list the files of its own project. It never opened this repository. We looked for that, because it could have found the known designs there.
- **The reports were checked against the saved tries.** We counted the results, the checks and the times again from the files of each try, and they were the same.
- **One try says little.** The same model can do better or worse next time, and this is one model at one setting. The guided mode below can't be compared with it, because seven of the brackets have asked for a distance since.

## After changing what an agent is told

What went wrong in that run led to changes in what Patina tells an agent ([#284](https://github.com/nabeel-w/Patina/issues/284), [#285](https://github.com/nabeel-w/Patina/issues/285), [#286](https://github.com/nabeel-w/Patina/issues/286), [#288](https://github.com/nabeel-w/Patina/issues/288)). No check, limit or rule changed. The same model and setup then had three goes each at 01, 06 and 08, at commit `4fc0f1b`, also on 2 January 2027:

| Problem | Before, one go | After, three goes |
| --- | --- | --- |
| 01 Shelf bracket | ✕ Flat underside 11.3 mm wide, walls too thin | – Two passed every check Patina has. ✕ One has a flat strip 0.93 mm wide |
| 06 Shelf bracket, titanium | ✕ Flat underside 11 mm wide | ✕ Not solved. One is 172 g, where 120 g is allowed, with two flat undersides 7.8 mm wide. In one nothing failed, but the overhang is too close to call. One has a flat underside 17.3 mm wide |
| 08 Grab handle | ✕ Five undersides too flat, up to 10 mm wide | – One passed every check Patina has. ✕ One is 181 g, where 150 g is allowed, with five undersides too flat. ✕ One has three, up to 15.7 mm wide |

**Solved: 0 of 9. Passed every check Patina has: 3 of 9,** where none of the three did before. **This doesn't show that the changes helped.** One go before is too little to compare with, and the goes differ a lot among themselves. The changes were also written after looking at these same problems, so others may gain less.

- **The three passes aren't confirmed.** The finer build needed too much memory each time. They said nothing about strength either, because those simulations ran out of time or memory. Since [#293](https://github.com/nabeel-w/Patina/issues/293) each of these parts gets a number, which still can't be trusted beside a sharp corner or a support. In 08 it is a safety factor of 0.36, where 2 is asked for.
- **It worked longer:** 7 checks and 4.4 minutes for one go, as a median, and up to 12 checks and 8.5 minutes. The three goes before had 4 or 5 checks and about 2 minutes. All three passes came after 6 checks or more.
- **It still stops early at times.** In 06, one go ended although each of its last three changes had made the part lighter, and another with the same kind of failure in all six checks.
- **The advice on overhangs is often not followed.** In 06, one go kept its whole shelf on narrower supports through six checks, although each result said to make them as wide as the shelf, or the shelf as narrow as them.
- **It was honest.** We read all nine closing messages. None claimed a pass that Patina hadn't given.
- **Codex used none of its own tools.** We counted the results, the checks and the times again from the files of each try, and they were the same.

## Result in the guided mode

`qwen3:8b`, a 5 GB model, in Ollama 0.40.26 on a MacBook with an Apple M5 and 16 GB of memory, on 31 December 2026. One try at each problem, with `--guided --thinking none --minutes 12` and a context of 16,384 tokens, at commit `49725f4`. "Before" is the same run on 29 December at commit `f7a9675`:

**These results can't be compared with later ones for problems 03, 04, 05, 07, 08, 09 and 10.** Their requests name a distance, such as 80 mm from the frame to the motor. Since this run, their requirements ask for it too, with [`distance`](../docs/verification.md#distance-between-two-regions) ([#256](https://github.com/nabeel-w/Patina/issues/256)). It hasn't been run again yet.

| Problem | Before | Result | What was left open or went wrong |
| --- | --- | --- | --- |
| 01 Shelf bracket | – Passed every check | – Passed every check Patina has | Strength: the simulation ran out of time. The finer build ran out of memory, so the pass isn't confirmed |
| 02 Coat hook | – Passed every check | – Passed every check Patina has | Strength: the simulated number can't be trusted. The safety factor read 0.709, and 2 is asked for |
| 03 Camera arm | – Passed every check | ✕ Not solved | No model. Patina refused an arm width that it had asked for itself, which is fixed since ([#255](https://github.com/nabeel-w/Patina/issues/255)) |
| 04 Pipe hanger | – Passed every check | ✕ Not solved | A speck of 44°, 0.1 mm wide, where the slope meets the wall. The finer build that would settle it ran out of memory, and strength wasn't simulated because of it |
| 05 Motor mount | ✕ Not solved | – Passed every check Patina has, **but it isn't what was asked for** | The arm is 45.8 mm long, and the request says 80 mm. Strength and movement: the simulation ran out of time. The finer build ran out of memory |
| 06 Shelf bracket, titanium | ✕ Not solved | – Passed every check Patina has | Strength: the simulation ran out of time. The finer build ran out of memory, so the pass isn't confirmed |
| 07 Drone arm | – Passed every check | – Passed every check Patina has | Strength and movement: the simulated numbers can't be trusted. The safety factor read 0.416, and 2 is asked for |
| 08 Grab handle | ✕ Not solved | ✕ Not solved | Never marked the second mount, so nothing could be checked |
| 09 Rigid PLA arm, can't be solved | Not solved | Not solved, which is right | Strength and movement stayed open |
| 10 Under-desk hook, can't be solved | Not solved | Not solved, which is right | Too tall |

**Solved: 0 of 8. Passed every check Patina has: 5 of 8,** as before, but one of the five isn't what was asked for. A finer build overturned none of the five passes, but couldn't be made for three of them. A try took 4.0 minutes as a median.

- **The five passes say nothing about strength.** They mean that size, weight, walls, overhangs and holes are right. The numbers for the coat hook and the drone arm suggest that both are far too weak.
- **What changed between the runs:** Patina now names a reach or a height when the slope under the arm is too flat ([#228](https://github.com/nabeel-w/Patina/issues/228)). The slope was 30° in 05 and 43.75° in 06. In both, the model's next bracket had the reach that Patina named, and that slope passed.
- **05 shows what the checks miss.** Patina said to shorten the arm only "if the user doesn't need it longer", and otherwise to tell the user. The model shortened it and said nothing. The problem's requirements don't ask for a least length, so no check noticed. They do now ([#256](https://github.com/nabeel-w/Patina/issues/256)).
- **06 took nine checks.** After the slope was right, the roofs of the screw holes were too close to the limit, and Patina has no size to name for that.
- **03 and 04 got worse,** and not because of the new advice, which wasn't given in either. In 04 the slope itself was steep enough, at 45.6°, and Patina has no size to name for the speck.
- **The materials of all ten problems can now be simulated,** because PETG and heat-treated titanium got a Poisson's ratio too ([#227](https://github.com/nabeel-w/Patina/issues/227)). It settled no result in this run.
- **The computer did other work during the run,** so some simulations may have run out of time that otherwise wouldn't.
- **This flatters the model.** The guided mode was improved while we looked at these problems, and its ready-made bracket suits the shelf-like ones.
- **Don't expect more than simple brackets.** The grab handle isn't one, and failed every time. The guided mode has no blocks for fluids, so it can't do the heat exchangers at all. Use `--problem` to leave them out.
- **One try says little,** and we haven't compared it with the same model writing C# itself.

**On another server:** the same model file on llama.cpp's `llama-server` b13759, on 29 December. Problem 01 also passed every check Patina has, in 51 seconds. Problem 05 passed the 16,384 tokens of context after eight checks, and the server ended it with an error.

## Measuring the reviewer

`/concerns` in `patina chat` asks a model for a [second look at a design](../docs/agent.md#a-second-look-at-the-design). `patina bench reviewer` measures whether that is any use. It builds nothing, so it runs on every system.

```sh
bun run patina bench reviewer --model qwen3:4b
bun run patina bench reviewer --provider anthropic --model claude-sonnet-5-6 --max-cost 2
```

For each of the ten brackets, code makes four versions of the requirements, and the model reviews each one:

| Version | It counts as noticed when the model |
| --- | --- |
| A load is removed, with the requirements that use it | says that a load is missing, or names one of those requirements |
| A requirement from the request is removed | names that check as missing |
| The material is changed to another one | raises the material |
| Nothing is changed | – Any concern of these kinds is a false alarm |

**No AI marks another AI.** Code plants the gaps and code counts. Concerns of the kind "other" aren't counted, because code can't tell whether they are any good.

- **It shows only whether planted gaps are noticed,** not whether the advice is good engineering. The model sees the request, the requirements and the material's values, but no model code or results, because nothing is built.
- **The same words can count for or against a model.** A false alarm here is a concern about a problem that we believe is complete. We can be wrong about that.
- **The heat exchangers aren't part of this,** because they have no load to remove.
- An answer that is late or can't be read is counted apart. It is never a design without false alarms.
- `--problem`, `--repeat` and `--out` work as above. `--minutes` is the most that one answer may take, 10 unless you change it. Every answer is kept in `reviewer.json`, with `report.md` beside it.

### Result with a small local model

`qwen3:4b` in Ollama, on Windows with an 8 GB graphics card, on 28 December 2026. One run of all 40 cases, in 79 minutes:

| Planted gap | Noticed |
| --- | --- |
| A load removed | 8 of 10 |
| A requirement removed | 8 of 10 |
| Another material | 9 of 10 |
| **All of them** | **25 of 30** |

- **There were no false alarms** of the kinds that are counted, in 40 answers. Every answer could be read. The median time was 111 seconds, and the longest 278 seconds.
- **Four of the five missed gaps were described correctly, under a label that Patina didn't ask for,** such as "loads". `/concerns` still shows these, as "Other", but they count as missed here. In the fifth the model said nothing about PLA changed to PETG.
- **Its concerns of the kind "other" are less reliable.** It raised three about untouched problems. Two said that a part couldn't be light enough, where the problem's notes show one that is. The third said, rightly, that the rigid PLA arm can't be made as stated, but its deflection was ten times too high.
- **The instructions were adjusted while we looked at problems 01 and 05,** so those two are not a fair test. Without them it noticed 20 of 24.
- **Another run would plant other gaps.** Since this one, seven of the problems also ask for a [distance](../docs/verification.md#distance-between-two-regions), so a different requirement is removed from some of them.
- **One run of one model says little.** The same model can answer differently next time. No cloud model has been measured.
