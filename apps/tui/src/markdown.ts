// The model's Markdown, drawn as styled text in the Agent column (#174). Patina draws it itself, rather than with
// OpenTUI's Markdown view, so that it can promise three things: a link is only text, which nothing can open; no colour
// that marks a result (pass, fail or a warning) is used; and everything stays inside the column, with its line down the
// side. The text is cleaned of control characters before it gets here.
import type { RGBA, TextChunk } from "@opentui/core";
import { StyledText, TextAttributes } from "@opentui/core";
import { Lexer, type Token, type Tokens } from "marked";
import type { Theme } from "./theme.ts";

type Style = { fg: RGBA; attributes: number };

const chunk = (text: string, { fg, attributes }: Style): TextChunk => ({ __isChunk: true, text, fg, attributes });

/** Only the theme's ordinary colours. Pass, fail and warning mean results, so the model's words never get them. */
const stylesFor = (theme: Theme) => ({
  plain: { fg: theme.text, attributes: 0 },
  quiet: { fg: theme.secondary, attributes: 0 },
  heading: { fg: theme.highlight, attributes: TextAttributes.BOLD },
  code: { fg: theme.highlight, attributes: 0 },
  keyword: { fg: theme.accent, attributes: 0 },
  string: { fg: theme.highlight, attributes: 0 },
  comment: { fg: theme.secondary, attributes: TextAttributes.ITALIC },
});

/** C# first, because models write it here, and words common to other languages as well. */
const KEYWORDS = new Set(
  (
    "abstract as async await base bool break byte case catch char checked class const continue decimal default " +
    "delegate do double else enum event explicit extern false finally fixed float for foreach get goto if implicit in " +
    "init int interface internal is let lock long namespace new null object operator out override params private " +
    "protected public readonly record ref return sbyte sealed set short sizeof stackalloc static string struct switch " +
    "this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile when where while " +
    "yield def elif except fn from function import lambda let mut None pass self Self True False"
  ).split(" "),
);

/** One line of code, in pieces: comments, strings, numbers and keywords. A guess, which is enough to read by. */
function highlight(line: string, styles: ReturnType<typeof stylesFor>, out: TextChunk[]) {
  const pattern =
    /(\/\/.*$|#(?!\w).*$|\/\*.*?(?:\*\/|$))|(@?"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(\b\d+(?:\.\d+)?[fFdDmM]?\b)|([A-Za-z_]\w*)/g;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    const [text, comment, string, number, word] = match;
    const at = match.index ?? 0;
    if (at > last) out.push(chunk(line.slice(last, at), styles.plain));
    const style = comment
      ? styles.comment
      : string
        ? styles.string
        : number
          ? styles.code
          : word && KEYWORDS.has(word)
            ? styles.keyword
            : styles.plain;
    out.push(chunk(text, style));
    last = at + text.length;
  }
  if (last < line.length) out.push(chunk(line.slice(last), styles.plain));
}

/** The model's Markdown as styled text. Anything it doesn't know is shown as it was written. */
export function markdown(text: string, theme: Theme): StyledText {
  const styles = stylesFor(theme);
  const out: TextChunk[] = [];
  let tokens: Token[];
  try {
    tokens = new Lexer({ gfm: true }).lex(text);
  } catch {
    return new StyledText([chunk(text, styles.plain)]);
  }

  /** `into` is where the pieces go: the reply, or a table cell that is measured first. */
  const inline = (items: Token[] | undefined, style: Style, into: TextChunk[] = out) => {
    const out = into;
    for (const token of items ?? []) {
      switch (token.type) {
        case "strong":
          inline(token.tokens, { ...style, attributes: style.attributes | TextAttributes.BOLD }, out);
          break;
        case "em":
          inline(token.tokens, { ...style, attributes: style.attributes | TextAttributes.ITALIC }, out);
          break;
        case "del":
          inline(token.tokens, { ...style, attributes: style.attributes | TextAttributes.STRIKETHROUGH }, out);
          break;
        case "codespan":
          out.push(chunk(token.text, { ...styles.code, attributes: style.attributes }));
          break;
        case "br":
          out.push(chunk("\n", style));
          break;
        case "link": {
          // Text only: nothing in a reply can be opened. The address is shown, so the person sees where it leads.
          const { href } = token as Tokens.Link;
          inline(token.tokens, style, out);
          if (href && href !== token.text) out.push(chunk(` (${href})`, styles.quiet));
          break;
        }
        case "image": {
          const { href, text: alt } = token as Tokens.Image;
          out.push(chunk(`[image${alt ? `: ${alt}` : ""}]${href ? ` (${href})` : ""}`, styles.quiet));
          break;
        }
        case "text":
          if ("tokens" in token && token.tokens?.length) inline(token.tokens, style, out);
          else out.push(chunk(token.text, style));
          break;
        case "escape":
          out.push(chunk(token.text, style));
          break;
        default:
          out.push(chunk(token.raw, style));
      }
    }
  };

  /** `gap` is what goes between two blocks: an empty line, or only a line break in a tight list. */
  const block = (items: Token[], indent: string, gap = "\n\n") => {
    let first = true;
    const newBlock = () => {
      if (!first) out.push(chunk(gap, styles.plain));
      first = false;
      if (indent) out.push(chunk(indent, styles.plain));
    };
    for (const token of items) {
      switch (token.type) {
        case "space":
        case "def":
          break;
        case "heading":
          newBlock();
          inline(token.tokens, styles.heading);
          break;
        case "paragraph":
          newBlock();
          inline(token.tokens, styles.plain);
          break;
        case "text":
          newBlock();
          if ("tokens" in token && token.tokens?.length) inline(token.tokens, styles.plain);
          else out.push(chunk(token.text, styles.plain));
          break;
        case "code": {
          newBlock();
          const { lang, text: code } = token as Tokens.Code;
          if (lang) out.push(chunk(`${lang.split(/\s/)[0]}\n${indent}`, styles.quiet));
          code.split("\n").forEach((line, index) => {
            if (index) out.push(chunk(`\n${indent}`, styles.plain));
            out.push(chunk("  ", styles.plain));
            highlight(line, styles, out);
          });
          break;
        }
        case "blockquote": {
          newBlock();
          const start = out.length;
          block((token as Tokens.Blockquote).tokens, "");
          // Each row of the quote starts with a bar.
          out.splice(start, 0, chunk("▎ ", styles.quiet));
          for (let i = start + 1; i < out.length; i++) {
            const piece = out[i];
            if (piece?.text.includes("\n")) out[i] = { ...piece, text: piece.text.replaceAll("\n", `\n${indent}▎ `) };
          }
          break;
        }
        case "list": {
          newBlock();
          const list = token as Tokens.List;
          const start = typeof list.start === "number" ? list.start : 1;
          list.items.forEach((item, index) => {
            if (index) out.push(chunk(`\n${indent}`, styles.plain));
            const mark = item.task ? (item.checked ? "[x] " : "[ ] ") : list.ordered ? `${start + index}. ` : "• ";
            out.push(chunk(mark, styles.quiet));
            const nested = indent + " ".repeat(mark.length);
            const before = out.length;
            block(
              item.tokens.filter((it) => it.type !== "checkbox"),
              "",
              list.loose ? "\n\n" : "\n",
            );
            // Lines after the first line up under the item's text.
            for (let i = before; i < out.length; i++) {
              const piece = out[i];
              if (piece?.text.includes("\n")) out[i] = { ...piece, text: piece.text.replaceAll("\n", `\n${nested}`) };
            }
          });
          break;
        }
        case "table": {
          newBlock();
          const table = token as Tokens.Table;
          // Each cell's own Markdown, such as bold, measured once it is drawn, so that the columns line up.
          const drawn = (cell: Tokens.TableCell | undefined, style: Style) => {
            const pieces: TextChunk[] = [];
            inline(cell?.tokens, style, pieces);
            return { pieces, width: Bun.stringWidth(pieces.map((it) => it.text).join("")) };
          };
          const bold = { ...styles.plain, attributes: TextAttributes.BOLD };
          const header = table.header.map((cell) => drawn(cell, bold));
          const rows = table.rows.map((cells) => cells.map((cell) => drawn(cell, styles.plain)));
          const widths = header.map((cell, column) =>
            Math.max(cell.width, ...rows.map((it) => it[column]?.width ?? 0)),
          );
          const row = (cells: ReturnType<typeof drawn>[]) =>
            cells.forEach((cell, column) => {
              if (column) out.push(chunk("  ", styles.plain));
              out.push(...cell.pieces);
              const last = column === cells.length - 1;
              if (!last) out.push(chunk(" ".repeat(Math.max(0, (widths[column] ?? 0) - cell.width)), styles.plain));
            });
          row(header);
          out.push(chunk(`\n${indent}${widths.map((it) => "─".repeat(it)).join("  ")}`, styles.quiet));
          for (const cells of rows) {
            out.push(chunk(`\n${indent}`, styles.plain));
            row(cells);
          }
          break;
        }
        case "hr":
          newBlock();
          out.push(chunk("───", styles.quiet));
          break;
        default:
          newBlock();
          out.push(chunk(token.raw.trimEnd(), styles.plain));
      }
    }
  };

  block(tokens, "");
  return new StyledText(out);
}

/** All the text of styled text, for tests and for measuring. */
export const plainText = (styled: StyledText) => styled.chunks.map((it) => it.text).join("");
