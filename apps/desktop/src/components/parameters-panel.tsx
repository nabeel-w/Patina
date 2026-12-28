"use client";

import type { Result, Slider, WorkKind } from "@patina/app-protocol";
import { Button, cn } from "@patina/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkNotice } from "@/lib/session.ts";
import { hasRange, shown, stepFor, unsaved, valueFrom } from "@/lib/sliders.ts";

export type ParametersApi = {
  read: () => Promise<Result<"parameters.read">>;
  start: (kind: WorkKind, parameters: Record<string, number>, note?: string) => Promise<{ id: number }>;
  onWork: (listener: (notice: WorkNotice) => void) => () => void;
};

/** How long to wait after a change before a rough build, and before a check once the person lets go. */
export type Delays = { previewMs: number; checkMs: number };
const DELAYS: Delays = { previewMs: 150, checkMs: 900 };

type Status = { kind: WorkKind; text: string; problem?: boolean; running: boolean };

/**
 * The model's [Param] fields as sliders (#55). Moving one builds the part roughly, with large voxels, and a check runs
 * once the person lets go. Every build and check is the core's, and nothing here decides a result.
 */
export function ParametersPanel({
  api,
  ready,
  changed,
  built,
  delays = DELAYS,
}: {
  api: ParametersApi;
  ready: boolean;
  /** Changes when the project does, so that the sliders are read again. */
  changed: string;
  /** Called when work ends, so that the part is shown again. */
  built: () => void;
  delays?: Delays;
}) {
  const [sliders, setSliders] = useState<Slider[]>();
  /** The voxel size that checks and saves start from: the project's, or Patina's 0.5 mm. */
  const [voxelSizeMm, setVoxelSizeMm] = useState(0.5);
  const [problem, setProblem] = useState<string>();
  /** Set when the part hasn't been built yet, so that it can be built and checked from here (#59). */
  const [unbuilt, setUnbuilt] = useState(false);
  const [values, setValues] = useState<Record<string, number>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Status>();
  const [note, setNote] = useState("");
  const latest = useRef(0);
  const timers = useRef<{ preview?: ReturnType<typeof setTimeout>; check?: ReturnType<typeof setTimeout> }>({});
  const holding = useRef(false);
  const current = useRef(values);
  current.current = values;

  // The sliders, again whenever the project changes. Values the person has moved stay as they are.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `changed` is only the signal to read again.
  useEffect(() => {
    let live = true;
    api
      .read()
      .then((read) => {
        if (!live) return;
        if ("problem" in read) {
          setProblem(read.problem);
          setUnbuilt(true);
          setSliders(undefined);
          return;
        }
        setProblem(undefined);
        setUnbuilt(false);
        setSliders(read.sliders);
        if (read.startVoxelMm !== undefined) setVoxelSizeMm(read.startVoxelMm);
        setValues((before) =>
          Object.fromEntries(read.sliders.map((it) => [it.name, before[it.name] ?? it.value] as const)),
        );
      })
      .catch((error) => {
        if (!live) return;
        setUnbuilt(false);
        setProblem(error instanceof Error ? error.message : String(error));
      });
    return () => {
      live = false;
    };
  }, [api, changed]);

  useEffect(
    () =>
      api.onWork((notice) => {
        if (notice.id !== latest.current) return;
        if (notice.method === "work.stage") setStatus({ kind: notice.kind, text: notice.text, running: true });
        else {
          setStatus(
            notice.ok
              ? { kind: notice.kind, text: notice.text, running: false }
              : { kind: notice.kind, text: notice.problem, problem: true, running: false },
          );
          built();
        }
      }),
    [api, built],
  );

  // A slider let go of outside itself still counts as let go.
  useEffect(() => {
    const letGo = () => {
      holding.current = false;
    };
    window.addEventListener("pointerup", letGo);
    window.addEventListener("pointercancel", letGo);
    return () => {
      window.removeEventListener("pointerup", letGo);
      window.removeEventListener("pointercancel", letGo);
      clearTimeout(timers.current.preview);
      clearTimeout(timers.current.check);
    };
  }, []);

  const start = useCallback(
    async (kind: WorkKind, chosen: Record<string, number>, saveNote?: string) => {
      setStatus({ kind, text: kind === "save" ? "Saving…" : "Starting…", running: true });
      try {
        latest.current = (await api.start(kind, chosen, saveNote)).id;
      } catch (error) {
        setStatus({
          kind,
          text: error instanceof Error ? error.message : String(error),
          problem: true,
          running: false,
        });
      }
    },
    [api],
  );

  /** A rough build soon, and a check once nothing has moved for a while and the person has let go. */
  const schedule = (next: Record<string, number>) => {
    clearTimeout(timers.current.preview);
    clearTimeout(timers.current.check);
    timers.current.preview = setTimeout(() => void start("preview", next), delays.previewMs);
    const check = () => {
      if (holding.current) timers.current.check = setTimeout(check, delays.checkMs);
      else void start("check", current.current);
    };
    timers.current.check = setTimeout(check, delays.checkMs);
  };

  const set = (slider: Slider, value: number) => {
    const next = { ...current.current, [slider.name]: value };
    setValues(next);
    setTyped((it) => ({ ...it, [slider.name]: shown(value, slider) }));
    current.current = next;
    schedule(next);
  };

  if (problem && unbuilt) {
    const checking = status?.kind === "check" && status.running;
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-ash">{problem}</p>
        <div>
          <Button variant="primary" disabled={!ready || checking} onClick={() => void start("check", {})}>
            {checking ? "Checking…" : "Build and check the part"}
          </Button>
        </div>
        {status ? (
          <p
            role={status.problem ? "alert" : "status"}
            className={cn("text-sm", status.problem ? "text-amber" : "text-ash")}
          >
            {status.text}
          </p>
        ) : null}
      </div>
    );
  }
  if (problem) return <p className="text-sm text-ash">{problem}</p>;
  if (!sliders) return <p className="text-sm text-ash">Reading the parameters…</p>;
  if (!sliders.length)
    return <p className="text-sm text-ash">The model has no fields marked [Param], so there is nothing to slide.</p>;

  const changedFromSaved = unsaved(sliders, values);
  const saving = status?.kind === "save" && status.running;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-ash">
        Moving a slider builds the part roughly, then checks it at {voxelSizeMm} mm voxels once you let go. Nothing is
        saved until you save a version.
      </p>
      <ul className="flex flex-col gap-3">
        {sliders.map((slider) => {
          const value = values[slider.name] ?? slider.value;
          const id = `param-${slider.name}`;
          const unit = slider.unit ? ` ${slider.unit}` : "";
          return (
            <li key={slider.name} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={id} className="text-sm text-bone">
                  {slider.label}
                </label>
                <span className="flex items-center gap-1">
                  <input
                    aria-label={`${slider.label}, typed`}
                    className="w-20 rounded-md border border-seam bg-slag px-1 py-0.5 text-right font-mono text-sm text-bone"
                    inputMode="decimal"
                    disabled={!ready || saving}
                    value={typed[slider.name] ?? shown(value, slider)}
                    onChange={(event) => setTyped((it) => ({ ...it, [slider.name]: event.target.value }))}
                    onBlur={(event) => {
                      const parsed = valueFrom(event.target.value, slider);
                      if (parsed === undefined) setTyped((it) => ({ ...it, [slider.name]: shown(value, slider) }));
                      else if (parsed !== value) set(slider, parsed);
                      else setTyped((it) => ({ ...it, [slider.name]: shown(value, slider) }));
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                  />
                  <span className="w-8 font-mono text-xs text-ash">{slider.unit ?? ""}</span>
                </span>
              </div>
              {hasRange(slider) ? (
                <input
                  id={id}
                  type="range"
                  min={slider.min}
                  max={slider.max}
                  step={stepFor(slider)}
                  value={value}
                  disabled={!ready || saving}
                  className="accent-rust"
                  onPointerDown={() => {
                    holding.current = true;
                  }}
                  onChange={(event) => set(slider, Number(event.target.value))}
                />
              ) : (
                <p id={id} className="text-xs text-ash">
                  The model gives no limits for this one, so type a value.
                </p>
              )}
              <div className="flex items-center justify-between gap-2 text-xs text-ash">
                <span className="font-mono">
                  {hasRange(slider) ? `${shown(slider.min, slider)} to ${shown(slider.max, slider)}${unit}` : ""}
                </span>
                <span className="flex items-center gap-2">
                  {value !== slider.saved ? <span>Unsaved, was {`${shown(slider.saved, slider)}${unit}`}</span> : null}
                  <Button
                    variant="ghost"
                    disabled={!ready || saving || value === slider.default}
                    onClick={() => set(slider, slider.default)}
                  >
                    Reset to {`${shown(slider.default, slider)}${unit}`}
                  </Button>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {status ? (
        <p
          role={status.problem ? "alert" : "status"}
          className={cn("text-sm", status.problem ? "text-amber" : status.running ? "text-ash" : "text-bone")}
        >
          {status.text}
        </p>
      ) : null}
      <form
        className="flex flex-col gap-2 border-t border-seam pt-3"
        onSubmit={(event) => {
          event.preventDefault();
          clearTimeout(timers.current.preview);
          clearTimeout(timers.current.check);
          void start("save", current.current, note.trim() || undefined);
        }}
      >
        <label htmlFor="version-note" className="text-sm text-bone">
          Save these values as a version
        </label>
        <input
          id="version-note"
          className="rounded-md border border-seam bg-slag px-2 py-1 text-sm text-bone"
          placeholder="A note, such as why you changed it"
          maxLength={2_000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <p className="text-xs text-ash">
          {changedFromSaved.length
            ? `This also writes ${changedFromSaved.map((it) => it.label).join(", ")} to params.json.`
            : "The values are the ones in params.json."}{" "}
          Saving builds and checks the part again, at {voxelSizeMm} mm voxels or finer, and decides whether the version
          passes.
        </p>
        <Button type="submit" variant="primary" disabled={!ready || saving}>
          {saving ? "Saving…" : "Save as a version"}
        </Button>
      </form>
    </div>
  );
}
