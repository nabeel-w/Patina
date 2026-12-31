"use client";

import type { Slider } from "@patina/app-protocol";
import { Button, IconButton } from "@patina/ui";
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { OptimiseDialog, SearchCard } from "@/components/optimise.tsx";
import type { SearchForm } from "@/lib/search.ts";
import { hasRange, shown, stepFor, valueFrom } from "@/lib/sliders.ts";
import type { Design } from "@/lib/use-design.ts";

function Size({ slider, design, ready }: { slider: Slider; design: Design; ready: boolean }) {
  /** What is being typed, until it is done. */
  const [typed, setTyped] = useState<string>();
  const mine = design.moved[slider.name];
  const value = mine?.value ?? slider.saved;
  const id = `size-${slider.name}`;
  const unit = slider.unit ? ` ${slider.unit}` : "";
  const text = (it: number) => `${shown(it, slider)}${unit}`;
  // Moving one would stop a search, which starts from where they are, or a design that is being put in the project.
  const busy = design.status?.running && design.status.kind !== "preview" && design.status.kind !== "check";
  const off = !ready || busy;
  /** params.json changed since the person moved this one, so they choose which value counts. */
  const clash = mine !== undefined && mine.from !== slider.saved;
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="min-w-0 text-sm text-bone">
          {slider.label}
          {mine ? <span className="ml-2 text-xs text-copper">was {text(slider.saved)}</span> : null}
        </label>
        <span className="flex shrink-0 items-center gap-1">
          <input
            id={hasRange(slider) ? undefined : id}
            aria-label={`${slider.label}, typed`}
            className="w-20 rounded-md border border-seam bg-slag px-1.5 py-0.5 text-right font-mono text-sm text-bone"
            inputMode="decimal"
            disabled={off}
            value={typed ?? shown(value, slider)}
            onChange={(event) => setTyped(event.target.value)}
            onBlur={(event) => {
              const parsed = valueFrom(event.target.value, slider);
              setTyped(undefined);
              // Only what was really typed counts, so that leaving the field never rounds a value away.
              if (parsed !== undefined && event.target.value !== shown(value, slider)) design.set(slider, parsed);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") setTyped(undefined);
            }}
          />
          <span className="w-7 font-mono text-xs text-ash">{slider.unit ?? ""}</span>
          <IconButton
            icon={RotateCcw}
            size={14}
            className="size-7"
            label={mine ? `Put back ${text(slider.saved)}` : `Use the model's own value, ${text(slider.default)}`}
            disabled={off || (!mine && slider.saved === slider.default)}
            onClick={() => design.set(slider, mine ? slider.saved : slider.default)}
          />
        </span>
      </div>
      {hasRange(slider) ? (
        <div className="flex items-center gap-2 font-mono text-xs text-ash">
          <span>{shown(slider.min, slider)}</span>
          <input
            id={id}
            type="range"
            min={slider.min}
            max={slider.max}
            step={stepFor(slider)}
            value={value}
            disabled={off}
            className="min-w-0 flex-1 accent-copper"
            onPointerDown={design.hold}
            onChange={(event) => design.set(slider, Number(event.target.value))}
          />
          <span>{shown(slider.max, slider)}</span>
        </div>
      ) : (
        <p className="text-xs text-ash">The model gives no limits for this one, so type a value.</p>
      )}
      {clash ? (
        <div role="alert" className="rounded-md border border-amber p-2 text-xs text-bone">
          <p>? This changed to {text(slider.saved)} in the project after you moved it. Which one counts?</p>
          <span className="mt-1 flex gap-2">
            <Button className="px-2 py-1 text-xs" onClick={() => design.set(slider, slider.saved)}>
              Use {text(slider.saved)}
            </Button>
            <Button className="px-2 py-1 text-xs" onClick={() => design.keepMine(slider)}>
              Keep my {text(value)}
            </Button>
          </span>
        </div>
      ) : null}
    </li>
  );
}

/**
 * The model's [Param] fields as sliders (#55). Moving one builds the part roughly, with large voxels, and a check runs
 * once the person lets go. Every build and check is the core's, and nothing here decides a result.
 */
export function SizesPanel({ design, ready }: { design: Design; ready: boolean }) {
  const { sliders, problem, moved, voxelSizeMm } = design;
  const [asking, setAsking] = useState(false);
  const [form, setForm] = useState<SearchForm>();
  if (problem) return <p className="text-sm text-ash">{problem}</p>;
  if (!sliders) return <p className="text-sm text-ash">Reading the sizes…</p>;
  if (!sliders.length)
    return <p className="text-sm text-ash">The model has no sizes to change here. Ask the agent to add some.</p>;
  const names = sliders.filter((it) => moved[it.name]).map((it) => it.label);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-ash">
        Move one and watch the part. Patina checks it at {voxelSizeMm} mm voxels when you let go. Play freely: nothing
        is kept until you save a version.
      </p>
      <SearchCard design={design} ready={ready} />
      <Button className="self-start" disabled={!ready || design.status?.running} onClick={() => setAsking(true)}>
        Make it lighter…
      </Button>
      {asking ? (
        <OptimiseDialog design={design} ready={ready} close={() => setAsking(false)} before={form} keep={setForm} />
      ) : null}
      <ul className="flex flex-col gap-4">
        {sliders.map((slider) => (
          <Size key={slider.name} slider={slider} design={design} ready={ready} />
        ))}
      </ul>
      {names.length ? (
        <p className="text-xs text-copper">
          Not saved yet: {names.join(", ")}. Saving a version keeps {names.length === 1 ? "it" : "them"}.
        </p>
      ) : null}
    </div>
  );
}
