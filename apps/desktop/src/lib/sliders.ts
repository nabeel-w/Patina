// The arithmetic behind the parameter sliders (#55), kept apart from React so that it can be tested on its own.
import type { Slider } from "@patina/app-protocol";

/** A slider can be drawn only when the model gives both ends. Otherwise the value is typed. */
export const hasRange = (slider: Slider): slider is Slider & { min: number; max: number } =>
  slider.min !== undefined && slider.max !== undefined && slider.max > slider.min;

/** A round step that gives about a hundred positions between the ends. */
export function stepFor(slider: Slider): number {
  if (!hasRange(slider)) return 0.01;
  const span = slider.max - slider.min;
  return 10 ** Math.floor(Math.log10(span / 100));
}

/** A typed value, held to the model's ends, or undefined if it isn't a number. */
export function valueFrom(text: string, slider: Slider): number | undefined {
  // Number("") is 0, which would hide a missing value.
  const value = text.trim() === "" ? Number.NaN : Number(text.trim().replace(",", "."));
  if (!Number.isFinite(value)) return undefined;
  return Math.min(slider.max ?? Number.POSITIVE_INFINITY, Math.max(slider.min ?? Number.NEGATIVE_INFINITY, value));
}

/** As few digits as the step needs, so that 2.5000001 shows as 2.5. */
export function shown(value: number, slider: Slider): string {
  const digits = Math.max(0, Math.min(6, -Math.floor(Math.log10(stepFor(slider)))));
  return Number(value.toFixed(digits)).toString();
}

/** The values that differ from params.json, which is what saving a version would change. */
export const unsaved = (sliders: Slider[], values: Record<string, number>) =>
  sliders.filter((it) => values[it.name] !== undefined && values[it.name] !== it.saved);
