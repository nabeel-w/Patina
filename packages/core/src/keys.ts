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
    if (tested.warning) say(`! Warning: ${tested.warning}`);
    return 0;
  } catch (error) {
    say(`✗ ${printable(error instanceof Error ? error.message : String(error))}`);
    return 1;
  }
}

function report(say: (line: string) => void, tested: Awaited<ReturnType<typeof testConnection>>): number {
  if (tested.ok) {
    say(`✓ ${tested.detail}`);
    if (tested.warning) say(`! Warning: ${tested.warning}`);
    return 0;
  }
  say(`✗ ${printable(tested.message)}`);
  return 1;
}

/** How long an escape sequence at the start of the text is: ESC [ … final letter, ESC O and one more, or ESC and one. */
function escapeLength(text: string): number {
  if (text[1] === "[") {
    for (let index = 2; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code >= 0x40 && code <= 0x7e) return index + 1;
    }
    return text.length;
  }
  if (text[1] === "O") return Math.min(3, text.length);
  return Math.min(2, text.length);
}

/** Whether the escape sequence at the start of the text has all arrived, as a terminal may send it in two reads. */
function escapeComplete(text: string): boolean {
  if (text.length < 2) return false;
  if (text[1] === "O") return text.length >= 3;
  if (text[1] !== "[") return true;
  for (let index = 2; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 0x40 && code <= 0x7e) return true;
  }
  return false;
}

/** Ctrl-C at a question. Nothing is kept. */
export class Cancelled extends Error {
  constructor() {
    super("Stopped, as you asked. Nothing was kept.");
  }
}

/**
 * Reads answers from the terminal. A hidden answer is read with the terminal's echo off, so the key never shows on
 * screen. Piped input is read a line at a time, so that a key can come from a password manager's command. Text
 * pasted with line breaks in it answers the next questions in turn.
 */
export function terminalAsk(
  input: NodeJS.ReadStream = process.stdin,
  output: NodeJS.WriteStream = process.stderr,
): Ask {
  let buffered = "";
  let ended = false;
  let wake: (() => void) | undefined;
  const onData = (chunk: Buffer | string) => {
    buffered += chunk.toString();
    wake?.();
  };
  const onEnd = () => {
    ended = true;
    wake?.();
  };
  const restore = () => {
    if (input.isTTY) input.setRawMode(false);
  };
  return async (question, hidden) => {
    output.write(question);
    const raw = Boolean(input.isTTY && hidden);
    if (!input.listenerCount("data")) {
      input.on("data", onData);
      input.once("end", onEnd);
    }
    if (raw) {
      input.setRawMode(true);
      // A raw terminal must be put back however the process ends.
      process.once("exit", restore);
    }
    input.resume();
    try {
      let typed = "";
      for (;;) {
        // In a raw terminal, keys arrive one by one and are handled here. Piped text is taken a line at a time.
        while (buffered) {
          const character = buffered[0] ?? "";
          if (raw && character === "\u001b") {
            // The rest of the sequence may still be on its way.
            if (!escapeComplete(buffered) && !ended) break;
            // An escape sequence, such as an arrow key, is a key press, not part of the answer.
            buffered = buffered.slice(escapeLength(buffered));
            continue;
          }
          buffered = buffered.slice(character.length);
          if (character === "\n" || character === "\r") {
            if (character === "\r" && buffered.startsWith("\n")) buffered = buffered.slice(1);
            if (hidden) output.write("\n");
            return typed;
          }
          if (raw && (character === "\u0003" || character === "\u0004")) {
            output.write("\n");
            if (character === "\u0003") throw new Cancelled();
            return undefined;
          }
          if (raw && (character === "\u007f" || character === "\b")) typed = typed.slice(0, -1);
          else if (!raw || character >= " ") typed += character;
        }
        if (ended) {
          if (hidden && typed) output.write("\n");
          return typed || undefined;
        }
        await new Promise<void>((done) => (wake = done));
        wake = undefined;
      }
    } finally {
      if (raw) {
        restore();
        process.off("exit", restore);
      }
      input.pause();
    }
  };
}
