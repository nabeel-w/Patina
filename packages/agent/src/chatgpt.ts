// "Continue with ChatGPT" (#34): the built-in agent on the user's own ChatGPT plan, through OpenAI's documented flow
// for open-source and locally hosted apps (https://developers.openai.com/siwc/token-sharing-open-source).
//
// The user signs in in their own browser. Patina gets the reply on 127.0.0.1, checks the ID token and the granted
// scopes, and keeps the tokens in the system keychain. They are never logged, put in a URL or sent anywhere but
// OpenAI's own addresses. When plan usage isn't available, Patina says so and never switches to an API key itself.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenAI } from "@ai-sdk/openai";
import { RetryError } from "ai";
import type { Model } from "./model.ts";
import { sdkModel } from "./sdk.ts";
import { deleteLong, getLong, redact, type Secrets, setLong } from "./secrets.ts";

export const ISSUER = "https://auth.openai.com";
export const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
export const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
export const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;
export const API_URL = "https://api.openai.com/v1";
/** Where OpenAI says people see and manage their plan usage. */
export const MANAGE_USAGE_URL = "https://chatgpt.com/settings/usage";
export const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
/** OpenAI's own example port. Another is used when it is taken, as the flow allows. */
export const CALLBACK_PORT = 1455;
export const CALLBACK_PATH = "/auth/callback";
const FIRST_CLIENT = "dynamic_agent_client";

/** OpenAI's words for the notice and the welcome, from https://developers.openai.com/siwc/ui-ux-guidelines. */
export const BUTTON = "Continue with ChatGPT";
export const USING_PLAN = `Using ChatGPT plan. Manage usage: ${MANAGE_USAGE_URL}`;
export const WELCOME =
  "You're using your ChatGPT plan. Eligible usage in this app uses your ChatGPT plan. Manage usage in your ChatGPT settings.";

/** The tokens for the signed-in account. Cleared by signing out, or when they can't be used again. */
const ACCOUNT = "chatgpt:account";
const HOST = "chatgpt:host";
/**
 * The clients that OpenAI registered, one for each account, with what Patina knows of it. Kept after sign-out, so
 * that signing in again reuses the client and the welcome isn't shown twice, as OpenAI's flow asks.
 */
const REGISTRATIONS = "chatgpt:registrations";
/** The account signed in last, so that signing in again picks its registration. */
const LAST = "chatgpt:last";

export type Registration = { clientId: string; email: string; welcomed: boolean };

export type Account = {
  email: string;
  issuer: string;
  subject: string;
  clientId: string;
  hostId: string;
  idToken: string;
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  /** Milliseconds since 1970. */
  expiresAt: number;
  scopes: string[];
  savedAt: string;
};

type Fetch = typeof globalThis.fetch;

export type ErrorKind = "sign_in" | "ineligible" | "usage_limit" | "unavailable" | "other";

export class ChatGptError extends Error {
  constructor(
    message: string,
    /** "sign_in" only when the tokens can't be used again, so the user has to sign in again. */
    readonly kind: ErrorKind = "other",
  ) {
    super(message);
  }
}

/** What to do when plan usage isn't available. Patina never picks another way to pay by itself. */
export const OTHER_WAYS =
  'You can connect Codex, which signs in to ChatGPT by itself, with "patina agent codex". Or use an OpenAI API key with "patina keys set openai" and "patina chat --provider openai".';

const base64url = (bytes: Buffer | Uint8Array) => Buffer.from(bytes).toString("base64url");

export function pkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: base64url(createHash("sha256").update(verifier).digest()) };
}

/** An opaque id for this computer, made once. It identifies no person and proves nothing. */
export async function hostId(secrets: Secrets): Promise<string> {
  const kept = await secrets.get(HOST);
  if (kept?.startsWith("urn:uuid:")) return kept;
  const made = `urn:uuid:${randomUUID()}`;
  await secrets.set(HOST, made);
  return made;
}

export async function loadAccount(secrets: Secrets): Promise<Account | undefined> {
  const stored = await getLong(secrets, ACCOUNT);
  if (!stored) return undefined;
  try {
    const account = JSON.parse(stored) as Account;
    if (account.accessToken && account.refreshToken && account.clientId && account.subject) return account;
  } catch {}
  throw new ChatGptError(
    'The ChatGPT sign-in in the keychain can\'t be read. Sign in again with "patina chatgpt sign-in".',
    "sign_in",
  );
}

const saveAccount = (secrets: Secrets, account: Account) => setLong(secrets, ACCOUNT, JSON.stringify(account));

export async function registrations(secrets: Secrets): Promise<Record<string, Registration>> {
  try {
    const parsed = JSON.parse((await secrets.get(REGISTRATIONS)) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, Registration>)
      : {};
  } catch {
    return {};
  }
}

async function register(secrets: Secrets, subject: string, change: Partial<Registration> & { clientId: string }) {
  const all = await registrations(secrets);
  const before = Object.hasOwn(all, subject) ? all[subject] : undefined;
  all[subject] = { email: "", welcomed: false, ...before, ...change };
  await secrets.set(REGISTRATIONS, JSON.stringify(all));
}

export type AuthorizeRequest = {
  clientId: string;
  hostId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  challenge: string;
  /** To choose the account in the browser. */
  loginHint?: string;
};

/** The address that opens "Continue with ChatGPT" in the browser. */
export function authorizeUrl(request: AuthorizeRequest): string {
  const url = new URL(AUTHORIZE_URL);
  const first = request.clientId === FIRST_CLIENT;
  const params: Record<string, string> = {
    client_id: request.clientId,
    ...(first ? { agent_name_hint: "Patina" } : {}),
    ext_agent_host_id: request.hostId,
    ...(request.loginHint ? { login_hint: request.loginHint } : {}),
    response_type: "code",
    redirect_uri: request.redirectUri,
    scope: SCOPES,
    resource: API_URL,
    state: request.state,
    nonce: request.nonce,
    code_challenge_method: "S256",
    code_challenge: request.challenge,
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

type TokenReply = {
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

/** The refresh errors after which the tokens can't be used again, from OpenAI's "Errors and recovery" page. */
const ENDED = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

async function tokenRequest(fetch: Fetch, form: Record<string, string>): Promise<TokenReply> {
  let response: Response;
  try {
    response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(form).toString(),
      // Well inside the lock's 30 seconds, so that a slow answer never outlives the lock.
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new ChatGptError(
      `Patina couldn't reach OpenAI's sign-in service. Check your internet connection, and try again. It said: ${error instanceof Error ? error.message : String(error)}`,
      "unavailable",
    );
  }
  const reply = (await response.json().catch(() => ({}))) as TokenReply;
  if (response.ok && !reply.error) return reply;
  const code = reply.error ?? `HTTP ${response.status}`;
  const refreshing = form.grant_type === "refresh_token";
  if (ENDED.has(code))
    throw new ChatGptError(
      refreshing
        ? `The ChatGPT sign-in has ended (${code}). Sign in again with "patina chatgpt sign-in".`
        : `OpenAI didn't accept the sign-in's code (${code}). Nothing was kept. Sign in again.`,
      refreshing ? "sign_in" : "other",
    );
  // A brief problem at OpenAI keeps the sign-in, so the user can try again.
  if (response.status >= 500 || response.status === 429)
    throw new ChatGptError(
      `OpenAI's sign-in service had a problem (${code}).${refreshing ? " You're still signed in." : ""} Try again in a little while.`,
      "unavailable",
    );
  if (code === "invalid_client")
    throw new ChatGptError(
      "OpenAI didn't recognise Patina's registration for this account (invalid_client). This is a problem in Patina, not in your account. Please report it.",
    );
  throw new ChatGptError(`OpenAI's sign-in service refused the request (${code}). Try signing in again.`);
}

type Jwk = { kty?: string; kid?: string; n?: string; e?: string; alg?: string; use?: string };

/** Checks the ID token's signature against OpenAI's published keys, then its issuer, audience, expiry and nonce. */
export async function verifyIdToken(
  idToken: string,
  expected: { clientId: string; nonce?: string },
  keys: Jwk[],
  now = Date.now(),
): Promise<Record<string, unknown>> {
  const fail = (why: string) =>
    new ChatGptError(`Patina couldn't trust the sign-in from OpenAI, so it kept nothing: ${why}. Try again.`);
  const [head, body, signature] = idToken.split(".");
  if (!head || !body || !signature) throw fail("the ID token isn't in the expected form");
  let header: { alg?: string; kid?: string };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(head, "base64url").toString());
    claims = JSON.parse(Buffer.from(body, "base64url").toString());
  } catch {
    throw fail("the ID token can't be read");
  }
  if (header.alg !== "RS256") throw fail(`the ID token is signed with ${header.alg ?? "nothing"}, not RS256`);
  const jwk = keys.find((key) => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) throw fail("the ID token's key isn't among OpenAI's published keys");
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    Buffer.from(signature, "base64url"),
    new TextEncoder().encode(`${head}.${body}`),
  );
  if (!valid) throw fail("the ID token's signature doesn't match");
  if (claims.iss !== ISSUER) throw fail("the ID token comes from another issuer");
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(expected.clientId)) throw fail("the ID token is for another app");
  if (typeof claims.exp !== "number" || claims.exp * 1000 < now - 60_000) throw fail("the ID token has expired");
  if (expected.nonce !== undefined && claims.nonce !== expected.nonce) throw fail("the ID token's nonce doesn't match");
  if (typeof claims.sub !== "string" || !claims.sub) throw fail("the ID token names no account");
  return claims;
}

async function discovery(fetch: Fetch): Promise<{ jwks_uri?: string; revocation_endpoint?: string }> {
  const response = await fetch(DISCOVERY_URL);
  if (!response.ok) throw new ChatGptError(`OpenAI's sign-in settings couldn't be read (HTTP ${response.status}).`);
  return (await response.json()) as { jwks_uri?: string; revocation_endpoint?: string };
}

/** Only OpenAI's own sign-in host is trusted for keys and revocation, whatever the settings say. */
const onIssuer = (address: string | undefined) => {
  if (!address || !URL.canParse(address)) return undefined;
  const url = new URL(address);
  return url.protocol === "https:" && url.host === new URL(ISSUER).host ? url.toString() : undefined;
};

async function publishedKeys(fetch: Fetch): Promise<Jwk[]> {
  const address = onIssuer((await discovery(fetch)).jwks_uri);
  if (!address) throw new ChatGptError("OpenAI's sign-in settings name no key address on its own host.");
  const response = await fetch(address);
  if (!response.ok) throw new ChatGptError(`OpenAI's sign-in keys couldn't be read (HTTP ${response.status}).`);
  return ((await response.json()) as { keys?: Jwk[] }).keys ?? [];
}

export type SignInDeps = {
  secrets: Secrets;
  /** Opens the address in the user's browser. False when it couldn't, so the address is shown instead. */
  openBrowser: (url: string) => Promise<boolean>;
  say: (line: string) => void;
  fetch?: Fetch;
  /** How long to wait for the browser. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** For tests: where the callback listens. */
  port?: number;
};

/** Listens on 127.0.0.1 for the browser to come back with a code. Started before the browser opens. */
function listen(port: number, state: string) {
  type Result = { code: string; clientId?: string; scope?: string } | { error: string };
  let settle: (result: Result) => void = () => {};
  const result = new Promise<Result>((done) => {
    settle = done;
  });
  const page = (text: string) =>
    new Response(`<!doctype html><meta charset="utf-8"><title>Patina</title><p>${text}</p>`, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  const handler = (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname !== CALLBACK_PATH) return new Response("Not found", { status: 404 });
    // A reply that doesn't carry this attempt's state is ignored, so another page can't finish the sign-in.
    if (url.searchParams.get("state") !== state) return page("This sign-in has expired. Go back to the terminal.");
    const error = url.searchParams.get("error");
    if (error) {
      settle({ error });
      return page("Sign-in was cancelled. You can close this tab.");
    }
    const code = url.searchParams.get("code");
    if (!code) return page("The sign-in came back with no code. Go back to the terminal.");
    settle({
      code,
      ...(url.searchParams.get("client_id") ? { clientId: url.searchParams.get("client_id") ?? "" } : {}),
      ...(url.searchParams.get("scope") ? { scope: url.searchParams.get("scope") ?? "" } : {}),
    });
    return page("Signed in to Patina. You can close this tab and go back to the terminal.");
  };
  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({ hostname: "127.0.0.1", port, fetch: handler });
  } catch {
    // The port is taken, so another is used. The flow allows any port with the same address and path.
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  }
  return { server, result };
}

/**
 * Signs in with "Continue with ChatGPT", and keeps the account in the keychain. A registration that Patina already
 * has is reused, so a sign-out followed by a sign-in doesn't register Patina again. `newAccount` registers another.
 */
export async function signIn(deps: SignInDeps & { newAccount?: boolean }): Promise<Account> {
  const fetch = deps.fetch ?? globalThis.fetch;
  const existing = await loadAccount(deps.secrets).catch(() => undefined);
  const host = await hostId(deps.secrets);
  const known = await registrations(deps.secrets);
  if (existing && deps.newAccount)
    throw new ChatGptError(
      `You're signed in to ChatGPT as ${existing.email}. Sign out first with "patina chatgpt sign-out", then sign in with --new-account.`,
    );
  const subjects = Object.keys(known);
  const last = await deps.secrets.get(LAST);
  // The account signed in now, or else the one used last, or the only one Patina has registered.
  const subject = deps.newAccount
    ? undefined
    : (existing?.subject ??
      (last && Object.hasOwn(known, last) ? last : subjects.length === 1 ? subjects[0] : undefined));
  const registration = subject && Object.hasOwn(known, subject) ? known[subject] : undefined;
  const clientId = registration?.clientId ?? FIRST_CLIENT;
  const state = base64url(randomBytes(24));
  const nonce = base64url(randomBytes(24));
  const { verifier, challenge } = pkce();
  const { server, result } = listen(deps.port ?? CALLBACK_PORT, state);
  const redirectUri = `http://127.0.0.1:${server.port}${CALLBACK_PATH}`;
  try {
    const request: AuthorizeRequest = {
      clientId,
      hostId: host,
      redirectUri,
      state,
      nonce,
      challenge,
      ...(registration?.email ? { loginHint: registration.email } : {}),
    };
    deps.say(`${BUTTON}: Patina is opening your browser so that you can sign in to ChatGPT.`);
    // The address holds no token, so it can be shown.
    const url = authorizeUrl(request);
    if (!(await deps.openBrowser(url))) deps.say(`Open this address in your browser to sign in:\n${url}`);
    deps.say("Waiting for the browser. Ctrl-C stops.");
    const timeout = new Promise<never>((_, fail) => {
      const timer = setTimeout(
        () =>
          fail(new ChatGptError("No sign-in came back from the browser in 5 minutes, so Patina stopped. Try again.")),
        deps.timeoutMs ?? 300_000,
      );
      deps.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        fail(new ChatGptError("Stopped, as you asked. Nothing was kept."));
      });
      result.finally(() => clearTimeout(timer));
    });
    const reply = await Promise.race([result, timeout]);
    if ("error" in reply)
      throw new ChatGptError(
        reply.error === "access_denied"
          ? "Sign-in was cancelled in the browser. Nothing was kept."
          : `OpenAI didn't finish the sign-in (${reply.error}). Nothing was kept.`,
      );
    // A client that Patina registered stays the same. Only a first registration comes back with a new one.
    if (clientId !== FIRST_CLIENT && reply.clientId && reply.clientId !== clientId)
      throw new ChatGptError("OpenAI answered for another registration than Patina's. Nothing was kept. Try again.");
    const issued = clientId === FIRST_CLIENT ? reply.clientId : clientId;
    if (!issued || issued === FIRST_CLIENT)
      throw new ChatGptError("OpenAI didn't register Patina for this account. Nothing was kept. Try again.");
    const tokens = await tokenRequest(fetch, {
      grant_type: "authorization_code",
      client_id: issued,
      code: reply.code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource: API_URL,
    });
    if (!tokens.id_token || !tokens.access_token || !tokens.refresh_token)
      throw new ChatGptError("OpenAI's sign-in came back without all of its tokens. Nothing was kept. Try again.");
    const claims = await verifyIdToken(tokens.id_token, { clientId: issued, nonce }, await publishedKeys(fetch));
    const signedIn = String(claims.sub);
    const email = typeof claims.email === "string" ? claims.email : "";
    if (existing && existing.subject !== signedIn)
      throw new ChatGptError(
        `You signed in as another ChatGPT account than the one Patina has (${existing.email}). Sign out first with "patina chatgpt sign-out", then sign in again. Nothing was changed.`,
      );
    if (registration && subject !== signedIn)
      throw new ChatGptError(
        `You signed in as another ChatGPT account than the one Patina knows (${registration.email}). To add another account, use "patina chatgpt sign-in --new-account". Nothing was changed.`,
      );
    // The registration is kept even if plan usage isn't granted, so that trying again doesn't register again.
    await register(deps.secrets, signedIn, { clientId: issued, email });
    // A valid ID token alone doesn't allow plan usage. Only the token response's scopes count.
    const scopes = (tokens.scope ?? "").split(" ").filter(Boolean);
    if (!scopes.includes("chatgpt.tokens.use.direct"))
      throw new ChatGptError(
        `You're signed in, but ChatGPT didn't allow this app to use your plan, so Patina kept no tokens. ${OTHER_WAYS}`,
        "ineligible",
      );
    const account: Account = {
      email,
      issuer: ISSUER,
      subject: signedIn,
      clientId: issued,
      hostId: host,
      idToken: tokens.id_token,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      tokenType: tokens.token_type ?? "Bearer",
      expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
      scopes,
      savedAt: new Date().toISOString(),
    };
    await saveAccount(deps.secrets, account);
    await deps.secrets.set(LAST, signedIn);
    return account;
  } finally {
    server.stop(true);
  }
}

/** A lock that every Patina process on this computer shares, so that only one refreshes at a time. */
export type RefreshLock = <T>(run: () => Promise<T>) => Promise<T>;

/** A folder made with mkdir, which only one process can make. A lock left by a process that died expires. */
export function folderLock(path = join(tmpdir(), `patina-chatgpt-${process.getuid?.() ?? "user"}.lock`)): RefreshLock {
  return async (run) => {
    const started = Date.now();
    for (;;) {
      try {
        mkdirSync(path);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST")
          throw new ChatGptError(
            `Patina couldn't make its lock for refreshing the ChatGPT sign-in, at ${path}. It said: ${(error as Error).message}`,
          );
        const age = Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
        if (age > 30_000) {
          // Moved aside first, so that two Patinas that both find it stale can't remove a new lock.
          const aside = `${path}.${randomUUID()}`;
          try {
            renameSync(path, aside);
            rmSync(aside, { recursive: true, force: true });
          } catch {}
        } else if (Date.now() - started > 35_000)
          throw new ChatGptError(
            "Another Patina is refreshing the ChatGPT sign-in and hasn't finished. Try again.",
            "unavailable",
          );
        else await Bun.sleep(100);
      }
    }
    try {
      return await run();
    } finally {
      rmSync(path, { recursive: true, force: true });
    }
  };
}

/** The account with an access token that has at least a minute left, refreshed and kept when it hadn't. */
export class ChatGptSession {
  #refreshing: Promise<Account> | undefined;

  constructor(
    private readonly secrets: Secrets,
    private account: Account,
    private readonly fetch: Fetch = globalThis.fetch,
    private readonly lock: RefreshLock = folderLock(),
  ) {}

  get email() {
    return this.account.email;
  }

  /** `force` refreshes even a token that looks fresh, after ChatGPT refused it. */
  async accessToken(now = Date.now(), force = false): Promise<string> {
    if (!force && this.account.expiresAt - 60_000 > now) return this.account.accessToken;
    const stale = this.account.accessToken;
    this.#refreshing ??= this.lock(() => this.#refresh(now, force ? stale : undefined)).finally(() => {
      this.#refreshing = undefined;
    });
    return (await this.#refreshing).accessToken;
  }

  async #refresh(now: number, refused: string | undefined): Promise<Account> {
    // Another Patina may have refreshed while this one waited, and the old refresh token is then used up.
    const mine = this.account.accessToken;
    const kept = await loadAccount(this.secrets).catch(() => undefined);
    // A sign-out, or a sign-in as another account, in another Patina stands. Nothing is refreshed or saved.
    if (!kept || kept.subject !== this.account.subject)
      throw new ChatGptError(
        'The ChatGPT sign-in that this conversation used has gone, perhaps signed out in another window. Sign in again with "patina chatgpt sign-in".',
        "sign_in",
      );
    this.account = kept;
    const fresh = kept.expiresAt - 60_000 > now;
    // A token that another Patina got since this one read it is newer, and is used as it is.
    if (fresh && kept.accessToken !== mine && kept.accessToken !== refused) return kept;
    if (fresh && !refused) return kept;
    let tokens: TokenReply;
    try {
      tokens = await tokenRequest(this.fetch, {
        grant_type: "refresh_token",
        client_id: this.account.clientId,
        refresh_token: this.account.refreshToken,
        resource: API_URL,
      });
    } catch (error) {
      // Only tokens that can't be used again are cleared. The registration stays, for the next sign-in.
      if (error instanceof ChatGptError && error.kind === "sign_in") {
        const latest = await loadAccount(this.secrets).catch(() => undefined);
        if (!latest || latest.refreshToken === this.account.refreshToken) await deleteLong(this.secrets, ACCOUNT);
        else {
          this.account = latest;
          return latest;
        }
      }
      throw error;
    }
    if (!tokens.access_token)
      throw new ChatGptError("OpenAI's refresh came back without a token. Try again.", "unavailable");
    // The access token, its expiry, the scopes and the rotated refresh token are replaced together.
    this.account = {
      ...this.account,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? this.account.refreshToken,
      expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
      ...(tokens.scope ? { scopes: tokens.scope.split(" ").filter(Boolean) } : {}),
      ...(tokens.id_token ? { idToken: tokens.id_token } : {}),
      savedAt: new Date().toISOString(),
    };
    await saveAccount(this.secrets, this.account);
    return this.account;
  }

  /** Marks the one-time welcome as shown for this account. True the first time, on this computer. */
  async welcome(): Promise<boolean> {
    const known = await registrations(this.secrets);
    const registration = Object.hasOwn(known, this.account.subject) ? known[this.account.subject] : undefined;
    if (registration?.welcomed) return false;
    await register(this.secrets, this.account.subject, {
      clientId: this.account.clientId,
      email: this.account.email,
      welcomed: true,
    });
    return true;
  }

  secretsInUse(): string[] {
    return [this.account.accessToken, this.account.refreshToken, this.account.idToken];
  }
}

export async function signOut(
  secrets: Secrets,
  fetch: Fetch = globalThis.fetch,
  wait: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms),
): Promise<{ signedOut: boolean; revoked: boolean; email?: string }> {
  const account = await loadAccount(secrets).catch(() => undefined);
  if (!account) {
    const had = await deleteLong(secrets, ACCOUNT);
    return { signedOut: had, revoked: false };
  }
  let revoked = false;
  try {
    const address = onIssuer((await discovery(fetch)).revocation_endpoint);
    for (let attempt = 0; address && attempt < 3 && !revoked; attempt++) {
      if (attempt) await wait(1000 * 2 ** attempt);
      try {
        const response = await fetch(address, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            token: account.refreshToken,
            token_type_hint: "refresh_token",
            client_id: account.clientId,
          }).toString(),
        });
        if (response.ok) revoked = true;
        else if (response.status < 500) break;
      } catch {}
    }
  } catch {}
  await deleteLong(secrets, ACCOUNT);
  return { signedOut: true, revoked, email: account.email };
}

export type ChatGptModelInfo = { slug: string; name: string };

/** The models this account may use, from OpenAI's own list. */
export async function listModels(
  session: ChatGptSession,
  fetch: Fetch = globalThis.fetch,
): Promise<ChatGptModelInfo[]> {
  const response = await fetch(`${API_URL}/models`, {
    headers: { authorization: `Bearer ${await session.accessToken()}` },
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw describeChatGpt(Object.assign(new Error(body), { statusCode: response.status }), session.secretsInUse());
  }
  const body = (await response.json()) as {
    models?: { slug?: string; display_name?: string; visibility?: string }[];
  };
  return (body.models ?? [])
    .filter((it) => it.visibility === "list" && typeof it.slug === "string")
    .map((it) => ({ slug: it.slug ?? "", name: it.display_name ?? it.slug ?? "" }));
}

/** Turns OpenAI's plan-usage errors into what the user can do, from OpenAI's "Errors and recovery" page. */
export function describeChatGpt(error: unknown, secrets: string[]): ChatGptError {
  if (error instanceof ChatGptError) return error;
  const last = RetryError.isInstance(error) ? error.lastError : error;
  const status =
    last && typeof last === "object" && "statusCode" in last ? Number((last as { statusCode: unknown }).statusCode) : 0;
  const text = redact(
    `${last instanceof Error ? last.message : String(last)} ${
      last && typeof last === "object" && "responseBody" in last
        ? String((last as { responseBody: unknown }).responseBody)
        : ""
    }`,
    secrets,
  ).trim();
  const said = text.slice(0, 300);
  if (/subscription_sharing_usage_limit_exceeded/.test(text))
    return new ChatGptError(
      `You've reached your ChatGPT plan's usage limit in this app for now, so Patina stopped. Manage usage: ${MANAGE_USAGE_URL}`,
      "usage_limit",
    );
  if (/subscription_sharing_usage_unavailable/.test(text))
    return new ChatGptError(
      "ChatGPT couldn't check your plan's usage just now. Try again in a little while. You're still signed in.",
      "unavailable",
    );
  if (/subscription_sharing_user_unavailable/.test(text))
    return new ChatGptError(
      "ChatGPT couldn't use your account just now. Try again in a little while. You're still signed in.",
      "unavailable",
    );
  if (/subscription_sharing_user_not_eligible/.test(text))
    return new ChatGptError(
      `ChatGPT plan usage isn't available for this account or workspace, so Patina can't use your plan. ${OTHER_WAYS}`,
      "ineligible",
    );
  if (/subscription_sharing_unsupported_capability/.test(text))
    return new ChatGptError(
      `ChatGPT plan usage doesn't support something this request used, so Patina stopped. This is a problem in Patina. Please report it. It said: ${said}`,
    );
  if (/subscription_sharing_route_not_supported/.test(text))
    return new ChatGptError(
      `ChatGPT plan usage doesn't support the way Patina asked. This is a problem in Patina. Please report it. It said: ${said}`,
    );
  if (/chatpass_v2_scope_not_authorized|chatpass_v2_invalid_authorization_context/.test(text))
    return new ChatGptError(
      `ChatGPT didn't allow this app's request. Sign out and sign back in with ChatGPT. If it happens again, ${OTHER_WAYS} It said: ${said}`,
      "ineligible",
    );
  if (status === 401 || /subscription_sharing_invalid_user/.test(text))
    return new ChatGptError(
      `ChatGPT didn't accept the sign-in (HTTP 401). Sign in again with "patina chatgpt sign-in". It said: ${said}`,
    );
  if (status === 403)
    return new ChatGptError(
      `ChatGPT refused the request (HTTP 403), which can mean that plan usage isn't allowed where you are. ${OTHER_WAYS} It said: ${said}`,
      "ineligible",
    );
  if (status === 404)
    return new ChatGptError(
      'ChatGPT doesn\'t offer that model to this account. "patina chatgpt status" lists the ones it does.',
    );
  if (status) return new ChatGptError(`ChatGPT answered HTTP ${status}. It said: ${said}`);
  return new ChatGptError(`Patina couldn't reach ChatGPT. Check your internet connection. It said: ${said}`);
}

/**
 * The model on the user's ChatGPT plan, through OpenAI's Responses API. As the flow requires, every request streams,
 * isn't stored, sends the instructions in their own field and no system message, and leaves out the settings that
 * the flow refuses, such as temperature. Nothing is retried: a usage limit means pause, not ask again.
 */
export function chatGptModel(options: {
  session: ChatGptSession;
  model: string;
  fetch?: Fetch;
  baseURL?: string;
}): Model {
  const outer = options.fetch ?? globalThis.fetch;
  const send = async (input: string | URL | Request, init: RequestInit | undefined, token: string) => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    return outer(input, { ...init, headers });
  };
  // The token is read for each request, so that a refresh in the middle of a conversation is used at once. A token
  // that ChatGPT refuses is refreshed once before the user is asked to sign in again.
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await send(input, init, await options.session.accessToken());
    if (response.status !== 401) return response;
    await response.body?.cancel();
    return send(input, init, await options.session.accessToken(Date.now(), true));
  }) as Fetch;
  const provider = createOpenAI({
    // Replaced on every request above. Given so that the SDK never reads OPENAI_API_KEY from the environment.
    apiKey: "replaced-for-each-request",
    baseURL: options.baseURL ?? API_URL,
    fetch,
  });
  return sdkModel({
    name: `chatgpt/${options.model}`,
    languageModel: provider.responses(options.model),
    describeError: (error) => describeChatGpt(error, options.session.secretsInUse()).message,
    retries: 0,
    systemAsInstructions: true,
    providerOptions: (system) => ({ openai: { store: false, instructions: system } }),
  });
}
