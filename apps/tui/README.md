# @patina/tui

The terminal app ([#38](https://github.com/nabeel-w/Patina/issues/38), [#39](https://github.com/nabeel-w/Patina/issues/39)). `patina chat` opens it when a person is at a terminal: a conversation with Patina's own agent, beside the requirements and versions. `patina watch` opens it without a conversation, to follow the work of another agent.

**Status:** built. Preview images come later. Tried by hand on Windows only, in Windows Terminal: the conversation with `qwen3:4b` in Ollama, and the panels with made-up results, because Patina can't build a part on Windows yet. On macOS and Linux, only the automatic tests have run.

## How it works

- **It only shows the work.** `packages/core` starts it, and gives it the agent, the words for each panel, and the changes that wait. The app never reads the project's files, approves anything or changes a result itself.
- **The panels** are beside the conversation from 100 columns, and below it in a narrower window. Ctrl+P hides them. Each result has an icon and a word: ✓ Pass, ✕ Fail, ? Inconclusive, – Not checked.
- **A reviewer's concerns,** asked for with `/concerns`, get the same line down the side as the agent's words, under Reviewer. Patina's note about them comes apart, under Patina.
- **Approving takes three steps by the person:** opening the review with Ctrl+R or `/review`, typing `approve`, and pressing Enter. The core then approves exactly the text that was shown, as `patina review` does. A longer text opens at its end, where the changes are.
- **Replies appear as the model writes them.** Those words are a preview: the whole reply replaces them when it is finished. A reply that was stopped is marked, and isn't saved.
- **The model can't pass for Patina.** A line runs down the side of everything the model says, on every row. Control characters are replaced, and tool names that aren't plain names show as "an unknown tool". The details of a tool step have such a line too, because a model can print into them.
- **Tool steps** are one line each, with an icon and a word: … running, ✓ done, ✗ failed, ■ stopped. "Done" means that the tool ran, not that the part passed, so it isn't in the colour for a pass.
- **The message box** grows with what you type, up to five lines, and keeps the lines of anything you paste. Enter sends, and Alt+Enter starts a new line.

`Ctrl+K` lists every key and command.

## Colours

The colours in [docs/design.md](../../docs/design.md) need a terminal that says it can show them, with `COLORTERM`, or a Windows console. Others get 16 colours, and `NO_COLOR` turns colours off. `--colours full`, `16` or `none` overrides that. OpenTUI sends the 16 colours in the form that 256-colour terminals use (`38;5;n`), so a terminal that doesn't know that form may show them wrongly. Use `--colours none` or `--plain` there.

## Dependency

[`@opentui/core`](https://github.com/anomalyco/opentui), pinned to **0.8.0**, MIT. It brings a native library for each system. Don't raise the version without asking: from 0.8.1 that library also contains FFmpeg, under LGPL-2.1, for video that Patina doesn't use. See [decision 24](../../docs/decisions.md). Its other packages are MIT or BSD-3-Clause.

## Testing

`bun test apps` draws the app on a screen in memory at several sizes, with a stand-in agent. `packages/core/src/chat.app.test.ts` runs the real `patina chat` in a real terminal on each system, with a stand-in model server: a streamed reply, an approval through `/review`, stopping, resuming and leaving.
