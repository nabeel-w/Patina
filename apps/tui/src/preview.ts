// The part, drawn by the worker from the last build (#173). docs/design.md: an image in terminals that can show one, and
// block characters elsewhere. OpenTUI chooses between the Kitty graphics protocol, Sixel and half blocks by what the
// terminal says it can do. The core draws the image and gives it here, so the app reads no file of the project.
import { BoxRenderable, type CliRenderer, ImageRenderable, TextRenderable } from "@opentui/core";
import { clean } from "./conversation.ts";
import type { Theme } from "./theme.ts";

/** The views the preview offers, in the order the arrows go through them. */
export const PREVIEW_VIEWS = ["isometric", "front", "top", "right"] as const;
export type PreviewView = (typeof PREVIEW_VIEWS)[number];

/** What the core gives for one view: the image and the words under it, or why there is none. */
export type Preview = { png: Uint8Array; caption: string } | { problem: string };

/** Draws one view at about this many pixels. */
export type DrawPreview = (
  view: PreviewView,
  size: { widthPx: number; heightPx: number },
  signal: AbortSignal,
) => Promise<Preview>;

/** The largest side asked for. The worker's own limit is 1568 pixels. */
const MAX_PX = 1200;

export class PreviewScreen {
  readonly box: BoxRenderable;
  readonly #image: ImageRenderable;
  readonly #caption: TextRenderable;
  readonly #hint: TextRenderable;
  #view: PreviewView = "isometric";
  #drawing: AbortController | undefined;
  #closed = false;

  constructor(
    private readonly renderer: CliRenderer,
    private readonly theme: Theme,
    private readonly draw: DrawPreview,
    /** Why the part is drawn here rather than in a window of its own. */
    why?: string,
  ) {
    this.box = new BoxRenderable(renderer, {
      position: "absolute",
      zIndex: 15,
      left: 0,
      top: 1,
      width: "100%",
      height: "100%",
      flexDirection: "column",
      border: true,
      borderColor: theme.divider,
      backgroundColor: theme.background,
      title: " Part ",
    });
    this.#image = new ImageRenderable(renderer, { flexGrow: 1, flexShrink: 1, minHeight: 0, fit: "fit" });
    this.#caption = new TextRenderable(renderer, { fg: theme.text, flexShrink: 0, wrapMode: "word", paddingLeft: 1 });
    this.#hint = new TextRenderable(renderer, {
      fg: theme.secondary,
      flexShrink: 0,
      wrapMode: "word",
      paddingLeft: 1,
      content: `${why ? `${clean(why)} ` : ""}Left and Right change the view. Esc closes it.`,
    });
    for (const part of [this.#image, this.#caption, this.#hint]) this.box.add(part);
  }

  /** Where it goes, in columns from the left, and how much room it has. It never covers the message box. */
  place(left: number, width: number, bottom: number) {
    this.box.left = left;
    this.box.width = Math.max(10, width);
    this.box.height = Math.max(6, this.renderer.height - 1 - bottom);
  }

  get view() {
    return this.#view;
  }

  /** The next or previous view, and draws it. */
  turn(step: 1 | -1) {
    const index = PREVIEW_VIEWS.indexOf(this.#view);
    this.#view = PREVIEW_VIEWS[(index + step + PREVIEW_VIEWS.length) % PREVIEW_VIEWS.length] ?? "isometric";
    return this.refresh();
  }

  /** Draws the current view again, as after a new build. A drawing still under way is stopped first. */
  async refresh() {
    if (this.#closed) return;
    this.#drawing?.abort();
    const drawing = new AbortController();
    this.#drawing = drawing;
    const name = this.#view[0]?.toUpperCase() + this.#view.slice(1);
    this.box.title = ` Part: ${name} `;
    this.#caption.fg = this.theme.secondary;
    this.#caption.content = "Drawing the part.";
    // A cell is about twice as tall as it is wide, and a pixel of the image square.
    const columns = Math.max(10, (Number(this.box.width) || this.renderer.width) - 2);
    const rows = Math.max(4, (Number(this.box.height) || this.renderer.height) - 6);
    const size = { widthPx: Math.min(MAX_PX, columns * 10), heightPx: Math.min(MAX_PX, rows * 20) };
    let preview: Preview;
    try {
      preview = await this.draw(this.#view, size, drawing.signal);
    } catch (error) {
      preview = { problem: `The part couldn't be drawn. ${error instanceof Error ? error.message : String(error)}` };
    }
    // A newer drawing, or closing, has taken its place.
    if (this.#closed || this.#drawing !== drawing || this.renderer.isDestroyed) return;
    this.#drawing = undefined;
    if ("problem" in preview) {
      this.#image.source = undefined;
      this.#caption.fg = this.theme.text;
      this.#caption.content = clean(preview.problem);
      return;
    }
    this.#image.source = preview.png;
    this.#caption.fg = this.theme.text;
    this.#caption.content = clean(preview.caption);
  }

  close() {
    this.#closed = true;
    this.#drawing?.abort();
    this.box.destroyRecursively();
  }
}
