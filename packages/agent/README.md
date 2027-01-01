# @patina/agent

The built-in agent's design loop ([#33](https://github.com/nabeel-w/Patina/issues/33)), for when Patina runs the conversation itself: with a local model, an API key (#35) or a ChatGPT plan (#34).

**Status:** built, and used by `patina chat` in [packages/core](../core/src/chat.ts). [Tried on Windows with a small local model](../../docs/agent.md#patinas-own-agent).

## How it works

- **The same tools as other agents.** `openTools()` starts Patina's own MCP server from [packages/mcp](../mcp/README.md) in the same process and connects to it. The model gets every tool, with its description, and the server's instructions, exactly as Claude Code does, so every rule that the tools enforce holds here too.
- **A guided mode for small models** ([#68](https://github.com/nabeel-w/Patina/issues/68)). With `guided`, the model gets the building-block tools of [packages/mcp](../mcp/README.md#the-guided-mode) and shorter instructions, and never writes C#. Everything below stays the same.
- **Code decides when to stop.** The model never ends the loop by saying it's done. A run, started by one message from the user, stops when:
  - every requirement passes at 0.25 mm voxels or finer, the fine size in [decision 23](../../docs/decisions.md);
  - it has made 10 checks, or used 40 model calls;
  - three checks in a row brought no improvement;
  - the same tool error came back four times in a row; or
  - the session has used 500,000 tokens.

  The limits can be changed. The checks, the model calls and the count of checks without improvement start again with each message from the user. The token limit is for the whole session: once it is reached, each new message is kept and answered with that stop, until the limit is raised. After a limit, the model is asked once more to explain what is blocking and offer choices, and any tool it asks for then is not run.
- **A pass has to stand.** It counts only when it comes from the last check of a step, at 0.25 mm or finer, with no values given to that check alone, and nothing after it in the step changed the part. A check that couldn't build is an attempt that brought no improvement. A check refused because the requirements need the user isn't an attempt.
- **Several shapes** ([#79](https://github.com/nabeel-w/Patina/issues/79)). When the user asks for some, `send` gets how many, and a pass doesn't end the run until the agent has kept that many, or given up on the rest. The desktop app's "Ask for shapes" sets it, and `patina chat` doesn't. The checks and the count without improvement start again with each kept shape. The number comes from the user's own request, never from the model.
- **An agent alone with one shape** (#265). With `alone`, nobody is there to answer, so the loop goes on until a shape is kept. If the model only talks, it is told that once, and the next time the work ends. Its instructions say that the requirements are fixed. `SharedBudget` in `budget.ts` wraps the model of several agents, and sets aside a share of their one limit before each reply. `ideas.ts` asks for the ideas that they start from. [packages/core](../core/src/shape-agents.ts) starts them.
- **Long checks.** A tool call can take up to an hour. The wait starts again each time the build reports a new stage, but a single stage, or a finer rebuild during a check, that takes over ten minutes times out. Neither is tested yet. The build's own time limit, from `patina.yaml`, 120 s unless you change it, applies first.
- **Improvement** is worked out from the worker's results. More requirements passing is better. With the same number passing, the total shortfall from the limits has to shrink by at least a thousandth of a limit. An inconclusive result never counts as progress. Changed requirements start the comparison again.
- **It can't approve requirements or pass a version.** No tool does either. The user approves requirements in the desktop app, and a version passes only when the user saves it.
- **Sessions are saved** in `.patina/session.db` after each step, with every message, tool result and image, and the tokens used, so a session can be resumed. A session that stopped mid-step, as in a crash, is repaired when it is resumed. Git ignores `.patina/`. The file holds no key or token, because the loop has none. One message at a time: a second while the agent is working is refused. Two programs working on one session at once aren't prevented yet.

## The reviewer

`Agent.concerns()` asks the same model for a second look at the design ([#37](https://github.com/nabeel-w/Patina/issues/37)), for `/concerns` in `patina chat`. [docs/agent.md](../../docs/agent.md#a-second-look-at-the-design) says what it is for.

- **`reviewer.ts`** holds its instructions, and reads its answer. The request has no tools, and nothing runs if the model asks for one anyway.
- **The words and Patina's note come back apart** (`Opinion`), so that whatever shows them marks the model's words as the model's. Each concern is put on its own lines, without the line breaks it came with.
- **It changes only the session's tokens and cost.** The conversation stays as it was.

## Models

`Model` is a small interface: a system prompt, the messages and the tools go in, words and tool calls come out, with the tokens used. An adapter can also pass on the words as they arrive, for showing only. Each provider gets an adapter to it.

- `localModel()` talks to Ollama, at `http://localhost:11434/v1` unless told otherwise, or any server that speaks OpenAI's chat API. It needs no key. It sends no images, because most local models can't read them, and says how many were left out. It streams each reply. `thinking` asks the server for less or more reasoning, which not every model follows. If the server doesn't count tokens, it estimates them from the length of the text, so that the token limit still works.
- `cloudModel()` talks to Anthropic, OpenAI, Amazon Bedrock, OpenRouter or Vercel AI Gateway with the user's own key (#35). The key comes from the keychain through `secrets.ts`, and stays in the process. Errors never repeat the key, even when the provider does.
- `prices.ts` holds the list prices that cost estimates use, each with the page and the date it was read. A model that isn't there has no estimate.

- `chatGptModel()` uses the user's ChatGPT plan (#34), after `signIn()` in `chatgpt.ts`, which follows OpenAI's flow for open-source apps. It reads the access token for each request, so a refresh is used at once.

All of them share `sdk.ts`, on the [AI SDK](https://ai-sdk.dev).

## Dependencies

- `ai` 7.1.21 and `@ai-sdk/openai-compatible` 3.0.112, the Vercel AI SDK, both Apache-2.0. They bring 22 more packages, all Apache-2.0, MIT or ISC, except `json-schema`, which is AFL-2.1 or BSD-3-Clause and used under BSD-3-Clause.
- `@ai-sdk/anthropic` 4.0.129, `@ai-sdk/openai` 4.0.145, `@ai-sdk/amazon-bedrock` 5.0.173 and `@ai-sdk/gateway` 4.0.181, all Apache-2.0. Bedrock brings four `@smithy` packages, which are Apache-2.0, and `tslib`, which is 0BSD.
- `aws4fetch` 1.0.20, MIT, to sign Bedrock's connection test.
- `@modelcontextprotocol/client` 2.6.0, already in Patina.

## Testing

`bun test packages/agent` runs the loop on a stand-in model and a stand-in core. It covers each way to stop, progress, an unknown tool, a proposal, a cancel, a model error, and resuming. `reviewer.test.ts` covers the reviewer's answers, good and bad, and that a review changes nothing but the tokens. `local.test.ts` runs the local adapter against a stand-in server that answers as Ollama does. `providers.test.ts` runs each cloud provider's connection test and model against stand-ins that answer as the provider does, and `prices.test.ts` checks the estimates against sums worked by hand. `chatgpt.test.ts` runs the ChatGPT sign-in, refresh, sign-out and a streamed request against a stand-in for OpenAI's service, with ID tokens signed by a key it makes. No real key or provider is used. `packages/core/src/agent.e2e.ts` runs the loop with the real core and worker, and a stand-in model, on macOS only.
