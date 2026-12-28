# @patina/bench

Runs, scores and compares benchmark runs ([#40](https://github.com/nabeel-w/Patina/issues/40)). [bench/README.md](../../bench/README.md) describes the command and what the numbers mean.

**Status:** built, and used by `patina bench` in [packages/core](../core/src/bench.ts).

| File | What it does |
| --- | --- |
| `problems.ts` | Reads the problems |
| `run.ts` | Goes through the problems, with the time and cost limits. The agent and the judge are passed in |
| `record.ts` | What is saved, and where |
| `score.ts` | Counts, from what Patina measured |
| `report.ts` | The report and the comparison |
| `reviewer.ts` | Plants gaps for the [reviewer](../../bench/README.md#measuring-the-reviewer), and counts what it notices |

The agents and the judge are in `packages/core`, in `bench-agents.ts` and `bench-judge.ts`, because they need the builds and the tools.

- **Nothing an agent says is scored.** `Judged` holds only the worker's results, and the pass rule is the one in the core.
- **Unknown is null,** never 0. The report says "not reported", or "at least" when only a part is known.
- **A try is saved before it starts,** as one that was cut short, so a crash can't hide what it may have cost.
