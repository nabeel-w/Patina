// The approval screen (#39). It shows one change at a time and passes on the answer that the person typed. It covers
// the whole window and opens only when they ask, so nothing typed for the agent can answer it.
import {
  BoxRenderable,
  type CliRenderer,
  ScrollBoxRenderable,
  TextAttributes,
  TextareaRenderable,
  TextRenderable,
} from "@opentui/core";
import { clean } from "./conversation.ts";
import type { Choice, Review, ReviewStep } from "./project.ts";
import type { Theme } from "./theme.ts";

export class ReviewScreen {
  readonly box: BoxRenderable;
  readonly #title: TextRenderable;
  readonly #body: ScrollBoxRenderable;
  readonly #text: TextRenderable;
  readonly #hint: TextRenderable;
  readonly #input: TextareaRenderable;
  #write: (columns: number) => string = () => "";
  #answer: ((text: string) => void) | undefined;

  constructor(
    private readonly renderer: CliRenderer,
    theme: Theme,
  ) {
    this.box = new BoxRenderable(renderer, {
      position: "absolute",
      zIndex: 20,
      left: 0,
      top: 0,
      width: "100%",
      height: "100%",
      flexDirection: "column",
      backgroundColor: theme.background,
      paddingLeft: 1,
      paddingRight: 1,
    });
    const line = (fg = theme.text) => new TextRenderable(renderer, { fg, flexShrink: 0, wrapMode: "word" });
    this.#title = line(theme.accent);
    this.#title.attributes = TextAttributes.BOLD;
    this.#body = new ScrollBoxRenderable(renderer, { flexGrow: 1, flexShrink: 1 });
    this.#body.focusable = false;
    // The core already wrapped and marked every row, and wrapping again would leave a part without its mark.
    this.#text = new TextRenderable(renderer, { fg: theme.text, wrapMode: "char" });
    this.#body.add(this.#text);
    this.#hint = line(theme.warning);
    const box = new BoxRenderable(renderer, { flexShrink: 0, border: true, borderColor: theme.accent });
    this.#input = new TextareaRenderable(renderer, {
      height: 1,
      wrapMode: "none",
      keyBindings: [
        { name: "return", action: "submit" },
        { name: "kpenter", action: "submit" },
      ],
      onSubmit: () => this.#answer?.(this.#input.plainText.trim().toLowerCase()),
      textColor: theme.text,
      focusedTextColor: theme.text,
      backgroundColor: theme.background,
      focusedBackgroundColor: theme.background,
    });
    box.add(this.#input);
    for (const part of [this.#title, this.#body, this.#hint, box]) this.box.add(part);
  }

  /** Goes through the changes until the person has answered or `closed` settles. */
  async run(review: Review, closed: Promise<void>): Promise<void> {
    this.#input.focus();
    if ("problem" in review) return this.#last("The review couldn't start", review.problem, closed);
    const { steps, afterApproval } = review;
    if (!steps.length) return this.#last("Review", "Nothing is waiting for you.", closed);
    const outcomes: string[] = [];
    let approved = false;
    for (const step of steps) {
      const choice = await this.#step(step, outcomes.at(-1), closed);
      if (choice === undefined) return;
      if (choice === "none") continue;
      const decided = await step.decide(choice);
      approved ||= decided.approved;
      outcomes.push(`${step.title}: ${decided.message}`);
    }
    if (approved) outcomes.push("", afterApproval);
    await this.#last("Review finished", outcomes.join("\n"), closed);
  }

  scroll(pages: number) {
    this.#body.scrollBy(Math.trunc(pages * Math.max(1, this.#body.viewport.height - 1)));
  }

  /** Wraps the text again for a new window size. */
  resized() {
    this.#text.content = clean(this.#write(Math.max(24, this.renderer.width - 3))).trimEnd();
  }

  #show(title: string, write: (columns: number) => string) {
    this.#title.content = title;
    this.#write = write;
    this.resized();
    // What changes comes last, so that is what shows first when the text is longer than the window.
    this.#body.scrollTo(Number.POSITIVE_INFINITY);
  }

  /** The person's choice. "none" when there is nothing to choose, and undefined when they closed the screen. */
  async #step(
    step: ReviewStep,
    before: string | undefined,
    closed: Promise<void>,
  ): Promise<Choice | "none" | undefined> {
    const { text, choices } = await step.look();
    this.#show(step.title, text);
    const words = choices.length ? `Type ${choices.join(" or ")}, then Enter.` : "Press Enter to go on.";
    const hint = `${before ? `${before}\n` : ""}${words} PageUp shows what is above, and Escape closes the review.`;
    for (this.#hint.content = clean(hint); ; ) {
      const answer = await this.#ask(closed);
      if (answer === undefined) return undefined;
      if (!choices.length) return "none";
      const choice = choices.find((it) => it === answer);
      if (choice) return choice;
      this.#hint.content = `${words} Nothing was decided yet.`;
    }
  }

  async #last(title: string, text: string, closed: Promise<void>) {
    this.#show(title, () => text);
    this.#hint.content = "Press Enter to go back.";
    await this.#ask(closed);
  }

  /** What the person types from now on. Anything typed before doesn't count. */
  async #ask(closed: Promise<void>): Promise<string | undefined> {
    this.#input.setText("");
    const answer = new Promise<string>((resolve) => {
      this.#answer = resolve;
    });
    try {
      return await Promise.race([answer, closed.then(() => undefined)]);
    } finally {
      this.#answer = undefined;
    }
  }
}
