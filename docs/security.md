# Security

What Patina protects you from, what it doesn't, and what was reviewed before the first release ([#63](https://github.com/nabeel-w/Patina/issues/63)). To report a problem, see [SECURITY.md](../SECURITY.md).

## What isn't trusted

| Not trusted | What stands in its way |
| --- | --- |
| **The models that an AI writes** | They run in a [sandbox](architecture.md#running-generated-code-safely) on every system, and Patina refuses to run them without one. What they leave behind is read as if an attacker wrote it |
| **A project from someone else** | Its files are data. Patina doesn't follow links in it, checks what it reads, and removes control characters before it prints. The project's model runs only in the sandbox |
| **A scan of a printed part** | Our own code reads it in the sandbox, in a second copy of the worker. It can only give numbers to show, never a result |
| **AI agents** | Patina's tools can change only the model, its parameters and proposals. None can approve a requirement or pass a design |
| **The page in the desktop window** | It loads nothing from the internet, and can only ask the shell and the core for things on a fixed list |

## Known limits

**An agent with a shell can do what you can.** Claude Code, Codex and others have their own shell and file tools, which run outside Patina's sandbox under their own permissions. Read what they ask to run.

**An approval can be faked by a program that runs as you.** It can write `requirements.yaml` and its history itself, or on some systems press Approve for you. The history finds accidents, not forgery. We [accept this limit](decisions.md) (decision 36): the review is there to stop accidents and honest agents, not a program set on cheating. Touch ID or Windows Hello would stop only the pressing, and such a program could also replace a key that Patina keeps, or Patina itself. So read what an agent asks to run, and don't let it touch these two files. [Approving requirements](agent.md#approving-requirements) has the details.

**A project from someone else brings its own history.** Before you rely on one:

- Its requirements can already say that they were approved, and its saved versions that they passed. That is what its author's copy says, not what you decided. Read the requirements, then check the part again yourself with `patina check`.
- Its `patina.yaml` can raise the limits for a build, to as much as 7 days and 1 TB of memory. Look at it before you build.
- It can bring saved conversations in `.patina`. If you resume one, the AI model reads it.
- It can bring instructions and settings for your agent, such as `.claude`, `.mcp.json` or `CLAUDE.md`. They are for that agent, not for Patina, so the agent's own question about trusting the folder is the one that counts. If `.claude/skills/patina/SKILL.md` isn't as Patina writes it, `patina connect claude` leaves it and says so.

**From source, start Patina in its own folder.** Bun runs what a `bunfig.toml` in the current folder names, and loads its `.env`. So use `bun run patina … --project <folder>` in Patina's checkout, or `bun --cwd=<Patina's folder>` when [another agent starts it](../packages/mcp/README.md), and don't start `cli.ts` from inside a project you don't trust. An installed Patina loads neither.

**Keys are as safe as your user account.** They are in the system's keychain, and never in a file or a project. Patina can't stop another program of yours from asking the keychain for them.

**Agents that Patina starts can spend your money without asking again.** After you start [one agent for each shape](agent.md#one-agent-for-each-shape), nobody is asked until they end. One token limit for all of them always holds. A limit in dollars is up to you. They get Patina's tools and no shell, work in a copy of the project, and can't propose or approve a requirement. `patina shapes` asks for a person at the terminal, which stops an accident and not a program that imitates one.

**A slicer runs outside Patina's sandbox.** `patina slice` starts one that you installed, from a [fixed list](architecture.md#opening-it-in-a-slicer) and never from the project's folder, and gives it one file that Patina wrote. That file holds a model's shape and text that Patina cleaned. What the slicer does with it is up to the slicer. The window can only send a version number.

**The part's own window is Patina's desktop app.** `patina view`, and Ctrl+G in the terminal app, start it from [fixed places](architecture.md#the-parts-own-window), never from a setting, the PATH or a project, and not in the project's folder. It opens no port. The program that opened it can only ask it to come to the front. That window refuses to approve anything.

**The installers have no paid certificate** ([#211](https://github.com/nabeel-w/Patina/issues/211)), so check a download's [signature](installing.md#check-the-download-first).

**The sandboxes have limits of their own,** listed under [macOS](architecture.md#the-macos-sandbox), [Windows](architecture.md#the-windows-sandbox) and [Linux](architecture.md#the-linux-sandbox). On Windows, for example, a model can read the programs in `C:\Program Files`.

## The review before the first release

Made in December 2026 by reading the code and trying attacks. An AI model, Claude, did it for the maintainer. **No outside security firm has looked at Patina.** The attacks below were tried by hand on Windows only. The escape tests for the sandbox run on all three systems on CI.

| Area | What was looked at |
| --- | --- |
| Sandbox | The launcher on each system, how the worker starts it, what it reads back, and the tests that try to escape |
| Sign-in | The ChatGPT sign-in: its checks of the answer and the token, where it is kept, and signing out |
| Keychain | Where keys are kept, typed, sent and shown in errors. No key reaches the worker |
| MCP server | Every tool, what it may write, and that none can approve or decide |
| Untrusted projects | Links, planted programs and settings, damaged and very large files, and text made to fool a terminal, a report or the page |
| Also | The desktop shell's commands, updates and the release workflow |

### Found and fixed

| Problem | How bad | Now |
| --- | --- | --- |
| On Windows, a project could run its own program outside the sandbox. Agents installed with npm start through a small `.cmd` file that runs `node`, and Windows looks for that in the current folder first, which was the project. So a file called `node.cmd` there ran when you connected Claude Code or started an agent | **Serious** | Patina tells Windows to look only in the folders on the PATH, for each agent it starts. On every system it also leaves out folders such as `.`, which mean the current one |
| From source, Bun loaded a project's `bunfig.toml` and `.env` when Claude Code or another agent started Patina's tools, and so ran code that the project chose | **Serious,** but not in an installed Patina | Patina's tools start in Patina's own folder |
| `patina connect claude` called instructions that came with somebody else's project "your own changes" | Small | It says that they may have come with the project, and to read them first. The desktop window says so before it starts Claude Code |
| The list of saved conversations printed text from the project as it was, which could hide or fake lines in a terminal | Small | Control characters and line breaks are removed |

Each serious one has a test in which the attack works without the protection and fails with it.
