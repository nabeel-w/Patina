// "patina chatgpt" (#34): "Continue with ChatGPT", so that Patina's own agent can use the user's ChatGPT plan.
// The sign-in happens in the user's own browser. The tokens stay in the system keychain and are never shown.
import { parseArgs } from "node:util";
import {
  ChatGptError,
  ChatGptSession,
  keychain,
  listChatGptModels,
  loadChatGptAccount,
  MANAGE_USAGE_URL,
  type Secrets,
  signInToChatGpt,
  signOutOfChatGpt,
  WELCOME,
} from "@patina/agent";
import { printable, UsageError } from "./build.ts";

export const CHATGPT_USAGE = `       patina chatgpt sign-in [--new-account]
                                       Continue with ChatGPT, so that Patina's own agent can use your ChatGPT plan
       patina chatgpt status           Show the account, and the models it may use
       patina chatgpt sign-out         Sign out, and revoke the sign-in at OpenAI`;

export const isChatGptCommand = (name: string | undefined) => name === "chatgpt";

/** Opens an address in the user's browser, with no shell in between. False when it couldn't. */
export async function openInBrowser(url: string): Promise<boolean> {
  const command =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  try {
    const child = Bun.spawn(command, { stdout: "ignore", stderr: "ignore", stdin: "ignore" });
    return (await child.exited) === 0;
  } catch {
    return false;
  }
}

export type ChatGptDeps = {
  secrets: Secrets;
  write: (text: string) => void;
  openBrowser: (url: string) => Promise<boolean>;
  fetch?: typeof globalThis.fetch;
};

export async function runChatGpt(args: string[], deps?: Partial<ChatGptDeps>): Promise<number> {
  let positionals: string[];
  let newAccount: boolean;
  try {
    const parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { "new-account": { type: "boolean", default: false } },
    });
    positionals = parsed.positionals;
    newAccount = parsed.values["new-account"];
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const [action, ...rest] = positionals;
  if ((action !== "sign-in" && action !== "sign-out" && action !== "status") || rest.length)
    throw new UsageError(`"patina chatgpt" takes sign-in, status or sign-out, not "${positionals.join(" ")}".`);
  if (newAccount && action !== "sign-in") throw new UsageError("--new-account goes with sign-in.");
  const options: ChatGptDeps = {
    secrets: deps?.secrets ?? keychain(),
    write: deps?.write ?? ((text) => process.stdout.write(text)),
    openBrowser: deps?.openBrowser ?? openInBrowser,
    ...(deps?.fetch ? { fetch: deps.fetch } : {}),
  };
  const say = (line: string) => options.write(`${line}\n`);
  try {
    if (action === "sign-in") {
      const stop = new AbortController();
      const cancel = () => stop.abort();
      process.once("SIGINT", cancel);
      try {
        const account = await signInToChatGpt({
          secrets: options.secrets,
          openBrowser: options.openBrowser,
          say,
          signal: stop.signal,
          newAccount,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        });
        say(`✓ Signed in to ChatGPT as ${printable(account.email)}. The sign-in is kept in this computer's keychain.`);
        const session = new ChatGptSession(options.secrets, account, options.fetch);
        if (await session.welcome()) say(`\n${WELCOME}\n`);
        say(
          'Start a conversation with "patina chat --provider chatgpt --model <name>". "patina chatgpt status" lists the models.',
        );
      } finally {
        process.off("SIGINT", cancel);
      }
      return 0;
    }
    if (action === "sign-out") {
      const result = await signOutOfChatGpt(options.secrets, options.fetch);
      if (!result.signedOut) say("You weren't signed in to ChatGPT here.");
      else if (result.revoked)
        say(
          `✓ Signed out of ChatGPT${result.email ? ` as ${printable(result.email)}` : ""}, and revoked the sign-in at OpenAI.`,
        );
      else
        say(
          "! Signed out of ChatGPT on this computer, but OpenAI didn't confirm that it revoked the sign-in. You can check your ChatGPT settings.",
        );
      return 0;
    }
    const account = await loadChatGptAccount(options.secrets);
    if (!account) {
      say('– Not signed in to ChatGPT. Sign in with "patina chatgpt sign-in".');
      return 1;
    }
    say(`✓ Signed in to ChatGPT as ${printable(account.email)}. Using ChatGPT plan. Manage usage: ${MANAGE_USAGE_URL}`);
    const models = await listChatGptModels(new ChatGptSession(options.secrets, account, options.fetch), options.fetch);
    say(models.length ? "Models this account may use:" : "This account has no models for this app.");
    for (const model of models) say(`  ${printable(model.slug)}  ${printable(model.name)}`);
    return 0;
  } catch (error) {
    say(`✗ ${printable(error instanceof Error ? error.message : String(error))}`);
    return error instanceof ChatGptError && error.kind === "ineligible" ? 3 : 1;
  }
}
