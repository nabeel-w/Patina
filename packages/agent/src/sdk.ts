// What every AI SDK adapter shares: the loop's messages and tools in the SDK's form, and its reply in the loop's.
import { jsonSchema, type LanguageModel, type ModelMessage, streamText, tool } from "ai";
import type { Message, Model, Reply, ToolSpec, Usage } from "./model.ts";

// The SDK prints a warning with every request, such as for a tool whose inputs a provider takes in a "compatibility mode".
// It goes straight to standard error, over the terminal app, and says nothing the person can act on (#235).
globalThis.AI_SDK_LOG_WARNINGS = false;

type ProviderOptions = NonNullable<Parameters<typeof streamText>[0]["providerOptions"]>;

/** What a provider adds to a reply, such as the cost that OpenRouter reports. */
export type ProviderMetadata = Record<string, Record<string, unknown>>;

/** Turns the loop's messages into the AI SDK's. Images aren't sent yet, and the tool reply says how many were made. */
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
export function toTools(specs: ToolSpec[]) {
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

export type SdkModelOptions = {
  /** Such as "anthropic/claude-sonnet-5-6", for the session record. Never a key. */
  name: string;
  languageModel: LanguageModel;
  /** Turns a failed request into words that say what to do next. */
  describeError: (error: unknown) => string;
  /** What one reply cost in US dollars, or undefined when Patina can't tell. */
  costOf?: (usage: Usage, metadata: ProviderMetadata | undefined) => number | undefined;
  /** How many times a failed request is tried again. One unless given. */
  retries?: number;
  /** Sends the system prompt only through `providerOptions`, for a provider that refuses system messages. */
  systemAsInstructions?: boolean;
  /** Options for the provider, such as asking OpenRouter for the cost. A function gets the system prompt. */
  providerOptions?: ProviderOptions | ((system: string) => ProviderOptions);
};

/** A model through the AI SDK. Each reply is streamed, so that its words can be shown as they arrive. */
export function sdkModel(options: SdkModelOptions): Model {
  return {
    name: options.name,
    async generate({ system, messages, tools, signal, onText }): Promise<Reply> {
      const request = async () => {
        const reply = streamText({
          model: options.languageModel,
          ...(options.systemAsInstructions ? {} : { system }),
          messages: toModelMessages(messages),
          tools: toTools(tools),
          abortSignal: signal,
          maxRetries: options.retries ?? 1,
          ...(options.providerOptions
            ? {
                providerOptions:
                  typeof options.providerOptions === "function"
                    ? options.providerOptions(system)
                    : options.providerOptions,
              }
            : {}),
          // Errors come through the stream below. Without this, the SDK also prints them over the screen.
          onError: () => {},
        });
        for await (const part of reply.fullStream) {
          if (part.type === "text-delta") onText?.(part.text);
          else if (part.type === "error") throw part.error;
          else if (part.type === "abort") throw signal.reason ?? new Error("The request was stopped.");
        }
        const [text, toolCalls, finishReason, usage, providerMetadata] = await Promise.all([
          reply.text,
          reply.toolCalls,
          reply.finishReason,
          reply.usage,
          reply.providerMetadata,
        ]);
        return { text, toolCalls, finishReason, usage, providerMetadata };
      };
      let result: Awaited<ReturnType<typeof request>>;
      try {
        result = await request();
      } catch (error) {
        if (signal.aborted) throw error;
        throw new Error(options.describeError(error));
      }
      // Some servers don't count tokens in a stream. A rough count keeps the token limit working.
      const usage: Usage = {
        inputTokens: result.usage.inputTokens ?? roughTokens(system, messages, tools),
        outputTokens:
          result.usage.outputTokens ??
          roughTokens(
            result.text,
            result.toolCalls.map((it) => it.input),
          ),
      };
      const costUsd = options.costOf?.(usage, result.providerMetadata as ProviderMetadata | undefined);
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
        usage: costUsd === undefined ? usage : { ...usage, costUsd },
      };
    },
  };
}
