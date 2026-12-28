// What the loop needs from an AI model. Each provider gets an adapter to this, so the loop doesn't depend on one.

/** A tool the model asked to run, with its own id so that the result can be matched to it. */
export type ToolCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Set when the model's arguments couldn't be read. The tool isn't called, and this is the model's answer. */
  invalid?: string;
};

export type Image = { mediaType: string; base64: string };

export type Message =
  /** `fromPatina` marks a note that Patina added, such as why the loop stopped, so it isn't shown as the user's. */
  | { role: "user"; text: string; fromPatina?: boolean }
  | { role: "assistant"; text: string; toolCalls: ToolCall[] }
  | { role: "tool"; callId: string; name: string; text: string; isError: boolean; images: Image[] };

/** A tool as the model sees it: the MCP tool's name, description and input schema. */
export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  /** What it cost in US dollars, where Patina can tell. A local model's replies have none. */
  costUsd?: number;
};

export type Request = {
  system: string;
  messages: Message[];
  /** Empty when the model must answer in words only. */
  tools: ToolSpec[];
  signal: AbortSignal;
  /** Gets the reply's words as they arrive. They are for showing only: `Reply` is what counts and is kept. */
  onText?: (words: string) => void;
};

export type Reply = {
  text: string;
  toolCalls: ToolCall[];
  usage: Usage;
  /** The model stopped because it reached its length limit, so the reply may be incomplete. */
  cutOff?: boolean;
};

export interface Model {
  /** Such as "ollama/qwen3", for the session record. Never a key. */
  readonly name: string;
  generate(request: Request): Promise<Reply>;
}
