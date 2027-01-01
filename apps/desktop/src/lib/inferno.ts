// The Inferno colour scale (#57): even in lightness, readable in grey and by most colour-blind people, unlike a rainbow.
// docs/design.md asks for it. These are its colours at eight evenly spaced points, from matplotlib's table (CC0), between
// which the scale is drawn straight.

export const STOPS = [
  [0, 0, 4],
  [40, 11, 84],
  [101, 21, 110],
  [159, 42, 99],
  [212, 72, 66],
  [245, 125, 21],
  [250, 193, 39],
  [252, 255, 164],
] as const;

/** The colour at `t`, from 0 (black) to 1 (pale yellow), as red, green and blue from 0 to 1. */
export function inferno(t: number): [number, number, number] {
  const clamped = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  const at = clamped * (STOPS.length - 1);
  const index = Math.min(STOPS.length - 2, Math.floor(at));
  const share = at - index;
  const [low, high] = [STOPS[index], STOPS[index + 1]] as [readonly number[], readonly number[]];
  return [0, 1, 2].map(
    (channel) => ((low[channel] as number) * (1 - share) + (high[channel] as number) * share) / 255,
  ) as [number, number, number];
}

/** CSS for a bar that shows the scale from left to right. */
export const INFERNO_GRADIENT = `linear-gradient(to right, ${STOPS.map(([r, g, b]) => `rgb(${r} ${g} ${b})`).join(", ")})`;
