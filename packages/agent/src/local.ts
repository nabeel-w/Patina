// A local model, through Ollama or any server that speaks OpenAI's chat API (#33). It needs no key, so nothing
// secret is involved. Keys for cloud providers come with #35.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, jsonSchema, type ModelMessage, tool } from "ai";
import type { Message, Model, ToolSpec } from "./model.ts";

/** Ollama's own address for OpenAI's API. */
export const OLLAMA_URL = "http://localhost:11434/v1";

/** Turns the loop's messages into the AI SDK's. Images aren't sent: most local models can't read them. */
export function toModelMessages(messages: Message[]): ModelMessage[] {
  return messages.map((message): ModelMessage => {
    if (message.role === "user") return { role: "user", content: message.text };
    if (message.role === "assistant")
      return {
        role: "assistant",
        content: [
          ...(message.text ? [{ type: "text" as const, text: message.text }] : []),
          ...message.toolCalls.map((call) => ({
            type: "tool-call" as const,
            toolCallId: call.id,
            toolName: call.name,
            input: call.input,
          })),
        ],
      };
    const count = message.images.length;
    const unsent = count
      ? `\n(${count === 1 ? "1 image was" : `${count} images were`} made, but not sent to this model.)`
      : "";
    const value = `${message.text}${unsent}`;
    return {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: message.callId,
          toolName: message.name,
          output: message.isError ? { type: "error-text", value } : { type: "text", value },
        },
      ],
    };
  });
}

/** The tools as the AI SDK describes them, with no way to run them: the loop runs every call itself. */
function toTools(specs: ToolSpec[]) {
  return Object.fromEntries(
    specs.map((spec) => [
      spec.name,
      tool({ description: spec.description, inputSchema: jsonSchema(spec.inputSchema) }),
    ]),
  );
}

export function localModel(options: { model: string; baseURL?: string }): Model {
  const baseURL = options.baseURL ?? OLLAMA_URL;
  const provider = createOpenAICompatible({ name: "local", baseURL });
  return {
    name: `local/${options.model}`,
    async generate({ system, messages, tools, signal }) {
      const request = () =>
        generateText({
          model: provider(options.model),
          system,
          messages: toModelMessages(messages),
          tools: toTools(tools),
          abortSignal: signal,
          maxRetries: 1,
        });
      let result: Awaited<ReturnType<typeof request>>;
      try {
        result = await request();
      } catch (error) {
        if (signal.aborted) throw error;
        const why = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Patina couldn't reach the model "${options.model}" at ${baseURL}. Check that Ollama or your server is running and has that model, for example with "ollama pull ${options.model}". It said: ${why}`,
        );
      }
      return {
        text: result.text,
        toolCalls: result.toolCalls.map((call) => {
          const input = call.input;
          const isObject = typeof input === "object" && input !== null && !Array.isArray(input);
          return {
            id: call.toolCallId,
            name: call.toolName,
            input: isObject ? (input as Record<string, unknown>) : {},
            ...(call.invalid || !isObject
              ? {
                  invalid: `Patina couldn't read the arguments for ${call.toolName}. They must be one JSON object that matches the tool's schema. Nothing was run.`,
                }
              : {}),
          };
        }),
        ...(result.finishReason === "length" ? { cutOff: true } : {}),
        usage: { inputTokens: result.usage.inputTokens ?? 0, outputTokens: result.usage.outputTokens ?? 0 },
      };
    },
  };
}
