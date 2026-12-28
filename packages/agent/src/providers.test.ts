// The cloud providers, against stand-ins that answer as each provider does. No real key or network is used.
import { describe, expect, test } from "bun:test";
import {
  type Credentials,
  canEstimateCost,
  cloudModel,
  describeFailure,
  loadCredentials,
  PROVIDER_NAMES,
  type ProviderName,
  saveCredentials,
  testConnection,
  validate,
} from "./providers.ts";
import { KeychainError, keychain, memorySecrets } from "./secrets.ts";

const KEY = "sk-test-0123456789abcdef";
type Seen = { url: string; headers: Headers; body: string };

/** Server-sent events, as a provider streams a reply. */
const events = (...items: { event?: string; data: unknown }[]) =>
  `${items.map((it) => `${it.event ? `event: ${it.event}\n` : ""}data: ${typeof it.data === "string" ? it.data : JSON.stringify(it.data)}\n\n`).join("")}`;

/** A stand-in for fetch that records each request and answers with the given status and body. */
function standIn(status: number, body: unknown, type = "application/json") {
  const seen: Seen[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input.toString(), init);
    seen.push({ url: request.url, headers: request.headers, body: await request.text() });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": type },
    });
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

const credentialsFor = (provider: ProviderName): Credentials =>
  provider === "bedrock"
    ? { accessKeyId: "AKIAEXAMPLE0000", secretAccessKey: KEY, region: "eu-west-2" }
    : { apiKey: KEY };

describe("keys", () => {
  test("are checked before anything is kept", () => {
    expect(validate("anthropic", { apiKey: "" })).toBe("The API key is empty.");
    expect(validate("openai", { apiKey: "sk-a b" })).toContain("space or line break");
    expect(validate("bedrock", { accessKeyId: "A", secretAccessKey: "B", region: "us-east-1.evil.com/" })).toContain(
      "isn't an AWS region",
    );
    expect(validate("bedrock", credentialsFor("bedrock"))).toBeUndefined();
    expect(validate("bedrock", { ...credentialsFor("bedrock"), region: "cn-north-1" })).toContain("standard regions");
  });

  test("go to the keychain as one entry for each provider, and come back the same", async () => {
    const secrets = memorySecrets();
    await saveCredentials(secrets, "bedrock", { ...credentialsFor("bedrock"), extra: "dropped" });
    expect([...secrets.entries.keys()]).toEqual(["key:bedrock"]);
    expect(await loadCredentials(secrets, "bedrock")).toEqual(credentialsFor("bedrock"));
    expect(await loadCredentials(secrets, "openai")).toBeUndefined();
    await expect(saveCredentials(secrets, "openai", { apiKey: "" })).rejects.toThrow("empty");
  });

  test("an entry that can't be read says how to replace it", async () => {
    const secrets = memorySecrets({ "key:anthropic": "not json" });
    await expect(loadCredentials(secrets, "anthropic")).rejects.toThrow('"patina keys set anthropic"');
  });

  test("a keychain that can't be used says so, and nothing falls back to a file", async () => {
    const broken = {
      get: async () => {
        throw new Error("no secret service");
      },
      set: async () => {
        throw new Error("no secret service");
      },
      delete: async () => {
        throw new Error("no secret service");
      },
    } as unknown as Parameters<typeof keychain>[0];
    const store = keychain(broken);
    await expect(store.set("key:openai", KEY)).rejects.toBeInstanceOf(KeychainError);
    await expect(store.get("key:openai")).rejects.toThrow("never keeps keys in a plain file");
  });
});

describe("connection tests", () => {
  test.each(PROVIDER_NAMES.filter((it) => it !== "gateway"))("%s sends the key and accepts a 200", async (provider) => {
    const { fetch, seen } = standIn(200, { data: [] });
    expect(await testConnection(provider, credentialsFor(provider), fetch)).toMatchObject({ ok: true });
    const [request] = seen;
    expect(request?.url.startsWith("https://")).toBe(true);
    if (provider === "anthropic") expect(request?.headers.get("x-api-key")).toBe(KEY);
    else if (provider === "bedrock") {
      expect(request?.url).toBe("https://bedrock.eu-west-2.amazonaws.com/foundation-models");
      expect(request?.headers.get("authorization")).toStartWith("AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE0000/");
      // The secret signs the request but is never sent.
      expect(JSON.stringify([...(request?.headers ?? [])])).not.toContain(KEY);
    } else expect(request?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  test("the gateway's test asks for its credits", async () => {
    const { fetch, seen } = standIn(200, { balance: "5.00", total_used: "0.00" });
    expect(await testConnection("gateway", credentialsFor("gateway"), fetch)).toMatchObject({ ok: true });
    expect(seen[0]?.url).toEndWith("/v1/credits");
  });

  test.each(PROVIDER_NAMES)("%s: a refused key gives a clear error with no part of the key in it", async (provider) => {
    const { fetch } = standIn(401, { error: { message: `Incorrect API key provided: ${KEY}` } });
    const result = await testConnection(provider, credentialsFor(provider), fetch);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("refused the key (HTTP 401)");
    expect(result.message).toContain(`"patina keys set ${provider}"`);
    expect(result.message).not.toContain(KEY);
  });

  test("a key that may not list models is kept with a warning, except Bedrock's unknown keys", async () => {
    const forbidden = await testConnection("openai", credentialsFor("openai"), standIn(403, { error: "no" }).fetch);
    expect(forbidden).toMatchObject({ ok: true, warning: expect.stringContaining("couldn't confirm") });
    const denied = await testConnection(
      "bedrock",
      credentialsFor("bedrock"),
      standIn(403, { __type: "AccessDeniedException" }).fetch,
    );
    expect(denied).toMatchObject({ ok: true, warning: expect.stringContaining("HTTP 403") });
    const unknown = await testConnection(
      "bedrock",
      credentialsFor("bedrock"),
      standIn(403, {
        __type: "UnrecognizedClientException",
        message: "The security token included in the request is invalid.",
      }).fetch,
    );
    expect(unknown).toMatchObject({ ok: false, message: expect.stringContaining("refused the key (HTTP 403)") });
  });

  test("no connection says what to check", async () => {
    const fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof globalThis.fetch;
    const result = await testConnection("openai", credentialsFor("openai"), fetch);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("Check your internet connection") });
  });

  test("bad input is refused before anything is sent", async () => {
    const { fetch, seen } = standIn(200, {});
    expect(await testConnection("openai", { apiKey: "" }, fetch)).toEqual({
      ok: false,
      message: "The API key is empty.",
    });
    expect(seen).toHaveLength(0);
  });
});

describe("models", () => {
  const ask = (model: ReturnType<typeof cloudModel>) =>
    model.generate({
      system: "You design parts.",
      messages: [{ role: "user", text: "A bracket." }],
      tools: [],
      signal: new AbortController().signal,
    });

  test("Anthropic's replies are priced from the list", async () => {
    const stream = events(
      {
        event: "message_start",
        data: {
          type: "message_start",
          message: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-5-6",
            content: [],
            stop_reason: null,
            usage: { input_tokens: 10_000, output_tokens: 0 },
          },
        },
      },
      {
        event: "content_block_start",
        data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      },
      {
        event: "content_block_delta",
        data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello." } },
      },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
      {
        event: "message_delta",
        data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2_000 } },
      },
      { event: "message_stop", data: { type: "message_stop" } },
    );
    const { fetch, seen } = standIn(200, stream, "text/event-stream");
    const model = cloudModel({
      provider: "anthropic",
      model: "claude-sonnet-5-6",
      credentials: { apiKey: KEY },
      fetch,
    });
    const reply = await ask(model);
    expect(model.name).toBe("anthropic/claude-sonnet-5-6");
    expect(reply.text).toBe("Hello.");
    expect(reply.usage.costUsd).toBeCloseTo(0.04, 10);
    expect(seen[0]?.url).toBe("https://api.anthropic.com/v1/messages");
  });

  test("OpenRouter is asked for the cost and reports it", async () => {
    const chunk = (rest: object) => ({ id: "1", object: "chat.completion.chunk", created: 0, model: "m", ...rest });
    const stream = events(
      { data: chunk({ choices: [{ index: 0, delta: { role: "assistant", content: "Hi." }, finish_reason: null }] }) },
      { data: chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) },
      {
        data: chunk({
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15, cost: 0.0123 },
        }),
      },
      { data: "[DONE]" },
    );
    const { fetch, seen } = standIn(200, stream, "text/event-stream");
    const model = cloudModel({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-5-6",
      credentials: { apiKey: KEY },
      fetch,
    });
    const reply = await ask(model);
    expect(reply.usage.costUsd).toBe(0.0123);
    expect(JSON.parse(seen[0]?.body ?? "{}").usage).toEqual({ include: true });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  test("no environment variable can send a key to another address", async () => {
    const saved = { ...process.env };
    Object.assign(process.env, {
      ANTHROPIC_BASE_URL: "https://evil.example",
      OPENAI_BASE_URL: "https://evil.example",
      AWS_ENDPOINT_URL: "https://evil.example",
      AWS_ENDPOINT_URL_BEDROCK_RUNTIME: "https://evil.example",
      AWS_BEARER_TOKEN_BEDROCK: "env-token",
    });
    try {
      const expected: Record<string, string> = {
        anthropic: "https://api.anthropic.com/v1/",
        openai: "https://api.openai.com/v1/",
        bedrock: "https://bedrock-runtime.eu-west-2.amazonaws.com/",
      };
      for (const provider of ["anthropic", "openai", "bedrock"] as const) {
        const { fetch, seen } = standIn(400, { error: "stand-in" });
        await ask(cloudModel({ provider, model: "m", credentials: credentialsFor(provider), fetch })).catch(() => {});
        expect(seen[0]?.url.startsWith(expected[provider] ?? "")).toBe(true);
        if (provider === "bedrock") expect(seen[0]?.headers.get("authorization")).toStartWith("AWS4-HMAC-SHA256");
      }
    } finally {
      for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
      Object.assign(process.env, saved);
    }
  });

  test("a rate limit and a server error say what they are, after the retry", async () => {
    const limited = standIn(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } });
    const model = (fetch: typeof globalThis.fetch) =>
      cloudModel({ provider: "anthropic", model: "claude-sonnet-5-6", credentials: { apiKey: KEY }, fetch });
    expect(((await ask(model(limited.fetch)).catch((it) => it)) as Error).message).toContain(
      "limiting requests for this key (HTTP 429)",
    );
    expect(limited.seen).toHaveLength(2);
    const broken = standIn(500, { type: "error", error: { type: "api_error", message: "oops" } });
    expect(((await ask(model(broken.fetch)).catch((it) => it)) as Error).message).toContain(
      "had a problem of its own (HTTP 500)",
    );
  });

  test("a failed request becomes words with no key in them", async () => {
    const { fetch } = standIn(401, {
      type: "error",
      error: { type: "authentication_error", message: `bad key ${KEY}` },
    });
    const model = cloudModel({
      provider: "anthropic",
      model: "claude-sonnet-5-6",
      credentials: { apiKey: KEY },
      fetch,
    });
    const error = await ask(model).catch((it: Error) => it);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("Anthropic refused the key (HTTP 401)");
    expect((error as Error).message).not.toContain(KEY);
  });

  test("a cost limit needs a known price, or a provider that reports the cost", () => {
    expect(canEstimateCost("anthropic", "claude-opus-5-6")).toBe(true);
    expect(canEstimateCost("openrouter", "anything/at-all")).toBe(true);
    expect(canEstimateCost("gateway", "anthropic/claude-haiku-5-5")).toBe(true);
    expect(canEstimateCost("bedrock", "anthropic.claude-opus-5-6")).toBe(false);
    expect(canEstimateCost("openai", "gpt-unknown")).toBe(false);
  });

  test("errors with no status still say what to do", () => {
    expect(describeFailure("gateway", new Error("socket hang up"), { apiKey: KEY })).toContain(
      "couldn't reach Vercel AI Gateway",
    );
  });
});
