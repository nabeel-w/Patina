// "patina keys" (#35): keeps the user's own API keys in this computer's keychain, tests them, and takes them away.
// A key is typed without being shown, tested before it is kept, and never printed, logged or written to a file.
import { parseArgs } from "node:util";
import {
  type Credentials,
  isProvider,
  keychain,
  keyName,
  loadCredentials,
  PROVIDER_NAMES,
  PROVIDERS,
  type ProviderName,
  type Secrets,
  saveCredentials,
  testConnection,
  validate,
} from "@patina/agent";
import { printable, UsageError } from "./build.ts";

export const KEYS_USAGE = `       patina keys set <provider>      Test an API key, then keep it in this computer's keychain
       patina keys test <provider>     Check that a kept key still works
       patina keys list                Show which providers have a key, never the key itself
       patina keys remove <provider>   Take a key out of the keychain
                                       Providers: ${PROVIDER_NAMES.join(", ")}`;

export const isKeysCommand = (name: string | undefined) => name === "keys";

/** Asks for one value. `hidden` values aren't shown as they are typed. Undefined when the input ended. */
export type Ask = (question: string, hidden: boolean) => Promise<string | undefined>;

export type KeysDeps = {
  secrets: Secrets;
  ask: Ask;
  write: (text: string) => void;
  fetch?: typeof globalThis.fetch;
};

export function parseKeys(args: string[]): { action: "set" | "test" | "list" | "remove"; provider?: ProviderName } {
  let positionals: string[];
  try {
    ({ positionals } = parseArgs({ args, allowPositionals: true, options: {} }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const [action, provider, ...rest] = positionals;
  if (action !== "set" && action !== "test" && action !== "list" && action !== "remove")
    throw new UsageError(`"patina keys" takes set, test, list or remove, not "${action ?? ""}".`);
  if (action === "list") {
    if (provider !== undefined) throw new UsageError('"patina keys list" takes no provider.');
    return { action };
  }
  if (!isProvider(provider))
    throw new UsageError(
      `Name the provider, one of ${PROVIDER_NAMES.join(", ")}${provider === undefined ? "" : `, not "${provider}"`}.`,
    );
  if (rest.length)
    throw new UsageError(
      `"patina keys ${action}" takes only the provider. A key is never given on the command line, where others could see it.`,
    );
  return { action, provider };
}

export async function runKeys(args: string[], deps?: Partial<KeysDeps>): Promise<number> {
  const { action, provider } = parseKeys(args);
  const options: KeysDeps = {
    secrets: deps?.secrets ?? keychain(),
    ask: deps?.ask ?? terminalAsk(),
    write: deps?.write ?? ((text) => process.stdout.write(text)),
    ...(deps?.fetch ? { fetch: deps.fetch } : {}),
  };
  const say = (line: string) => options.write(`${line}\n`);
  try {
    if (action === "list") {
      for (const name of PROVIDER_NAMES) {
        const kept = (await options.secrets.get(keyName(name))) !== undefined;
        say(`${name.padEnd(11)} ${kept ? "✓ key kept" : "– no key"}  ${PROVIDERS[name].label}`);
      }
      return 0;
    }
    if (!provider) return 2;
    const { label } = PROVIDERS[provider];
    if (action === "remove") {
      say(
        (await options.secrets.delete(keyName(provider)))
          ? `Took the ${label} key out of this computer's keychain.`
          : `There was no ${label} key in the keychain.`,
      );
      return 0;
    }
    if (action === "test") {
      const credentials = await loadCredentials(options.secrets, provider);
      if (!credentials) {
        say(`✗ There's no ${label} key yet. Add one with "patina keys set ${provider}".`);
        return 1;
      }
      return report(say, await testConnection(provider, credentials, options.fetch));
    }
    const credentials: Credentials = {};
    for (const field of PROVIDERS[provider].fields) {
      const value = (await options.ask(`${label} ${field.label}: `, field.secret))?.trim();
      if (value === undefined) {
        say("Nothing was kept, because the input ended.");
        return 1;
      }
      credentials[field.name] = value;
    }
    const problem = validate(provider, credentials);
    if (problem) {
      say(`✗ ${problem} Nothing was kept.`);
      return 1;
    }
    say(`Testing the key with ${label}…`);
    const tested = await testConnection(provider, credentials, options.fetch);
    if (!tested.ok) {
      report(say, tested);
      say("Nothing was kept.");
      return 1;
    }
    await saveCredentials(options.secrets, provider, credentials);
    say(`✓ ${tested.detail} It is kept in this computer's keychain.`);
    return 0;
  } catch (error) {
    say(`✗ ${printable(error instanceof Error ? error.message : String(error))}`);
    return 1;
  }
}

function report(say: (line: string) => void, tested: Awaited<ReturnType<typeof testConnection>>): number {
  if (tested.ok) {
    say(`✓ ${tested.detail}`);
    return 0;
  }
  say(`✗ ${printable(tested.message)}`);
  return 1;
}

/**
 * Reads answers from the terminal. A hidden answer is read with the terminal's echo off, so the key never shows on
 * screen. Piped input is read a line at a time, so that a key can come from a password manager's command.
 */
export function terminalAsk(
  input: NodeJS.ReadStream = process.stdin,
  output: NodeJS.WriteStream = process.stderr,
): Ask {
  const lines: string[] = [];
  let buffered = "";
  let ended = false;
  let waiting: (() => void) | undefined;
  const onData = (chunk: Buffer | string) => {
    buffered += chunk.toString();
    const parts = buffered.split(/\r?\n/);
    buffered = parts.pop() ?? "";
    lines.push(...parts);
    waiting?.();
  };
  const onEnd = () => {
    ended = true;
    if (buffered) lines.push(buffered);
    buffered = "";
    waiting?.();
  };
  return async (question, hidden) => {
    output.write(question);
    if (input.isTTY && hidden) return readHidden(input, output);
    if (!input.listenerCount("data")) {
      input.on("data", onData);
      input.once("end", onEnd);
    }
    input.resume();
    while (!lines.length && !ended) await new Promise<void>((done) => (waiting = done));
    waiting = undefined;
    const line = lines.shift();
    if (!lines.length) input.pause();
    if (hidden && line !== undefined) output.write("\n");
    return line;
  };
}

function readHidden(input: NodeJS.ReadStream, output: NodeJS.WriteStream): Promise<string | undefined> {
  return new Promise((done) => {
    let typed = "";
    input.setRawMode(true);
    input.resume();
    const finish = (value: string | undefined) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      done(value);
    };
    const onData = (chunk: Buffer) => {
      for (const character of chunk.toString()) {
        if (character === "\r" || character === "\n") return finish(typed);
        // Ctrl-C and Ctrl-D end without keeping anything.
        if (character === "\u0003" || character === "\u0004") return finish(undefined);
        if (character === "\u007f" || character === "\b") typed = typed.slice(0, -1);
        else if (character >= " ") typed += character;
      }
    };
    input.on("data", onData);
  });
}
