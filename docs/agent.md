# Agent

> **Status:** built. Patina's [own agent](#patinas-own-agent), [your own Claude Code](#connecting-your-own-claude-code) and [other agents](#connecting-other-agents) all use the same [tools](#tools), which `patina mcp` offers ([packages/mcp](../packages/mcp/README.md)). Each section says what has been tried with a real model, and what only with a stand-in. See [what works today](../README.md#what-works-today).

## The loop

1. **Clarify.** Turn the request into requirements. Ask about anything that changes the answer, such as load direction, material or mounting. You approve the list.
2. **Plan.** Estimate sizes with formulas first, so the opening attempt is reasonable.
3. **Write.** Create or edit the model code.
4. **Compile.** Errors go straight back to the agent.
5. **Build.** Generate voxels at the coarse preview size.
6. **Check.** Run the cheap checks first and stop early if they fail.
7. **Revise.** Return the failed numbers and where on the part they occurred, then go to step 3.
8. **Confirm.** Rerun every check at the fine voxel size. Only this run can mark a version as passed.

Simulated results are part of the checks. [Simulation-driven design](simulation.md) covers what the agent sees and [what it may change](simulation.md#what-the-agent-may-change).

Patina keeps the design that came closest so far, so an agent can go back to it with `restore_best` after a change that made the part worse.

The loop stops when everything passes, when it reaches your attempt or cost limit, or when three attempts in a row bring no improvement. A number that comes closer to its limit is an improvement, also for a check that Patina can't pass or fail yet, unless there is a doubt about the number. In the last two cases it explains what is blocking it and offers choices, such as a thicker plate or a different material.

If you ask for several shapes to compare ([#79](https://github.com/nabeel-w/Patina/issues/79)), under **Shapes** in the desktop app, the built-in agent goes on after a pass until it has kept as many as you asked for. A shape that uses up its checks can still be kept as it is, or left out. Only your request sets that number. The limits on checks start again with each shape, and those on tokens and cost hold for the whole conversation. In `patina chat` a pass ends each run, so ask for one shape at a time there.

Patina can also start [one agent for each shape](#one-agent-for-each-shape).

For the built-in agent this is **built** as a library, [packages/agent](../packages/agent/README.md), and [tried on Windows with a small local model](#patinas-own-agent). Code decides when to stop, from the worker's results. `patina chat` uses it.

## Who decides what

| Decision | Made by |
| --- | --- |
| Shape and parameters | Agent |
| Which extra checks might matter | Agent proposes, [reviewer](#a-second-look-at-the-design) raises concerns, you approve |
| Requirement limits | You |
| Measured values, pass or fail | Code |
| Whether a result can be trusted | Code, using the [resolution test](verification.md#three-possible-results) |

### A second look at the design

A **reviewer** looks for gaps: a missing load, a material that doesn't fit, or something you asked for that no requirement covers. **Built** for Patina's own agent: type `/concerns` in `patina chat`.

- **Only when you ask.** Every review costs tokens, and small models miss much. The [benchmark](../bench/README.md#measuring-the-reviewer) measures how much.
- **It is the same model in a conversation of its own.** It gets your messages, the requirements, the material's values from Patina's list, the latest results and the model code. It doesn't see what the design agent said.
- **It has no tools,** so it can't change a requirement, a limit, a result or a file, whatever it writes. It can't turn a fail into a pass.
- **Every concern needs a reason.** Code leaves out one without, and says how many it left out. An answer that can't be read is reported as that, never as "no concerns".
- **You decide.** The design agent doesn't see the concerns. Tell it which ones to act on. It still has to propose a changed requirement for you to approve.
- Its tokens and cost count towards the conversation, and your limits apply. The concerns themselves aren't saved.

Tried once in a real conversation, on Windows 11 in December 2026 with `qwen3:4b`: it named the load and the safety factor that we had left out of the requirements, and nothing else. No cloud model has been tried.

Other agents, such as your own Claude Code, have no `/concerns`, because Patina can't ask their model for a separate opinion.

## Tools

| Tool | What it does |
| --- | --- |
| `read_project` | Returns the model, its saved parameters and the requirements, with whether you approved them |
| `read_docs` | Searches the bundled PicoGK reference, and explains models, building blocks, regions, fluids and requirements |
| `estimate` | Runs a formula from the verification library |
| `propose_requirements` | Suggests changes to the requirements, which need your approval |
| `write_model` | Creates or edits model code. To replace a whole model, the agent must give the revision it read. Edits need none |
| `build` | Compiles and voxelises, returning errors or measurements |
| `render` | Returns images from chosen angles and section cuts, for models that accept images |
| `check` | Runs the checks for every approved requirement and returns each outcome with its values, the reason, and where on the part a problem is |
| `set_params` | Changes parameters without editing code |
| `restore_best` | Goes back to the best design so far. What it replaces is kept |
| `keep_concept` | Keeps the current model as one of the shapes that you will [compare](simulation.md#comparing-shapes). It can't choose or use one, or start the comparison |
| `compare` | Reports differences between versions |

The same tools are offered over MCP, which is how Claude Code uses them.

## Helping models write PicoGK code

PicoGK is a small, specialised library, so we expect models to invent methods that don't exist. Four defences. All are built, the first three in [packages/reference](../packages/reference/README.md), and `patina build` adds its suggestions under compile errors:

- **A compact API reference** generated from the installed PicoGK package, so it always matches the version in use
- **Working examples** for common patterns, each compiled in our own tests
- **Compiler errors** returned with the closest real method names
- **[Building blocks](architecture.md#building-blocks)** such as plates, bolt holes, ribs and gyroid infill, so that most parts need little raw geometry code

### What a model can use

**Built.** Anything else is refused with the error `PATINA006`, which names the call and suggests what to do instead:

| Allowed | Not allowed |
| --- | --- |
| `PicoGK` and `PicoGK.Shapes` | PicoGK's viewer, starting a second `Library`, and loading or saving files |
| `System`, for example `MathF`, `Array`, `Random` and `Console.WriteLine` | `Environment`, `Activator`, `AppDomain`, `Type`, `dynamic`, the current date and time, and reading from `Console` |
| `System.Numerics`, `System.Linq`, `System.Text`, `System.Globalization` and the collections | Files, network, other programs, threads, reflection and system libraries |
| `Patina.Sdk` | The rest of Patina |

One thing in `System.Numerics` is refused too, with the error `PATINA009`: setting an element of a vector by its index, as in `v[axis] = 1`. [A fault in .NET 10](https://github.com/dotnet/runtime/issues/140155) can set X instead, without an error, and the part would have another shape than its code says. The error says what to write instead. Reading `v[axis]` is fine.

This saves the agent a wasted build. The [sandbox](architecture.md#running-generated-code-safely) is what keeps the user safe.

## Connecting an AI model

We expect most people to use a frontier model through a subscription they already have. Patina is designed for that first.

| Priority | Route | How it works |
| --- | --- | --- |
| 1 | **Claude subscription** | Patina opens the user's own, unmodified Claude Code in a panel, with Patina's tools connected over MCP |
| 1 | **ChatGPT subscription** | "Continue with ChatGPT" sign-in, used by Patina's built-in agent |
| 2 | **API key** | Anthropic, OpenAI, Amazon Bedrock, OpenRouter and Vercel AI Gateway, through the built-in agent |
| 2 | **Other agents** | Gemini CLI, GitHub Copilot CLI, OpenCode and others, through the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) or plain MCP |
| 3 | **Local models** | Ollama or any OpenAI-compatible server. A backup |

### Claude

Anthropic [does not permit](https://code.claude.com/docs/en/legal-and-compliance) third-party apps to offer Claude.ai login or to route requests through a user's plan. The same page says people may sign in to the unmodified Claude Code with their own subscription. So Claude Code handles the login and the thinking, and Patina supplies the geometry and checks. Patina never sees the credentials.

An ACP adapter for Claude exists, but it wraps the Agent SDK, which Anthropic's docs point to API keys for. We will not use it with subscriptions unless Anthropic confirms that is allowed.

### ChatGPT

OpenAI [documents](https://developers.openai.com/siwc) plan usage for open-source and locally hosted apps. Another of its pages says the program is limited to selected partners. One account could sign in and use its plan on 1 January 2027, but OpenAI hasn't confirmed to us that everyone can. If it doesn't work for you, connect Codex over ACP or MCP, where Codex handles its own login.

OpenAI's rules include the "Continue with ChatGPT" button label, a notice while plan usage is active, and a link to manage usage. Tokens must be stored so that only the user can read them.

**Built**, as `patina chatgpt` in the terminal and in the desktop app's settings. Tried on macOS with one real account on 1 January 2027: it signed in from the settings, and then held conversations with `gpt-6-luna` in the terminal app. A day later it did so in the desktop app, and ran [three agents at once](#one-agent-for-each-shape).

```sh
bun run patina chatgpt sign-in      # Continue with ChatGPT, in your browser
bun run patina chatgpt status       # the account, and the models it may use
bun run patina chat --provider chatgpt --model <a model from status> --project /path/to/project
bun run patina chatgpt sign-out     # revokes the sign-in at OpenAI, then clears it here
```

- **The sign-in follows OpenAI's [flow for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source/sign-in).** Patina opens your browser, waits for the reply on 127.0.0.1, uses PKCE, checks the ID token's signature against OpenAI's published keys, and keeps nothing unless ChatGPT granted plan usage. Signing in again, also after signing out, reuses the client that OpenAI registered for your account. `--new-account` registers another.
- **The tokens stay in the system keychain,** in parts, because Windows keeps only about 2.5 KB in one entry. They are never shown, logged or put in an address. The access token is refreshed a minute before its hour runs out, one refresh at a time across every Patina on the computer, and once more if ChatGPT refuses it. A brief problem at OpenAI keeps you signed in. Only a refresh token that can't be used again is cleared, and then you sign in again.
- **Requests follow the flow's rules:** OpenAI's Responses API, streamed and not stored, with the instructions in their own field and none of the settings that the flow refuses. Only a model that your account lists can be used.
- **OpenAI's wording:** "Continue with ChatGPT" starts the sign-in. The welcome, "You're using your ChatGPT plan", is shown once. Each conversation starts with "Using ChatGPT plan" and the link to manage usage, and the app's status line shows "Using ChatGPT plan".
- **When plan usage isn't available,** for your account, workspace or region, Patina says so and offers `patina agent codex` or an OpenAI API key. It never switches to a key by itself. At a usage limit, it stops at once, without asking again, and gives the link to manage usage.
- **There is no cost limit,** because usage counts against your plan.

Not tried with a real account: signing out, a refresh of the access token, a usage limit, a workspace or region where plan usage isn't available, and Windows or Linux.

### What this means for the design

When someone uses Claude Code, Patina does not control the conversation. **So the rules live in the tools, not in the prompt:**

- Tools refuse to change a requirement without the user's approval in Patina.
- Only a check at the fine voxel size, 0.25 mm, can mark a version as passed, when the user saves it. See [passing a version](verification.md#passing-a-version).
- A region that the requirements [hold in place](simulation.md#holding-a-region-in-place) can't shrink or move without the user's approval, or the results that depend on it have no answer.
- Every tool reply includes the failed numbers and a suggested next step, so any capable agent can follow the loop.
- The built-in agent uses the same tools and gets no special powers.

An external agent also has its own tools, such as a shell, which run under that agent's permissions and outside Patina's sandbox. Patina tells the user this when they connect one.

### Approving requirements

**Built**, in the review of the [desktop app](../apps/desktop/README.md) only ([decision 36](decisions.md)). `patina review` and the review in the [terminal app](#watching-a-project) show the same changes, but can only reject or skip them.

```sh
bun run patina review --project /path/to/project
```

Each waiting proposal shows the reason, the whole file, and every change. Those that affect whether a part passes are marked ▲ stricter, ▼ looser or ? unclear. In the window you press Approve, Reject or Skip. Every decision is kept in `requirements-history.jsonl`.

- **Only the window approves.** When you press Approve, the window asks its own core what approving would write, which writes nothing, and writes it itself. No Patina command, `patina serve` message or agent tool approves, so an agent can no longer approve by running `patina review` in a terminal it imitates, which it could before ([#205](https://github.com/nabeel-w/Patina/issues/205)).
- **You approve what you saw.** If a proposal changed after it was shown, or `requirements.yaml` changed after it was made, approving it is refused.
- **A change made outside Patina waits for you too.** If `requirements.yaml` isn't the file you last approved, because you or an agent edited it, the review shows it first, and you approve it in the window or undo it yourself. Until then the `check` tool refuses to check against it, no version can pass with it, and no proposal can be approved on top of it.
- **This still stops accidents, not every trick.** A program that you let run as you can still write `requirements.yaml` and `requirements-history.jsonl` itself to fake an approval, or press Approve for you: on Linux any program can, and on macOS one that you gave Accessibility permission can. Patina can't tell that apart from your own approval, and we [accept that limit](security.md#known-limits). `patina connect claude` tells Claude to do none of these, and you should not allow it to.

### Watching a project

**Built.** Keep it open in a second terminal while Claude Code or any other agent works:

```sh
bun run patina watch --project /path/to/project
```

![The terminal app without a conversation: three results passed, and the safety factor is inconclusive with its reason](assets/terminal-watch.webp)

It shows the requirements with the latest results, and the saved versions, and looks for changes every second. `patina chat` shows the same beside the conversation. When an agent proposes a change, the bottom line says so. Ctrl+R opens it, and you type `reject` or `skip`, or approve it in the desktop app. The rules are the same as for `patina review`. The screen never opens by itself, so what you type for an agent can't answer it.

Ctrl+G opens the last part built in [a window of its own](../apps/desktop/README.md#the-parts-own-window), to turn it and cut it open, and the window shows each new build. `patina view --project /path/to/project` opens the same window without `patina watch`. Where no window can open, such as over SSH, Ctrl+G draws the part in the terminal.

- **Results belong to one part.** If the model, a parameter or the requirements changed since the latest check, the panel says "Out of date" and shows no pass.
- **The latest check is not a saved version.** Its results are kept in `.patina/last-check.json`, only to be shown. An agent that can edit files could fake that file. Saving a version never reads it: `patina save` builds the part and checks it again.

### Connecting your own Claude Code

**Built**, as commands, and as a tab in the desktop app, which runs the person's own Claude Code in a terminal after connecting it the same way. Patina never sees its sign-in, and its own shell and file tools run outside Patina's sandbox, under its own permissions.

```sh
bun run patina connect claude --project /path/to/project
bun run patina disconnect claude --project /path/to/project
```

Connecting does two things, and disconnecting undoes both:

- It runs Claude Code's own `claude mcp add`, for this project and this user only. Patina doesn't open Claude Code's settings or its login, and doesn't change the program.
- It adds `.claude/skills/patina/SKILL.md` to the project, which teaches Claude the [design loop](#the-loop). If you change that file, Patina leaves it alone from then on. It also leaves one that came with somebody else's project, and says so, because Claude Code would follow it.

**Claude Code's own shell and file tools run outside Patina's sandbox,** under Claude Code's permissions. Only the models that Claude writes run inside it. Read what Claude Code asks to run before you allow it.

Claude Code keeps one connection for a whole Git repository. If a repository holds several Patina projects, connect again when you move to another. If you move Patina itself, connect again too.

### Connecting other agents

**Built**, as a terminal command. On macOS, Codex and GitHub Copilot CLI have each taken a bracket from a request to a checked part. OpenCode has been tried with a real model only on Windows, and Gemini CLI only up to its sign-in. The desktop app and the terminal app will use the same code, in [packages/acp](../packages/acp/README.md).

```sh
bun run patina agent --project /path/to/project          # which agents are installed
bun run patina agent gemini --project /path/to/project   # talk to one
```

Patina starts an agent you have installed, over the [Agent Client Protocol](https://agentclientprotocol.com), with the arguments that the ACP registry gives for it: Gemini CLI (`gemini --acp`), GitHub Copilot CLI (`copilot --acp`), OpenCode (`opencode acp`) and the Codex adapter (`codex-acp`). It never downloads one.

- **Patina's tools are passed when the session starts,** as its MCP server. Patina offers the agent no file system or terminal of its own.
- **Each agent handles its own login.** Patina never signs in for it. If the agent asks for a sign-in, Patina names the agent's own command for it and stops.
- **You answer every permission request.** Patina shows what the agent wants to do and its choices, and anything but one of them refuses. If the agent gives no details, Patina says so. The agent's own settings decide when it asks: in the trials below, Codex used Patina's tools without asking.
- **Codex runs in its read-only mode.** With its usual settings it can write to the project folder without asking, so Patina sets this mode before the first message, whatever your Codex settings say. If your version of the adapter doesn't offer it, no conversation starts ([#188](https://github.com/nabeel-w/Patina/issues/188)). In this mode Codex can still read files, and it asks before it uses the Patina tools that change something.
- **"Always allow" lasts.** An agent can save that answer in its own settings. Codex did, and ran the same command without asking in later conversations, also in read-only mode. "Allow once" is the safe choice.
- **The agent's own shell and file tools run outside Patina's sandbox,** under that agent's permissions, as with Claude Code. Patina says so before the conversation starts.

Tried by hand on Windows 11 x64 in December 2026, on a copy of the example bracket:

| | OpenCode 1.19.6, with a Gemini model | Codex 0.179.0, with `codex-acp` 2.18.0 |
| --- | --- | --- |
| Settings used | Asks before every step | Read-only, asks when it needs more |
| Lists Patina's tools, reads the project and the documents | ✓ Works | ✓ Works |
| Proposes requirements and sets a parameter | ✓ Works | ✓ Works |
| Its own shell command, refused at the question | ✓ Didn't run | ✓ Didn't run |
| Stopping a turn, during an answer and during a question | ✓ Works | ✓ Works |
| Building | ✓ Refused, because Windows had no sandbox then | ✓ Refused, for the same reason |

The stops were sent by a script, not with Ctrl-C in a terminal.

Tried on macOS on Apple Silicon in December 2026, on copies of the example bracket. A script did the typing in a real terminal session, but the maintainer read and approved the requirements with `patina review`:

| | Codex 0.180.0, with `codex-acp` 2.18.0 | GitHub Copilot CLI 1.0.129 | OpenCode 1.19.6 and 2.6.7 | Gemini CLI 0.74.1 |
| --- | --- | --- | --- | --- |
| Account | ChatGPT plan, default settings | GitHub account | None, with a pretend model | None |
| Proposes requirements from a plain request | ✓ Works | ✓ Works | – Not tried | – Not tried |
| Designs, builds and checks the part after approval | ✓ Works, in about 85 seconds | ✓ Works, in about 4 minutes | – Not tried | – Not tried |
| Its own shell command | ✕ Ran without asking, before Patina set the read-only mode | ✓ Asked, and didn't run when refused | ✓ Asked, as it was set to | – Not tried |
| Ctrl-C during an answer | ✓ Stops the turn | ✓ Stops the turn | ✓ Stops the turn | – Not tried |
| Ctrl-C while a question is open | – It asked nothing | ✓ Stops the turn | ✓ Stops the turn | – Not tried |
| Not signed in | ✓ Patina names the command | ✓ Patina names the command | Needs no sign-in to start | ✓ Patina names the command |
| Left running after the conversation | ✓ Nothing | ✓ Nothing | ✓ Nothing | ✓ Nothing |

- **What the two brackets passed:** mass, size, single body, minimum wall, through holes and overhang, at 0.0625 mm voxels. Patina checked both again afterwards, with the same results. The safety factor was not confirmed for either, so neither meets every requirement.
- **A second Ctrl-C** ended the conversation while OpenCode 1.19.6 was running a command, and closing the terminal window left nothing behind. No agent refused to stop, so that case is covered only by a test with a stand-in.
- **After `kill`,** OpenCode was once left running. Patina now ends the agent when it is ended from outside or its window is closed, and forces it after 2 seconds ([#189](https://github.com/nabeel-w/Patina/issues/189)). That is tested with a stand-in that ignores the first request. `kill -9` gives Patina no chance to do it.
- **OpenCode 2** reaches Patina's tools through its own `execute` tool. It connected to all ten that there were then, but no model has used them that way yet.
- **Copilot** also uses a GitHub CLI login if there is one, without `/login`. If your plan or organisation doesn't allow Copilot CLI, Patina shows only "not authorized to use this Copilot feature".
- **The sign-in commands** that Patina names exist in each program. Nobody signed in with them during the trial.

**The read-only mode** was tried afterwards with the same version of Codex and a pretend model on the same computer, with and without the change. Without it, a shell command created a file in the project. With it, Codex's own sandbox stopped the command, and Codex asked when the model wanted to go further. Patina's `write_model` was asked about, and ran when allowed. Then, on a ChatGPT plan, Codex designed a second bracket in this mode in about 90 seconds. Its own shell command was stopped, it asked only before `write_model`, and the part passed the same checks as the first, at 0.0625 mm voxels. In both designs, Codex's summary named a larger voxel size than Patina had used, so go by Patina's own results.

Not tested yet: a design with OpenCode or Gemini CLI on macOS.

### Patina's own agent

**Built**, as a [terminal app](../apps/tui/README.md), and tried on Windows with a small local model. It works with a local model, through [Ollama](https://ollama.com) or any server that speaks OpenAI's chat API, or with your own API key for Anthropic, OpenAI, Amazon Bedrock, OpenRouter or Vercel AI Gateway, which has been tested only with stand-in providers, or on your [ChatGPT plan](#chatgpt), which was tried on macOS with one account.

```sh
ollama pull qwen3
bun run patina chat --project /path/to/project                  # pick the model from a list
bun run patina chat --model qwen3 --project /path/to/project
bun run patina chat --sessions --project /path/to/project       # the saved conversations
bun run patina chat --model qwen3 --plain --project /path/to/project    # lines of text only
bun run patina chat --model qwen3 --resume --project /path/to/project   # carry on with the latest

bun run patina keys set anthropic           # asks for the key without showing it, tests it, then keeps it
bun run patina chat --provider anthropic --model claude-sonnet-5-6 --max-cost 2 --project /path/to/project
bun run patina keys list                    # which providers have a key, never the key itself
bun run patina keys remove anthropic
```

![A conversation in the terminal app, with the requirements and versions beside it. It is a real one, on a ChatGPT plan](assets/terminal-chat.webp)

- **Picking the model.** Without `--model`, the app lists the models Ollama has, the cloud models for each key added with `patina keys set`, with their prices where Patina knows them, and your ChatGPT plan once you're signed in. `/model` or Ctrl+O changes the model during a conversation, which carries on as `--resume` does. The next conversation starts with the model picked last. That is kept with the keys, not in the project, because a project can come from someone else and must not choose where messages go. Lines of text (`--plain`) still need `--model`.
- **The same tools as other agents.** It uses Patina's own MCP server, in the same process, so every rule that the tools enforce holds.
- **Code decides when to stop**, as [the loop](#the-loop) describes. The limits are in [packages/agent](../packages/agent/README.md).
- **You approve requirements** in the desktop app. `/review`, or Ctrl+R in the app, shows them, to reject or skip. The model can do none of these.
- **Type `/concerns`** for a [second look at the design](#a-second-look-at-the-design). It is only the model's opinion.
- **Conversations are saved** in `.patina/session.db`, which Git ignores, and can be resumed.
- **Before it starts, it says where the model runs.** With a server on this computer, nothing leaves it. With any other address, your messages, the model code, results and requirements go there.
- **Keys stay in the system keychain:** Keychain on macOS, Credential Manager on Windows and the Secret Service on Linux. Patina never takes a key on the command line or from an environment variable, never keeps one in a file, and never sends one anywhere but its provider's own address, whatever the environment variables say. Where Linux has no keychain, `patina keys set` says so and keeps nothing.
- **Bedrock** takes an AWS access key ID, secret access key and region, in AWS's standard regions. AWS profiles, Bedrock's own API keys and the China and GovCloud-style partitions aren't supported yet.
- **`patina keys set` tests a key before it keeps it.** A key that the provider refuses isn't kept. A key that may use models but not list them, which is how Patina tests it, is kept with a warning.
- **Each reply shows the tokens and the estimated cost** of the conversation so far. Prices for Anthropic's and OpenAI's current models are in [prices.ts](../packages/agent/src/prices.ts), with the page and the date each was read. OpenRouter reports what each request cost, and so can Vercel AI Gateway, which otherwise charges the same list prices. For any other model, the cost shows as unknown.
- **`--max-cost` sets a limit in US dollars** for the whole conversation, resumed parts included. Patina stops before a reply that would likely go past it, judging by what the last reply cost. The first reply of a new conversation isn't checked, because nothing has been spent yet. It is refused for a model whose cost Patina can't estimate, and a reply whose cost it can't tell stops the conversation. The token limit always applies.
- **Images aren't sent** to a model yet, because most local models can't read them. The tool reply says how many were made.
- **The model's words are marked,** so the model can't write a line that looks like a result. The app draws a line beside them, and plain text starts each of them with `agent>` and Patina's own with `[Patina]`.
- **The desktop app has the same conversation in a panel of its own** ([decision 45](decisions.md)): the same tools, limits and saved conversations, with a list to pick the model from, and buttons to stop, to ask for a second look and to start again. The model's Markdown is drawn without HTML or links, and never in a result's colours. Tried on macOS with `gpt-6-luna` on a ChatGPT plan, as below.
- **It fills the screen at a terminal.** Replies appear as they are written, each tool step is one line that opens, and `Ctrl+K` lists every command. With `--plain`, or when its input or output isn't a terminal, it prints lines of text.
- **Ollama's context is short by default,** and it drops the start of a long conversation without saying so. Patina's instructions and tools alone need several thousand tokens, so start Ollama with a longer one, such as `OLLAMA_CONTEXT_LENGTH=32768 ollama serve`.

Tried on Windows 11 in December 2026 with `qwen3:4b`, a 2.5 GB model, on a graphics card with 8 GB. It proposed the right requirements on its first try. In a test with the example bracket, where it could change only the parameters, it brought the mass from 109 g to 87 g, under a limit of 95 g, in 5 minutes. Both limits that were tried stopped it. Its advice after a stop was partly wrong, such as thicker walls to save mass.

Tried on macOS on 1 January 2027 with `gpt-6-luna`, on a ChatGPT plan, and the [light block](../examples/light-block). Asked to make it lighter, it changed only the sizes, and went from 55.1 g to 53.1 g in under a minute, with every requirement still passed. One of its builds failed on the way, and it put that right by itself. Asked for a stricter limit on the mass "with a little room to spare", it proposed 55 g in one conversation. In another it proposed 50 g, which its own design wouldn't meet. So read what an agent proposes before you approve it.

On 2 January 2027 the same model worked in the desktop app's chat, on a variation of the [example bracket](../examples/bracket). Asked "Can you make it lighter and still keep every limit?", it took the bracket from 106 g to 85.4 g in about 40 seconds and 32,979 tokens, and all four requirements passed at 0.25 mm. Asked what somebody should still look at, it said that no check covers the shelf's load, which is right.

![The conversation in the desktop app: the agent's steps, Patina's own words about the result, and the agent's answer about what it changed. The bracket is still copper, because it isn't saved](assets/window-chat.webp)

Not tested yet: any real API key. Smaller models may not manage that at all, which is what the [guided mode](#local-models) is for.

### One agent for each shape

**Built** ([#265](https://github.com/nabeel-w/Patina/issues/265)), as `patina shapes` in a terminal, and in the desktop app under **Shapes**, **Ask for shapes…**, **One agent for each…**. One agent that makes several shapes is led by those it made before. These see only what idea the others have, never their work.

```sh
bun run patina shapes --model qwen3 --project /path/to/project
bun run patina shapes --provider anthropic --model claude-sonnet-5-6 --max-cost 5 --count 4 --wish "printed without supports" --project /path/to/project
bun run patina shapes --model qwen3 --idea "Two ribs: they carry the load to the wall" --idea "Lattice: a gyroid between two plates" --project /path/to/project
```

1. **The model suggests an idea for each agent,** 2 to 5 of them, in one request without tools. It gets your approved requirements, your design, the names of the shapes you have, and what you wrote. You can change or remove each idea. Nothing starts before you say so.
2. **Each agent works in a copy of your project,** in a temporary folder, with the same tools, sandbox and limits on checks as in a conversation. It stops when it has kept one shape.
3. **You compare the shapes** [as usual](simulation.md#comparing-shapes).

- **Your design, its sizes and your requirements stay as they are.** An agent can only add a shape to compare. It can't replace or remove one, or keep your own design or a shape that is there under another name.
- **They can't propose a requirement.** That tool isn't there for them, and nobody is asked anything while they work. Your requirements have to be approved first.
- **One limit holds for all agents together,** every request for ideas included: 500,000 tokens for each agent that you asked for, and dollars if you set a limit. Each reply's likely share is set aside before it is asked for, so that replies at the same time don't pass the limit together. What a reply will cost is a guess, so the last ones can still end a little above it.
- **With a cloud model they work at the same time,** and with a local model one after another. Only one of them builds at a time, because one simulation already uses the whole processor.
- **You can stop one or all.** Shapes that were kept by then stay. If one agent fails, the others go on. Closing the window, or Ctrl-C, stops all.
- **It works with an API key, a local model or a ChatGPT plan,** and never with a Claude plan. Ask for shapes in your own Claude Code instead. We found no rule of a provider against it, but OpenAI's pages on ChatGPT plans don't say anything about several agents at once ([row 67](decisions.md)).
- **`patina shapes` needs a person at the terminal,** so that another agent doesn't start more by accident. That is no security boundary, because an agent with a shell can imitate a terminal.
- The guided mode isn't offered here, so the model has to write C# itself. The conversations of these agents aren't kept: the copies are removed when the agents end. If Patina itself is ended first, as when you close the window while they work, they are removed the next time it opens a project or starts agents.

![Three agents at work on a small shelf: one has kept its shape, one builds and one checks. Together they have used 155,034 tokens of a ChatGPT plan](assets/window-agents.webp)

**Tried once with a real model,** on macOS on 2 January 2027, with `gpt-6-luna` on a ChatGPT plan, in the desktop app. The part was a small shelf that bent too much. The model suggested two diagonal ribs, a web of triangles and a closed box. Three agents wrote them, and each had kept its shape after about a minute, with 177,865 tokens together, of the 1,500,000 that they were allowed.

- **The shapes were really different,** and so was [how good they are](simulation.md#comparing-shapes). The ribs beat every good design of the other two.
- **A kept shape isn't a good one.** Patina couldn't say how much the closed box bends at any of the 53 sizes that it tried. One of them, looked at by itself, had a gap of 0.25 mm in a corner under the shelf, which is too narrow to simulate. And the open web came out as three small ribs.
- **That is one run.** It shows that it works, not how well.

**Not tested:** an API key, or a local model. The command `patina shapes`, and stopping agents, were tried only with a stand-in for the model and real builds.

### Local models

**Built**, as a backup. A subscription to a large model gives much better parts. The target is a laptop with 16 GB of memory.

Small models struggle to write geometry code. In the **guided mode** the model picks building blocks and sets their sizes, and Patina writes the C#:

```sh
ollama pull qwen3:8b
OLLAMA_CONTEXT_LENGTH=16384 ollama serve                        # or set it where you start Ollama
bun run patina chat --model qwen3:8b --guided --thinking none --project /path/to/project
bun run patina chat --model <name> --url http://127.0.0.1:8080/v1 --guided   # another OpenAI-compatible server
```

- **The blocks** are a whole wall bracket, plates, posts, ribs, lattices, gyroids, cuts and holes. The model gives sizes and positions in millimetres. A size that can't work is refused, with one that would.
- **The same rules hold.** The same code builds in the same sandbox and decides every result, and only you approve requirements. The advice after a failed check, such as "make the arm narrower", comes from the measured numbers, and changes no result.
- **It has fewer tools.** The model can't write C#, look things up, estimate or draw pictures there. It can't make a shape that the blocks can't make.
- **It doesn't touch a model written by hand.** Patina keeps the pieces in a comment in the model it writes. If you edit that file, the guided mode no longer changes it.
- **`--thinking none`, `low`, `medium` or `high`** is passed to the server as `reasoning_effort`. Not every model follows it: `qwen3:8b` does, and `qwen3:4b` went on thinking.
- **Any agent stops after the same error four times in a row,** because small models often repeat one.
- **Tried with** Ollama 0.40.26 and with llama.cpp's `llama-server` b13759, which needs `--jinja` for tools. Other compatible servers haven't been tried.
- **A long conversation can fill the context.** Ollama then drops its start without a word, and `llama-server` stops with an error. 16,384 tokens and `qwen3:8b` took 7 GB of memory. Give it more if your computer has room.
- In the desktop app, tick **Building blocks only** when you pick the model.

[The benchmark](../bench/README.md#result-in-the-guided-mode) shows what to expect from it.

## Cost and privacy

- With an API key, each session shows tokens and estimated cost, and you can set a limit (**built**, see [Patina's own agent](#patinas-own-agent)). The estimate counts cached input at the full rate, so it errs high. With a subscription, usage counts against that plan and Patina links to where you can see it.
- Long histories are summarised, but requirements and the latest results are always kept word for word.
- With a local model, nothing leaves your computer. With the built-in agent and a cloud model, Patina shows what is sent: your messages, model code, results and any images. With your own agent, that agent's privacy terms apply.
- No telemetry unless you opt in.
