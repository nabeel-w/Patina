import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memorySecrets } from "@patina/agent";
import { UsageError } from "./build.ts";
import { beforeYouStart, openModel, parseChat, spentShort } from "./chat.ts";
import { runChatGpt } from "./chatgpt.ts";

const account = {
  email: "maker@example.com",
  issuer: "https://auth.openai.com",
  subject: "user-1",
  clientId: "oaiapp_123",
  hostId: "urn:uuid:1",
  idToken: "id-token",
  accessToken: "access-token-0123456789",
  refreshToken: "refresh-token-0123456789",
  tokenType: "Bearer",
  expiresAt: Date.now() + 3_600_000,
  scopes: ["chatgpt.tokens.use.direct"],
  savedAt: "2026-12-28T00:00:00Z",
  welcomed: false,
};

const signedIn = () => memorySecrets({ "chatgpt:account": "1", "chatgpt:account#1": JSON.stringify(account) });

/** OpenAI's model list, as a stand-in. */
const models = (async () =>
  Response.json({
    models: [{ slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" }],
  })) as unknown as typeof globalThis.fetch;

async function run(args: string[], secrets = memorySecrets()) {
  let shown = "";
  const code = await runChatGpt(args, {
    secrets,
    write: (text) => {
      shown += text;
    },
    openBrowser: async () => false,
    fetch: models,
  });
  return { code, shown };
}

describe("patina chatgpt", () => {
  test("takes sign-in, status or sign-out", async () => {
    await expect(run(["login"])).rejects.toBeInstanceOf(UsageError);
    await expect(run(["status", "extra"])).rejects.toThrow("sign-in, status or sign-out");
  });

  test("status says how to sign in, and when signed in, the plan notice and the models", async () => {
    expect(await run(["status"])).toMatchObject({
      code: 1,
      shown: expect.stringContaining('"patina chatgpt sign-in"'),
    });
    const { code, shown } = await run(["status"], signedIn());
    expect(code).toBe(0);
    expect(shown).toContain(
      "Signed in to ChatGPT as maker@example.com. Using ChatGPT plan. Manage usage: https://chatgpt.com/settings/usage",
    );
    expect(shown).toContain("gpt-6.2-sol  GPT-6.2 Sol");
    expect(shown).not.toContain(account.accessToken);
  });

  test("sign-out without a sign-in says so", async () => {
    expect((await run(["sign-out"])).shown).toContain("You weren't signed in to ChatGPT here.");
  });
});

describe("patina chat with ChatGPT", () => {
  test("has no cost limit and no other address, because usage counts against the plan", async () => {
    const project = await mkdtemp(join(tmpdir(), "patina-chatgpt-"));
    expect(() => parseChat(["--provider", "chatgpt", "--model", "gpt-6.2-sol", "--max-cost", "1"])).toThrow(
      "usage counts against your plan",
    );
    expect(() =>
      parseChat(["--provider", "chatgpt", "--model", "gpt-6.2-sol", "--url", "https://evil.example.com/v1"]),
    ).toThrow("--url is only for a local model");
    expect(() => parseChat(["--provider", "chatgpt", "--project", project])).toThrow('"patina chatgpt status"');
    expect(parseChat(["--provider", "chatgpt", "--model", "gpt-6.2-sol", "--project", project])).toMatchObject({
      provider: "chatgpt",
    });
  });

  test("needs a sign-in and a model that the account lists, and welcomes the user once", async () => {
    const project = await mkdtemp(join(tmpdir(), "patina-chatgpt-"));
    const options = parseChat(["--provider", "chatgpt", "--model", "gpt-6.2-sol", "--project", project]);
    await expect(openModel(options, memorySecrets(), models)).rejects.toThrow(
      'Continue with ChatGPT with "patina chatgpt sign-in"',
    );
    const secrets = signedIn();
    await expect(openModel({ ...options, model: "gpt-other" }, secrets, models)).rejects.toThrow(
      'doesn\'t offer "gpt-other" to this app. It offers gpt-6.2-sol.',
    );
    const first = await openModel(options, secrets, models);
    expect(first.model.name).toBe("chatgpt/gpt-6.2-sol");
    expect(first.notice).toContain("You're using your ChatGPT plan.");
    expect((await openModel(options, secrets, models)).notice).toBeUndefined();
  });

  test("shows the plan notice with the link to manage usage, and no cost", () => {
    const text = beforeYouStart("chatgpt/gpt-6.2-sol", { provider: "chatgpt", email: "maker@example.com" }, "/p");
    expect(text).toContain("- Using ChatGPT plan. Manage usage: https://chatgpt.com/settings/usage");
    expect(text).not.toContain("$");
    expect(spentShort({ inputTokens: 5, outputTokens: 5 }, "chatgpt")).toBe("10 tokens  │  Using ChatGPT plan");
  });
});
