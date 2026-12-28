import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { memorySecrets } from "@patina/agent";
import { UsageError } from "./build.ts";
import { Cancelled, parseKeys, runKeys, terminalAsk } from "./keys.ts";

const KEY = "sk-ant-test-0123456789";

function answering(status: number) {
  const urls: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    urls.push(input instanceof Request ? input.url : input.toString());
    return new Response(JSON.stringify(status === 200 ? { data: [] } : { error: { message: "invalid x-api-key" } }), {
      status,
    });
  }) as typeof globalThis.fetch;
  return { fetch, urls };
}

async function keys(args: string[], answers: string[], status = 200, secrets = memorySecrets()) {
  let shown = "";
  const asked: { question: string; hidden: boolean }[] = [];
  const code = await runKeys(args, {
    secrets,
    ask: async (question, hidden) => {
      asked.push({ question, hidden });
      return answers.shift();
    },
    write: (text) => {
      shown += text;
    },
    fetch: answering(status).fetch,
  });
  return { code, shown, asked, secrets };
}

describe("patina keys", () => {
  test("never takes a key on the command line", () => {
    expect(() => parseKeys(["set", "anthropic", KEY])).toThrow("never given on the command line");
    expect(() => parseKeys(["set", "nobody"])).toThrow('not "nobody"');
    expect(() => parseKeys(["add", "openai"])).toThrow(UsageError);
    expect(() => parseKeys(["list", "openai"])).toThrow("takes no provider");
    expect(parseKeys(["remove", "gateway"])).toEqual({ action: "remove", provider: "gateway" });
  });

  test("set asks for the key without showing it, tests it, then keeps it", async () => {
    const { code, shown, asked, secrets } = await keys(["set", "anthropic"], [KEY]);
    expect(code).toBe(0);
    expect(asked).toEqual([{ question: "Anthropic API key: ", hidden: true }]);
    expect(shown).toContain("✓ Anthropic accepted the key. It is kept in this computer's keychain.");
    expect(shown).not.toContain(KEY);
    expect(JSON.parse(secrets.entries.get("key:anthropic") ?? "{}")).toEqual({ apiKey: KEY });
  });

  test("a key that the provider refuses isn't kept", async () => {
    const { code, shown, secrets } = await keys(["set", "openai"], [KEY], 401);
    expect(code).toBe(1);
    expect(shown).toContain("✗ OpenAI refused the key (HTTP 401)");
    expect(shown).toContain("Nothing was kept.");
    expect(secrets.entries.size).toBe(0);
  });

  test("Bedrock asks for each part, and shows only the region as it is typed", async () => {
    const { code, asked, secrets } = await keys(["set", "bedrock"], ["AKIAEXAMPLE0000", KEY, "us-east-1"]);
    expect(code).toBe(0);
    expect(asked.map((it) => it.hidden)).toEqual([true, true, false]);
    expect(Object.keys(JSON.parse(secrets.entries.get("key:bedrock") ?? "{}"))).toEqual([
      "accessKeyId",
      "secretAccessKey",
      "region",
    ]);
  });

  test("bad input and ended input keep nothing", async () => {
    expect((await keys(["set", "bedrock"], ["A", "B", "nowhere"])).shown).toContain("isn't an AWS region");
    const ended = await keys(["set", "openrouter"], []);
    expect(ended.code).toBe(1);
    expect(ended.shown).toContain("the input ended");
  });

  test("list shows which providers have a key, never the key", async () => {
    const secrets = memorySecrets({ "key:openai": JSON.stringify({ apiKey: KEY }) });
    const { shown } = await keys(["list"], [], 200, secrets);
    expect(shown).toContain("openai      ✓ key kept  OpenAI");
    expect(shown).toContain("anthropic   – no key  Anthropic");
    expect(shown).not.toContain(KEY);
  });

  test("test and remove", async () => {
    const secrets = memorySecrets({ "key:gateway": JSON.stringify({ apiKey: KEY }) });
    expect((await keys(["test", "openai"], [], 200, secrets)).shown).toContain('Add one with "patina keys set openai"');
    expect((await keys(["test", "gateway"], [], 401, secrets)).code).toBe(1);
    expect((await keys(["remove", "gateway"], [], 200, secrets)).shown).toContain("Took the Vercel AI Gateway key out");
    expect(secrets.entries.size).toBe(0);
    expect((await keys(["remove", "gateway"], [], 200, secrets)).shown).toContain("There was no Vercel AI Gateway key");
  });

  test("a key that can't list models is kept, with a warning that says so", async () => {
    const { code, shown, secrets } = await keys(["set", "anthropic"], [KEY], 403);
    expect(code).toBe(0);
    expect(shown).toContain("! Warning: It wouldn't list models with this key (HTTP 403)");
    expect(secrets.entries.has("key:anthropic")).toBe(true);
  });

  test("at a terminal, a hidden key ignores arrow keys, takes back a deleted letter, and keeps what was pasted after it", async () => {
    const stream = new PassThrough();
    let raw = false;
    const input = Object.assign(stream, {
      isTTY: true,
      get isRaw() {
        return raw;
      },
      setRawMode(on: boolean) {
        raw = on;
        return stream;
      },
    }) as unknown as NodeJS.ReadStream;
    let shown = "";
    const output = {
      write: (text: string) => {
        shown += text;
        return true;
      },
    } as unknown as NodeJS.WriteStream;
    const ask = terminalAsk(input, output);
    const first = ask("id: ", true);
    stream.write("AKIA\u001b[Dx\u007fEXAMPLE\rsecret\r");
    expect(await first).toBe("AKIAEXAMPLE");
    expect(raw).toBe(false);
    expect(await ask("secret: ", true)).toBe("secret");
    expect(shown).not.toContain("AKIA");
    // An arrow key that arrives in two reads is still dropped whole.
    const split = ask("split: ", true);
    stream.write("x\u001b");
    await Bun.sleep(5);
    stream.write("[Ay\r");
    expect(await split).toBe("xy");
    const third = ask("again: ", true);
    stream.write("ab\u0003");
    await expect(third).rejects.toBeInstanceOf(Cancelled);
    expect(raw).toBe(false);
  });

  test("piped answers are read a line at a time, so a key can come from another command", async () => {
    const input = new PassThrough() as unknown as NodeJS.ReadStream;
    const output = new PassThrough() as unknown as NodeJS.WriteStream;
    const ask = terminalAsk(input, output);
    (input as unknown as PassThrough).end("AKIAEXAMPLE0000\nsecret-value\r\nus-east-1");
    expect(await ask("id: ", true)).toBe("AKIAEXAMPLE0000");
    expect(await ask("secret: ", true)).toBe("secret-value");
    expect(await ask("region: ", false)).toBe("us-east-1");
    expect(await ask("more: ", false)).toBeUndefined();
  });
});
