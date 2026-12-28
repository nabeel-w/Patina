// A local model, through Ollama or any server that speaks OpenAI's chat API (#33). It needs no key, so nothing
// secret is involved, and it costs nothing to run.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError } from "ai";
import type { Model } from "./model.ts";
import { sdkModel } from "./sdk.ts";

export { toModelMessages } from "./sdk.ts";

/** Ollama's own address for OpenAI's API. */
export const OLLAMA_URL = "http://localhost:11434/v1";

/** How long a model may think before it answers. A model that can't change it ignores this. */
export const THINKING = ["none", "low", "medium", "high"] as const;
export type Thinking = (typeof THINKING)[number];

export function localModel(options: { model: string; baseURL?: string; thinking?: Thinking | undefined }): Model {
  const baseURL = options.baseURL ?? OLLAMA_URL;
  const provider = createOpenAICompatible({ name: "local", baseURL, includeUsage: true });
  return sdkModel({
    name: `local/${options.model}`,
    languageModel: provider(options.model),
    ...(options.thinking ? { providerOptions: { local: { reasoningEffort: options.thinking } } } : {}),
    describeError: (error) => {
      const said = `It said: ${error instanceof Error ? error.message : String(error)}`;
      // Ollama answers 404 for a model that it doesn't have.
      return APICallError.isInstance(error) && error.statusCode && error.statusCode !== 404
        ? `The server at ${baseURL} refused the request for the model "${options.model}", with status ${error.statusCode}. ${said}`
        : `Patina couldn't reach the model "${options.model}" at ${baseURL}. Check that Ollama or your server is running and has that model, for example with "ollama pull ${options.model}". ${said}`;
    },
  });
}
