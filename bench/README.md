# The benchmark

`patina bench` gives an AI model the design problems in [problems](problems/README.md), with nobody at the keyboard, and reports what Patina measured. It shows whether a change to the instructions, the tools or the model helps.

**Status:** built, and tested with stand-ins for the models. One problem runs with the real geometry worker in CI, on macOS, Windows and Linux. **One small local model has been measured on the ten brackets, [in the guided mode](#result-in-the-guided-mode), and solved none of the eight that can be solved.** No cloud model has been measured yet, and no model at all on the seven heat exchangers ([#253](https://github.com/nabeel-w/Patina/issues/253)).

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
| **False passes** | Of the parts that passed, those that failed when Patina built them again with voxels half the size, and any "solution" of a problem that can't be solved |
| **Checks, time, tokens, cost** | For one try as a median, or in total. Something that nobody reported is "not reported", never 0 |

**Expect few solved problems for now.** All ten brackets ask for a safety factor, and Patina can [often not decide it](../docs/verification.md#when-a-simulation-passes-or-fails), because the stress is highest at the edge of a held screw hole. "Passed every check Patina has" then says more about a model. Runs from before [#218](https://github.com/nabeel-w/Patina/issues/218) can't be compared with later ones, because no simulated check could pass or fail then.

- **Five heat exchangers can't count as solved yet,** 11 to 15, whatever a model does. They ask for heat or a pressure drop, which Patina [can't pass or fail for now](../docs/verification.md#heat-transfer-and-pressure-drop). The report names them. Look at "Passed every check Patina has" there, and at the numbers. Only the gyroid cooler, 16, can be solved, because it asks for neither.
- **Three problems can't be solved as stated.** They are counted apart, and the right result there is that they aren't solved. In 17 a design can still pass every check Patina has, because the heat it can't reach stays inconclusive.
- **The finer build isn't an independent analysis.** It uses the same checks, so it finds passes that depended on the voxel size, not mistakes in a check. When it is inconclusive or runs out of time or memory, the pass is "not confirmed".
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
4. A part that passes is built again with voxels half the size.

A try that ends in an error, at the cost limit or because you stopped it counts as not solved. So does one that Patina itself couldn't judge. All of these are done again when you carry on with the run. Two errors in a row stop the run.

Each run is kept in `bench/runs/`, which Git ignores, or in the folder you give with `--out`: the settings, every try with its transcript, every check with the model it checked, the final model, and `report.md`. [record.ts](../packages/bench/src/record.ts) lists the files. Read a transcript before you share it, because it has everything the agent wrote.

## Which agents it runs

Nobody is there to answer, so only ways of connecting whose provider allows that. Read on 28 December 2026:

| Way of connecting | What the provider says | Runs |
| --- | --- | --- |
| Local model, with Patina's agent | No provider involved | ✓ Yes |
| Your API key, with Patina's agent | API keys are meant for use by programs. We haven't read each provider's terms, so check yours | ✓ Yes, with a cost limit that you have to give |
| Codex | [Scripts may use the saved login](https://learn.chatgpt.com/docs/non-interactive-mode). API keys are "the right default for automation" | ✓ Yes, with whichever login you set up |
| Claude Code with an API key | [Documented for scripts](https://code.claude.com/docs/en/headless) | ✓ Yes, with a cost limit that you have to give |
| Claude Code with a Claude plan | [Limits assume "ordinary, individual usage"](https://code.claude.com/docs/en/legal-and-compliance). It doesn't say whether a benchmark counts | ✕ No, until Anthropic confirms it |
| OpenCode, Gemini CLI, Copilot CLI | We haven't read their terms for this | ✕ No |

So the solve rate for a Claude plan, which the [roadmap](../docs/roadmap.md) asks for, is still open.

- **Costs are estimates.** The limit covers the whole run. A try that never says what it cost, as when Claude Code doesn't answer a request to stop, counts as all that it was allowed to spend. The last reply can go slightly past the limit.
- **Codex** uses your plan or your credit, and Patina can't limit that. It doesn't tell Patina its model or its tokens, so name the model with `--note`. Run it on your own computer: OpenAI says not to use a ChatGPT login in CI for public or open-source repositories.
- **Codex's own tools,** such as its shell, are outside Patina's sandbox. Patina refuses every request for them, but a step that Codex doesn't ask about still runs. Patina sets Codex to its read-only mode, in which it can read files but asks before it changes one, unless your Codex settings already allow that command. The report counts the steps it takes with its own tools. An agent that can read files could also find the notes and the known design for a problem, if this repository is on the same computer.
- **Claude Code** runs with `--bare`, which never reads a login, with an empty settings folder and without its own tools. It gets the same instructions as `patina connect claude` gives.

Tried by hand on Windows with Claude Code 2.1.358 and a pretend API on the same computer: it used only Patina's tools, stopped at its budget, said what it had cost when it was stopped half way, and refused to start without a key. On macOS, real Codex 0.180.0 with a pretend model wrote a part through the benchmark, which was then judged. Codex hasn't been run by the benchmark with a real model yet. We don't know whether it waits long enough for a check that takes minutes.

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
