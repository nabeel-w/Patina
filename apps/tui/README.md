# @patina/tui

The terminal app ([#38](https://github.com/nabeel-w/Patina/issues/38), [#39](https://github.com/nabeel-w/Patina/issues/39), and [#171](https://github.com/nabeel-w/Patina/issues/171) to [#177](https://github.com/nabeel-w/Patina/issues/177)). `patina chat` opens it when a person is at a terminal: a conversation with Patina's own agent, beside the requirements and versions. `patina watch` opens it without a conversation, to follow the work of another agent.

**Status:** built. Tried by hand on Windows only, in Windows Terminal: the conversation with `qwen3:4b` in Ollama, and the panels with made-up results, because Patina couldn't build a part on Windows then. On macOS, a script went through it in January 2027, in a terminal that xterm.js drew, with a stand-in for the model and real builds: the landing screen, a conversation, the commands, the list of models, the review, the part in blocks and a version. A script then did the same with a real model, `gpt-6-luna` on a ChatGPT plan, and the [pictures](../../docs/tour.md#the-terminal) are from there. Nobody has used it by hand on macOS, and on Linux only the automatic tests have run. Images of the part have not been seen in a real Kitty or Sixel terminal yet.

## How it works

- **It only shows the work.** `packages/core` starts it, and gives it the agent, the words for each panel, and the changes that wait. The app never reads the project's files, approves anything or changes a result itself.
- **The panels** are beside the conversation from 100 columns, and below it in a narrower window. Ctrl+P hides them. Each result has an icon and a word: ✓ Pass, ✕ Fail, ? Inconclusive, – Not checked.
- **A reviewer's concerns,** asked for with `/concerns`, get the same line down the side as the agent's words, under Reviewer. Patina's note about them comes apart, under Patina.
- **The review only rejects or skips:** open it with Ctrl+R or `/review`, type `reject` or `skip`, and press Enter. Approving is done in the desktop app ([decision 36](../../docs/decisions.md)). A longer text opens at its end, where the changes are.
- **Replies appear as the model writes them.** Those words are a preview: the whole reply replaces them when it is finished. A reply that was stopped is marked, and isn't saved.
- **The model can't pass for Patina.** A line runs down the side of everything the model says, on every row. Control characters are replaced, and tool names that aren't plain names show as "an unknown tool". The details of a tool step have such a line too, because a model can print into them.
- **Tool steps** are one line each, with an icon and a word: … running, ✓ done, ✗ failed, ■ stopped. "Done" means that the tool ran, not that the part passed, so it isn't in the colour for a pass.
- **A new conversation opens on the logo,** drawn from [logo.svg](../../docs/assets/logo.svg) in half-block characters in its own three colours, with the model and the first keys. The core's notes on where messages go follow it, unchanged. Without colours, or in a small window, only the words are shown.
- **The model's Markdown is drawn by Patina,** not by OpenTUI's Markdown view, so that a link stays text that nothing can open, no colour of a result is used, and every row keeps the line down the side.
- **Commands:** Ctrl+K lists every command with its key and slash command, and typing filters the list. Typing `/` shows the matching commands, and Tab completes. A message that starts with `/` and isn't a command isn't sent, and `//` sends one that starts with `/`.
- **Up** in the message box brings back earlier messages of the conversation, and the status line shows the tool that is running, with a mark that moves.
- **Picking the model:** without `--model`, `patina chat` opens on a list of models from the core, and Ctrl+O or `/model` opens it again. A model that can't be used says why, and picking another carries the conversation on.
- **The part opens in a window of its own** ([#276](https://github.com/nabeel-w/Patina/issues/276)), with Ctrl+G or `/view`: [the desktop app with only the part in it](../desktop/README.md#the-parts-own-window). Ctrl+G again brings it to the front. The app only asks the core for the window, and shows the reason when none can open.
- **The part, drawn in the terminal:** where no window can open, such as over SSH, or with `/picture`. It is beside the conversation in a wide window, which makes room for it, and is drawn again after a build. The arrows change the view while the message box is empty. The core draws it with the worker and gives the app the PNG data. OpenTUI shows it with the Kitty graphics protocol or Sixel where the terminal says it can, and in half blocks elsewhere, including inside tmux.
- **Versions:** Ctrl+Y or `/versions` lists the saved versions, and Enter opens one, with its results and what changed from the one before. It only shows them. Esc or Ctrl-C closes it.
- **The message box** grows with what you type, up to five lines, and keeps the lines of anything you paste. Enter sends, and Alt+Enter starts a new line.

`Ctrl+K` lists every key and command.

## Colours

The colours in [docs/design.md](../../docs/design.md) need a terminal that says it can show them, with `COLORTERM`, or a Windows console. Others get 16 colours, and `NO_COLOR` turns colours off. `--colours full`, `16` or `none` overrides that. OpenTUI sends the 16 colours in the form that 256-colour terminals use (`38;5;n`), so a terminal that doesn't know that form may show them wrongly. Use `--colours none` or `--plain` there.

## Dependency

[`@opentui/core`](https://github.com/anomalyco/opentui), pinned to **0.8.0**, MIT. It brings a native library for each system. Don't raise the version without asking: from 0.8.1 that library also contains FFmpeg, under LGPL-2.1, for video that Patina doesn't use. See [decision 24](../../docs/decisions.md). Its other packages are MIT or BSD-3-Clause.

[`marked`](https://github.com/markedjs/marked), pinned to **17.0.1**, MIT, the version OpenTUI already brings. The app uses only its parser, to read the model's Markdown.

## Testing

`bun test apps` draws the app on a screen in memory at several sizes, with a stand-in agent. `packages/core/src/chat.app.test.ts` runs the real `patina chat` in a real terminal on each system, with a stand-in model server: a streamed reply, a rejection through `/review`, stopping, resuming and leaving.
