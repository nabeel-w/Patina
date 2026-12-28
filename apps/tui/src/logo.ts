// The logo in docs/assets/logo.svg, drawn with half-block characters for the landing screen (#171). Each character is
// two square pixels, one above the other, so the shapes keep their proportions. docs/design.md: the logo is never
// recoloured, outlined or given effects, so each pixel takes one of its three colours, or none.

/** The parts of the logo, by colour. */
export type LogoPart = "rust" | "core" | "verdigris";

type Point = readonly [number, number];

/** The four shapes in logo.svg, in its 280 × 280 box, and the part each one is. Later shapes are drawn on top. */
const SHAPES: readonly { part: LogoPart; points: readonly Point[] }[] = [
  {
    part: "rust",
    points: [
      [140, 20],
      [248, 76],
      [204, 101],
      [140, 69],
      [76, 101],
      [32, 76],
    ],
  },
  {
    part: "rust",
    points: [
      [26, 88],
      [76, 114],
      [76, 259],
      [26, 228],
    ],
  },
  {
    part: "core",
    points: [
      [140, 90],
      [188, 114],
      [140, 142],
      [140, 204],
      [92, 179],
      [92, 114],
    ],
  },
  {
    part: "verdigris",
    points: [
      [254, 88],
      [254, 190],
      [147, 259],
      [147, 210],
      [204, 173],
      [204, 114],
    ],
  },
];

/** The box in logo.svg. */
const BOX = 280;
/** What the logo's shapes cover inside the box, so that the drawing wastes no rows on empty space. */
const COVERED = { left: 26, right: 254, top: 20, bottom: 259 };

/** Even-odd rule, as SVG fills these shapes, which don't cross themselves. */
function inside([x, y]: Point, points: readonly Point[]): boolean {
  let within = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i] as Point;
    const [xj, yj] = points[j] as Point;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}

/** The part at a point of the box, or none. */
export function partAt(point: Point): LogoPart | undefined {
  let found: LogoPart | undefined;
  for (const { part, points } of SHAPES) if (inside(point, points)) found = part;
  return found;
}

/**
 * The logo as square pixels, `size` across and as many down, each the part that covers most of it, or none when less
 * than half of it is covered. Each pixel is sampled 4 × 4 times.
 */
export function logoPixels(size: number): (LogoPart | undefined)[][] {
  const width = COVERED.right - COVERED.left;
  const height = COVERED.bottom - COVERED.top;
  // Square pixels, so the taller side sets the scale, and the other is centred.
  const scale = Math.max(width, height) / size;
  const left = COVERED.left - (size * scale - width) / 2;
  const top = COVERED.top - (size * scale - height) / 2;
  const samples = 4;
  const rows: (LogoPart | undefined)[][] = [];
  for (let row = 0; row < size; row++) {
    const pixels: (LogoPart | undefined)[] = [];
    for (let column = 0; column < size; column++) {
      const counts = new Map<LogoPart, number>();
      for (let sy = 0; sy < samples; sy++)
        for (let sx = 0; sx < samples; sx++) {
          const x = left + (column + (sx + 0.5) / samples) * scale;
          const y = top + (row + (sy + 0.5) / samples) * scale;
          const part = x >= 0 && x <= BOX && y >= 0 && y <= BOX ? partAt([x, y]) : undefined;
          if (part) counts.set(part, (counts.get(part) ?? 0) + 1);
        }
      let best: LogoPart | undefined;
      let most = 0;
      let covered = 0;
      for (const [part, count] of counts) {
        covered += count;
        if (count > most) [best, most] = [part, count];
      }
      pixels.push(covered * 2 >= samples * samples ? best : undefined);
    }
    rows.push(pixels);
  }
  return rows;
}

/** One character: the upper pixel's part in the foreground and the lower one's in the background, or a space. */
export type LogoCell = { text: "▀" | "▄" | "█" | " "; fg?: LogoPart; bg?: LogoPart };

/** The logo in rows of characters, `size` columns wide and half as many rows high. `size` must be even. */
export function logoCells(size: number): LogoCell[][] {
  if (size < 2 || size % 2) throw new RangeError("The logo needs an even number of columns, 2 or more.");
  const pixels = logoPixels(size);
  const rows: LogoCell[][] = [];
  for (let row = 0; row < size; row += 2) {
    const upper = pixels[row] ?? [];
    const lower = pixels[row + 1] ?? [];
    rows.push(
      upper.map((top, column): LogoCell => {
        const bottom = lower[column];
        if (top && bottom) return top === bottom ? { text: "█", fg: top } : { text: "▀", fg: top, bg: bottom };
        if (top) return { text: "▀", fg: top };
        if (bottom) return { text: "▄", fg: bottom };
        return { text: " " };
      }),
    );
  }
  return rows;
}
