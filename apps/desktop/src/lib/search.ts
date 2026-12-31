// The form behind "Make it lighter…" (#259), kept apart from React so that it can be tested on its own. The core does the
// search, and decides what it finds.
import type { Proposal, SearchAsked, Slider, Trial } from "@patina/app-protocol";
import { hasRange } from "./sliders.ts";
import { typedNumber } from "./typed.ts";

/** One size in the form, as typed. */
export type Allowed = { may: boolean; from: string; to: string };
export type SearchForm = { sizes: Record<string, Allowed>; trials: string; minutes: string };

/** Every size with limits from the model may change, unless the person says otherwise, or said so in `before`. */
export const firstForm = (sliders: Slider[], before?: SearchForm): SearchForm => ({
  sizes: Object.fromEntries(
    sliders.map((it) => [
      it.name,
      before?.sizes[it.name] ?? {
        may: hasRange(it),
        from: it.min === undefined ? "" : String(it.min),
        to: it.max === undefined ? "" : String(it.max),
      },
    ]),
  ),
  trials: before?.trials ?? "100",
  minutes: before?.minutes ?? "60",
});

/**
 * What to ask of the core, or what is wrong in the form. `standsAt` is where a slider stands now, which a size that may not
 * change is held at.
 */
export function searchFrom(
  form: SearchForm,
  sliders: Slider[],
  standsAt: (slider: Slider) => number,
): { search: SearchAsked } | { problem: string } {
  const limits: SearchAsked["limits"] = {};
  let changing = 0;
  for (const slider of sliders) {
    const allowed = form.sizes[slider.name];
    if (!allowed?.may) {
      // The search leaves one without limits alone by itself.
      if (hasRange(slider)) limits[slider.name] = { min: standsAt(slider), max: standsAt(slider) };
      continue;
    }
    const [min, max] = [typedNumber(allowed.from), typedNumber(allowed.to)];
    if (!Number.isFinite(min) || !Number.isFinite(max))
      return { problem: `Type how small and how large ${slider.label} may get.` };
    if (!(min < max)) return { problem: `For ${slider.label}, the smallest has to be less than the largest.` };
    if (min < (slider.min ?? min) || max > (slider.max ?? max))
      return {
        problem: `The model allows ${slider.min ?? "any"} to ${slider.max ?? "any"} for ${slider.label}. Stay inside that.`,
      };
    limits[slider.name] = { min, max };
    changing++;
  }
  if (!changing) return { problem: "Tick at least one size that may change." };
  const [trials, minutes] = [typedNumber(form.trials), typedNumber(form.minutes)];
  if (!Number.isInteger(trials) || trials < 2 || trials > 10_000)
    return { problem: "The number of designs has to be a whole number from 2 to 10000." };
  if (!(minutes > 0 && minutes <= 10_080))
    return { problem: "The minutes have to be more than 0, and at most a week, 10080." };
  return { search: { limits, trials, minutes } };
}

/** How a search goes, and what it proposed. */
export type Search = {
  /** The values that weren't saved yet when it began. What it proposes goes with these, whatever moved since. */
  from: Record<string, number>;
  tried: number;
  good: number;
  lightest?: Trial;
  recent: Trial[];
  proposal?: Proposal;
};

const MOST_RECENT = 5;

/** With one more design, the newest first. */
export function withTrial(search: Search, trial: Trial): Search {
  const { lightest } = search;
  const isLighter =
    trial.good &&
    trial.volumeMm3 !== undefined &&
    (lightest?.volumeMm3 === undefined || trial.volumeMm3 < lightest.volumeMm3);
  return {
    ...search,
    tried: trial.number,
    good: search.good + (trial.good ? 1 : 0),
    recent: [trial, ...search.recent].slice(0, MOST_RECENT),
    ...(isLighter ? { lightest: trial } : {}),
  };
}

export const cm3 = (mm3: number) => `${(mm3 / 1000).toFixed(2)} cm³`;

/** "21.7% less", or more, or about the same. */
export function difference({ was, value }: Proposal["volumeMm3"]): string {
  const percent = (value / was - 1) * 100;
  if (Math.abs(percent) < 0.05) return "about the same";
  return `${Math.abs(percent).toFixed(1)}% ${percent < 0 ? "less" : "more"}`;
}
