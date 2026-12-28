# @patina/acp

Starts an agent the user has installed, over the [Agent Client Protocol](https://agentclientprotocol.com) (ACP), with Patina's tools. `patina agent` uses it in the terminal, and the desktop and terminal apps will use it later.

**Status:** built. On macOS, Codex 0.180.0 and GitHub Copilot CLI 1.0.129 have each designed, built and checked a bracket through it. OpenCode has been tried with a real model on Windows only, and Gemini CLI only up to its sign-in. See [what was tried](../../docs/agent.md#connecting-other-agents).

| Agent | Program | Started with |
| --- | --- | --- |
| Gemini CLI | `gemini` | `--acp` |
| GitHub Copilot CLI | `copilot` | `--acp` |
| OpenCode | `opencode` | `acp` |
| Codex | `codex-acp`, the ACP adapter | nothing |

The arguments are from the [ACP registry](https://cdn.agentclientprotocol.com/registry/v1/v2026.08.02-27d86f5/registry.json). Patina runs only a program it finds on the `PATH`, and never downloads one.

## What it does

- `findAgents()` lists the known agents that are installed.
- `talk()` starts one in the project folder, passes Patina's MCP server in `session/new`, and relays a conversation through a `Conversation`, which the terminal or an app supplies.
- **No file system or terminal is offered.** The agent uses its own tools, under its own permissions, and Patina's through MCP.
- **Logins stay with the agent.** Patina never calls `authenticate`. If the agent answers that a sign-in is needed, `talk()` returns the agent's own command for it.
- **Permission requests go to the person.** Only one of the options the agent offered is passed back. No answer, or any other answer, refuses.
- **Thoughts are left out.** The person sees the agent's words, its tool steps and its plan.

## Testing

`src/test-agent.ts` is a stand-in agent built with the same SDK. `session.test.ts` runs it as a separate process, and `packages/core/src/agent.test.ts` runs `patina agent` against it, including a real `patina mcp` server that it calls.

## Dependency

[`@agentclientprotocol/sdk`](https://github.com/agentclientprotocol/typescript-sdk) 2.16.1, Apache-2.0, by Zed Industries. It has no dependencies of its own. Its peer dependencies, zod and `@modelcontextprotocol/server`, are already used by Patina, under MIT and Apache-2.0. The stand-in agent also uses `@modelcontextprotocol/client`, as a development dependency only.
