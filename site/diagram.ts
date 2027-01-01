// Draws the documents' small Mermaid flowcharts as SVG when the site is built, so that no visitor has to load Mermaid.
// It knows only what they use: boxes, arrows and labels. Anything else stops the build.
import { fromHtml, toHtml } from "./paths.ts";

type Box = { id: string; lines: string[]; row: number; x: number; y: number; width: number; height: number };
type Arrow = { from: string; to: string; label: string[]; both: boolean };

const LINE = 19;
const GAP_X = 28;
const GAP_Y = 62;
const wide = (lines: string[], letter: number) => Math.max(0, ...lines.map((it) => it.length)) * letter;
const split = (text: string) => text.split(/<br\s*\/?>/);

export function parseDiagram(source: string): { boxes: Map<string, string[]>; arrows: Arrow[] } {
  const boxes = new Map<string, string[]>();
  const arrows: Arrow[] = [];
  const [head, ...lines] = source
    .split("\n")
    .map((it) => it.trim())
    .filter(Boolean);
  if (!/^flowchart (LR|TB)$/.test(head ?? ""))
    throw new Error(`The site can't draw a diagram that starts with "${head}".`);
  const box = (text: string) => {
    const match = /^(\w+)(?:\["([^"]+)"\])?$/.exec(text.trim());
    if (!match?.[1]) throw new Error(`The site can't draw "${text}" in a diagram.`);
    if (match[2]) boxes.set(match[1], split(match[2]));
    else if (!boxes.has(match[1])) throw new Error(`"${match[1]}" in a diagram has no text before its first arrow.`);
    return match[1];
  };
  for (const line of lines) {
    const arrow = /^(.+?)\s+(?:(<-->)|-->|--\s*"([^"]+)"\s*-->)\s+(.+)$/.exec(line);
    if (!arrow) {
      box(line);
      continue;
    }
    const from = box(arrow[1] as string);
    arrows.push({ from, to: box(arrow[4] as string), label: arrow[3] ? split(arrow[3]) : [], both: Boolean(arrow[2]) });
  }
  return { boxes, arrows };
}

export function drawDiagram(source: string): string {
  const { boxes: texts, arrows } = parseDiagram(source);
  // A page can have several diagrams, and an id only once.
  const tip = `tip-${Bun.hash(source).toString(36)}`;
  const order = [...texts.keys()];
  // An arrow to a box that was named earlier goes back up. All the others decide the rows.
  const back = new Set<Arrow>();
  const open = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string) => {
    open.add(id);
    for (const it of arrows.filter((arrow) => arrow.from === id)) {
      if (open.has(it.to)) back.add(it);
      else if (!done.has(it.to)) visit(it.to);
    }
    open.delete(id);
    done.add(id);
  };
  for (const id of order) if (!done.has(id)) visit(id);
  const down = arrows.filter((it) => !back.has(it));
  const rows = new Map<string, number>();
  const row = (id: string): number => {
    const known = rows.get(id);
    if (known !== undefined) return known;
    const above = down.filter((it) => it.to === id).map((it) => row(it.from) + 1);
    rows.set(id, Math.max(0, ...above));
    return rows.get(id) as number;
  };
  order.forEach(row);

  // An arrow past a row gets a place of its own there, or it would run behind a box and seem to lead to it.
  const paths = new Map<Arrow, string[]>();
  const steps: [string, string][] = [];
  for (const it of down) {
    const path = [it.from];
    for (let level = row(it.from) + 1; level < row(it.to); level++) {
      const place = `${it.from}>${it.to}@${level}`;
      rows.set(place, level);
      path.push(place);
    }
    path.push(it.to);
    paths.set(it, path);
    path.slice(1).forEach((to, index) => {
      steps.push([path[index] as string, to]);
    });
  }

  const boxes = new Map<string, Box>();
  const levels: string[][] = [];
  for (const level of [...new Set(rows.values())].sort((a, b) => a - b)) {
    // Each box goes below those that lead to it, which keeps most arrows from crossing.
    const above = levels.at(-1) ?? [];
    const middle = (id: string) => {
      const from = steps.filter((it) => it[1] === id).map((it) => above.indexOf(it[0]));
      return from.length ? from.reduce((sum, it) => sum + it, 0) / from.length : 0;
    };
    levels.push([...rows.keys()].filter((id) => rows.get(id) === level).sort((a, b) => middle(a) - middle(b)));
  }
  const lines = (id: string) => texts.get(id) ?? [];
  const widthOf = (id: string) => (texts.has(id) ? wide(lines(id), 7.6) + 28 : 8);
  const rowWidth = (ids: string[]) => ids.reduce((sum, id) => sum + widthOf(id) + GAP_X, -GAP_X);
  const across = Math.max(...levels.map(rowWidth));
  let y = 8;
  for (const [level, ids] of levels.entries()) {
    let x = 8 + (across - rowWidth(ids)) / 2;
    const height = Math.max(...ids.map((id) => lines(id).length)) * LINE + 18;
    for (const id of ids) {
      boxes.set(id, { id, lines: lines(id), row: level, x, y, width: widthOf(id), height });
      x += widthOf(id) + GAP_X;
    }
    y += height + GAP_Y;
  }
  const box = (id: string) => boxes.get(id) as Box;

  const shapes: string[] = [];
  const labels: string[] = [];
  const label = (words: string[], x: number, middle: number) => {
    if (words.length === 0) return;
    const width = wide(words, 6.8) + 12;
    const height = words.length * 16 + 6;
    labels.push(
      `<rect class="label" x="${round(x - width / 2)}" y="${round(middle - height / 2)}" width="${round(width)}" height="${height}" rx="3"/>`,
      ...words.map((it, i) => text(it, x, middle - height / 2 + 15 + i * 16, "small")),
    );
  };
  // Several arrows at one side of a box share its width, in the order of their other ends.
  const spread = (id: string, other: string, end: 0 | 1) => {
    const all = steps.filter((it) => it[end] === id).map((it) => it[1 - end] as string);
    all.sort((a, b) => box(a).x - box(b).x);
    return box(id).x + (box(id).width * (all.indexOf(other) + 1)) / (all.length + 1);
  };
  for (const [it, path] of paths) {
    let line = "";
    path.slice(1).forEach((id, index) => {
      const [from, to] = [box(path[index] as string), box(id)];
      const [x1, x2] = [spread(from.id, id, 0), spread(id, from.id, 1)];
      const isLast = id === it.to;
      const [y1, y2] = [from.y + from.height, to.y - (isLast ? 3 : 0)];
      // The last bit is straight, because that is where the tip gets its direction from.
      const bend = (to.y - y1 - 14) / 2;
      line += `${line ? "" : `M${round(x1)} ${round(y1)}`}C${round(x1)} ${round(y1 + bend)} ${round(x2)} ${round(y1 + bend)} ${round(x2)} ${round(y1 + 2 * bend)}V${round(isLast ? y2 : y2 + to.height)}`;
      if (index === 0) label(it.label, (x1 + x2) / 2, y1 + GAP_Y / 2 - 6);
    });
    shapes.push(`<path d="${line}"${it.both ? ` marker-start="url(#${tip})"` : ""} marker-end="url(#${tip})"/>`);
  }
  // Arrows back up run beside everything, the lowest furthest out, with their words above where they start.
  const returns = [...back].sort((a, b) => box(a.from).row - box(b.from).row);
  const room = (it: Arrow) => box(it.from).x + box(it.from).width + (it.label.length ? wide(it.label, 6.8) + 24 : 0);
  let lane = Math.max(8 + across, ...returns.map(room)) + 12;
  for (const it of returns) {
    const [from, to] = [box(it.from), box(it.to)];
    const [y1, y2] = [from.y + from.height / 2, to.y + to.height / 2];
    const start = from.x + from.width;
    shapes.push(
      `<path d="M${round(start)} ${round(y1)}H${round(lane)}V${round(y2)}H${round(to.x + to.width + 3)}" marker-end="url(#${tip})"/>`,
    );
    label(it.label, start + 6 + wide(it.label, 6.8) / 2 + 6, y1 - it.label.length * 8 - 5);
    lane += 22;
  }
  const right = returns.length ? lane - 12 : across + 8;

  for (const it of [...boxes.values()].filter((one) => texts.has(one.id)))
    shapes.push(
      `<rect x="${round(it.x)}" y="${round(it.y)}" width="${round(it.width)}" height="${it.height}" rx="6"/>`,
      ...it.lines.map((line, i) =>
        text(
          line,
          it.x + it.width / 2,
          it.y + it.height / 2 - (it.lines.length * LINE) / 2 + 14 + i * LINE,
          i ? "small" : "",
        ),
      ),
    );
  const name = (id: string) => (texts.get(id) as string[]).join(" ");
  const words = arrows.map(
    (it) => `${name(it.from)} → ${name(it.to)}${it.label.length ? ` (${it.label.join(" ")})` : ""}`,
  );
  const height = y - GAP_Y + 8;
  return `<div class="scroll"><svg class="diagram" viewBox="0 0 ${round(right + 8)} ${round(height)}" width="${round(right + 8)}" height="${round(height)}" role="img" aria-label="${toHtml(`Diagram. ${words.join(". ")}.`)}"><defs><marker id="${tip}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 8 4 0 8Z"/></marker></defs>${shapes.join("")}${labels.join("")}</svg></div>`;
}

const round = (value: number) => Math.round(value * 10) / 10;
const text = (words: string, x: number, y: number, kind: string) =>
  `<text${kind ? ` class="${kind}"` : ""} x="${round(x)}" y="${round(y)}">${toHtml(fromHtml(words))}</text>`;
