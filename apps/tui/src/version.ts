// One saved version, opened from the versions panel (#177): its results and what changed from the one before, in the
// core's words. It only shows them. Nothing here can restore, approve or change anything.
import { BoxRenderable, type CliRenderer, ScrollBoxRenderable, TextRenderable } from "@opentui/core";
import { clean } from "./conversation.ts";
import type { Theme } from "./theme.ts";

export class VersionScreen {
  readonly box: BoxRenderable;
  readonly #body: ScrollBoxRenderable;
  readonly #text: TextRenderable;

  constructor(renderer: CliRenderer, theme: Theme, title: string) {
    this.box = new BoxRenderable(renderer, {
      position: "absolute",
      zIndex: 18,
      left: 0,
      top: 1,
      width: "100%",
      height: "100%",
      flexDirection: "column",
      border: true,
      borderColor: theme.divider,
      backgroundColor: theme.background,
      title: ` ${clean(title)} `,
    });
    this.#body = new ScrollBoxRenderable(renderer, { flexGrow: 1, flexShrink: 1, minHeight: 0, paddingLeft: 1 });
    this.#body.focusable = false;
    this.#text = new TextRenderable(renderer, { fg: theme.text, wrapMode: "word", content: "Reading the version." });
    this.#body.add(this.#text);
    const hint = new TextRenderable(renderer, {
      fg: theme.secondary,
      flexShrink: 0,
      paddingLeft: 1,
      wrapMode: "word",
      content: "PageUp and PageDown scroll. Esc closes it.",
    });
    this.box.add(this.#body);
    this.box.add(hint);
  }

  show(text: string) {
    this.#text.content = clean(text);
  }

  /** Over everything but the header and the status line. */
  place(width: number, height: number) {
    this.box.width = width;
    this.box.height = Math.max(6, height - 2);
  }

  scroll(pages: number) {
    this.#body.scrollBy(Math.trunc(pages * Math.max(1, this.#body.viewport.height - 1)));
  }

  close() {
    this.box.destroyRecursively();
  }
}
