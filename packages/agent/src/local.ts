// A local model, through Ollama or any server that speaks OpenAI's chat API (#33). It needs no key, so nothing
// secret is involved, and it costs nothing to run.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { Model } from "./model.ts";
import { sdkModel } from "./sdk.ts";

export { toModelMessages } from "./sdk.ts";

/** Ollama's own address for OpenAI's API. */
export const OLLAMA_URL = "http://localhost:11434/v1";

export function localModel(options: { model: string; baseURL?: string }): Model {
  const baseURL = options.baseURL ?? OLLAMA_URL;
  const provider = createOpenAICompatible({ name: "local", baseURL, includeUsage: true });
  return sdkModel({
    name: `local/${options.model}`,
    languageModel: provider(options.model),
    describeError: (error) =>
      `Patina couldn't reach the model "${options.model}" at ${baseURL}. Check that Ollama or your server is running and has that model, for example with "ollama pull ${options.model}". It said: ${error instanceof Error ? error.message : String(error)}`,
  });
}
