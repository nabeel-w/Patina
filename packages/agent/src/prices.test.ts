import { describe, expect, test } from "bun:test";
import { costAt, dollars, type Price, priceOf } from "./prices.ts";

const known = (provider: string, model: string): Price => {
  const price = priceOf(provider, model);
  if (!price) throw new Error(`No price for ${provider} ${model}`);
  return price;
};

describe("prices", () => {
  // Known answers worked by hand from the providers' pages, read on 28 December 2026.
  test("a Sonnet 5.6 reply of 10,000 tokens in and 2,000 out costs $0.04", () => {
    // 10,000 × $2 / 1M + 2,000 × $10 / 1M = $0.02 + $0.02.
    expect(costAt(known("anthropic", "claude-sonnet-5-6"), { inputTokens: 10_000, outputTokens: 2_000 })).toBeCloseTo(
      0.04,
      10,
    );
  });

  test("a long request pays the higher rate on every token", () => {
    const haiku = known("anthropic", "claude-haiku-5-5");
    // At exactly 100,000 input tokens the lower rate holds: 100,000 × 0.1 / 1M + 1,000 × 0.5 / 1M.
    expect(costAt(haiku, { inputTokens: 100_000, outputTokens: 1_000 })).toBeCloseTo(0.0105, 10);
    // One more token and the whole request is at $0.50 and $2.50: 100,001 × 0.5 / 1M + 1,000 × 2.5 / 1M.
    expect(costAt(haiku, { inputTokens: 100_001, outputTokens: 1_000 })).toBeCloseTo(0.0525005, 10);
    // 300,000 × $4 / 1M, the long rate.
    expect(costAt(known("openai", "gpt-6.2-sol"), { inputTokens: 300_000, outputTokens: 0 })).toBeCloseTo(1.2, 10);
  });

  test("the gateway's names find the same prices, and anything unknown has none", () => {
    expect(priceOf("gateway", "anthropic/claude-opus-5-6")).toEqual(known("anthropic", "claude-opus-5-6"));
    expect(priceOf("gateway", "openai/gpt-6-luna")).toEqual(known("openai", "gpt-6-luna"));
    expect(priceOf("anthropic", "claude-unknown")).toBeUndefined();
    expect(priceOf("anthropic", "toString")).toBeUndefined();
    expect(priceOf("gateway", "anthropic/claude-opus-5-6/extra")).toBeUndefined();
    expect(priceOf("bedrock", "anthropic.claude-opus-5-6-v1:0")).toBeUndefined();
    expect(priceOf("openrouter", "anthropic/claude-opus-5-6")).toBeUndefined();
  });

  test("shows dollars to the cent, and to a tenth of a cent below a dollar", () => {
    expect(dollars(0.0042)).toBe("$0.004");
    expect(dollars(12.345)).toBe("$12.35");
  });
});
