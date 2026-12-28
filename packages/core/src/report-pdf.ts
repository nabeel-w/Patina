// Draws a report as an A4 PDF. See report.ts for what it says.
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, type PDFFont, type PDFPage, rgb } from "pdf-lib";
import regularFile from "../assets/DejaVuSans.ttf" with { type: "file" };
import boldFile from "../assets/DejaVuSans-Bold.ttf" with { type: "file" };
import manifest from "../package.json" with { type: "json" };
import type { Block, Report } from "./report.ts";

const [WIDTH, HEIGHT] = [595.28, 841.89];
const [MARGIN, BOTTOM] = [48, 56];
const ROOM = WIDTH - 2 * MARGIN;
const BODY = 9;
const LEADING = 1.4;
const PAD = 4;
const HEADINGS = { 1: 17, 2: 13, 3: 10 } as const;
const INK = rgb(0.1, 0.1, 0.12);
const QUIET = rgb(0.4, 0.4, 0.44);
const LINE = rgb(0.8, 0.8, 0.83);
const SHADE = rgb(0.95, 0.95, 0.96);

/** Shown for a character that the font doesn't have. */
const UNKNOWN = "�";

type Style = { font: PDFFont; size: number };

/** Splits a text into lines that fit. A word that is too long, such as a hash, is split anywhere. */
export function wrap(text: string, room: number, widthOf: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of text.split(" ")) {
    if (widthOf(line ? `${line} ${word}` : word) <= room) {
      line = line ? `${line} ${word}` : word;
      continue;
    }
    if (line) lines.push(line);
    while (widthOf(word) > room) {
      const letters = [...word];
      let fits = 1;
      while (fits < letters.length && widthOf(letters.slice(0, fits + 1).join("")) <= room) fits++;
      lines.push(letters.slice(0, fits).join(""));
      word = letters.slice(fits).join("");
    }
    line = word;
  }
  lines.push(line);
  return lines;
}

export async function pdfOf(report: Report): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  // Without ligatures, so that searching for "fillet" finds it.
  const embed = async (file: string) =>
    pdf.embedFont(await Bun.file(file).bytes(), { subset: true, features: { liga: false } });
  const [regular, bold] = [await embed(regularFile), await embed(boldFile)];
  pdf.setTitle(`Design report: ${report.title}`);
  pdf.setCreator(`Patina ${manifest.version}`);
  pdf.setProducer(`Patina ${manifest.version}`);
  pdf.setLanguage("en-GB");
  pdf.setCreationDate(report.createdAt);
  pdf.setModificationDate(report.createdAt);

  const known = new Set(regular.getCharacterSet());
  let isIncomplete = false;
  const shown = (text: string) =>
    [...text]
      .map((letter) => {
        if (known.has(letter.codePointAt(0) as number)) return letter;
        isIncomplete = true;
        return UNKNOWN;
      })
      .join("");

  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const turn = () => {
    page = pdf.addPage([WIDTH, HEIGHT]);
    pages.push(page);
    y = HEIGHT - MARGIN;
  };
  turn();
  const need = (height: number) => {
    if (y - height < BOTTOM) turn();
  };
  // Measured one character at a time and kept, because measuring every line again is slow in a long report.
  const widths = new Map<PDFFont, Map<string, number>>([
    [regular, new Map()],
    [bold, new Map()],
  ]);
  const widthOf = (text: string, { font, size }: Style) => {
    const known = widths.get(font) as Map<string, number>;
    let total = 0;
    for (const letter of text) {
      const width = known.get(letter) ?? font.widthOfTextAtSize(letter, 1);
      known.set(letter, width);
      total += width;
    }
    return total * size;
  };
  const split = (text: string, style: Style, room: number) => wrap(shown(text), room, (it) => widthOf(it, style));
  /** Draws lines from the top at `from`, and returns where they end. */
  const put = (lines: string[], { font, size }: Style, x: number, from: number, color = INK) => {
    for (const line of lines) {
      page.drawText(line, { x, y: from - size, size, font, color });
      from -= size * LEADING;
    }
    return from;
  };
  /** Lines of ordinary text, which may go on over a page. */
  const flow = (lines: string[], style: Style, x: number, color = INK) => {
    for (const line of lines) {
      need(style.size * LEADING);
      y = put([line], style, x, y, color);
    }
  };

  const drawTable = ({ head, rows, widths }: Extract<Block, { kind: "table" }>) => {
    const columns = widths.map((it) => it * ROOM);
    const drawRow = (cells: string[], isHead: boolean) => {
      const styles = cells.map((_, column): Style => {
        const strong = isHead || (!head && column === 0);
        return { font: strong ? bold : regular, size: BODY - 1 };
      });
      let rest = cells.map((cell, column) =>
        split(cell, styles[column] as Style, (columns[column] as number) - 2 * PAD),
      );
      // A row longer than what is left goes to the next page, and one longer than a page goes on there.
      const line = (BODY - 1) * LEADING;
      const whole = HEIGHT - MARGIN - BOTTOM - 2 * PAD - 3 * line;
      for (;;) {
        const longest = Math.max(...rest.map((it) => it.length));
        const count = Math.min(longest, Math.floor(whole / line));
        const height = count * line + 2 * PAD;
        if (y - height < BOTTOM) {
          turn();
          if (head && !isHead) drawRow(head, true);
        }
        if (isHead) page.drawRectangle({ x: MARGIN, y: y - height, width: ROOM, height, color: SHADE });
        let x = MARGIN;
        rest.forEach((lines, column) => {
          put(lines.slice(0, count), styles[column] as Style, x + PAD, y - PAD);
          x += columns[column] as number;
        });
        y -= height;
        page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + ROOM, y }, thickness: 0.5, color: LINE });
        rest = rest.map((lines) => lines.slice(count));
        if (rest.every((lines) => !lines.length)) return;
      }
    };
    if (head) drawRow(head, true);
    for (const cells of rows) drawRow(cells, false);
    y -= 8;
  };

  const drawBlock = async (block: Block) => {
    switch (block.kind) {
      case "heading": {
        const style = { font: bold, size: HEADINGS[block.level] };
        const lines = split(block.text, style, ROOM);
        // Never alone at the foot of a page.
        need(lines.length * style.size * LEADING + 60);
        if (y < HEIGHT - MARGIN) y -= block.level === 3 ? 4 : 10;
        flow(lines, style, MARGIN);
        y -= 4;
        return;
      }
      case "text": {
        const style = { font: block.strong ? bold : regular, size: block.strong ? BODY + 1 : BODY };
        flow(split(block.text, style, ROOM), style, MARGIN);
        y -= 5;
        return;
      }
      case "list": {
        const style = { font: regular, size: BODY };
        for (const item of block.items) {
          need(BODY * LEADING);
          put(["•"], style, MARGIN + 2, y);
          flow(split(item, style, ROOM - 14), style, MARGIN + 14);
          y -= 2;
        }
        y -= 4;
        return;
      }
      case "table":
        return drawTable(block);
      case "image": {
        const image = await pdf.embedPng(block.png);
        const { width, height } = image.scaleToFit(ROOM, 230);
        const style = { font: regular, size: BODY - 1.5 };
        const lines = split(block.text, style, ROOM);
        need(height + lines.length * style.size * LEADING + 12);
        page.drawImage(image, { x: MARGIN + (ROOM - width) / 2, y: y - height, width, height });
        y -= height + 4;
        flow(lines, style, MARGIN, QUIET);
        y -= 5;
      }
    }
  };
  for (const block of report.blocks) await drawBlock(block);
  if (isIncomplete)
    await drawBlock({
      kind: "text",
      text: `Some characters aren't in this PDF's font, and are shown as ${UNKNOWN}. The Markdown report has them.`,
    });

  const small = { font: regular, size: 7.5 };
  pages.forEach((it, index) => {
    page = it;
    const place = `Page ${index + 1} of ${pages.length}`;
    put([split(report.title, small, ROOM - 90)[0] ?? ""], small, MARGIN, BOTTOM - 16, QUIET);
    put([place], small, WIDTH - MARGIN - regular.widthOfTextAtSize(place, small.size), BOTTOM - 16, QUIET);
  });
  return pdf.save();
}
