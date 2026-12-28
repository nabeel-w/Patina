// What a new conversation opens with (#171): the logo, the name, the model and the first keys to know. The core's own
// notes follow it, unchanged, because they say where messages go.
import {
  BoxRenderable,
  type CliRenderer,
  StyledText,
  TextAttributes,
  type TextChunk,
  TextRenderable,
} from "@opentui/core";
import { clean } from "./conversation.ts";
import { type LogoCell, type LogoPart, logoCells } from "./logo.ts";
import type { Colours, Theme } from "./theme.ts";

/** Below this many columns in the window, or rows in the conversation, there is room only for the words. */
export const LOGO_MIN = { columns: 60, rows: 18 } as const;
/** The logo's width in columns. It is half as many rows high. */
const LOGO_COLUMNS = 20;
/** Room for the logo, a gap and the longest line beside it. Narrower, the words go under the logo. */
const SIDE_BY_SIDE = LOGO_COLUMNS + 4 + 42;

export const TAGLINE = "AI workbench for computational engineering";
const KEYS: readonly [string, string][] = [
  ["Enter", "sends a message"],
  ["/review", "shows what waits for your approval"],
  ["Ctrl+K", "lists every command"],
];

const chunk = (text: string, fg: TextChunk["fg"], bg?: TextChunk["bg"], attributes = 0): TextChunk => ({
  __isChunk: true,
  text,
  fg,
  bg,
  attributes,
});

export class Banner {
  readonly box: BoxRenderable;
  readonly #logo: TextRenderable | undefined;
  readonly #words: BoxRenderable;

  constructor(
    renderer: CliRenderer,
    private readonly theme: Theme,
    colours: Colours,
    model: string,
  ) {
    this.box = new BoxRenderable(renderer, {
      flexShrink: 0,
      flexDirection: "row",
      alignItems: "center",
      marginTop: 1,
      paddingLeft: 2,
      gap: 4,
    });
    // Without colours the shapes can't be told apart, so the logo is left out.
    if (colours !== "none") {
      this.#logo = new TextRenderable(renderer, {
        content: this.#drawLogo(logoCells(LOGO_COLUMNS)),
        flexShrink: 0,
        wrapMode: "none",
      });
      this.box.add(this.#logo);
    }
    this.#words = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 1 });
    const line = (content: StyledText | string, fg = theme.text) =>
      this.#words.add(new TextRenderable(renderer, { content, fg, wrapMode: "word", flexShrink: 0 }));
    line(new StyledText([chunk("Patina", theme.accent, undefined, TextAttributes.BOLD)]));
    line(TAGLINE, theme.secondary);
    line("");
    line(new StyledText([chunk("Model  ", theme.secondary), chunk(clean(model), theme.text)]));
    line("");
    for (const [key, does] of KEYS)
      line(new StyledText([chunk(key.padEnd(9), theme.accent), chunk(does, theme.secondary)]));
    this.box.add(this.#words);
  }

  /** `columns` and `rows` are what the conversation has, and `windowColumns` the width of the window. */
  fit(columns: number, rows: number, windowColumns: number) {
    if (this.#logo) this.#logo.visible = windowColumns >= LOGO_MIN.columns && rows >= LOGO_MIN.rows;
    const beside = columns >= SIDE_BY_SIDE;
    this.box.flexDirection = beside ? "row" : "column";
    this.box.alignItems = beside ? "center" : "flex-start";
    this.box.gap = beside ? 4 : 1;
  }

  get logoShown() {
    return this.#logo?.visible === true;
  }

  /** Each part in the logo's own colour, never another. */
  #drawLogo(rows: LogoCell[][]): StyledText {
    const colourOf = (part: LogoPart | undefined) =>
      part === undefined
        ? undefined
        : { rust: this.theme.logoRust, core: this.theme.logoCore, verdigris: this.theme.logoVerdigris }[part];
    const chunks: TextChunk[] = [];
    rows.forEach((row, index) => {
      if (index) chunks.push(chunk("\n", undefined));
      for (const cell of row) chunks.push(chunk(cell.text, colourOf(cell.fg), colourOf(cell.bg)));
    });
    return new StyledText(chunks);
  }
}
