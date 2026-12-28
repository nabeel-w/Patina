# @patina/agent

The built-in agent's design loop ([#33](https://github.com/nabeel-w/Patina/issues/33)), for when Patina runs the conversation itself: with a local model, an API key (#35) or a ChatGPT plan (#34).

**Status:** built, and used by `patina chat` in [packages/core](../core/src/chat.ts). [Tried on Windows with a small local model](../../docs/agent.md#patinas-own-agent).

## How it works

- **The same tools as other agents.** `openTools()` starts Patina's own MCP server from [packages/mcp](../mcp/README.md) in the same process and connects to it. The model gets every tool, with its description, and the server's instructions, exactly as Claude Code does, so every rule that the tools enforce holds here too.
- **Code decides when to stop.** The model never ends the loop by saying it's done. A run, started by one message from the user, stops when:
  - every requirement passes at 0.25 mm voxels or finer, the fine size in [decision 23](../../docs/decisions.md);
  - it has made 10 checks, or used 40 model calls;
  - three checks in a row brought no improvement; or
  - the session has used 500,000 tokens.

  The limits can be changed. The checks, the model calls and the count of checks without improvement start again with each message from the user. The token limit is for the whole session: once it is reached, each new message is kept and answered with that stop, until the limit is raised. After a limit, the model is asked once more to explain what is blocking and offer choices, and any tool it asks for then is not run.
- **A pass has to stand.** It counts only when it comes from the last check of a step, at 0.25 mm or finer, with no values given to that check alone, and nothing after it in the step changed the part. A check that couldn't build is an attempt that brought no improvement. A check refused because the requirements need the user isn't an attempt.
- **Long checks.** A tool call can take up to an hour. The wait starts again each time the build reports a new stage, but a single stage, or a finer rebuild during a check, that takes over ten minutes times out. Neither is tested yet. The build's own time limit, from `patina.yaml`, 120 s unless you change it, applies first.
- **Improvement** is worked out from the worker's results. More requirements passing is better. With the same number passing, the total shortfall from the limits has to shrink by at least a thousandth of a limit. An inconclusive result never counts as progress. Changed requirements start the comparison again.
- **It can't approve requirements or pass a version.** No tool does either. The user approves requirements with `patina review`, and a version passes only when the user saves it.
- **Sessions are saved** in `.patina/session.db` after each step, with every message, tool result and image, and the tokens used, so a session can be resumed. A session that stopped mid-step, as in a crash, is repaired when it is resumed. Git ignores `.patina/`. The file holds no key or token, because the loop has none. One message at a time: a second while the agent is working is refused. Two programs working on one session at once aren't prevented yet.

## Models

`Model` is a small interface: a system prompt, the messages and the tools go in, words and tool calls come out, with the tokens used. An adapter can also pass on the words as they arrive, for showing only. Each provider gets an adapter to it.

- `localModel()` talks to Ollama, at `http://localhost:11434/v1` unless told otherwise, or any server that speaks OpenAI's chat API. It needs no key. It sends no images, because most local models can't read them, and says how many were left out. It streams each reply. If the server doesn't count tokens, it estimates them from the length of the text, so that the token limit still works.

Adapters for API keys (#35) and ChatGPT plans (#34) come later. They will use the same [AI SDK](https://ai-sdk.dev).

## Dependencies

- `ai` 7.1.21 and `@ai-sdk/openai-compatible` 3.0.112, the Vercel AI SDK, both Apache-2.0. They bring 22 more packages, all Apache-2.0, MIT or ISC, except `json-schema`, which is AFL-2.1 or BSD-3-Clause and used under BSD-3-Clause.
- `@modelcontextprotocol/client` 2.6.0, already in Patina.

## Testing

`bun test packages/agent` runs the loop on a stand-in model and a stand-in core. It covers each way to stop, progress, an unknown tool, a proposal, a cancel, a model error, and resuming. `local.test.ts` runs the local adapter against a stand-in server that answers as Ollama does. `packages/core/src/agent.e2e.ts` runs the loop with the real core and worker, and a stand-in model, on macOS only.
