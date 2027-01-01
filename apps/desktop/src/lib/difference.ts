// The two-sided colour scale for how far a scan lies from the part (#270): pale where they agree, blue where the scan has
// less and copper where it has more. Neither is a result's colour. Checked in OKLab, also as people with protanopia and
// deuteranopia see them: the ends are at least 20 apart, and each at least 25 from the middle.
import { COLOURS } from "@patina/ui";

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
};
const [LESS, SAME, MORE] = [rgb(COLOURS.cobalt), rgb(COLOURS.bone), rgb(COLOURS.copper)];

/** The colour at `t`, from 0 (less) through 0.5 (the same) to 1 (more). */
export function difference(t: number): Rgb {
  const clamped = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0.5;
  const end = clamped < 0.5 ? LESS : MORE;
  const share = Math.abs(clamped - 0.5) * 2;
  return SAME.map((it, channel) => it + ((end[channel] as number) - it) * share) as Rgb;
}

/** Where the scan has nothing: dark, because Ash is too close to the pale colours of this scale. */
export const NOT_SCANNED_RGB = rgb(COLOURS.slag);

/** CSS for a bar that shows the scale from left to right. */
export const DIFFERENCE_GRADIENT = `linear-gradient(to right, ${COLOURS.cobalt}, ${COLOURS.bone}, ${COLOURS.copper})`;
