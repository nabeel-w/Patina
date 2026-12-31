// The colours of docs/design.md, the only place the desktop app takes them from (#51). theme.css repeats them for
// Tailwind, and a test checks that the two agree and that every text colour is readable on every surface.

export const COLOURS = {
  soot: "#12100E",
  iron: "#1A1714",
  slag: "#25201B",
  seam: "#3A322B",
  bone: "#F2E6D5",
  ash: "#A8998A",
  rust: "#E06C36",
  copper: "#C98A5B",
  verdigris: "#5DAE98",
  crimson: "#EF5B5B",
  amber: "#D9A441",
  cobalt: "#4C8FDB",
  mallow: "#C2609C",
} as const;
export type Colour = keyof typeof COLOURS;

/** What each colour is for. A result's colour always comes with an icon and a word. */
export const ROLES = {
  background: "soot",
  panel: "iron",
  raised: "slag",
  divider: "seam",
  text: "bone",
  muted: "ash",
  action: "rust",
  link: "copper",
  pass: "verdigris",
  fail: "crimson",
  doubt: "amber",
} as const satisfies Record<string, Colour>;

/**
 * What tells the shapes of a comparison apart, together with a marker of their own for each. None of them is a result's colour.
 * Checked in OKLab, also as people with protanopia and deuteranopia see them: every pair is at least 10 apart, and 15 for others.
 */
export const SHAPE_COLOURS = ["copper", "cobalt", "mallow"] as const satisfies readonly Colour[];

export const SURFACES = ["soot", "iron", "slag"] as const satisfies readonly Colour[];
/** Every colour that text is drawn in. Seam is only for lines. */
export const TEXT = [
  "bone",
  "ash",
  "rust",
  "copper",
  "verdigris",
  "crimson",
  "amber",
] as const satisfies readonly Colour[];
/** Text on a rust button. */
export const ON_ACTION = "soot" satisfies Colour;

/** WCAG 2.2's contrast ratio between two colours given as #RRGGBB. */
export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

function luminance(hex: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`${hex} isn't a colour written as #RRGGBB.`);
  const [r, g, b] = match.slice(1).map((it) => {
    const value = Number.parseInt(it, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
