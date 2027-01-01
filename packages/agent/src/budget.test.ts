import { describe, expect, test } from "bun:test";
import { BudgetSpent, SharedBudget } from "./budget.ts";
import type { Model, Reply, Request } from "./model.ts";

const request = (signal = new AbortController().signal): Request => ({
  system: "",
  messages: [{ role: "user", text: "Go" }],
  tools: [],
  signal,
});
const reply = (tokens: number, costUsd?: number): Reply => ({
  text: "",
  toolCalls: [],
  usage: { inputTokens: tokens, outputTokens: 0, ...(costUsd === undefined ? {} : { costUsd }) },
});

/** A model whose replies end when the test says so. */
function held() {
  const waiting: { done: (it: Reply) => void; fail: (error: Error) => void }[] = [];
  const model: Model = {
    name: "held",
    generate: () => new Promise((done, fail) => waiting.push({ done, fail })),
  };
  return { model, waiting };
}
const soon = () => Bun.sleep(5);

describe("one limit for several agents", () => {
  test("replies under way at the same moment never go past it together", async () => {
    const budget = new SharedBudget({ tokens: 1_000_000, costUsd: 1 });
    let underWay = 0;
    let most = 0;
    const model: Model = {
      name: "dear",
      async generate() {
        most = Math.max(most, ++underWay);
        await Bun.sleep(1);
        underWay--;
        return reply(1_000, 0.09);
      },
    };
    const agent = async () => {
      const mine = budget.share(model);
      for (;;) await mine.generate(request());
    };
    const ended = await Promise.allSettled([agent(), agent(), agent(), agent()]);
    for (const it of ended) expect((it as PromiseRejectedResult).reason).toMatchObject({ kind: "cost" });
    expect(budget.usage.costUsd).toBeLessThanOrEqual(1);
    expect(budget.usage.costUsd).toBeGreaterThan(0.9);
    expect(most).toBeGreaterThan(1);
  });

  test("the first replies wait for each other while nothing says what one costs", async () => {
    const budget = new SharedBudget({ tokens: 1_000_000, costUsd: 1 });
    const { model, waiting } = held();
    const all = [1, 2, 3].map(() => budget.share(model).generate(request()));
    await soon();
    expect(waiting).toHaveLength(1);
    waiting[0]?.done(reply(5_000, 0.01));
    await soon();
    expect(waiting).toHaveLength(3);
    for (const it of waiting.slice(1)) it.done(reply(5_000, 0.01));
    await Promise.all(all);
    expect(budget.usage.costUsd).toBeCloseTo(0.03);
  });

  test("one that has no room only because of the others waits, and goes on when they use less", async () => {
    const budget = new SharedBudget({ tokens: 9_000 });
    const { model, waiting } = held();
    const [first, second] = [budget.share(model).generate(request()), budget.share(model).generate(request())];
    const third = budget.share(model).generate(request());
    await soon();
    expect(waiting).toHaveLength(2);
    waiting[0]?.done(reply(100));
    await soon();
    expect(waiting).toHaveLength(3);
    for (const it of waiting.slice(1)) it.done(reply(100));
    await Promise.all([first, second, third]);
    await expect(
      budget
        .share({ name: "x", generate: async () => reply(1) })
        .generate({ ...request(), system: "x".repeat(40_000) }),
    ).rejects.toThrow("9,000 tokens for all agents together");
  });

  test("a reply that broke off counts as what was held for it, never as nothing", async () => {
    const budget = new SharedBudget({ tokens: 100_000, costUsd: 1 });
    const { model, waiting } = held();
    const mine = budget.share(model);
    const first = mine.generate(request());
    await soon();
    waiting[0]?.done(reply(2_000, 0.2));
    await first;
    const second = mine.generate(request());
    await soon();
    waiting[1]?.fail(new Error("gone"));
    await expect(second).rejects.toThrow("gone");
    expect(budget.usage).toEqual({ inputTokens: 4_000, outputTokens: 0, costUsd: 0.4 });
  });

  test("a first reply that is guessed to cost too much goes alone, and doesn't end the work", async () => {
    const budget = new SharedBudget({ tokens: 1_000_000, costUsd: 1 });
    await budget.share({ name: "dear", generate: async () => reply(100, 0.5) }).generate(request());
    const { model, waiting } = held();
    const all = [1, 2].map(() => budget.share(model).generate(request()));
    await soon();
    expect(waiting).toHaveLength(1);
    waiting[0]?.done(reply(5_000, 0.1));
    await soon();
    waiting[1]?.done(reply(5_000, 0.4));
    await Promise.all(all);
    await expect(budget.share(model).generate(request())).rejects.toMatchObject({ kind: "cost" });
  });

  test("rounding never refuses a first reply while something is left", async () => {
    for (let run = 0; run < 2_000; run++) {
      const [costUsd, spent] = [3.56, 3.55 * Math.random() + 0.001];
      const budget = new SharedBudget({ tokens: 1_000_000, costUsd });
      await budget.share({ name: "x", generate: async () => reply(1, spent) }).generate(request());
      await budget.share({ name: "x", generate: async () => reply(1, 0) }).generate(request());
    }
  });

  test("a first reply that broke off counts at the list price, or ends the work where there is none", async () => {
    const broken: Model = { name: "x", generate: () => Promise.reject(new Error("gone")) };
    const costOf = (usage: { outputTokens: number }) => usage.outputTokens / 100_000;
    const priced = new SharedBudget({ tokens: 100_000, costUsd: 1 }, { costOf });
    await expect(priced.share(broken).generate(request())).rejects.toThrow("gone");
    expect(priced.usage.costUsd).toBeCloseTo(0.04);
    const unpriced = new SharedBudget({ tokens: 100_000, costUsd: 1 });
    await expect(unpriced.share(broken).generate(request())).rejects.toThrow("gone");
    await expect(unpriced.share(broken).generate(request())).rejects.toBeInstanceOf(BudgetSpent);
  });

  test("goes on from an earlier one, also while that still adds to it", async () => {
    const { model, waiting } = held();
    const earlier = new SharedBudget({ tokens: 100_000, costUsd: 1 });
    const late = earlier.share(model).generate(request());
    const budget = new SharedBudget({ tokens: 100_000, costUsd: 1 }, { earlier });
    await soon();
    waiting[0]?.done(reply(5_000, 1));
    await late;
    expect(budget.usage).toEqual({ inputTokens: 5_000, outputTokens: 0, costUsd: 1 });
    await expect(budget.share(model).generate(request())).rejects.toMatchObject({ kind: "cost" });
  });

  test("a cost that can't be told ends the work, but only if there is a limit in dollars", async () => {
    const model: Model = { name: "odd", generate: async () => reply(10) };
    const strict = new SharedBudget({ tokens: 100_000, costUsd: 1 });
    await strict.share(model).generate(request());
    await expect(strict.share(model).generate(request())).rejects.toBeInstanceOf(BudgetSpent);
    const free = new SharedBudget({ tokens: 100_000 });
    await free.share(model).generate(request());
    await free.share(model).generate(request());
    expect(free.costUnknown).toBe(true);
  });

  test("stopping also ends the wait", async () => {
    const budget = new SharedBudget({ tokens: 5_000 });
    const { model } = held();
    void budget.share(model).generate(request());
    const controller = new AbortController();
    const second = budget.share(model).generate(request(controller.signal));
    await soon();
    controller.abort();
    await expect(second).rejects.toThrow();
  });
});
