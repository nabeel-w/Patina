// Cloud models with the user's own API key (#35): Anthropic, OpenAI, Amazon Bedrock, OpenRouter and Vercel AI Gateway.
// Keys come from the keychain when a conversation starts and stay in this process. They are never put in an
// environment variable, a log, the session file or a message to the geometry worker.
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGateway } from "@ai-sdk/gateway";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { RetryError } from "ai";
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
/** Regions outside AWS's standard partition use other domains, which Patina doesn't reach yet. */
const OTHER_PARTITIONS = ["cn-", "us-iso", "eu-isoe-", "eusc-"];

/** Each provider's own address. Always given, so that no environment variable can send a key somewhere else. */
export const ADDRESSES = {
  anthropic: "https://api.anthropic.com/v1",
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  gateway: "https://ai-gateway.vercel.sh/v4/ai",
  bedrock: (region: string) => `https://bedrock-runtime.${region}.amazonaws.com`,
} as const;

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
          !REGION.test(value)
            ? `"${value}" isn't an AWS region. Regions look like us-east-1.`
            : OTHER_PARTITIONS.some((prefix) => value.startsWith(prefix))
              ? `Patina reaches only AWS's standard regions so far, not ${value}.`
              : undefined,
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
  // After its retry, the AI SDK wraps the last error, which holds the status.
  const last = RetryError.isInstance(error) ? error.lastError : error;
  const status =
    last && typeof last === "object" && "statusCode" in last
      ? Number((last as { statusCode: unknown }).statusCode)
      : undefined;
  const why = redact(last instanceof Error ? last.message : String(last), secretValues(credentials));
  // Bedrock answers 403 to a key it doesn't know, and every provider answers 401.
  const unknownKey = status === 401 || (status === 403 && provider === "bedrock" && !/AccessDenied/i.test(why));
  if (unknownKey)
    return `${label} refused the key (HTTP ${status}). Check that it was copied whole and is still active, then add it again with "patina keys set ${provider}". It said: ${why}`;
  if (status === 403)
    return `${label} refused the request (HTTP 403). The key may not be allowed to use this model. It said: ${why}`;
  if (status === 429)
    return `${label} is limiting requests for this key (HTTP 429). Wait a little, or check your plan's limits. It said: ${why}`;
  if (status === 404)
    return `${label} doesn't know that model (HTTP 404). Check the name, such as "${PROVIDERS[provider].example}". It said: ${why}`;
  if (status && status >= 500)
    return `${label} had a problem of its own (HTTP ${status}). Try again in a little while. It said: ${why}`;
  if (status) return `${label} answered HTTP ${status}. It said: ${why}`;
  return `Patina couldn't reach ${label}. Check your internet connection. It said: ${why}`;
}

/** OpenRouter puts what a request cost in its usage, when asked to. A stream has it in the last chunk. */
const costIn = (body: unknown) => {
  const cost = (body as { usage?: { cost?: unknown } } | undefined)?.usage?.cost;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
};
const openRouterCost = {
  extractMetadata: async ({ parsedBody }: { parsedBody: unknown }) => {
    const cost = costIn(parsedBody);
    return cost === undefined ? undefined : { openrouter: { cost } };
  },
  createStreamExtractor: () => {
    let cost: number | undefined;
    return {
      processChunk: (chunk: unknown) => {
        cost = costIn(chunk) ?? cost;
      },
      buildMetadata: () => (cost === undefined ? undefined : { openrouter: { cost } }),
    };
  },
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
  const fetch = options.fetch ? { fetch: options.fetch } : {};
  // Always the provider's own address, unless a test gives another.
  const at = (address: string) => ({ ...fetch, baseURL: options.baseURL ?? address });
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
        languageModel: createAnthropic({ apiKey: credentials.apiKey, ...at(ADDRESSES.anthropic) })(model),
        costOf: listed,
      });
    case "openai":
      return sdkModel({
        ...common,
        languageModel: createOpenAI({ apiKey: credentials.apiKey, ...at(ADDRESSES.openai) })(model),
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
          // An empty key stops the SDK from taking AWS_BEARER_TOKEN_BEDROCK from the environment instead.
          apiKey: "",
          ...at(ADDRESSES.bedrock(credentials.region ?? "")),
        })(model),
      });
    case "openrouter":
      return sdkModel({
        ...common,
        languageModel: createOpenAICompatible({
          name: "openrouter",
          baseURL: options.baseURL ?? ADDRESSES.openrouter,
          apiKey: credentials.apiKey,
          includeUsage: true,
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
        languageModel: createGateway({ apiKey: credentials.apiKey, ...at(ADDRESSES.gateway) })(model),
        // The gateway can report what a request cost. Without that, it charges the providers' list prices.
        costOf: (usage, metadata) => {
          const reported = metadata?.gateway?.cost;
          const cost = typeof reported === "string" || typeof reported === "number" ? Number(reported) : Number.NaN;
          return Number.isFinite(cost) && cost >= 0 ? cost : listed(usage);
        },
      });
  }
}

/** Whether a model's cost can be estimated, so that a cost limit can be kept. */
export const canEstimateCost = (provider: ProviderName, model: string) =>
  provider === "openrouter" || priceOf(provider, model) !== undefined;

/** `warning` is set when the key was accepted but Patina couldn't confirm everything with it. */
export type ConnectionTest = { ok: true; detail: string; warning?: string } | { ok: false; message: string };

async function answer(provider: ProviderName, response: Response, credentials: Credentials): Promise<ConnectionTest> {
  const { label } = PROVIDERS[provider];
  if (response.ok) return { ok: true, detail: `${label} accepted the key.` };
  const body = (await response.text().catch(() => "")).slice(0, 300);
  // A key can be allowed to use models but not to list them, which is what the test asks.
  if (response.status === 403 && (provider !== "bedrock" || /AccessDenied/i.test(body)))
    return {
      ok: true,
      detail: `${label} knows the key.`,
      warning: `It wouldn't list models with this key (HTTP 403), which is how Patina tests a key, so Patina couldn't confirm that the key can use a model. If a conversation fails, check the key's permissions.`,
    };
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
          await fetch(`${ADDRESSES.anthropic}/models`, {
            headers: { "x-api-key": credentials.apiKey ?? "", "anthropic-version": "2023-06-01" },
          }),
          credentials,
        );
      case "openai":
        return answer(
          provider,
          await fetch(`${ADDRESSES.openai}/models`, {
            headers: { authorization: `Bearer ${credentials.apiKey}` },
          }),
          credentials,
        );
      case "openrouter":
        return answer(
          provider,
          await fetch(`${ADDRESSES.openrouter}/key`, {
            headers: { authorization: `Bearer ${credentials.apiKey}` },
          }),
          credentials,
        );
      case "gateway":
        await createGateway({ apiKey: credentials.apiKey, fetch, baseURL: ADDRESSES.gateway }).getCredits();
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
