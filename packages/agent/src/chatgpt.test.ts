// "Continue with ChatGPT" against a stand-in for OpenAI's sign-in service and API, which answers as OpenAI's
// documentation says it does. No real account, browser or network is used.
import { beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  API_URL,
  authorizeUrl,
  ChatGptError,
  ChatGptSession,
  chatGptModel,
  DISCOVERY_URL,
  describeChatGpt,
  folderLock,
  ISSUER,
  listModels,
  loadAccount,
  pkce,
  SCOPES,
  signIn,
  signOut,
  TOKEN_URL,
  verifyIdToken,
} from "./chatgpt.ts";
import { memorySecrets } from "./secrets.ts";

let keyPair: CryptoKeyPair;
let publicJwk: Record<string, unknown>;

beforeAll(async () => {
  keyPair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  publicJwk = { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: "k1" };
});

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

async function idToken(claims: Record<string, unknown>, alg = "RS256") {
  const head = b64({ alg, kid: "k1", typ: "JWT" });
  const body = b64(claims);
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${Buffer.from(signature).toString("base64url")}`;
}

const now = () => Math.floor(Date.now() / 1000);
const ACCESS = "access-token-0123456789";
const REFRESH = "refresh-token-0123456789";

type Seen = { url: string; method: string; form: URLSearchParams; headers: Headers };

/** OpenAI's sign-in service and API, as a stand-in for fetch. */
function openAi(
  options: {
    scope?: string;
    tokenError?: string;
    tokenStatus?: number;
    revokeStatus?: number;
    sub?: string;
    /** The client_id the browser comes back with on a later sign-in, to try a mismatch. */
    otherClient?: string;
    /** Seconds until the first access token runs out, so that a test can refresh on the real clock. */
    firstExpiresIn?: number;
  } = {},
) {
  const seen: Seen[] = [];
  let nonce = "";
  let refreshes = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    const body = init?.body ? String(init.body) : "";
    seen.push({
      url,
      method: init?.method ?? "GET",
      form: new URLSearchParams(body),
      headers: new Headers(init?.headers),
    });
    const json = (value: unknown, status = 200) => Response.json(value, { status });
    if (url === DISCOVERY_URL)
      return json({ jwks_uri: `${ISSUER}/.well-known/jwks.json`, revocation_endpoint: `${ISSUER}/oauth/revoke` });
    if (url === `${ISSUER}/.well-known/jwks.json`) return json({ keys: [publicJwk] });
    if (url === `${ISSUER}/oauth/revoke`) return new Response("", { status: options.revokeStatus ?? 200 });
    if (url === TOKEN_URL) {
      const form = new URLSearchParams(body);
      if (options.tokenError) return json({ error: options.tokenError }, options.tokenStatus ?? 400);
      if (form.get("grant_type") === "refresh_token") refreshes++;
      return json({
        id_token: await idToken({
          iss: ISSUER,
          aud: form.get("client_id"),
          sub: options.sub ?? "user-1",
          email: "maker@example.com",
          exp: now() + 3600,
          nonce,
        }),
        access_token: `${ACCESS}-${refreshes}`,
        refresh_token: `${REFRESH}-${refreshes}`,
        token_type: "Bearer",
        expires_in: refreshes === 0 && options.firstExpiresIn ? options.firstExpiresIn : 3600,
        scope: options.scope ?? SCOPES,
      });
    }
    if (url === `${API_URL}/models`)
      return json({
        models: [
          { slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" },
          { slug: "internal", display_name: "Hidden", visibility: "hide" },
        ],
      });
    return new Response("not found", { status: 404 });
  }) as typeof globalThis.fetch;
  /** The browser: it opens the address, the user agrees, and it goes back to Patina with a code. */
  const browser =
    (answer: "agree" | "deny" | "wrong-state" = "agree") =>
    async (address: string) => {
      const url = new URL(address);
      nonce = url.searchParams.get("nonce") ?? "";
      const back = new URL(url.searchParams.get("redirect_uri") ?? "");
      if (answer === "wrong-state") {
        back.searchParams.set("state", "someone-else");
        back.searchParams.set("code", "stolen");
        await globalThis.fetch(back);
        return true;
      }
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      if (answer === "deny") back.searchParams.set("error", "access_denied");
      else {
        back.searchParams.set("code", "the-code");
        if (url.searchParams.get("client_id") === "dynamic_agent_client")
          back.searchParams.set("client_id", "oaiapp_123");
        else if (options.otherClient) back.searchParams.set("client_id", options.otherClient);
      }
      await globalThis.fetch(back);
      return true;
    };
  return { fetch, seen, browser, refreshes: () => refreshes };
}

const quiet = () => {};

describe("Continue with ChatGPT", () => {
  test("the address in the browser follows OpenAI's flow, and holds no token", () => {
    const { challenge } = pkce();
    const url = new URL(
      authorizeUrl({
        clientId: "dynamic_agent_client",
        hostId: "urn:uuid:1",
        redirectUri: "http://127.0.0.1:1455/auth/callback",
        state: "s",
        nonce: "n",
        challenge,
      }),
    );
    expect(url.origin + url.pathname).toBe("https://auth.openai.com/api/accounts/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "dynamic_agent_client",
      agent_name_hint: "Patina",
      ext_agent_host_id: "urn:uuid:1",
      response_type: "code",
      redirect_uri: "http://127.0.0.1:1455/auth/callback",
      scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
      resource: "https://api.openai.com/v1",
      state: "s",
      nonce: "n",
      code_challenge_method: "S256",
      code_challenge: challenge,
    });
  });

  test("PKCE's challenge is the unpadded base64url SHA-256 of the verifier", () => {
    const { verifier, challenge } = pkce();
    const expected = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
    expect(challenge).toBe(expected);
    expect(challenge).not.toContain("=");
  });

  test("signs in, checks the ID token and the plan scope, and keeps the account in the keychain", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    expect(account).toMatchObject({ email: "maker@example.com", subject: "user-1", clientId: "oaiapp_123" });
    const exchange = stand.seen.find((it) => it.url === TOKEN_URL);
    expect(exchange?.form.get("grant_type")).toBe("authorization_code");
    expect(exchange?.form.get("client_id")).toBe("oaiapp_123");
    expect(exchange?.form.get("code_verifier")).toBeTruthy();
    expect(exchange?.form.get("redirect_uri")).toStartWith("http://127.0.0.1:");
    expect(exchange?.form.get("resource")).toBe(API_URL);
    expect((await loadAccount(secrets))?.accessToken).toBe(`${ACCESS}-0`);
    // Kept in parts, because Windows keeps only about 2.5 KB in one entry.
    expect([...secrets.entries.keys()].filter((it) => it.startsWith("chatgpt:account#")).length).toBeGreaterThan(1);
    expect(Math.max(...[...secrets.entries.values()].map((it) => it.length))).toBeLessThanOrEqual(1000);
  });

  test("signing in again reuses the registered client, and never sends a token in the address", async () => {
    const secrets = memorySecrets();
    const first = openAi();
    await signIn({ secrets, fetch: first.fetch, openBrowser: first.browser(), say: quiet, port: 0 });
    const opened: string[] = [];
    const second = openAi();
    const browse = second.browser();
    await signIn({
      secrets,
      fetch: second.fetch,
      openBrowser: async (url) => {
        opened.push(url);
        return browse(url);
      },
      say: quiet,
      port: 0,
    });
    const url = new URL(opened[0] ?? "");
    expect(url.searchParams.get("client_id")).toBe("oaiapp_123");
    expect(url.searchParams.get("agent_name_hint")).toBeNull();
    expect(url.searchParams.get("login_hint")).toBe("maker@example.com");
    expect(opened[0]).not.toContain(ACCESS);
    expect(opened[0]).not.toContain(REFRESH);
  });

  test("a sign-in without the plan scope keeps nothing, and offers the other ways", async () => {
    const secrets = memorySecrets();
    const stand = openAi({ scope: "openid profile email" });
    const error = await signIn({
      secrets,
      fetch: stand.fetch,
      openBrowser: stand.browser(),
      say: quiet,
      port: 0,
    }).catch((it) => it);
    expect(error).toBeInstanceOf(ChatGptError);
    expect(error.kind).toBe("ineligible");
    expect(error.message).toContain("patina agent codex");
    expect(await loadAccount(secrets)).toBeUndefined();
  });

  test("a cancelled sign-in keeps nothing, and a reply with another state is ignored", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    await expect(
      signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser("deny"), say: quiet, port: 0 }),
    ).rejects.toThrow("cancelled in the browser");
    await expect(
      signIn({
        secrets,
        fetch: stand.fetch,
        openBrowser: stand.browser("wrong-state"),
        say: quiet,
        port: 0,
        timeoutMs: 200,
      }),
    ).rejects.toThrow("No sign-in came back");
    expect(stand.seen.some((it) => it.url === TOKEN_URL)).toBe(false);
  });

  test("when the browser can't be opened, the address is shown instead", async () => {
    const said: string[] = [];
    const stand = openAi();
    const browse = stand.browser();
    let address = "";
    const signingIn = signIn({
      secrets: memorySecrets(),
      fetch: stand.fetch,
      openBrowser: async (url) => {
        address = url;
        return false;
      },
      say: (line) => said.push(line),
      port: 0,
    });
    await Bun.sleep(20);
    await browse(address);
    await signingIn;
    expect(said[0]).toStartWith("Continue with ChatGPT:");
    expect(said.join("\n")).toContain(address);
  });

  test("an ID token that doesn't check out is refused", async () => {
    const good = { iss: ISSUER, aud: "oaiapp_1", sub: "u", exp: now() + 60, nonce: "n" };
    const keys = [publicJwk];
    expect(await verifyIdToken(await idToken(good), { clientId: "oaiapp_1", nonce: "n" }, keys)).toMatchObject({
      sub: "u",
    });
    const refused = (claims: object, alg?: string, nonce = "n") =>
      idToken({ ...good, ...claims }, alg).then((token) => verifyIdToken(token, { clientId: "oaiapp_1", nonce }, keys));
    await expect(refused({ iss: "https://evil.example" })).rejects.toThrow("another issuer");
    await expect(refused({ aud: "oaiapp_2" })).rejects.toThrow("another app");
    await expect(refused({ exp: now() - 3600 })).rejects.toThrow("expired");
    await expect(refused({}, "RS256", "other")).rejects.toThrow("nonce");
    await expect(refused({}, "none")).rejects.toThrow("not RS256");
    const token = await idToken(good);
    const [head, , signature] = token.split(".");
    const forged = `${head}.${b64({ ...good, sub: "someone-else" })}.${signature}`;
    await expect(verifyIdToken(forged, { clientId: "oaiapp_1", nonce: "n" }, keys)).rejects.toThrow("signature");
  });

  test("refreshes near the end of an hour, one at a time, and keeps the new tokens", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    const session = new ChatGptSession(secrets, account, stand.fetch);
    expect(await session.accessToken()).toBe(`${ACCESS}-0`);
    const later = account.expiresAt - 30_000;
    const [a, b] = await Promise.all([session.accessToken(later), session.accessToken(later)]);
    expect([a, b]).toEqual([`${ACCESS}-1`, `${ACCESS}-1`]);
    expect(stand.refreshes()).toBe(1);
    const refresh = stand.seen.find((it) => it.form.get("grant_type") === "refresh_token");
    expect(refresh?.form.get("refresh_token")).toBe(`${REFRESH}-0`);
    expect(refresh?.form.get("scope")).toBeNull();
    expect((await loadAccount(secrets))?.refreshToken).toBe(`${REFRESH}-1`);
  });

  test("a refresh token that can't be used again clears the sign-in and asks for a new one", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    const session = new ChatGptSession(secrets, account, openAi({ tokenError: "refresh_token_reused" }).fetch);
    await expect(session.accessToken(account.expiresAt)).rejects.toThrow('Sign in again with "patina chatgpt sign-in"');
    expect(await loadAccount(secrets)).toBeUndefined();
  });

  test("a brief problem at OpenAI, or a client it doesn't know, keeps the sign-in", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    for (const [tokenError, tokenStatus, kind] of [
      ["server_error", 503, "unavailable"],
      ["invalid_client", 401, "other"],
    ] as const) {
      const session = new ChatGptSession(secrets, account, openAi({ tokenError, tokenStatus }).fetch);
      const error = await session.accessToken(account.expiresAt).catch((it) => it);
      expect(error).toMatchObject({ kind });
      expect((await loadAccount(secrets))?.refreshToken).toBe(`${REFRESH}-0`);
    }
  });

  test("two Patinas that refresh at once use one refresh, and neither signs the other out", async () => {
    const secrets = memorySecrets();
    const stand = openAi({ firstExpiresIn: 30 });
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    const lock = folderLock(join(tmpdir(), `patina-lock-test-${Math.random()}`));
    const one = new ChatGptSession(secrets, account, stand.fetch, lock);
    const two = new ChatGptSession(secrets, account, stand.fetch, lock);
    expect(await Promise.all([one.accessToken(), two.accessToken()])).toEqual([`${ACCESS}-1`, `${ACCESS}-1`]);
    expect(stand.refreshes()).toBe(1);
  });

  test("a used-up refresh token is cleared only if no other Patina has replaced it", async () => {
    const secrets = memorySecrets();
    const stand = openAi({ firstExpiresIn: 30 });
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    // Another Patina refreshed first, so this one's copy is old.
    await new ChatGptSession(secrets, account, stand.fetch).accessToken();
    const old = new ChatGptSession(secrets, account, openAi({ tokenError: "refresh_token_reused" }).fetch);
    expect(await old.accessToken()).toBe(`${ACCESS}-1`);
    expect((await loadAccount(secrets))?.refreshToken).toBe(`${REFRESH}-1`);
  });

  test("signing out and in again reuses the registration, and the welcome is shown only once", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    expect(await new ChatGptSession(secrets, account, stand.fetch).welcome()).toBe(true);
    await signOut(secrets, stand.fetch, async () => {});
    const opened: string[] = [];
    const again = openAi();
    const browse = again.browser();
    const back = await signIn({
      secrets,
      fetch: again.fetch,
      openBrowser: async (url) => {
        opened.push(url);
        return browse(url);
      },
      say: quiet,
      port: 0,
    });
    expect(new URL(opened[0] ?? "").searchParams.get("client_id")).toBe("oaiapp_123");
    expect(new URL(opened[0] ?? "").searchParams.get("login_hint")).toBe("maker@example.com");
    expect(await new ChatGptSession(secrets, back, again.fetch).welcome()).toBe(false);
    // Another account is a new registration, only when asked for.
    const third = openAi({ sub: "user-2" });
    const added: string[] = [];
    const browseThird = third.browser();
    await signOut(secrets, third.fetch, async () => {});
    await signIn({
      secrets,
      fetch: third.fetch,
      newAccount: true,
      openBrowser: async (url) => {
        added.push(url);
        return browseThird(url);
      },
      say: quiet,
      port: 0,
    });
    expect(new URL(added[0] ?? "").searchParams.get("client_id")).toBe("dynamic_agent_client");
  });

  test("a sign-in that comes back for another registration keeps nothing", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    const other = openAi({ otherClient: "oaiapp_999" });
    await expect(
      signIn({ secrets, fetch: other.fetch, openBrowser: other.browser(), say: quiet, port: 0 }),
    ).rejects.toThrow("another registration");
    expect(other.seen.some((it) => it.url === TOKEN_URL)).toBe(false);
  });

  test("when plan usage isn't granted, the registration is still kept for the next try", async () => {
    const secrets = memorySecrets();
    const stand = openAi({ scope: "openid profile email" });
    await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 }).catch(() => {});
    const opened: string[] = [];
    const again = openAi();
    const browse = again.browser();
    await signIn({
      secrets,
      fetch: again.fetch,
      openBrowser: async (url) => {
        opened.push(url);
        return browse(url);
      },
      say: quiet,
      port: 0,
    });
    expect(new URL(opened[0] ?? "").searchParams.get("client_id")).toBe("oaiapp_123");
  });

  test("a refresh never undoes a sign-out made in another window", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    const session = new ChatGptSession(
      secrets,
      account,
      stand.fetch,
      folderLock(join(tmpdir(), `patina-lock-${Math.random()}`)),
    );
    await signOut(secrets, stand.fetch, async () => {});
    await expect(session.accessToken(account.expiresAt)).rejects.toMatchObject({ kind: "sign_in" });
    expect(await loadAccount(secrets)).toBeUndefined();
    expect(stand.refreshes()).toBe(0);
  });

  test("a newer token from another window is used only while it is still fresh", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    const lock = folderLock(join(tmpdir(), `patina-lock-${Math.random()}`));
    await new ChatGptSession(secrets, account, stand.fetch, lock).accessToken(account.expiresAt);
    const kept = await loadAccount(secrets);
    // Long after the other window's token ran out, this one refreshes with the newest refresh token.
    const later = (kept?.expiresAt ?? 0) + 60_000;
    expect(await new ChatGptSession(secrets, account, stand.fetch, lock).accessToken(later)).toBe(`${ACCESS}-2`);
    expect(
      stand.seen
        .filter((it) => it.form.get("grant_type") === "refresh_token")
        .at(-1)
        ?.form.get("refresh_token"),
    ).toBe(`${REFRESH}-1`);
  });

  test("--new-account while signed in, and a lock that can't be made, say what to do", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    await expect(
      signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0, newAccount: true }),
    ).rejects.toThrow("Sign out first");
    const nowhere = folderLock(join(tmpdir(), `missing-${Math.random()}`, "inside", "lock"));
    const session = new ChatGptSession(secrets, account, stand.fetch, nowhere);
    await expect(session.accessToken(account.expiresAt)).rejects.toThrow("couldn't make its lock");
  });

  test("signing out revokes the refresh token at OpenAI, then clears it here", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    expect(await signOut(secrets, stand.fetch, async () => {})).toEqual({
      signedOut: true,
      revoked: true,
      email: "maker@example.com",
    });
    const revoke = stand.seen.find((it) => it.url.endsWith("/oauth/revoke"));
    expect(revoke?.form.get("token")).toBe(`${REFRESH}-0`);
    expect(revoke?.form.get("token_type_hint")).toBe("refresh_token");
    expect(await loadAccount(secrets)).toBeUndefined();
    expect(await signOut(secrets, stand.fetch)).toEqual({ signedOut: false, revoked: false });
  });

  test("when OpenAI can't confirm the revoke, the sign-in is still cleared, and that is reported", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    const broken = openAi({ revokeStatus: 503 });
    expect(await signOut(secrets, broken.fetch, async () => {})).toMatchObject({ signedOut: true, revoked: false });
    expect(broken.seen.filter((it) => it.url.endsWith("/oauth/revoke"))).toHaveLength(3);
    expect(await loadAccount(secrets)).toBeUndefined();
  });

  test("lists only the models the account may use", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    expect(await listModels(new ChatGptSession(secrets, account, stand.fetch), stand.fetch)).toEqual([
      { slug: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
    ]);
  });

  test("OpenAI's plan-usage errors say what the user can do", () => {
    const error = (code: string, statusCode: number) => Object.assign(new Error(code), { statusCode });
    expect(describeChatGpt(error("subscription_sharing_usage_limit_exceeded", 429), []).message).toContain(
      "Manage usage: https://chatgpt.com/settings/usage",
    );
    expect(describeChatGpt(error("subscription_sharing_usage_unavailable", 503), []).kind).toBe("unavailable");
    const ineligible = describeChatGpt(error("subscription_sharing_user_not_eligible", 403), []);
    expect(ineligible.kind).toBe("ineligible");
    expect(ineligible.message).toContain("patina keys set openai");
    expect(describeChatGpt(error(`bad ${ACCESS}`, 401), [ACCESS]).message).not.toContain(ACCESS);
  });
});

describe("the ChatGPT model", () => {
  test("streams from the Responses API with the flow's settings, and the current token", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    const session = new ChatGptSession(secrets, account, stand.fetch);
    let sent: { url: string; headers: Headers; body: Record<string, unknown> } | undefined;
    const events = [
      { type: "response.created", response: { id: "r1", created_at: 0, model: "gpt-6.2-sol" } },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { type: "message", id: "m1", role: "assistant", content: [] },
      },
      { type: "response.output_text.delta", item_id: "m1", output_index: 0, content_index: 0, delta: "Hello." },
      {
        type: "response.output_item.done",
        output_index: 0,
        item: {
          type: "message",
          id: "m1",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Hello.", annotations: [] }],
        },
      },
      {
        type: "response.completed",
        response: {
          id: "r1",
          created_at: 0,
          model: "gpt-6.2-sol",
          status: "completed",
          usage: { input_tokens: 10, output_tokens: 2 },
        },
      },
    ];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      sent = { url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) };
      return new Response(events.map((it) => `data: ${JSON.stringify(it)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof globalThis.fetch;
    const model = chatGptModel({ session, model: "gpt-6.2-sol", fetch });
    const words: string[] = [];
    const reply = await model.generate({
      system: "You design parts.",
      messages: [{ role: "user", text: "A bracket." }],
      tools: [],
      signal: new AbortController().signal,
      onText: (it) => words.push(it),
    });
    expect(reply.text).toBe("Hello.");
    expect(words.join("")).toBe("Hello.");
    expect(reply.usage).toEqual({ inputTokens: 10, outputTokens: 2 });
    expect(model.name).toBe("chatgpt/gpt-6.2-sol");
    expect(sent?.url).toBe(`${API_URL}/responses`);
    expect(sent?.headers.get("authorization")).toBe(`Bearer ${ACCESS}-0`);
    expect(sent?.body).toMatchObject({
      model: "gpt-6.2-sol",
      store: false,
      stream: true,
      instructions: "You design parts.",
    });
    // The flow refuses system messages and these settings.
    expect(JSON.stringify(sent?.body.input)).not.toContain('"role":"system"');
    expect(JSON.stringify(sent?.body.input)).not.toContain('"role":"developer"');
    for (const field of ["temperature", "top_p", "max_output_tokens", "user", "truncation", "previous_response_id"])
      expect(sent?.body).not.toHaveProperty(field);
  });
});

describe("the ChatGPT model's errors", () => {
  const ask = (model: ReturnType<typeof chatGptModel>) =>
    model.generate({
      system: "s",
      messages: [{ role: "user", text: "Go" }],
      tools: [],
      signal: new AbortController().signal,
    });

  test("a refused token is refreshed once and the request sent again, and a usage limit is never retried", async () => {
    const secrets = memorySecrets();
    const stand = openAi();
    const account = await signIn({ secrets, fetch: stand.fetch, openBrowser: stand.browser(), say: quiet, port: 0 });
    const session = new ChatGptSession(
      secrets,
      account,
      stand.fetch,
      folderLock(join(tmpdir(), `patina-lock-${Math.random()}`)),
    );
    const tokens: string[] = [];
    const limited = (async (_input: string | URL | Request, init?: RequestInit) => {
      tokens.push(new Headers(init?.headers).get("authorization") ?? "");
      if (tokens.length === 1)
        return Response.json({ error: { message: "expired", type: "invalid_request_error" } }, { status: 401 });
      return Response.json(
        { error: { message: "Usage limit", type: "usage", code: "subscription_sharing_usage_limit_exceeded" } },
        { status: 429 },
      );
    }) as typeof globalThis.fetch;
    const error = await ask(chatGptModel({ session, model: "gpt-6.2-sol", fetch: limited })).catch((it) => it);
    expect(tokens).toEqual([`Bearer ${ACCESS}-0`, `Bearer ${ACCESS}-1`]);
    expect((error as Error).message).toContain("usage limit in this app for now");
    expect((error as Error).message).toContain("https://chatgpt.com/settings/usage");
  });
});
