// How wide the window's columns are (#231), in pixels, apart from React so that it can be tested.

export type Widths = { left: number; right: number };
export const FIRST_WIDTHS: Widths = { left: 380, right: 360 };
/** Below this width the side columns share one place, as tabs, so that the part stays in view. */
export const NARROW_PX = 1000;
export const LEAST_SIDE_PX = 260;
export const LEAST_MIDDLE_PX = 320;
/** What the handles and the space around the columns take. */
const AROUND_PX = 48;

/** Widths that leave the middle column its room, whatever was kept from a larger window. */
export function fitWidths({ left, right }: Widths, windowPx: number): Widths {
  const room = Math.max(2 * LEAST_SIDE_PX, windowPx - AROUND_PX - LEAST_MIDDLE_PX);
  const hold = (value: number, most: number) =>
    Math.round(Math.min(Math.max(value, LEAST_SIDE_PX), Math.max(LEAST_SIDE_PX, most)));
  const first = hold(left, room - LEAST_SIDE_PX);
  return { left: first, right: hold(right, room - first) };
}

export const areWidths = (value: unknown): value is Widths => {
  const it = value as Partial<Widths> | null;
  return typeof it === "object" && Number.isFinite(it?.left) && Number.isFinite(it?.right);
};
