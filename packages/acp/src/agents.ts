import { findProgram } from "./environment.ts";

/** An agent that Patina knows how to start in ACP mode. */
export type KnownAgent = {
  id: string;
  name: string;
  /** The program, as it is called on the PATH. */
  command: string;
  /** What starts it in ACP mode, from the ACP registry. */
  args: string[];
  /** What the user runs to sign in, with the agent's own command. Patina never signs in for them. */
  signIn: string;
  /**
   * The session mode in which the agent asks before its own tools change a file, for an agent whose usual mode doesn't.
   * Patina sets it before the first message, and starts no conversation without it.
   */
  askFirstMode?: string;
};

/** A known agent that is installed, with the program that was found. */
export type FoundAgent = KnownAgent & { path: string };

/**
 * The agents in issue #36. Commands and arguments are from the ACP registry,
 * https://cdn.agentclientprotocol.com/registry/v1/v2026.08.02-27d86f5/registry.json, which lists Gemini CLI and
 * Copilot with "--acp", OpenCode with "acp", and the Codex adapter with nothing. Patina only runs programs already
 * installed, never a package fetched for the purpose.
 */
export const AGENTS: readonly KnownAgent[] = [
  {
    id: "gemini",
    name: "Gemini CLI",
    command: "gemini",
    args: ["--acp"],
    signIn: 'run "gemini" and choose how to sign in',
  },
  {
    id: "copilot",
    name: "GitHub Copilot CLI",
    command: "copilot",
    args: ["--acp"],
    signIn: 'run "copilot" and type /login',
  },
  { id: "opencode", name: "OpenCode", command: "opencode", args: ["acp"], signIn: 'run "opencode auth login"' },
  {
    id: "codex",
    name: "Codex",
    command: "codex-acp",
    args: [],
    signIn: 'run "codex login"',
    askFirstMode: "read-only",
  },
];

/** Finds the known agents that are installed. `which` is passed in for tests. */
export function findAgents(which: (command: string) => string | null = findProgram): FoundAgent[] {
  return AGENTS.flatMap((agent) => {
    const path = which(agent.command);
    return path ? [{ ...agent, path }] : [];
  });
}

/** The agent with this id, or a message that says which ids there are. */
export function knownAgent(id: string): KnownAgent | string {
  const agent = AGENTS.find((it) => it.id === id.toLowerCase());
  if (agent) return agent;
  return `Patina doesn't know an agent called "${id}". It knows ${AGENTS.map((it) => it.id).join(", ")}.`;
}
