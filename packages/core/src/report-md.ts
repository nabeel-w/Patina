// Draws a report as Markdown (GitHub's kind). See report.ts for what it says.
import type { Block, Report } from "./report.ts";

/**
 * Text from a model or a file, so that it can't become a heading, a row, a link, an image or HTML. Without this, a name
 * could look like a result of its own.
 */
export const escaped = (text: string) =>
  text
    .replace(/[\\`*{}[\]#|~!]/g, "\\$&")
    // Inside a word, such as load_face or a web address, it means nothing.
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    // GitHub makes links of bare addresses, so a model could put one in a result.
    .replace(/:(?=\/\/)/g, "\\:")
    .replace(/\b(www)\./gi, "$1\\.");

/** As above, for text at the start of a line, where "- ", "1. " or "===" would mean something. */
const startingLine = (text: string) => escaped(text).replace(/^(\d*)([-+=.)])/, "$1\\$2");

/** A file beside the report. "#" and "?" would end its name. */
export const linkTo = (file: string) => encodeURIComponent(file);

const row = (cells: string[]) => `| ${cells.map(escaped).join(" | ")} |`;

function draw(block: Block, image: string): string {
  switch (block.kind) {
    case "heading":
      return `${"#".repeat(block.level)} ${escaped(block.text)}`;
    case "text":
      return block.strong ? `**${escaped(block.text)}**` : startingLine(block.text);
    case "list":
      return block.items.map((it) => `- ${startingLine(it)}`).join("\n");
    case "table": {
      const head = block.head ?? block.widths.map(() => "");
      return [row(head), `| ${head.map(() => "---").join(" | ")} |`, ...block.rows.map(row)].join("\n");
    }
    case "image":
      return `![${escaped(block.text)}](<${linkTo(image)}>)\n\n${startingLine(block.text)}`;
  }
}

export const markdownOf = ({ blocks }: Report, image: string) =>
  `${blocks.map((block) => draw(block, image)).join("\n\n")}\n`;
