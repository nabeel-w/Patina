# @patina/tui

The terminal app ([#38](https://github.com/nabeel-w/Patina/issues/38)): a conversation with Patina's own agent that fills the screen. `patina chat` opens it when a person is at a terminal.

**Status:** built, with the conversation and tool steps. The requirements, versions and approvals panels come with [#39](https://github.com/nabeel-w/Patina/issues/39), and preview images later. Tried by hand on Windows only, in Windows Terminal, with `qwen3:4b` in Ollama. On macOS and Linux, only the automatic tests have run.

## How it works

- **It only shows the work.** `packages/core` starts it and gives it the agent. The app has no way to approve a requirement or change a result. `/review` leaves the full screen and runs `patina review`, and only a person can type it.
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
