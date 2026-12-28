// Picking the model in the terminal app (#172): the list the core gives it, what a pick opens, and what is remembered.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { PassThrough } from "node:stream";
import type { CatalogueGroup, Model, Secrets } from "@patina/agent";
import { memorySecrets } from "@patina/agent";
import type { AppOptions } from "@patina/tui";
import { type ChatDeps, type ChatOptions, modelChoices, runChat } from "./chat.ts";

let project: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-models-"));
});
afterEach(() => rm(project, { recursive: true, force: true }));

const groups: CatalogueGroup[] = [
  { provider: "local", label: "Local model", ready: true, models: [{ model: "qwen3" }] },
  {
    provider: "anthropic",
    label: "Anthropic",
    ready: true,
    models: [{ model: "claude-sonnet-5-6", price: { input: 2, output: 10 } }, { model: "claude-new" }],
  },
  {
    provider: "openai",
    label: "OpenAI",
    ready: false,
    models: [{ model: "gpt-6.2-sol", price: { input: 2, output: 10 } }],
    problem: 'There\'s no OpenAI key yet. Add one with "patina keys set openai".',
  },
  { provider: "chatgpt", label: "ChatGPT plan", ready: true, models: [{ model: "gpt-6.2-sol" }] },
];

describe("the list of models", () => {
  test("gives each model its provider, its price or what it costs, and what it opens", () => {
    const listed = modelChoices(groups, undefined);
    expect(listed.map((it) => it.choice)).toEqual([
      { id: "local:qwen3", provider: "Local model", model: "qwen3", detail: "free to use" },
      {
        id: "anthropic:claude-sonnet-5-6",
        provider: "Anthropic",
        model: "claude-sonnet-5-6",
        detail: "$2 in, $10 out per million tokens",
      },
      { id: "anthropic:claude-new", provider: "Anthropic", model: "claude-new", detail: "price unknown to Patina" },
      {
        id: "openai:",
        provider: "OpenAI",
        model: "",
        detail: "",
        unavailable: 'There\'s no OpenAI key yet. Add one with "patina keys set openai".',
      },
      {
        id: "openai:gpt-6.2-sol",
        provider: "OpenAI",
        model: "gpt-6.2-sol",
        detail: "$2 in, $10 out per million tokens",
        unavailable: 'There\'s no OpenAI key yet. Add one with "patina keys set openai".',
      },
      {
        id: "chatgpt:gpt-6.2-sol",
        provider: "ChatGPT plan",
        model: "gpt-6.2-sol",
        detail: "counts against your ChatGPT plan",
      },
    ]);
    // A model that can't be used opens nothing.
    expect(listed.filter((it) => it.picked).map((it) => it.choice.id)).toEqual([
      "local:qwen3",
      "anthropic:claude-sonnet-5-6",
      "anthropic:claude-new",
      "chatgpt:gpt-6.2-sol",
    ]);
  });

  test("with --max-cost, only models whose cost Patina can tell can be picked", () => {
    const listed = modelChoices(groups, 2);
    const open = listed.filter((it) => it.picked).map((it) => it.choice.id);
    expect(open).toEqual(["anthropic:claude-sonnet-5-6"]);
    expect(listed.find((it) => it.choice.id === "local:qwen3")?.choice.unavailable).toContain("--max-cost");
    expect(listed.find((it) => it.choice.id === "anthropic:claude-new")?.choice.unavailable).toBe(
      "Patina doesn't know the price of claude-new, so it can't keep to --max-cost.",
    );
  });
});

const model = (name: string): Model => ({
  name,
  async generate() {
    return { text: "", toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } };
  },
});

/** Runs "patina chat" with the app replaced by a stand-in that hands over what it was given. */
async function inApp(
  args: string[],
  secrets: Secrets = memorySecrets(),
  interactive = true,
  /** What the person does while the app is open, when the conversation's store is open too. */
  during?: (chat: NonNullable<AppOptions["chat"]>) => Promise<void>,
  coreFails = false,
) {
  let given: AppOptions | undefined;
  const opened: Pick<ChatOptions, "provider" | "model">[] = [];
  const deps: ChatDeps = {
    open: () => createInterface({ input: new PassThrough(), terminal: false }),
    write: () => {},
    model: async (options) => {
      opened.push({ provider: options.provider, model: options.model });
      if (options.model === "broken") throw new Error("That model is gone.");
      return { model: model(options.model ?? "") };
    },
    core: () => {
      if (coreFails) throw new Error("The project can't be read.");
      return {} as ReturnType<ChatDeps["core"]>;
    },
    interactive,
    app: async (options) => {
      given = options;
      if (during && options.chat) await during(options.chat);
    },
    secrets: () => secrets,
    catalogue: async () => groups,
  };
  const code = await runChat([...args, "--project", project], deps);
  return { code, chat: given?.chat, opened, secrets };
}

describe("patina chat without --model", () => {
  test("opens the app with no model, and a list to pick one from", async () => {
    const { code, chat, opened } = await inApp([]);
    expect(code).toBe(0);
    expect(chat?.model).toBeUndefined();
    expect(chat?.intro).toContain("Choose a model to start, with Ctrl+O or /model.");
    expect(opened).toEqual([]);
    const choices = (await chat?.models?.()) ?? [];
    expect(choices.map((it) => it.id)).toContain("anthropic:claude-sonnet-5-6");
  });

  test("a pick opens that model, says where messages go, and is remembered on this computer", async () => {
    const secrets = memorySecrets();
    let used: { model: string; intro: string } | undefined;
    const first = await inApp([], secrets, true, async (chat) => {
      await chat.models?.();
      used = await chat.useModel?.("anthropic:claude-sonnet-5-6");
      // Remembered only once a conversation has started with it.
      expect(await secrets.get("chat:last-model")).toBeUndefined();
      await (await chat.open(undefined, () => {})).close();
    });
    expect(used?.model).toBe("claude-sonnet-5-6");
    expect(used?.intro).toContain("go to Anthropic, under your own account with them");
    expect(first.opened).toEqual([{ provider: "anthropic", model: "claude-sonnet-5-6" }]);
    // The next conversation starts with it.
    const second = await inApp([], secrets);
    expect(second.chat?.model).toBe("claude-sonnet-5-6");
    expect(second.opened).toEqual([{ provider: "anthropic", model: "claude-sonnet-5-6" }]);
  });

  test("a model that can't be used, or isn't in the list, opens nothing", async () => {
    const { chat, opened } = await inApp([]);
    await chat?.models?.();
    await expect(chat?.useModel?.("openai:gpt-6.2-sol") ?? Promise.resolve()).rejects.toThrow("no OpenAI key");
    await expect(chat?.useModel?.("local:../../etc") ?? Promise.resolve()).rejects.toThrow("isn't in the list");
    expect(opened).toEqual([]);
  });

  test("a provider named on the command line wins over the model picked last", async () => {
    const secrets = memorySecrets();
    await secrets.set("chat:last-model", JSON.stringify({ provider: "anthropic", model: "claude-sonnet-5-6" }));
    const { chat, opened } = await inApp(["--provider", "openai"], secrets);
    expect(chat?.model).toBeUndefined();
    expect(opened).toEqual([]);
  });

  test("the model picked last is left out when --max-cost can't be kept with it", async () => {
    const secrets = memorySecrets();
    await secrets.set("chat:last-model", JSON.stringify({ provider: "local", model: "qwen3" }));
    const { chat } = await inApp(["--max-cost", "1", "--provider", "anthropic"], secrets);
    expect(chat?.model).toBeUndefined();
  });

  test("says when the model picked last can't be opened, and offers the list", async () => {
    const secrets = memorySecrets();
    await secrets.set("chat:last-model", JSON.stringify({ provider: "local", model: "broken" }));
    const { chat } = await inApp([], secrets);
    expect(chat?.model).toBeUndefined();
    expect(chat?.intro).toContain("Patina couldn't open broken, the model you picked last. That model is gone.");
  });

  test.each([
    "not json",
    JSON.stringify({ provider: "evil", model: "qwen3" }),
    JSON.stringify({ provider: "local", model: "a model\u001b[2J" }),
    JSON.stringify({ provider: "local" }),
  ])("ignores a remembered model that isn't plainly one: %s", async (saved) => {
    const secrets = memorySecrets();
    await secrets.set("chat:last-model", saved);
    const { chat, opened } = await inApp([], secrets);
    expect(chat?.model).toBeUndefined();
    expect(opened).toEqual([]);
  });

  test("still needs --model with lines of text, where there is no list", async () => {
    await expect(inApp(["--plain"])).rejects.toThrow("Name the model to use");
    await expect(inApp([], memorySecrets(), false)).rejects.toThrow("Name the model to use");
  });

  test("a conversation can't start before a model is picked", async () => {
    const { chat } = await inApp([]);
    expect(() => chat?.open(undefined, () => {})).toThrow("Choose a model first");
  });
});

describe("what was named on the command line", () => {
  const lastAnthropic = async () => {
    const secrets = memorySecrets();
    await secrets.set("chat:last-model", JSON.stringify({ provider: "anthropic", model: "claude-sonnet-5-6" }));
    return secrets;
  };

  test.each([[["--url", "http://gpu-box:11434/v1"]], [["--provider", "local"]], [["--provider", "openai"]]])(
    "wins over the model picked last: %j",
    async (args) => {
      const { chat, opened } = await inApp(args, await lastAnthropic());
      expect(chat?.model).toBeUndefined();
      expect(opened).toEqual([]);
    },
  );

  test("the model picked last is used when its own provider is named", async () => {
    const { chat } = await inApp(["--provider", "anthropic"], await lastAnthropic());
    expect(chat?.model).toBe("claude-sonnet-5-6");
  });

  test("a named provider's models come first in the list", async () => {
    const { chat } = await inApp(["--provider", "anthropic"]);
    const choices = (await chat?.models?.()) ?? [];
    expect(choices[0]?.provider).toBe("Anthropic");
  });

  test("a model whose conversation can't start is neither used nor remembered", async () => {
    const secrets = memorySecrets();
    await inApp(
      [],
      secrets,
      true,
      async (chat) => {
        await chat.models?.();
        await chat.useModel?.("local:qwen3");
        await expect(Promise.resolve().then(() => chat.open(undefined, () => {}))).rejects.toThrow("can't be read");
        // Nothing became the model in use, so there is still none to start with.
        await expect(Promise.resolve().then(() => chat.open(undefined, () => {}))).rejects.toThrow(
          "Choose a model first",
        );
        expect(chat.spent?.({ inputTokens: 1, outputTokens: 1 }, false)).toBe("2 tokens");
      },
      true,
    );
    expect(await secrets.get("chat:last-model")).toBeUndefined();
  });
});
