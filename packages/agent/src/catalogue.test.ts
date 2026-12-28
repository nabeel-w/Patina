// The list of models to pick from (#172), against stand-ins for each provider's own list.
import { describe, expect, test } from "bun:test";
import { type CatalogueGroup, catalogue } from "./catalogue.ts";
import { keyName } from "./providers.ts";
import { memorySecrets } from "./secrets.ts";

type Answer = { status?: number; body: unknown } | "hang" | "fail";

/** A fetch that answers by address, and records what was asked and with which headers. */
function stand(answers: Record<string, Answer>) {
  const asked: { url: string; headers: Headers }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    asked.push({ url: request.url, headers: request.headers });
    const key = Object.keys(answers).find((it) => request.url.startsWith(it));
    const answer = key ? answers[key] : undefined;
    if (!answer || answer === "fail") throw new TypeError("fetch failed");
    if (answer === "hang")
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }),
      );
    return Response.json(answer.body, { status: answer.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { fetch, asked };
}

const group = (groups: CatalogueGroup[], provider: string) => groups.find((it) => it.provider === provider);
const names = (found: CatalogueGroup | undefined) => found?.models.map((it) => it.model);

describe("the list of models", () => {
  test("lists Ollama's models, and says what to do when it has none or isn't running", async () => {
    const running = stand({
      "http://localhost:11434/api/tags": { body: { models: [{ name: "qwen3:4b" }, { name: "llama4" }] } },
    });
    let groups = await catalogue({ secrets: memorySecrets(), fetch: running.fetch });
    expect(group(groups, "local")).toMatchObject({ ready: true, label: "Local model" });
    expect(names(group(groups, "local"))).toEqual(["qwen3:4b", "llama4"]);

    const empty = stand({ "http://localhost:11434/api/tags": { body: { models: [] } } });
    groups = await catalogue({ secrets: memorySecrets(), fetch: empty.fetch });
    expect(group(groups, "local")?.problem).toContain('Add one with "ollama pull qwen3".');

    groups = await catalogue({ secrets: memorySecrets(), fetch: stand({}).fetch });
    expect(group(groups, "local")).toMatchObject({ ready: false });
    expect(group(groups, "local")?.problem).toContain("Nothing answered at http://localhost:11434");
  });

  test("lists an OpenAI-compatible server's models at another address", async () => {
    const { fetch } = stand({
      "http://box:8000/api/tags": { status: 404, body: {} },
      "http://box:8000/v1/models": { body: { data: [{ id: "served-model" }] } },
    });
    const groups = await catalogue({ secrets: memorySecrets(), fetch, localUrl: "http://box:8000/v1" });
    expect(names(group(groups, "local"))).toEqual(["served-model"]);
  });

  test("shows the models whose prices Patina knows, greyed with what to do, when there's no key", async () => {
    const { fetch, asked } = stand({});
    const groups = await catalogue({ secrets: memorySecrets(), fetch });
    const anthropic = group(groups, "anthropic");
    expect(anthropic?.ready).toBe(false);
    expect(anthropic?.problem).toBe('There\'s no Anthropic key yet. Add one with "patina keys set anthropic".');
    expect(names(anthropic)).toContain("claude-sonnet-5-6");
    expect(anthropic?.models.find((it) => it.model === "claude-sonnet-5-6")?.price).toEqual({ input: 2, output: 10 });
    // Without a key, no provider is asked anything.
    expect(asked.filter((it) => !it.url.includes("localhost"))).toEqual([]);
  });

  test("adds a provider's own list to the models Patina knows, asking it at its own address", async () => {
    const secrets = memorySecrets({ [keyName("anthropic")]: JSON.stringify({ apiKey: "sk-ant-test-123456" }) });
    const { fetch, asked } = stand({
      "https://api.anthropic.com/v1/models": { body: { data: [{ id: "claude-sonnet-5-6" }, { id: "claude-next-6" }] } },
    });
    const groups = await catalogue({ secrets, fetch });
    const anthropic = group(groups, "anthropic");
    expect(anthropic?.ready).toBe(true);
    expect(anthropic?.problem).toBeUndefined();
    expect(names(anthropic)).toContain("claude-next-6");
    expect(names(anthropic)?.filter((it) => it === "claude-sonnet-5-6")).toHaveLength(1);
    const call = asked.find((it) => it.url.startsWith("https://api.anthropic.com/"));
    expect(call?.headers.get("x-api-key")).toBe("sk-ant-test-123456");
    // Providers with a key come before those without one.
    expect(groups.findIndex((it) => it.provider === "anthropic")).toBeLessThan(
      groups.findIndex((it) => it.provider === "openai"),
    );
  });

  test("keeps the known models, and says so, when a provider doesn't answer in time", async () => {
    const secrets = memorySecrets({ [keyName("openai")]: JSON.stringify({ apiKey: "sk-test-123456789" }) });
    const { fetch } = stand({ "https://api.openai.com/v1/models": "hang" });
    const groups = await catalogue({ secrets, fetch, timeoutMs: 50 });
    const openai = group(groups, "openai");
    expect(openai?.ready).toBe(true);
    expect(openai?.problem).toContain("didn't list its models just now");
    expect(names(openai)).toContain("gpt-6.2-sol");
  });

  test("keeps only models that can hold a conversation through tools", async () => {
    const secrets = memorySecrets({
      [keyName("openai")]: JSON.stringify({ apiKey: "sk-test-123456789" }),
      [keyName("openrouter")]: JSON.stringify({ apiKey: "sk-or-test-123456" }),
    });
    const { fetch } = stand({
      "https://api.openai.com/v1/models": {
        body: { data: [{ id: "gpt-7" }, { id: "gpt-7-audio" }, { id: "text-embedding-4" }, { id: "dall-e-5" }] },
      },
      "https://openrouter.ai/api/v1/models": {
        body: {
          data: [
            { id: "maker/tools-model", supported_parameters: ["tools", "temperature"] },
            { id: "maker/plain-model", supported_parameters: ["temperature"] },
          ],
        },
      },
    });
    const groups = await catalogue({ secrets, fetch });
    expect(names(group(groups, "openai"))).toContain("gpt-7");
    expect(names(group(groups, "openai"))).not.toContain("gpt-7-audio");
    expect(names(group(groups, "openai"))).not.toContain("text-embedding-4");
    expect(names(group(groups, "openrouter"))).toEqual(["maker/tools-model"]);
  });

  test("lists Bedrock's text models that can be called as they are, with a signed request to its own region", async () => {
    const secrets = memorySecrets({
      [keyName("bedrock")]: JSON.stringify({
        accessKeyId: "AKIAEXAMPLE1234",
        secretAccessKey: "secret-example-123456",
        region: "eu-west-1",
      }),
    });
    const { fetch, asked } = stand({
      "https://bedrock.eu-west-1.amazonaws.com/foundation-models": {
        body: {
          modelSummaries: [
            { modelId: "anthropic.claude-sonnet-5-6-v1:0", inferenceTypesSupported: ["ON_DEMAND"] },
            // Only through an inference profile, which Patina doesn't make, so it would fail.
            { modelId: "anthropic.claude-opus-5-6-v1:0", inferenceTypesSupported: ["INFERENCE_PROFILE"] },
            { modelId: "maker.no-types" },
          ],
        },
      },
    });
    const groups = await catalogue({ secrets, fetch });
    expect(names(group(groups, "bedrock"))).toEqual(["anthropic.claude-sonnet-5-6-v1:0"]);
    const call = asked.find((it) => it.url.includes("bedrock"));
    expect(call?.url).toContain("byOutputModality=TEXT");
    expect(call?.headers.get("authorization")).toStartWith("AWS4-HMAC-SHA256");
  });

  test("never lists a name that could draw on the screen or pass for something else", async () => {
    const { fetch } = stand({
      "http://localhost:11434/api/tags": {
        body: { models: [{ name: "fine" }, { name: "bad\u001b[2J" }, { name: "two words" }, { name: 7 }, {}] },
      },
    });
    const groups = await catalogue({ secrets: memorySecrets(), fetch });
    expect(names(group(groups, "local"))).toEqual(["fine"]);
  });

  test("ChatGPT is listed only when signed in, with what to do otherwise", async () => {
    const groups = await catalogue({ secrets: memorySecrets(), fetch: stand({}).fetch });
    expect(group(groups, "chatgpt")).toMatchObject({ ready: false, models: [] });
    expect(group(groups, "chatgpt")?.problem).toContain('"patina chatgpt sign-in"');
  });
});
