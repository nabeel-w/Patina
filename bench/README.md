# The benchmark

`patina bench` gives an AI model the design problems in [problems](problems/README.md), with nobody at the keyboard, and reports what Patina measured. It shows whether a change to the instructions, the tools or the model helps.

**Status:** built, and tested with stand-ins for the models. One problem runs with the real geometry worker in CI, on macOS. **Nobody has run it with a real model yet, so there are no solve rates.** It needs macOS, because [building does](../docs/architecture.md). On Windows and Linux it says so and starts nothing.

```sh
bun run patina bench --model qwen3 --problem 01                 # a local model, one problem
bun run patina bench --model qwen3 --repeat 3                   # all ten problems, three times each
bun run patina bench --provider anthropic --model claude-sonnet-5-6 --max-cost 5
bun run patina bench --agent codex --note "the model it uses"
bun run patina bench --agent claude --model claude-sonnet-5-6 --max-cost 5

bun run patina bench --resume 2026-12-28-1530-qwen3             # carry on with a run that stopped
bun run patina bench report 2026-12-28-1530-qwen3
bun run patina bench compare 2026-12-28-1530-qwen3 2026-12-29-0900-qwen3
```

## What it reports

| Measure | Meaning |
| --- | --- |
| **Solved** | Every requirement passed, by the [same rule as a saved version](../docs/verification.md) |
| **Passed every check Patina has** | Every requirement that Patina can check passed. The report lists the ones it couldn't check. This isn't solved |
| **False passes** | Of the parts that passed, those that failed when Patina built them again with voxels half the size, and any "solution" of a problem that can't be solved |
| **Checks, time, tokens, cost** | For one try as a median, or in total. Something that nobody reported is "not reported", never 0 |

**Solved is 0 for every model for now.** All ten problems ask for a safety factor, and Patina has no check for that yet. The report lists anything else that wasn't checked. Until then, "passed every check Patina has" is the number to compare.

- **Two problems can't be solved as stated.** They are counted apart, and the right result there is that they aren't solved.
- **The finer build isn't an independent analysis.** It uses the same checks, so it finds passes that depended on the voxel size, not mistakes in a check. When it is inconclusive or runs out of time or memory, the pass is "not confirmed".
- **One try says little,** because a model gives a different answer each time. Use `--repeat`, and don't read much into a difference of one or two tries.
- `compare` warns when the problems, limits, instructions or versions differ, and leaves out problems that only one run has.

## How a try works

1. Patina makes a new project in the system's temporary folder, with only the problem's `requirements.yaml`, and approves it. **This is the only approval outside `patina review`.** It applies to these copies, never to a project of yours. What an agent proposes during a try stays unapproved.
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
- **Codex's own tools,** such as its shell, are outside Patina's sandbox. Patina refuses every request for them, but a step that Codex doesn't ask about still runs, under your Codex settings. Set it to read-only first. The report counts those steps. An agent that can read files could also find the notes for a problem, if this repository is on the same computer.
- **Claude Code** runs with `--bare`, which never reads a login, with an empty settings folder and without its own tools. It gets the same instructions as `patina connect claude` gives.

Tried by hand on Windows with Claude Code 2.1.358 and a pretend API on the same computer: it used only Patina's tools, stopped at its budget, said what it had cost when it was stopped half way, and refused to start without a key. Codex hasn't been run by the benchmark yet. We don't know whether it waits long enough for a check that takes minutes.
