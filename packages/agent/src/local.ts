// A local model, through Ollama or any server that speaks OpenAI's chat API (#33). It needs no key, so nothing
// secret is involved. Keys for cloud providers come with #35.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { jsonSchema, type ModelMessage, streamText, tool } from "ai";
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

/** About four characters to a token. Images aren't sent, so they don't count. */
const roughTokens = (...parts: unknown[]) =>
  Math.ceil(JSON.stringify(parts, (key, value) => (key === "images" ? undefined : value)).length / 4);

export function localModel(options: { model: string; baseURL?: string }): Model {
  const baseURL = options.baseURL ?? OLLAMA_URL;
  const provider = createOpenAICompatible({ name: "local", baseURL, includeUsage: true });
  return {
    name: `local/${options.model}`,
    async generate({ system, messages, tools, signal, onText }) {
      const request = async () => {
        const reply = streamText({
          model: provider(options.model),
          system,
          messages: toModelMessages(messages),
          tools: toTools(tools),
          abortSignal: signal,
          maxRetries: 1,
          // Errors come through the stream below. Without this, the SDK also prints them over the screen.
          onError: () => {},
        });
        for await (const part of reply.fullStream) {
          if (part.type === "text-delta") onText?.(part.text);
          else if (part.type === "error") throw part.error;
          else if (part.type === "abort") throw signal.reason ?? new Error("The request was stopped.");
        }
        const [text, toolCalls, finishReason, usage] = await Promise.all([
          reply.text,
          reply.toolCalls,
          reply.finishReason,
          reply.usage,
        ]);
        return { text, toolCalls, finishReason, usage };
      };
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
        // Some servers don't count tokens in a stream. A rough count keeps the token limit working.
        usage: {
          inputTokens: result.usage.inputTokens ?? roughTokens(system, messages, tools),
          outputTokens:
            result.usage.outputTokens ??
            roughTokens(
              result.text,
              result.toolCalls.map((it) => it.input),
            ),
        },
      };
    },
  };
}
