// One limit for several agents that work side by side (#265). Each reply's share is held before it is asked for, so that
// replies under way at the same moment can't go past the limit together. Code keeps to it, never a model.
import type { Model, Reply, Request, Usage } from "./model.ts";
import { dollars } from "./prices.ts";

/** Ends an agent's work. The message is Patina's own, for the person. */
export class BudgetSpent extends Error {
  constructor(
    readonly kind: "tokens" | "cost",
    message: string,
  ) {
    super(message);
  }
}

type Share = { tokens: number; costUsd: number };

const sum = (one: Usage, other: Usage): Usage => ({
  inputTokens: one.inputTokens + other.inputTokens,
  outputTokens: one.outputTokens + other.outputTokens,
  ...(one.costUsd === undefined && other.costUsd === undefined
    ? {}
    : { costUsd: (one.costUsd ?? 0) + (other.costUsd ?? 0) }),
});

/** About how many characters a token has. Only for a first reply, before there is one to go by. */
const CHARACTERS = 4;
/** What a reply may add to what it was sent, for the same. */
const FIRST_REPLY_TOKENS = 4_000;

export class SharedBudget {
  #usage: Usage = { inputTokens: 0, outputTokens: 0 };
  #costUnknown = false;
  readonly #held = new Set<Share>();
  #waiting: (() => void)[] = [];

  /** `costUsd` is undefined for no limit in dollars. */
  constructor(
    readonly limits: { tokens: number; costUsd?: number | undefined },
    private readonly more: {
      /** What a reply costs at a list price, if there is one. Only for guesses. */
      costOf?: ((usage: Usage) => number) | undefined;
      /** A budget that this one goes on from. What it has used counts here too, also what it still adds. */
      earlier?: SharedBudget | undefined;
    } = {},
  ) {}

  get usage(): Usage {
    const { earlier } = this.more;
    return earlier ? sum(earlier.usage, this.#usage) : this.#usage;
  }

  /** True when some reply's cost couldn't be told, so the cost shown is only part of the whole. */
  get costUnknown(): boolean {
    return this.#costUnknown;
  }

  /** The same model, which asks for its share before each reply. One for each conversation. */
  share(model: Model): Model {
    let last: Share | undefined;
    return {
      name: model.name,
      generate: async (request) => {
        const held = await this.#take(() => last ?? this.#firstShare(request), request.signal);
        let reply: Reply;
        try {
          reply = await model.generate(request);
        } catch (error) {
          // Nobody says what a reply that broke off cost. It counts as what was held for it, never as nothing.
          if (!held.costUsd) this.#costUnknown = true;
          this.#settle(held, {
            inputTokens: held.tokens,
            outputTokens: 0,
            ...(held.costUsd ? { costUsd: held.costUsd } : {}),
          });
          throw error;
        }
        const { usage } = reply;
        last = { tokens: usage.inputTokens + usage.outputTokens, costUsd: usage.costUsd ?? 0 };
        if (usage.costUsd === undefined) this.#costUnknown = true;
        this.#settle(held, usage);
        return reply;
      },
    };
  }

  /**
   * From the length of what is sent, at the list price or at what the tokens have cost so far. That is only a guess, so it can take all that is
   * left and make the others wait, but it never ends the work while something is left.
   */
  #firstShare({ system, messages, tools }: Request): Share {
    const inputTokens = Math.ceil(JSON.stringify([system, messages, tools]).length / CHARACTERS);
    const tokens = inputTokens + FIRST_REPLY_TOKENS;
    const { usage } = this;
    const spent = usage.inputTokens + usage.outputTokens;
    const spentUsd = usage.costUsd ?? 0;
    const guess =
      this.more.costOf?.({ inputTokens, outputTokens: FIRST_REPLY_TOKENS }) ??
      (spent ? (tokens * spentUsd) / spent : 0);
    const left = (this.limits.costUsd ?? Number.POSITIVE_INFINITY) - spentUsd;
    return { tokens, costUsd: left > 0 ? Math.min(guess, left) : guess };
  }

  async #take(shareOf: () => Share, signal: AbortSignal): Promise<Share> {
    for (;;) {
      signal.throwIfAborted();
      const share = shareOf();
      const { tokens, costUsd } = this.limits;
      const { usage } = this;
      const spentTokens = usage.inputTokens + usage.outputTokens;
      const spentUsd = usage.costUsd ?? 0;
      // Worked out as in `#firstShare`, so that a share of all that is left always fits.
      const leftUsd = (costUsd ?? Number.POSITIVE_INFINITY) - spentUsd;
      if (costUsd !== undefined && this.#costUnknown)
        throw new BudgetSpent(
          "cost",
          `Patina couldn't tell what a reply cost, so it can't keep to the limit of ${dollars(costUsd)} for all agents together.`,
        );
      if (spentTokens + share.tokens > tokens)
        throw new BudgetSpent(
          "tokens",
          `Another reply would likely go past the limit of ${tokens.toLocaleString("en-GB")} tokens for all agents together.`,
        );
      if (costUsd !== undefined && share.costUsd > leftUsd)
        throw new BudgetSpent(
          "cost",
          `Another reply would likely go past the limit of ${dollars(costUsd)} for all agents together. They have cost about ${dollars(spentUsd)} so far.`,
        );
      const held = [...this.#held].reduce(
        (all, it) => ({ tokens: all.tokens + it.tokens, costUsd: all.costUsd + it.costUsd }),
        { tokens: 0, costUsd: 0 },
      );
      // Until one reply has a cost, nothing says what several at once would.
      const isUnpriced = costUsd !== undefined && !spentUsd && this.#held.size > 0;
      const fits =
        !isUnpriced && spentTokens + held.tokens + share.tokens <= tokens && share.costUsd <= leftUsd - held.costUsd;
      if (fits) {
        this.#held.add(share);
        return share;
      }
      // It fits once another reply turns out smaller, or doesn't fit at all. Either shows when one of them ends.
      await this.#change(signal);
    }
  }

  #settle(held: Share, usage: Usage) {
    this.#held.delete(held);
    this.#usage = sum(this.#usage, usage);
    for (const go of this.#waiting.splice(0)) go();
  }

  #change(signal: AbortSignal): Promise<void> {
    return new Promise((done) => {
      const go = () => {
        signal.removeEventListener("abort", go);
        done();
      };
      signal.addEventListener("abort", go, { once: true });
      this.#waiting.push(go);
    });
  }
}
