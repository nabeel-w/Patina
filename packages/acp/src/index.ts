export { AGENTS, type FoundAgent, findAgents, type KnownAgent, knownAgent } from "./agents.ts";
export { environmentInProject, findProgram } from "./environment.ts";
export {
  type AgentEvent,
  type Conversation,
  describe,
  type Permission,
  type Talked,
  type TalkOptions,
  talk,
} from "./session.ts";
