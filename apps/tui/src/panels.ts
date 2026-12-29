// The requirements and versions beside the conversation, or below it in a narrow window.
import {
  BoxRenderable,
  type CliRenderer,
  type RGBA,
  ScrollBoxRenderable,
  TextAttributes,
  TextRenderable,
} from "@opentui/core";
import { clean } from "./conversation.ts";
import type { Mark, ProjectView, Row } from "./project.ts";
import type { Theme } from "./theme.ts";

/** Room for the longest label, "? Inconclusive", and a space. */
const LABEL_COLUMNS = 16;
/** docs/design.md: under this many columns, the panels go below the conversation. */
export const WIDE = 100;

/** Only between words. OpenTUI also breaks a line after a full stop, which would split 1.2 into two numbers. */
export function wrapWords(text: string, columns: number): string {
  const rows: string[] = [];
  for (const line of text.split("\n")) {
    let row = "";
    for (const word of line.split(" ")) {
      const longer = row ? `${row} ${word}` : word;
      if (!row || Bun.stringWidth(longer) <= columns) row = longer;
      else {
        rows.push(row);
        row = word;
      }
    }
    rows.push(row);
  }
  return rows.join("\n");
}

/**
 * Wraps each line under its own text: under what follows the result at its start, or as far in as the line begins. A
 * wrapped line then can't be mistaken for a line of its own (#235).
 */
export function wrapUnder(text: string, columns: number): string {
  return text
    .split("\n")
    .map((line) => {
      const label = /^(\S+(?: \S+)* {2,})\S/.exec(line)?.[1];
      const start = label ?? /^\s*/.exec(line)?.[0] ?? "";
      const indent = Math.min(Bun.stringWidth(start), Math.floor(columns / 2));
      const rows = wrapWords(line.slice(start.length), Math.max(10, columns - indent)).split("\n");
      return rows.map((row, index) => `${index ? " ".repeat(indent) : start}${row}`).join("\n");
    })
    .join("\n");
}

export class Panels {
  readonly view: ScrollBoxRenderable;
  #shown: ProjectView | undefined;
  #below = false;
  /** How many columns the panels take beside the conversation, and 0 anywhere else. */
  besideColumns = 0;
  /** How many rows the panels take below the conversation, and 0 anywhere else. */
  belowRows = 0;
  /** What a line can hold, beside the padding, the border and the scroll bar. */
  #columns = 40;

  /** `detailed` adds what was found under each result that isn't a pass, for when the panels have the whole window. */
  constructor(
    private readonly renderer: CliRenderer,
    private readonly theme: Theme,
    private readonly detailed: boolean,
  ) {
    this.view = new ScrollBoxRenderable(renderer, {
      flexShrink: 0,
      paddingLeft: 1,
      paddingRight: 1,
      borderColor: theme.divider,
      verticalScrollbarOptions: {
        trackOptions: { foregroundColor: theme.divider, backgroundColor: theme.background },
      },
    });
    // A click must not take the keyboard away from the message box.
    this.view.focusable = false;
    this.#text("Reading the project.", theme.secondary);
  }

  /** Beside the conversation, below it, or the whole window when there is no conversation. */
  place(where: "beside" | "below" | "alone") {
    const { width, height } = this.renderer;
    this.#below = where === "below";
    this.view.flexGrow = where === "alone" ? 1 : 0;
    // Alone, it has to give way to the status line, and scroll.
    this.view.flexShrink = where === "alone" ? 1 : 0;
    this.view.minHeight = 0;
    const beside = Math.min(64, Math.max(44, Math.floor(width * 0.38)));
    this.view.width = where === "beside" ? beside : "100%";
    this.besideColumns = where === "beside" ? beside : 0;
    this.belowRows = where === "below" ? Math.max(4, Math.floor((height - 5) * 0.3)) : 0;
    this.view.height = where === "below" ? this.belowRows : "auto";
    this.#columns = (where === "beside" ? beside : width) - 4;
    this.view.border = where === "beside" ? ["left"] : where === "below" ? ["top"] : false;
    if (this.#shown) this.show(this.#shown);
  }

  show(view: ProjectView) {
    this.#shown = view;
    for (const child of [...this.view.getChildren()]) child.destroyRecursively();
    const { theme } = this;
    this.#heading("Requirements", false);
    const note = ({ mark, text }: ProjectView["notes"][number]) =>
      this.#text(text, mark === "none" ? theme.secondary : this.#colour(mark));
    // Below the conversation there are only a few rows, so what only informs comes after the results. A doubt stays first.
    const later = this.#below ? view.notes.filter((it) => it.mark === "none") : [];
    for (const it of view.notes) if (!later.includes(it)) note(it);
    for (const row of view.requirements) this.#row(row);
    for (const it of later) note(it);
    this.#heading("Versions", true);
    if (!view.versions.length) this.#text("No versions are saved yet.", theme.secondary);
    for (const row of view.versions) this.#row(row);
  }

  get waiting() {
    return this.#shown?.waiting ?? 0;
  }

  /** The rows of the versions that can be opened, newest first. */
  get versions(): Row[] {
    return (this.#shown?.versions ?? []).filter((it) => it.version !== undefined);
  }

  scroll(pages: number) {
    this.view.scrollBy(Math.trunc(pages * Math.max(1, this.view.viewport.height - 1)));
  }

  #colour(mark: Mark): RGBA {
    const { theme } = this;
    return { pass: theme.pass, fail: theme.fail, doubt: theme.warning, none: theme.secondary }[mark];
  }

  #wrap(text: string, indent = 0) {
    return wrapWords(clean(text), Math.max(10, this.#columns - indent));
  }

  #heading(content: string, gap: boolean) {
    const text = this.#text(content, this.theme.accent);
    text.attributes = TextAttributes.BOLD;
    if (gap) text.marginTop = 1;
  }

  /** The result has a column of its own, so that a name or a note can't be made to look like one. */
  #row({ mark, label, text, detail }: Row) {
    const row = new BoxRenderable(this.renderer, { flexDirection: "row", flexShrink: 0 });
    row.add(
      new TextRenderable(this.renderer, {
        content: label,
        fg: this.#colour(mark),
        width: LABEL_COLUMNS,
        flexShrink: 0,
        wrapMode: "none",
      }),
    );
    const about = new BoxRenderable(this.renderer, { flexDirection: "column", flexGrow: 1, flexShrink: 1 });
    about.add(
      new TextRenderable(this.renderer, {
        content: this.#wrap(text, LABEL_COLUMNS),
        fg: this.theme.text,
        wrapMode: "char",
      }),
    );
    if (detail && this.detailed)
      about.add(
        new TextRenderable(this.renderer, {
          content: this.#wrap(detail, LABEL_COLUMNS),
          fg: this.theme.secondary,
          wrapMode: "char",
        }),
      );
    row.add(about);
    this.view.add(row);
  }

  #text(content: string, fg: RGBA) {
    const text = new TextRenderable(this.renderer, {
      content: this.#wrap(content),
      fg,
      wrapMode: "char",
      flexShrink: 0,
    });
    this.view.add(text);
    return text;
  }
}
