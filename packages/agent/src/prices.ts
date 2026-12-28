// List prices for estimating what a conversation costs (#35). They change, so each comes with where and when it was
// read. A model that isn't here has no estimate, and a cost limit is refused for it rather than guessed.
import type { Usage } from "./model.ts";

/** US dollars per million tokens. Above `over.inputTokens` input tokens, the whole request costs the `over` rates. */
export type Price = {
  input: number;
  output: number;
  over?: { inputTokens: number; input: number; output: number };
};

/** Read from https://platform.claude.com/docs/en/about-claude/pricing on 28 December 2026. Standard rates only. */
const ANTHROPIC: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, output: 40 },
  "claude-opus-5-6": { input: 4, output: 20 },
  "claude-sonnet-5-6": { input: 2, output: 10 },
  // "Prompts over 100,000 tokens" pay the higher rate for the whole request.
  "claude-haiku-5-5": { input: 0.1, output: 0.5, over: { inputTokens: 100_000, input: 0.5, output: 2.5 } },
};

/**
 * Read from https://developers.openai.com/api/docs/pricing on 28 December 2026. Standard rates. Long rates apply to
 * the whole request above 272,000 input tokens.
 */
const LONG = 272_000;
const OPENAI: Record<string, Price> = {
  "gpt-6.3-astra": { input: 8, output: 40, over: { inputTokens: LONG, input: 16, output: 60 } },
  "gpt-6.2-sol": { input: 2, output: 10, over: { inputTokens: LONG, input: 4, output: 15 } },
  "gpt-6.1-terra": { input: 1, output: 5, over: { inputTokens: LONG, input: 2, output: 7.5 } },
  "gpt-6-luna": { input: 0.1, output: 0.5, over: { inputTokens: LONG, input: 0.2, output: 0.75 } },
};

export const PRICES_READ_ON = "28 December 2026";

/** The models whose prices Patina knows, for the list to pick a model from (#172). */
export function knownModels(provider: string): string[] {
  if (provider === "anthropic") return Object.keys(ANTHROPIC);
  if (provider === "openai") return Object.keys(OPENAI);
  if (provider === "gateway")
    return [
      ...Object.keys(ANTHROPIC).map((it) => `anthropic/${it}`),
      ...Object.keys(OPENAI).map((it) => `openai/${it}`),
    ];
  return [];
}

const own = (table: Record<string, Price>, id: string) => (Object.hasOwn(table, id) ? table[id] : undefined);

/**
 * The list price of a model, or undefined when Patina doesn't know it. Vercel AI Gateway names models as
 * "anthropic/claude-sonnet-5-6", and charges the providers' own list prices.
 */
export function priceOf(provider: string, model: string): Price | undefined {
  if (provider === "anthropic") return own(ANTHROPIC, model);
  if (provider === "openai") return own(OPENAI, model);
  if (provider === "gateway") {
    const [maker, id, ...rest] = model.split("/");
    if (rest.length || !id) return undefined;
    if (maker === "anthropic") return own(ANTHROPIC, id);
    if (maker === "openai") return own(OPENAI, id);
  }
  return undefined;
}

/** What one reply cost at a list price, in US dollars. Cached input counts at the full rate, so this errs high. */
export function costAt(price: Price, usage: Usage): number {
  const rates = price.over && usage.inputTokens > price.over.inputTokens ? price.over : price;
  return (usage.inputTokens * rates.input + usage.outputTokens * rates.output) / 1_000_000;
}

/** Dollars as people read them: to the cent, and to a tenth of a cent below a dollar. */
export function dollars(amount: number): string {
  return `$${amount.toFixed(amount < 1 ? 3 : 2)}`;
}
