// The conversation on the screen: what was said, and one line for each tool step.
import { BoxRenderable, type CliRenderer, ScrollBoxRenderable, TextAttributes, TextRenderable } from "@opentui/core";
import type { Message } from "@patina/agent";
import { markdown } from "./markdown.ts";
import type { Theme } from "./theme.ts";

/** Control characters could redraw the screen or hide text, so each one shows as a mark instead. */
export const clean = (text: string) =>
  text
    .replaceAll("\r\n", "\n")
    .replace(/[^\P{C}\n\t]/gu, "\uFFFD")
    .replaceAll("\t", "  ");
const oneLine = (text: string) => clean(text).replace(/\s+/g, " ").trim();
/** Tool names come from the model, so only plain names are shown. */
export const toolName = (name: string) => (/^[A-Za-z0-9_.-]{1,64}$/.test(name) ? name : "an unknown tool");

/** How often a reply that is still arriving is drawn again. */
const LIVE_MS = 100;

/** Longer details would slow the screen down. The whole text is still in the conversation the model sees. */
const DETAIL_CHARACTERS = 20_000;

type Status = "running" | "done" | "failed" | "stopped";
const ICONS: Record<Status, string> = { running: "…", done: "✓", failed: "✗", stopped: "■" };

/** One tool step: a line with an icon and a word, and its details below when open. */
class Step {
  readonly box: BoxRenderable;
  readonly #line: TextRenderable;
  #details: { box: BoxRenderable; text: TextRenderable } | undefined;
  #status: Status = "running";
  #note = "";
  #result = "";
  #selected = false;
  open = false;

  constructor(
    private readonly renderer: CliRenderer,
    private readonly theme: Theme,
    readonly name: string,
    private readonly input: Record<string, unknown>,
    onClick: () => void,
  ) {
    this.box = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0, onMouseDown: onClick });
    this.#line = new TextRenderable(renderer, { height: 1, wrapMode: "none" });
    this.box.add(this.#line);
    this.#draw();
  }

  get status() {
    return this.#status;
  }

  progress(message: string) {
    this.#note = oneLine(message);
    this.#draw();
  }

  finish(status: Status, result: string) {
    this.#status = status;
    this.#result = result;
    // A failure says why at once. Anything else is one step away.
    this.#note = status === "failed" ? oneLine(result.split("\n")[0] ?? "") : "";
    this.#draw();
  }

  set selected(selected: boolean) {
    this.#selected = selected;
    this.#draw();
  }

  toggle(open = !this.open) {
    this.open = open;
    this.#draw();
  }

  #draw() {
    const { theme } = this;
    const status = `${ICONS[this.#status]} ${toolName(this.name)}  ${this.#status}`;
    this.#line.content = `${this.#selected ? "›" : " "}${this.open ? "▾" : "▸"} ${status}${this.#note ? `: ${this.#note}` : ""}`;
    this.#line.fg = this.#status === "failed" ? theme.fail : this.#selected ? theme.accent : theme.secondary;
    this.#line.attributes = this.#selected ? TextAttributes.BOLD : TextAttributes.NONE;
    if (!this.open) {
      if (this.#details) this.#details.box.visible = false;
      return;
    }
    this.#details ??= (() => {
      // The line down the side marks every row, because a tool's result can hold text that the model wrote.
      const box = new BoxRenderable(this.renderer, {
        marginLeft: 3,
        paddingLeft: 1,
        border: ["left"],
        borderColor: theme.divider,
      });
      const text = new TextRenderable(this.renderer, { fg: theme.secondary, wrapMode: "char" });
      box.add(text);
      this.box.add(box);
      return { box, text };
    })();
    const input = Object.keys(this.input).length ? `Asked with: ${JSON.stringify(this.input, null, 2)}\n` : "";
    const text = clean(`${input}${this.#result || (this.#status === "running" ? "Still running." : "No details.")}`);
    this.#details.text.content =
      text.length > DETAIL_CHARACTERS
        ? `${text.slice(0, DETAIL_CHARACTERS)}\n… (${text.length} characters in all)`
        : text;
    this.#details.box.visible = true;
  }
}

export class Conversation {
  readonly view: ScrollBoxRenderable;
  #steps: Step[] = [];
  #selected: Step | undefined;
  /** The reply being written, with all its words so far. */
  #live: { words: string; text: TextRenderable; box: BoxRenderable } | undefined;
  /** A long reply would be read again from the start for every word, so it is drawn at most this often. */
  #drawLater: ReturnType<typeof setTimeout> | undefined;
  #drawnAt = 0;

  constructor(
    private readonly renderer: CliRenderer,
    private readonly theme: Theme,
  ) {
    this.view = new ScrollBoxRenderable(renderer, {
      flexGrow: 1,
      flexShrink: 1,
      stickyScroll: true,
      stickyStart: "bottom",
      paddingLeft: 1,
      paddingRight: 1,
      verticalScrollbarOptions: {
        trackOptions: { foregroundColor: theme.divider, backgroundColor: theme.background },
      },
    });
    // A click must not take the keyboard away from the message box.
    this.view.focusable = false;
  }

  clear() {
    this.#stopDrawing();
    for (const child of [...this.view.getChildren()]) child.destroyRecursively();
    this.#steps = [];
    this.#selected = undefined;
    this.#live = undefined;
  }

  you(text: string) {
    this.#say("You", this.theme.accent, clean(text));
  }

  /** Patina's own words. Text from a model or tool within them is cleaned like the rest. */
  patina(text: string) {
    this.#say("Patina", this.theme.warning, clean(text));
  }

  words(text: string) {
    this.#live ??= { words: "", ...this.#agent() };
    this.#live.words += text;
    // A half-written reply may end inside a code block or a table. It is drawn as it stands, and drawn again whole.
    // Drawn at once when it hasn't been for a while, and otherwise a little later, with whatever has arrived by then.
    const draw = () => {
      this.#drawLater = undefined;
      this.#drawnAt = Date.now();
      if (this.#live) this.#live.text.content = markdown(clean(this.#live.words), this.theme);
    };
    const wait = this.#drawnAt + LIVE_MS - Date.now();
    if (this.#drawLater) return;
    if (wait <= 0) draw();
    else this.#drawLater = setTimeout(draw, wait);
  }

  #stopDrawing() {
    if (this.#drawLater) clearTimeout(this.#drawLater);
    this.#drawLater = undefined;
  }

  /** The whole reply. It replaces the words that arrived so far, which are only a preview of it. */
  reply(text: string) {
    this.#stopDrawing();
    const { text: shown } = this.#live ?? this.#agent();
    shown.content = markdown(clean(text).trimEnd(), this.theme);
    this.#live = undefined;
  }

  /** The reviewer's concerns. They are a model's words too, so they get the same mark on every row. */
  reviewer(text: string) {
    this.#agent("Reviewer").text.content = clean(text);
  }

  /** Marks what a stopped or failed turn left behind, so that nothing looks finished when it isn't. */
  ended() {
    this.#stopDrawing();
    if (this.#live) {
      // What arrived before the stop is shown, before the mark that says it isn't finished.
      this.#live.text.content = markdown(clean(this.#live.words), this.theme);
      this.#live.box.add(this.#text("■ Stopped here. This reply isn't finished, and isn't saved.", this.theme.warning));
      this.#live = undefined;
    }
    for (const step of this.#steps)
      if (step.status === "running") step.finish("stopped", "Stopped before it finished.");
  }

  step(name: string, input: Record<string, unknown>) {
    const step: Step = new Step(this.renderer, this.theme, name, input, () => {
      this.#select(step);
      step.toggle();
    });
    this.#steps.push(step);
    this.view.add(step.box);
  }

  progress(message: string) {
    if (message) this.#running()?.progress(message);
  }

  result(text: string, isError: boolean) {
    this.#running()?.finish(isError ? "failed" : "done", text);
  }

  /** Shows a saved conversation. */
  restore(messages: readonly Message[]) {
    for (const message of messages) {
      if (message.role === "user") {
        if (message.fromPatina) this.patina(message.text.replace(/^\[Patina\] /, ""));
        else this.you(message.text);
      } else if (message.role === "assistant") {
        if (message.text) this.reply(message.text);
        for (const call of message.toolCalls) this.step(call.name, call.input);
      } else this.result(message.text, message.isError);
    }
    this.ended();
  }

  get selected() {
    return this.#selected !== undefined;
  }

  /** Selects the newest step first, then moves through the others. */
  move(direction: "older" | "newer") {
    if (!this.#steps.length) return;
    const now = this.#selected ? this.#steps.indexOf(this.#selected) : this.#steps.length;
    const next = direction === "older" ? now - 1 : now + 1;
    const step = this.#steps[(next + this.#steps.length) % this.#steps.length];
    this.#select(this.#selected || direction === "older" ? step : this.#steps.at(-1));
  }

  unselect() {
    this.#select(undefined);
  }

  toggle() {
    this.#selected?.toggle();
  }

  toggleAll() {
    const open = !this.#steps.every((it) => it.open);
    for (const step of this.#steps) step.toggle(open);
  }

  scroll(pages: number) {
    this.view.scrollBy(Math.trunc(pages * Math.max(1, this.view.viewport.height - 1)));
  }

  /** The oldest running step: the loop runs one at a time, and a saved reply lists its calls in order. */
  #running() {
    return this.#steps.find((it) => it.status === "running");
  }

  #select(step: Step | undefined) {
    if (this.#selected) this.#selected.selected = false;
    this.#selected = step;
    if (!step) return;
    step.selected = true;
    this.view.scrollChildIntoView(step.box);
  }

  #text(content: string, fg = this.theme.text) {
    return new TextRenderable(this.renderer, { content, fg, wrapMode: "word" });
  }

  #say(who: string, colour: Theme["text"], text: string) {
    const box = new BoxRenderable(this.renderer, { flexDirection: "column", flexShrink: 0, marginTop: 1 });
    const label = this.#text(who, colour);
    label.attributes = TextAttributes.BOLD;
    box.add(label);
    box.add(this.#text(text));
    this.view.add(box);
  }

  /** A line runs down the side of the model's words, on every row, so that they can't pass for Patina's. */
  #agent(who = "Agent") {
    const box = new BoxRenderable(this.renderer, {
      flexDirection: "column",
      flexShrink: 0,
      marginTop: 1,
      paddingLeft: 1,
      border: ["left"],
      borderColor: this.theme.highlight,
    });
    const label = this.#text(who, this.theme.highlight);
    label.attributes = TextAttributes.BOLD;
    box.add(label);
    const text = this.#text("");
    box.add(text);
    this.view.add(box);
    return { box, text };
  }
}
