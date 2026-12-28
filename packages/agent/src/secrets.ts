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

/** Takes every secret out of a message, in case a provider's error repeats part of what it was sent. */
export function redact(text: string, values: Iterable<string>): string {
  let result = text;
  for (const value of values) if (value.length >= 8) result = result.split(value).join("[hidden]");
  return result;
}
