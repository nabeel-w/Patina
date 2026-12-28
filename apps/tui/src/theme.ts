// The colours in docs/design.md, a 16-colour set for simpler terminals, and none at all for NO_COLOR.
import { RGBA } from "@opentui/core";

export type Colours = "full" | "16" | "none";

/** OpenTUI assumes full colour on some systems whatever the terminal can do, so Patina decides for itself. */
export function chooseColours(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): Colours {
  if (env.NO_COLOR) return "none";
  if (/^(truecolor|24bit)$/i.test(env.COLORTERM ?? "")) return "full";
  // The Windows console and Windows Terminal both show full colour, but don't set COLORTERM.
  if (platform === "win32" && (env.WT_SESSION || !env.TERM)) return "full";
  return "16";
}

const PALETTE = {
  background: ["#12100E", undefined],
  raised: ["#25201B", undefined],
  divider: ["#3A322B", 8],
  text: ["#F2E6D5", undefined],
  secondary: ["#A8998A", 7],
  /** Main actions and the current selection. */
  accent: ["#E06C36", 3],
  highlight: ["#C98A5B", 6],
  fail: ["#EF5B5B", 9],
  warning: ["#D9A441", 11],
} as const satisfies Record<string, readonly [string, number | undefined]>;

export type Theme = Record<keyof typeof PALETTE, RGBA>;

/** Verdigris isn't here on purpose: it means that a requirement passed, and nothing in this app says that yet. */
export function themeFor(colours: Colours): Theme {
  const theme = {} as Theme;
  for (const name of Object.keys(PALETTE) as (keyof typeof PALETTE)[]) {
    const [hex, index] = PALETTE[name];
    const isBackground = name === "background" || name === "raised";
    theme[name] =
      colours === "full"
        ? RGBA.fromHex(hex)
        : colours === "16" && index !== undefined
          ? RGBA.fromIndex(index)
          : isBackground
            ? RGBA.defaultBackground()
            : RGBA.defaultForeground();
  }
  return theme;
}
