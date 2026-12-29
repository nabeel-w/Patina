// Where Patina keeps keys and sign-in tokens: the system keychain, and nowhere else (#35, docs/architecture.md).
// Keychain on macOS, Credential Manager on Windows and the Secret Service on Linux, through Bun's own secrets API.
// There is no plain-file fallback. When the keychain can't be used, Patina says so and keeps nothing.
import { secrets as bunSecrets } from "bun";

/** Patina's entries in the keychain all use this service name. */
export const KEYCHAIN_SERVICE = "dev.patina";

export interface Secrets {
  get(name: string): Promise<string | undefined>;
  set(name: string, value: string): Promise<void>;
  /** True when there was something to delete. */
  delete(name: string): Promise<boolean>;
}

export class KeychainError extends Error {}

function unusable(error: unknown): KeychainError {
  const why = error instanceof Error ? error.message : String(error);
  // macOS asks before a program reads an entry that another one made, such as an older Patina. -128 is a "no" to that.
  if (process.platform === "darwin" && /-128\b/.test(why))
    return new KeychainError(
      `macOS asked whether Patina may use its own entries in your keychain, and the question was closed. Try again, enter your Mac password and choose "Always Allow". It can ask more than once.`,
    );
  const linux =
    process.platform === "linux"
      ? " On Linux, Patina needs libsecret and a running Secret Service, such as GNOME Keyring or KWallet."
      : "";
  return new KeychainError(
    `Patina couldn't use this computer's keychain.${linux} Patina never keeps keys in a plain file instead. The keychain said: ${why}`,
  );
}

/** The system keychain. Every failure becomes a KeychainError that says what to do next. */
export function keychain(store: typeof bunSecrets = bunSecrets): Secrets {
  const call = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      throw unusable(error);
    }
  };
  return {
    get: (name) => call(async () => (await store.get({ service: KEYCHAIN_SERVICE, name })) ?? undefined),
    set: (name, value) => call(() => store.set({ service: KEYCHAIN_SERVICE, name, value })),
    delete: (name) => call(() => store.delete({ service: KEYCHAIN_SERVICE, name })),
  };
}

/** Kept in memory only, for tests. */
export function memorySecrets(start: Record<string, string> = {}): Secrets & { entries: Map<string, string> } {
  const entries = new Map(Object.entries(start));
  return {
    entries,
    get: async (name) => entries.get(name),
    set: async (name, value) => {
      entries.set(name, value);
    },
    delete: async (name) => entries.delete(name),
  };
}

/**
 * Windows Credential Manager holds about 2.5 KB in one entry, so a long value, such as a set of sign-in tokens, is
 * kept in parts: "name" holds how many, and "name#1" onwards hold the parts.
 */
const PART = 1000;

export async function setLong(secrets: Secrets, name: string, value: string): Promise<void> {
  const parts = Math.max(1, Math.ceil(value.length / PART));
  for (let index = 0; index < parts; index++)
    await secrets.set(`${name}#${index + 1}`, value.slice(index * PART, (index + 1) * PART));
  const before = Number((await secrets.get(name)) ?? 0);
  await secrets.set(name, String(parts));
  for (let index = parts + 1; index <= before; index++) await secrets.delete(`${name}#${index}`);
}

export async function getLong(secrets: Secrets, name: string): Promise<string | undefined> {
  const count = Number(await secrets.get(name));
  if (!Number.isInteger(count) || count < 1 || count > 100) return undefined;
  const parts: string[] = [];
  for (let index = 1; index <= count; index++) {
    const part = await secrets.get(`${name}#${index}`);
    if (part === undefined) return undefined;
    parts.push(part);
  }
  return parts.join("");
}

export async function deleteLong(secrets: Secrets, name: string): Promise<boolean> {
  const count = Number((await secrets.get(name)) ?? 0);
  for (let index = 1; index <= Math.min(count, 100); index++) await secrets.delete(`${name}#${index}`);
  return secrets.delete(name);
}

/** Takes every secret out of a message, in case a provider's error repeats part of what it was sent. */
export function redact(text: string, values: Iterable<string>): string {
  let result = text;
  for (const value of values) if (value.length >= 8) result = result.split(value).join("[hidden]");
  return result;
}
