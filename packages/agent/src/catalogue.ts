// The models to pick from in the terminal app (#172): local models that Ollama has, each cloud provider with a key,
// and ChatGPT when signed in. A provider's own list is asked for when it can be reached, and the models whose prices
// Patina knows are always there. Keys stay in this process: they are used only to ask each provider for its own list,
// at its own address, and nothing here returns or shows one.
import { createGateway } from "@ai-sdk/gateway";
import { AwsClient } from "aws4fetch";
import { ChatGptSession, listModels as listChatGptModels, loadAccount } from "./chatgpt.ts";
import { OLLAMA_URL } from "./local.ts";
import { knownModels, type Price, priceOf } from "./prices.ts";
import {
  ADDRESSES,
  type Credentials,
  loadCredentials,
  PROVIDER_NAMES,
  PROVIDERS,
  type ProviderName,
} from "./providers.ts";
import type { Secrets } from "./secrets.ts";

type Fetch = typeof globalThis.fetch;

export type CatalogueProvider = "local" | "chatgpt" | ProviderName;

/** One provider and its models. `ready` is false when nothing can be used yet, and `problem` then says why. */
export type CatalogueGroup = {
  provider: CatalogueProvider;
  label: string;
  ready: boolean;
  models: { model: string; price?: Price }[];
  /** What went wrong, or what to do first. Always the provider's own words turned into Patina's, never a key. */
  problem?: string;
};

export type CatalogueOptions = {
  secrets: Secrets;
  /** Where the local model server is, as `patina chat --url` gives it. */
  localUrl?: string;
  fetch?: Fetch;
  /** How long to wait for each provider's list. */
  timeoutMs?: number;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Only plain model names are listed, so nothing a server sends can draw on the screen or pass for something else. */
const plainName = (name: unknown): name is string => typeof name === "string" && /^[\w.:/@+-]{1,120}$/.test(name);

/** Every provider, in the order the list shows them: local first, then those with a key, then ChatGPT. */
export async function catalogue(options: CatalogueOptions): Promise<CatalogueGroup[]> {
  const fetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  // Each request gives up on its own, so one slow provider doesn't hold up the list.
  const timed: Fetch = Object.assign(
    (input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]) =>
      fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
    { preconnect: fetch.preconnect },
  );
  const groups = await Promise.all([
    local(options.localUrl ?? OLLAMA_URL, timed),
    ...PROVIDER_NAMES.map((provider) => cloud(provider, options.secrets, timed)),
    chatGpt(options.secrets, fetch, timed),
  ]);
  const rank = (group: CatalogueGroup) => (group.provider === "local" ? 0 : group.ready ? 1 : 2);
  return groups.sort((a, b) => rank(a) - rank(b));
}

/** Ollama's own list, or an OpenAI-compatible server's. */
async function local(url: string, fetch: Fetch): Promise<CatalogueGroup> {
  const label = "Local model";
  const root = url.replace(/\/+$/, "").replace(/\/v1$/, "");
  try {
    const response = await fetch(`${root}/api/tags`);
    if (response.ok) {
      const body = (await response.json()) as { models?: { name?: unknown }[] };
      const models = (body.models ?? []).map((it) => it.name).filter(plainName);
      return models.length
        ? { provider: "local", label, ready: true, models: models.map((model) => ({ model })) }
        : {
            provider: "local",
            label,
            ready: false,
            models: [],
            problem: `Ollama at ${root} has no models yet. Add one with "ollama pull qwen3".`,
          };
    }
    // Not Ollama: an OpenAI-compatible server lists its models here instead.
    const compatible = await fetch(`${url.replace(/\/+$/, "")}/models`);
    if (!compatible.ok) throw new Error(`HTTP ${compatible.status}`);
    const body = (await compatible.json()) as { data?: { id?: unknown }[] };
    const models = (body.data ?? []).map((it) => it.id).filter(plainName);
    return { provider: "local", label, ready: models.length > 0, models: models.map((model) => ({ model })) };
  } catch (error) {
    return {
      provider: "local",
      label,
      ready: false,
      models: [],
      problem: `Nothing answered at ${root} (${message(error)}). Start Ollama, or give the address with --url.`,
    };
  }
}

async function cloud(provider: ProviderName, secrets: Secrets, fetch: Fetch): Promise<CatalogueGroup> {
  const { label } = PROVIDERS[provider];
  const known = knownModels(provider);
  const listed = (models: string[]) =>
    [...new Set([...known, ...models])].map((model) => ({ model, price: priceOf(provider, model) }));
  let credentials: Credentials | undefined;
  try {
    credentials = await loadCredentials(secrets, provider);
  } catch (error) {
    return { provider, label, ready: false, models: listed([]), problem: message(error) };
  }
  if (!credentials)
    return {
      provider,
      label,
      ready: false,
      models: listed([]),
      problem: `There's no ${label} key yet. Add one with "patina keys set ${provider}".`,
    };
  try {
    return { provider, label, ready: true, models: listed((await providerList(provider, credentials, fetch)).sort()) };
  } catch {
    return {
      provider,
      label,
      ready: true,
      models: listed([]),
      problem: known.length
        ? `${label} didn't list its models just now, so only the ones whose prices Patina knows are shown.`
        : `${label} didn't list its models just now. Start "patina chat" with --provider ${provider} --model <name> instead.`,
    };
  }
}

/** The provider's own list of models that can hold a conversation, from its own address. */
async function providerList(provider: ProviderName, credentials: Credentials, fetch: Fetch): Promise<string[]> {
  const json = async (response: Response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as Record<string, unknown>;
  };
  const ids = (items: unknown, key: string) =>
    (Array.isArray(items) ? items : []).map((it) => (it as Record<string, unknown>)?.[key]).filter(plainName);
  switch (provider) {
    case "anthropic": {
      const body = await json(
        await fetch(`${ADDRESSES.anthropic}/models?limit=100`, {
          headers: { "x-api-key": credentials.apiKey ?? "", "anthropic-version": "2023-06-01" },
        }),
      );
      return ids(body.data, "id");
    }
    case "openai": {
      const body = await json(
        await fetch(`${ADDRESSES.openai}/models`, { headers: { authorization: `Bearer ${credentials.apiKey}` } }),
      );
      // The list also has models for images, speech and embeddings, which can't hold a conversation.
      return ids(body.data, "id").filter(
        (it) => /^(gpt-|o\d|chatgpt-)/.test(it) && !/(audio|realtime|tts|transcribe|image|embed|search)/.test(it),
      );
    }
    case "openrouter": {
      const body = await json(
        await fetch(`${ADDRESSES.openrouter}/models`, { headers: { authorization: `Bearer ${credentials.apiKey}` } }),
      );
      // Patina's agent works through tools, so only models that take them.
      const data = (Array.isArray(body.data) ? body.data : []) as { id?: unknown; supported_parameters?: unknown }[];
      return data
        .filter((it) => Array.isArray(it.supported_parameters) && it.supported_parameters.includes("tools"))
        .map((it) => it.id)
        .filter(plainName);
    }
    case "gateway": {
      const { models } = await createGateway({
        apiKey: credentials.apiKey,
        fetch,
        baseURL: ADDRESSES.gateway,
      }).getAvailableModels();
      return models
        .filter((it) => (it as { modelType?: string }).modelType === "language" || !("modelType" in it))
        .map((it) => it.id)
        .filter(plainName);
    }
    case "bedrock": {
      const aws = new AwsClient({
        accessKeyId: credentials.accessKeyId ?? "",
        secretAccessKey: credentials.secretAccessKey ?? "",
        region: credentials.region,
        service: "bedrock",
      });
      const signed = await aws.sign(
        `https://bedrock.${credentials.region}.amazonaws.com/foundation-models?byOutputModality=TEXT`,
      );
      const body = await json(await fetch(signed));
      // Many models can be called only through an inference profile, which Patina doesn't make, so they'd fail.
      const summaries = (Array.isArray(body.modelSummaries) ? body.modelSummaries : []) as {
        modelId?: unknown;
        inferenceTypesSupported?: unknown;
      }[];
      return summaries
        .filter((it) => Array.isArray(it.inferenceTypesSupported) && it.inferenceTypesSupported.includes("ON_DEMAND"))
        .map((it) => it.modelId)
        .filter(plainName);
    }
  }
}

/** `fetch` for the sign-in's own requests, which are never cut off, and `timed` for the list. */
async function chatGpt(secrets: Secrets, fetch: Fetch, timed: Fetch): Promise<CatalogueGroup> {
  const label = "ChatGPT plan";
  let account: Awaited<ReturnType<typeof loadAccount>>;
  try {
    account = await loadAccount(secrets);
  } catch (error) {
    return { provider: "chatgpt", label, ready: false, models: [], problem: message(error) };
  }
  if (!account)
    return {
      provider: "chatgpt",
      label,
      ready: false,
      models: [],
      problem: 'You aren\'t signed in. Continue with ChatGPT with "patina chatgpt sign-in".',
    };
  try {
    // Only the models the account lists, as OpenAI's flow asks. A refreshed sign-in that was cut off part way could
    // lose a refresh token that OpenAI had already replaced, so only the list itself has a time limit.
    const models = await listChatGptModels(new ChatGptSession(secrets, account, fetch), timed);
    return {
      provider: "chatgpt",
      label,
      ready: models.length > 0,
      models: models
        .map((it) => it.slug)
        .filter(plainName)
        .map((model) => ({ model })),
      ...(models.length ? {} : { problem: "Your ChatGPT account doesn't offer any model to this app." }),
    };
  } catch (error) {
    return { provider: "chatgpt", label, ready: false, models: [], problem: message(error) };
  }
}
