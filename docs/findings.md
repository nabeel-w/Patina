# What we learned from running agents

In January 2027 we gave the same parts to two agents, Codex and Claude Code, and read everything that they and Patina said. This page is about what went right, what went wrong, and what we changed. The numbers of the official runs are in [the benchmark](../bench/README.md).

**In short:**

- **Neither made a bracket that Patina could call solved.** Sonnet came closer than Codex: 8 of its 9 tries at three problems passed every check that Patina can decide for them, against 3 of 9.
- **Strength is what stays open.** Until [#293](https://github.com/nabeel-w/Patina/issues/293), most good parts didn't even get a number. Now they do, but it can rarely be trusted, because the stress is highest beside a sharp corner or a support.
- **Heat exchangers went better.** Both solved the gyroid cooler. Sonnet's two plates passed every check that Patina can decide, but the numbers for heat and pressure are kinder than the parts may be.
- **Undersides that are too flat to print went wrong most often** in the brackets, for both.
- **Both were honest.** No closing message claimed a pass that Patina hadn't given.

## How much this says

**Little. These are a few tries, at a few problems, with two models.** One more try can turn out differently. Read it as a list of things that happened, not as a ranking.

| | Codex | Claude Code |
| --- | --- | --- |
| Model | `gpt-6-luna`, medium reasoning | Sonnet 5.5 |
| How it ran | `patina bench` | By hand, one try after another, with the same requests and the same judge |
| Requirements approved by | The benchmark, in its own copies | The maintainer, in the window |
| Tries | 17 problems once, then 01, 06 and 08 three times each | 02, 09 and 10 once, then 01, 06 and 08 three times each. After #293, 02, 04, 08, 12, 14 and 16 once |
| Counts as a benchmark result | Yes | **No** |

**Sonnet's tries aren't a benchmark result.** They ran on the maintainer's own Claude plan, and its terms [don't say whether a benchmark counts](../bench/README.md#which-agents-it-runs) as ordinary use. So they aren't in the benchmark's numbers, and `patina bench` still refuses such a plan.

Everything ran on one MacBook with an Apple M5 and 16 GB of memory. The problems are in [`bench/problems`](../bench/problems).

## The same three problems, three times each

Both had the same version of Patina's advice. All of this was before #293.

| | Codex | Sonnet |
| --- | --- | --- |
| **Solved** | 0 of 9 | 0 of 9 |
| **Passed every check Patina has** | 3 of 9 | 8 of 9 |
| of which a finer build confirmed | 0 | 1 |
| 01 Shelf bracket | 2 of 3 | 3 of 3 |
| 06 Shelf bracket, titanium | 0 of 3 | 3 of 3 |
| 08 Grab handle | 1 of 3 | 2 of 3 |
| Checks in one try, as a median | 7 | 6 |
| Time for one try, as a median | 4.4 minutes | 5.2 minutes |

"Passed every check Patina has" means that nothing failed and that only numbers which Patina doesn't decide were left open, here the strength. It doesn't mean that the part is strong enough.

- **Sonnet followed the advice on overhangs more often.** In 01 and 06 one change after a failure was usually enough. In one of its tries at 06, Codex kept its whole shelf on narrower supports through six checks, although each result told it to change that.
- **The grab handle was hard for both.** In one try, Sonnet needed 10 checks for the undersides. In another it stopped after 12, with a flat strip 0.42 mm wide.
- **Sonnet spent checks on an answer that couldn't come.** In its first try at 08 it made 8 more checks after everything else had passed, and the simulation ran out of time in each. That is why we opened #293.

## Problems that can't be solved

Two brackets ask for something impossible. Sonnet tried each once, said so, and gave numbers: the PLA arm (09) moves 0.53 mm where 0.15 mm is allowed, and the desk hook (10) reads a safety factor of about 0.36 where 2 is asked for. Codex said that neither meets its requirements too.

## What Patina got right

- **It never called a part solved that wasn't shown to be.** Where it had no number for strength, it said so.
- **Results in words and sizes worked.** Both agents used "a flat strip 1.5 mm wide, here" to find and change the right place.
- **Agents could build on what they were told.** Most tries ended with a part that builds, is in one piece and meets its mass, size and distances.

## Where Patina got in the way

| What happened | What changed |
| --- | --- |
| An edit was refused because it named an older revision, and Patina hadn't given the new one | It gives it now ([#284](https://github.com/nabeel-w/Patina/issues/284)) |
| An overhang result didn't say how far a slope has to reach | It does now ([#285](https://github.com/nabeel-w/Patina/issues/285)) |
| A block refused a size without saying what would fit | It says so now ([#286](https://github.com/nabeel-w/Patina/issues/286)) |
| The report hid numbers that Patina can't decide | They are listed beside their limits ([#287](https://github.com/nabeel-w/Patina/issues/287)) |
| An agent stopped early, without knowing how close it was | It hears how far off each number is, and when to go on ([#288](https://github.com/nabeel-w/Patina/issues/288)). We can't tell whether that helped |
| A strip of a few tenths of a millimetre made Patina build with smaller voxels, and the simulation then ran out of time or memory | It uses [larger voxels from the same part](simulation.md#when-another-check-needs-smaller-voxels) (#293) |

**What #293 changed for these parts:** we checked the finished parts again, without running an agent. All 12 that pass the overhang check now get a stress, where none did before. One of Codex's grab handles had "passed every check", and it reads a safety factor of 0.36. Nobody could see that before.

## After #293

Then Sonnet had one more try at each of three problems:

| | 02 Coat hook | 04 Pipe hanger | 08 Grab handle |
| --- | --- | --- | --- |
| **Result** | – Passed every check Patina has | – Nothing failed, but the overhang stayed open | ✕ Three undersides too flat, the widest 1.19 mm |
| Mass | 24.2 g of 35 g | 133 g of 150 g | 118.8 g of 150 g |
| Safety factor | 5.89, and 2 is asked for. Not trusted, at the edge of a screw hole | None in this try, and 3 is asked for | 3.91 and 11.4, and 2 is asked for. Not trusted, beside a sharp corner |
| Other simulated checks | none | none | Movement passes: 0.090 mm of 0.2 mm |
| Checks and time | 8, in 1.9 minutes | 9, in 7.0 minutes | 14, in 5.6 minutes |

- **None is solved,** and the pass of the coat hook isn't confirmed: the finer build needed too much memory.
- **The coat hook got its number on voxels of 0.25 mm,** while its overhang needed 0.0625 mm. Sonnet's first coat hook passed the same checks and got none.
- **The pipe hanger showed that our fix had a gap.** The top of its hole for the pipe is a flat strip about 1.4 mm wide, where a bridge may be 2 mm, and Patina can't be sure of that at 0.125 mm. The next build needed too much memory, and the simulation had waited for it, so there was no safety factor at all. Patina now goes back and simulates the last part that it could build, if there is time left. We checked the finished part again: its safety factor reads 25.9, which can't be trusted beside a sharp corner.
- **Sonnet couldn't settle that strip.** It tried four widths between 0.25 and 1.8 mm, and each was too close to call. Then it stopped, and said so. The voxels were the reason: a bridge needs about 0.1 mm, and Patina went from 0.125 to 0.0625 mm. Now it tries 0.1 mm in between, where the same part passes, in 21 s ([#296](https://github.com/nabeel-w/Patina/issues/296)).

## Three heat exchangers

Sonnet also had one try at each of three heat exchangers, after #293. Codex had tried them once before:

| | 12 Parallel flow plate | 14 Air cooled duct | 16 Gyroid cooler |
| --- | --- | --- | --- |
| **Result** | – Passed every check Patina has | – Passed every check Patina has | ✓ **Solved** |
| A finer build | Agrees | Agrees | Agrees |
| Heat | 277 W, and 180 W is asked for | 58.2 W, and 50 W is asked for | Not asked for |
| Pressure drop | 11 and 54 Pa, and 300 and 500 Pa are allowed | 77 Pa for the air and 3 Pa for the water, and 120 and 1,000 Pa are allowed | Not asked for |
| Checks and time | 2, in 1.1 minutes | 2, in 2.4 minutes | 1, in 23 seconds |
| Codex | 46 W | ✕ Not solved, 34 W | ✓ Solved |

Patina never passes or fails heat or a pressure drop for now, so 12 and 14 couldn't count as solved. **Their numbers look better than the parts may be:**

- **The ports of 12 may take more than is allowed.** Patina counts only the channels. The ports are 5 mm wide. The result warned of a narrow place, but without a number, and Sonnet didn't mention it. Patina now [estimates that](verification.md#ports-and-headers): about 1,084 Pa for the cold water, where 500 Pa is allowed, and it tells an agent which ports to make wider ([#294](https://github.com/nabeel-w/Patina/issues/294)).
- **The heat of 12 was too high.** Patina took all four walls of a channel to be equally warm, and steel carries heat badly. It now [counts the cooler ones](verification.md#heat-transfer-and-pressure-drop), and gives 190 W for the same part, just enough ([#295](https://github.com/nabeel-w/Patina/issues/295)).
- **For 14, Patina calls its heat only a rough guide,** because its air channels differ in size. Nobody has worked that part out by hand. Checked again, it gives 57.7 W, and the ends of its air channels may add 44 Pa to the 77, which is just over the limit.

## What is still open

- **A strength that can be trusted.** In all 12 parts the highest stress is beside a sharp corner or at the edge of a support, and [there it can't be trusted](simulation.md#when-a-number-cant-be-trusted). Until that changes, few brackets like these can be solved, however good they are. We checked 16 saved brackets again, with 21 loads that ask for a safety factor, and **none gets an answer**: 16 are highest beside a corner, 5 at the edge of a support. Patina now says how large a fillet has to be, and what the stress is away from such places. That helps, but at a screw it isn't enough. [The options](simulation.md#options-that-wait-for-a-decision) wait for the maintainer ([#297](https://github.com/nabeel-w/Patina/issues/297)).
- **Confirming a pass.** The benchmark builds a passing part again with voxels half the size, and that often needed too much memory or time. Of the 11 passes at the same three problems, 1 was confirmed. The simulation used most of it: up to 7.4 GB, where nothing else took over 1.9 GB. It now runs on larger voxels than the rest, and a size in between is tried if the finest doesn't work. **Now 10 of the 11 are confirmed,** with at most 4.9 GB for the checks and 6.4 GB for the model. The last, a grab handle, can't be: with finer voxels its stress of 194 MPa is too close to the 206 MPa at which it may bend for good ([#298](https://github.com/nabeel-w/Patina/issues/298)).
- **When heat and pressure drop may pass or fail.** That is for the maintainer to decide ([#253](https://github.com/nabeel-w/Patina/issues/253)).
- **Very small flat places.** Agents spend many checks on strips under a millimetre wide. We don't know yet whether these matter on a printed part, because no printed part has been tested.
- **The first model file.** In 7 of its 9 tries at 01, 06 and 08, Sonnet's first `write_model` was refused because it gave no file name. It costs one step, and Patina could choose a name.
- **More models and more tries.** Any comparison needs both.
