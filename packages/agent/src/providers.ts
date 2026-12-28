// Cloud models with the user's own API key (#35): Anthropic, OpenAI, Amazon Bedrock, OpenRouter and Vercel AI Gateway.
// Keys come from the keychain when a conversation starts and stay in this process. They are never put in an
// environment variable, a log, the session file or a message to the geometry worker.
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGateway } from "@ai-sdk/gateway";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { AwsClient } from "aws4fetch";
import type { Model } from "./model.ts";
import { costAt, priceOf } from "./prices.ts";
import { sdkModel } from "./sdk.ts";
import { redact, type Secrets } from "./secrets.ts";

export const PROVIDER_NAMES = ["anthropic", "openai", "bedrock", "openrouter", "gateway"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];
export const isProvider = (name: string | undefined): name is ProviderName =>
  PROVIDER_NAMES.includes(name as ProviderName);

type Field = { name: string; label: string; secret: boolean; check?: (value: string) => string | undefined };

const REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;

export const PROVIDERS: Record<ProviderName, { label: string; fields: Field[]; example: string }> = {
  anthropic: {
    label: "Anthropic",
    fields: [{ name: "apiKey", label: "API key", secret: true }],
    example: "claude-sonnet-5-6",
  },
  openai: { label: "OpenAI", fields: [{ name: "apiKey", label: "API key", secret: true }], example: "gpt-6.2-sol" },
  bedrock: {
    label: "Amazon Bedrock",
    fields: [
      { name: "accessKeyId", label: "AWS access key ID", secret: true },
      { name: "secretAccessKey", label: "AWS secret access key", secret: true },
      {
        name: "region",
        label: "AWS region, such as us-east-1",
        secret: false,
        check: (value) =>
          REGION.test(value) ? undefined : `"${value}" isn't an AWS region. Regions look like us-east-1.`,
      },
    ],
    example: "anthropic.claude-sonnet-5-6",
  },
  openrouter: {
    label: "OpenRouter",
    fields: [{ name: "apiKey", label: "API key", secret: true }],
    example: "anthropic/claude-sonnet-5-6",
  },
  gateway: {
    label: "Vercel AI Gateway",
    fields: [{ name: "apiKey", label: "API key", secret: true }],
    example: "anthropic/claude-sonnet-5-6",
  },
};

export type Credentials = Record<string, string>;

/** The keychain entry for a provider. One entry holds all of its fields. */
export const keyName = (provider: ProviderName) => `key:${provider}`;

/** Checks what the user typed before anything is kept, and says what is wrong in words. */
export function validate(provider: ProviderName, credentials: Credentials): string | undefined {
  for (const field of PROVIDERS[provider].fields) {
    const value = credentials[field.name];
    if (!value) return `The ${field.label} is empty.`;
    if (/\s/.test(value)) return `The ${field.label} has a space or line break in it. Copy it again without one.`;
    const problem = field.check?.(value);
    if (problem) return problem;
  }
  return undefined;
}

export async function saveCredentials(secrets: Secrets, provider: ProviderName, credentials: Credentials) {
  const problem = validate(provider, credentials);
  if (problem) throw new Error(problem);
  const kept = Object.fromEntries(PROVIDERS[provider].fields.map((field) => [field.name, credentials[field.name]]));
  await secrets.set(keyName(provider), JSON.stringify(kept));
}

export async function loadCredentials(secrets: Secrets, provider: ProviderName): Promise<Credentials | undefined> {
  const stored = await secrets.get(keyName(provider));
  if (stored === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    parsed = undefined;
  }
  const credentials = parsed && typeof parsed === "object" ? (parsed as Credentials) : {};
  if (validate(provider, credentials))
    throw new Error(
      `The ${PROVIDERS[provider].label} key in the keychain can't be read. Add it again with "patina keys set ${provider}".`,
    );
  return credentials;
}

const secretValues = (credentials: Credentials) => Object.values(credentials);

type Fetch = typeof globalThis.fetch;

/** Words for a failed request, with no part of a key in them. */
export function describeFailure(provider: ProviderName, error: unknown, credentials: Credentials): string {
  const { label } = PROVIDERS[provider];
  const status =
    error && typeof error === "object" && "statusCode" in error
      ? Number((error as { statusCode: unknown }).statusCode)
      : undefined;
  const why = redact(error instanceof Error ? error.message : String(error), secretValues(credentials));
  if (status === 401 || status === 403)
    return `${label} refused the key (HTTP ${status}). Check that it was copied whole and is still active, then add it again with "patina keys set ${provider}". It said: ${why}`;
  if (status === 429)
    return `${label} is limiting requests for this key (HTTP 429). Wait a little, or check your plan's limits. It said: ${why}`;
  if (status === 404)
    return `${label} doesn't know that model (HTTP 404). Check the name, such as "${PROVIDERS[provider].example}". It said: ${why}`;
  if (status) return `${label} answered HTTP ${status}. It said: ${why}`;
  return `Patina couldn't reach ${label}. Check your internet connection. It said: ${why}`;
}

/** OpenRouter puts what a request cost in its usage, when asked to. */
const openRouterCost = {
  extractMetadata: async ({ parsedBody }: { parsedBody: unknown }) => {
    const cost = (parsedBody as { usage?: { cost?: unknown } } | undefined)?.usage?.cost;
    return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { openrouter: { cost } } : undefined;
  },
  createStreamExtractor: () => ({ processChunk: () => {}, buildMetadata: () => undefined }),
};

export type CloudModelOptions = {
  provider: ProviderName;
  model: string;
  credentials: Credentials;
  /** For tests, which answer as the provider would. */
  fetch?: Fetch;
  baseURL?: string;
};

export function cloudModel(options: CloudModelOptions): Model {
  const { provider, model, credentials } = options;
  const extra = {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
  };
  const price = priceOf(provider, model);
  const listed = price ? (usage: Parameters<typeof costAt>[1]) => costAt(price, usage) : () => undefined;
  const common = {
    name: `${provider}/${model}`,
    describeError: (error: unknown) => describeFailure(provider, error, credentials),
  };
  switch (provider) {
    case "anthropic":
      return sdkModel({
        ...common,
        languageModel: createAnthropic({ apiKey: credentials.apiKey, ...extra })(model),
        costOf: listed,
      });
    case "openai":
      return sdkModel({
        ...common,
        languageModel: createOpenAI({ apiKey: credentials.apiKey, ...extra })(model),
        costOf: listed,
        // Patina keeps the conversation itself, so OpenAI needn't store it.
        providerOptions: { openai: { store: false } },
      });
    case "bedrock":
      return sdkModel({
        ...common,
        languageModel: createAmazonBedrock({
          region: credentials.region,
          accessKeyId: credentials.accessKeyId,
          secretAccessKey: credentials.secretAccessKey,
          ...extra,
        })(model),
      });
    case "openrouter":
      return sdkModel({
        ...common,
        languageModel: createOpenAICompatible({
          name: "openrouter",
          baseURL: options.baseURL ?? "https://openrouter.ai/api/v1",
          apiKey: credentials.apiKey,
          metadataExtractor: openRouterCost,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        })(model),
        providerOptions: { openrouter: { usage: { include: true } } },
        costOf: (_usage, metadata) => {
          const cost = metadata?.openrouter?.cost;
          return typeof cost === "number" ? cost : undefined;
        },
      });
    case "gateway":
      return sdkModel({
        ...common,
        languageModel: createGateway({ apiKey: credentials.apiKey, ...extra })(model),
        costOf: listed,
      });
  }
}

/** Whether a model's cost can be estimated, so that a cost limit can be kept. */
export const canEstimateCost = (provider: ProviderName, model: string) =>
  provider === "openrouter" || priceOf(provider, model) !== undefined;

export type ConnectionTest = { ok: true; detail: string } | { ok: false; message: string };

async function answer(provider: ProviderName, response: Response, credentials: Credentials): Promise<ConnectionTest> {
  if (response.ok) return { ok: true, detail: `${PROVIDERS[provider].label} accepted the key.` };
  const body = (await response.text().catch(() => "")).slice(0, 300);
  const error = Object.assign(new Error(body || response.statusText), { statusCode: response.status });
  return { ok: false, message: describeFailure(provider, error, credentials) };
}

/** Asks the provider something small that needs the key and costs nothing, such as its list of models. */
export async function testConnection(
  provider: ProviderName,
  credentials: Credentials,
  fetch: Fetch = globalThis.fetch,
): Promise<ConnectionTest> {
  const problem = validate(provider, credentials);
  if (problem) return { ok: false, message: problem };
  try {
    switch (provider) {
      case "anthropic":
        return answer(
          provider,
          await fetch("https://api.anthropic.com/v1/models", {
            headers: { "x-api-key": credentials.apiKey ?? "", "anthropic-version": "2023-06-01" },
          }),
          credentials,
        );
      case "openai":
        return answer(
          provider,
          await fetch("https://api.openai.com/v1/models", {
            headers: { authorization: `Bearer ${credentials.apiKey}` },
          }),
          credentials,
        );
      case "openrouter":
        return answer(
          provider,
          await fetch("https://openrouter.ai/api/v1/key", {
            headers: { authorization: `Bearer ${credentials.apiKey}` },
          }),
          credentials,
        );
      case "gateway":
        await createGateway({ apiKey: credentials.apiKey, fetch }).getCredits();
        return { ok: true, detail: "Vercel AI Gateway accepted the key." };
      case "bedrock": {
        const aws = new AwsClient({
          accessKeyId: credentials.accessKeyId ?? "",
          secretAccessKey: credentials.secretAccessKey ?? "",
          region: credentials.region,
          service: "bedrock",
        });
        const signed = await aws.sign(`https://bedrock.${credentials.region}.amazonaws.com/foundation-models`);
        return answer(provider, await fetch(signed), credentials);
      }
    }
  } catch (error) {
    return { ok: false, message: describeFailure(provider, error, credentials) };
  }
}
