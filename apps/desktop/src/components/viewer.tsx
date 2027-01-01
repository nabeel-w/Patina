"use client";

import type { ShownPart } from "@patina/app-protocol";
import { Button, IconButton, Menu, Panel, ResultBadge } from "@patina/ui";
import { Box as BoxIcon, Check, ChevronDown, Grid3x3, House, Lock, LockOpen, Palette, Scissors } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { DIFFERENCE_GRADIENT, difference, NOT_SCANNED_RGB } from "@/lib/difference.ts";
import type { LoadedPart } from "@/lib/fetch-part.ts";
import { INFERNO_GRADIENT, inferno } from "@/lib/inferno.ts";
import { keep, kept } from "@/lib/kept.ts";
import type { Axes, PartScene } from "@/lib/scene.ts";
import {
  type Axis,
  colourTriangles,
  FIELD_WORDS,
  type FieldKind,
  fromOrigin,
  gridFor,
  rangeOf,
  readingAt,
  sectionPlane,
  UNSURE_RGB,
  type Vec3,
  VIEWS,
  type ViewName,
  valueText,
} from "@/lib/view.ts";
import { exactly, when } from "@/lib/when.ts";

/** A place on the part to look at, in mm, as a result gives it. */
export type Place = { atMm: Vec3; radiusMm: number; label: string };

/** What is on screen, in the core's words. `passed` is the core's verdict on the saved version it is. */
export type Caption = Omit<ShownPart, "key" | "voxelSizeMm"> & { voxelSizeMm?: number; passed?: boolean };

/**
 * A range that stays put while the person compares versions, or no range to fit each part's own (#57). It holds only
 * for the kind of value it was locked on, so that a stress range never colours anything else.
 */
export type LockedRange = {
  range?: [number, number];
  kind?: FieldKind;
  lock: (range?: [number, number], kind?: FieldKind) => void;
};

const SIMULATED = { scale: inferno, gradient: INFERNO_GRADIENT, unsure: UNSURE_RGB };
/** The colours of each kind of value. A difference has two sides, so it has a scale with two. */
const SCALES: Record<FieldKind, { scale: (t: number) => Vec3; gradient: string; unsure: Vec3 }> = {
  stress: SIMULATED,
  temperature: SIMULATED,
  scan: { scale: difference, gradient: DIFFERENCE_GRADIENT, unsure: NOT_SCANNED_RGB },
};

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

const AXES = ["x", "y", "z"] as const;
const SELECT = "rounded-md border border-seam bg-slag px-1.5 py-1 text-xs text-bone";

/** Which way x, y and z point, so that a result's words and a cut can be matched to the part. */
function AxesMark({ axes }: { axes: Axes }) {
  return (
    <svg viewBox="-20 -20 40 40" className="size-14 font-mono" aria-hidden="true">
      {axes.map(([right, up], index) => (
        <g key={AXES[index]}>
          <line x1={0} y1={0} x2={right * 11} y2={-up * 11} className="stroke-ash" strokeWidth={1.2} />
          <text
            x={right * 16}
            y={-up * 16}
            className="fill-bone"
            fontSize={7}
            textAnchor="middle"
            dominantBaseline="central"
          >
            {AXES[index]}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** Which part this is, and when it was made, so that nobody takes an old one for the new one. */
export function PartCaption({ caption }: { caption: Caption }) {
  const { label, voxelSizeMm, at, doubt, passed } = caption;
  return (
    <div className="flex flex-col items-start gap-1 text-xs">
      <p className="flex flex-wrap items-center gap-2 text-bone">
        <span className="font-medium">{label}</span>
        {passed ? <ResultBadge mark="pass" label="✓ Passed" /> : null}
        <span className="text-ash" title={at ? exactly(at) : undefined}>
          {[voxelSizeMm ? `${voxelSizeMm} mm voxels` : undefined, at ? when(at) : undefined]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </p>
      {doubt ? (
        <p role="status" className="text-amber">
          ? {doubt}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The part in 3D (#52): orbit, zoom, the standard views, a section cut, and a move to a place that a result names.
 * What it shows is the shape. The patina on it only repeats the core's verdict on a saved version, beside the words
 * (decision 46). The three.js code loads only in the window, after the page.
 */
export function Viewer({
  load,
  version,
  caption: wantedCaption,
  focus,
  clearFocus,
  locked,
  patina: wantedPatina = "none",
  title = "Part",
  offer,
  colourBy,
  coloured,
  news,
  compact = false,
  empty,
}: {
  /** Fetches the part. `stopped` says when it is no longer wanted, so that it can stop fetching. */
  load: (stopped: () => boolean) => Promise<LoadedPart | { problem: string }>;
  /** Changes when the part does, so that it is fetched again. */
  version: string;
  caption?: Caption;
  focus?: Place;
  clearFocus?: () => void;
  locked?: LockedRange;
  /** "spread" shows the verdigris growing over a version that has just passed. "kept" is one that passed before. */
  patina?: "none" | "kept" | "spread";
  /** Told what the part can be coloured by, and how, so that the list of everything offers it too. */
  offer?: (colours: { label: string; run: () => void }[]) => void;
  /** What to colour the part by once it is fetched. Leave it out after `coloured`, or it goes over the person's own choice. */
  colourBy?: FieldKind | undefined;
  /** The part is coloured as `colourBy` asked. */
  coloured?: () => void;
  /** Something to say over the part for a moment, such as a milestone. Told which part that is. */
  news?: (caption: Caption | undefined) => ReactNode;
  /** Fewer controls and no caption, for two beside each other. */
  compact?: boolean;
  /** The panel's title, which also keeps the controls' ids apart when two viewers are on screen. */
  title?: string;
  /** Shown when there is no part yet, in place of the reason. */
  empty?: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<PartScene | undefined>(undefined);
  const [part, setPart] = useState<LoadedPart>();
  const [problem, setProblem] = useState<string>();
  /** What the part on screen was fetched for. */
  const [fetched, setFetched] = useState<{ load: typeof load; version: string }>();
  // Until the new part is here, or if it never comes, the old one keeps its own words and metal: a verdict must never
  // stand beside another part than its own.
  const told = useRef({ caption: wantedCaption, patina: wantedPatina });
  if (!part || (fetched?.load === load && fetched.version === version))
    told.current = { caption: wantedCaption, patina: wantedPatina };
  const { caption, patina } = told.current;
  const [axis, setAxis] = useState<Axis>("z");
  /** How far along the axis the part is cut, in percent, or undefined for the whole part. */
  const [cut, setCut] = useState<number>();
  /** Set when a cut was taken away to show a place, which the cut could have hidden. */
  const [lifted, setLifted] = useState(false);
  /** Which simulated value colours the part, or -1 for its shape alone. */
  const [colour, setColour] = useState(-1);
  const wish = useRef({ colourBy, coloured });
  wish.current = { colourBy, coloured };
  const [hover, setHover] = useState<string>();
  const [axes, setAxes] = useState<Axes>();
  /** The grid and the origin (#276), shown until the person hides them. */
  const [grid, setGrid] = useState(() => kept("grid", isBoolean) ?? true);
  const gridNow = useRef(grid);
  gridNow.current = grid;
  const field = part?.fields[colour];
  const lockedHere = Boolean(field && locked?.range && locked.kind === field.kind);
  const range: [number, number] | undefined = field
    ? lockedHere && locked?.range
      ? locked.range
      : rangeOf(field)
    : undefined;
  const words = field ? FIELD_WORDS[field.kind] : undefined;
  const id = (name: string) => `${name}-${title.replace(/\W+/g, "-").toLowerCase()}`;

  // Fetch the part, again whenever `version` says it changed, and put it in the scene.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is only the signal to fetch the part again.
  useEffect(() => {
    let current = true;
    setProblem(undefined);
    void (async () => {
      try {
        const loaded = await load(() => !current);
        if (!current) return;
        if ("problem" in loaded) {
          setProblem(loaded.problem);
          setPart(undefined);
          return;
        }
        if (!scene.current && host.current) {
          const { PartScene } = await import("@/lib/scene.ts");
          const made = await PartScene.create(host.current, setAxes, compact ? 0 : 48);
          if (!current) return made.stop();
          scene.current = made;
          // Before the part, because the first view leaves room for the grid's numbers.
          made.setGrid(gridNow.current);
          made.setPart(loaded.positions, loaded.box, true);
        } else scene.current?.setPart(loaded.positions, loaded.box, false);
        setPart(loaded);
        setFetched({ load, version });
        const wanted = wish.current;
        const index = loaded.fields.findIndex((it) => it.kind === wanted.colourBy);
        if (index >= 0) {
          setColour(index);
          wanted.coloured?.();
        } else setColour((it) => (it < loaded.fields.length ? it : -1));
      } catch (error) {
        if (current) setProblem(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => {
      current = false;
    };
  }, [load, version]);

  useEffect(
    () => () => {
      scene.current?.stop();
      scene.current = undefined;
    },
    [],
  );

  // The overlay, or the plain metal.
  const [low, high] = range ?? [];
  useEffect(() => {
    if (!part) return;
    scene.current?.setColours(
      field && low !== undefined && high !== undefined
        ? colourTriangles(field, [low, high], SCALES[field.kind].scale, SCALES[field.kind].unsure)
        : undefined,
    );
  }, [part, field, low, high]);

  useEffect(() => {
    if (part) scene.current?.setPatina(patina);
  }, [part, patina]);

  useEffect(() => {
    if (part) scene.current?.setCut(cut === undefined ? undefined : { axis, fraction: cut / 100 });
  }, [axis, cut, part]);

  const toggleGrid = useCallback(() => {
    const shown = !gridNow.current;
    setGrid(shown);
    keep("grid", shown);
    scene.current?.setGrid(shown);
  }, []);

  // What the value is where the pointer is.
  useEffect(() => {
    const it = scene.current;
    setHover(undefined);
    if (!it || !field) return;
    let frame = 0;
    const move = (event: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const triangle = it.triangleAt(event.clientX, event.clientY);
        setHover(triangle === undefined ? undefined : readingAt(field, triangle));
      });
    };
    const leave = () => {
      cancelAnimationFrame(frame);
      setHover(undefined);
    };
    it.canvas.addEventListener("pointermove", move);
    it.canvas.addEventListener("pointerleave", leave);
    return () => {
      leave();
      it.canvas.removeEventListener("pointermove", move);
      it.canvas.removeEventListener("pointerleave", leave);
    };
  }, [field]);

  // A place from a result: the camera turns to it and a ring marks it. A cut could have taken that place away, which
  // would leave the ring in empty space, so the part is made whole first.
  const loaded = part !== undefined;
  const marked = useRef(false);
  useEffect(() => {
    if (!loaded || (!focus && !marked.current)) return;
    marked.current = focus !== undefined;
    if (focus)
      setCut((it) => {
        setLifted(it !== undefined);
        return undefined;
      });
    scene.current?.mark(focus);
  }, [focus, loaded]);

  const fields = part?.fields;
  useEffect(() => {
    if (!offer) return;
    offer([
      ...(fields ? [{ label: "Show or hide the grid and the origin", run: toggleGrid }] : []),
      ...(fields?.length
        ? [
            ...fields.map((it, index) => ({
              label: `Colour by ${FIELD_WORDS[it.kind].option(it.name)}`,
              run: () => setColour(index),
            })),
            { label: "Show the shape only, without colours", run: () => setColour(-1) },
          ]
        : []),
    ]);
  }, [fields, offer, toggleGrid]);

  const show = (view: ViewName) => scene.current?.look(view);

  return (
    <Panel
      title={title}
      bare
      className="h-full"
      actions={
        <div className="flex flex-wrap items-center gap-1 py-1">
          <div className="flex items-center" role="toolbar" aria-label="Views">
            <IconButton
              icon={House}
              label="See the whole part"
              disabled={!part}
              onClick={() => {
                if (focus) clearFocus?.();
                show("isometric");
              }}
            />
            {compact
              ? null
              : (["front", "right", "top"] as const).map((view) => (
                  <Button
                    key={view}
                    variant="ghost"
                    className="px-2 text-xs"
                    disabled={!part}
                    onClick={() => show(view)}
                  >
                    {VIEWS[view].label}
                  </Button>
                ))}
          </div>
          <IconButton
            icon={Scissors}
            label={cut === undefined ? "Cut the part open, to see inside" : "Show the whole part again"}
            aria-pressed={cut !== undefined}
            disabled={!part}
            onClick={() => {
              setLifted(false);
              setCut((it) => (it === undefined ? 50 : undefined));
            }}
          />
          <IconButton
            icon={Grid3x3}
            label={grid ? "Hide the grid and the origin" : "Show the grid and the origin"}
            aria-pressed={grid}
            disabled={!part}
            onClick={toggleGrid}
          />
          {part?.fields.length ? (
            <Menu
              label="Colour the part by"
              align="right"
              className="px-2 py-1 text-xs"
              items={[
                { label: "Shape only", ...(colour < 0 ? { icon: Check } : {}), select: () => setColour(-1) },
                ...part.fields.map((it, index) => ({
                  label: `Colour by ${FIELD_WORDS[it.kind].option(it.name)}`,
                  ...(colour === index ? { icon: Check } : {}),
                  select: () => setColour(index),
                })),
              ]}
            >
              <Palette aria-hidden="true" size={14} />
              <span className="max-w-40 truncate">
                {field ? FIELD_WORDS[field.kind].option(field.name) : "Shape only"}
              </span>
              <ChevronDown aria-hidden="true" size={12} className="text-ash" />
            </Menu>
          ) : null}
        </div>
      }
    >
      <div
        ref={host}
        className={
          part
            ? "absolute inset-0 bg-[radial-gradient(ellipse_at_50%_40%,var(--color-seam),var(--color-iron)_55%,var(--color-soot))]"
            : "hidden"
        }
        role="img"
        aria-label={part ? `The part, ${describe(part)}` : "The part"}
        title={part ? "Drag to turn it, scroll to zoom, and right-drag to move it." : undefined}
      />
      {!part ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-auto p-6 text-center text-sm text-ash">
          <BoxIcon aria-hidden="true" size={40} strokeWidth={1} className="text-copper" />
          {problem ? (
            (empty ?? (
              <p role="alert" className="max-w-sm text-amber">
                {problem}
              </p>
            ))
          ) : (
            <p role="status">Fetching the part…</p>
          )}
        </div>
      ) : (
        <>
          <div className="pointer-events-none absolute inset-x-3 top-3 flex flex-col items-start gap-2 text-xs [&>*]:pointer-events-auto">
            {news?.(caption)}
            {problem ? (
              <p role="alert" className="rounded-md border border-seam bg-iron px-2 py-1 text-amber">
                {problem}
              </p>
            ) : null}
            {focus ? (
              <div
                role="status"
                className="patina-enter flex max-w-md flex-wrap items-center gap-2 rounded-md border border-seam bg-iron px-2 py-1 text-bone"
              >
                <span>
                  {focus.label}: marked in red, about {focus.radiusMm.toFixed(1)} mm from its middle.
                  {lifted ? " The cut is off, so that you can see it." : ""}
                  {caption?.doubt ? " This part may not be the one with that result, so the ring can be off." : ""}
                </span>
                {clearFocus ? (
                  <Button variant="ghost" className="px-1 py-0 text-xs text-copper" onClick={clearFocus}>
                    Show the whole part
                  </Button>
                ) : null}
              </div>
            ) : null}
            {cut !== undefined ? (
              <fieldset className="patina-enter flex items-center gap-2 rounded-md border border-seam bg-iron px-2 py-1 text-ash">
                <legend className="sr-only">Section cut</legend>
                <label htmlFor={id("cut-axis")}>Cut across</label>
                <select
                  id={id("cut-axis")}
                  className={SELECT}
                  value={axis}
                  onChange={(event) => setAxis(event.target.value as Axis)}
                >
                  {AXES.map((it) => (
                    <option key={it} value={it}>
                      {it}
                    </option>
                  ))}
                </select>
                <input
                  aria-label="Where to cut"
                  type="range"
                  min={0}
                  max={100}
                  value={cut}
                  onChange={(event) => setCut(Number(event.target.value))}
                  className="w-32 accent-copper"
                />
                <output className="w-16 text-right font-mono text-bone">
                  {sectionPlane(part.box, axis, cut / 100).atMm.toFixed(1)} mm
                </output>
              </fieldset>
            ) : null}
          </div>
          <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-end justify-between gap-3">
            <div className="flex min-w-0 flex-col items-start gap-2">
              {field && range && words ? (
                <div className="pointer-events-auto w-72 max-w-full rounded-md border border-seam bg-iron p-2 text-xs text-ash">
                  <div className="flex items-center gap-2 font-mono text-bone">
                    <span>{valueText(field.kind, range[0], words.fromZero ? 0 : words.digits)}</span>
                    <span
                      aria-hidden="true"
                      className="h-2.5 flex-1 rounded-sm"
                      style={{ background: SCALES[field.kind].gradient }}
                    />
                    <span>
                      {valueText(field.kind, range[1], words.fromZero ? 0 : words.digits)} {words.unit}
                    </span>
                    {locked ? (
                      <IconButton
                        icon={lockedHere ? Lock : LockOpen}
                        label={lockedHere ? "Unlock the range" : "Lock this range, to compare versions on one scale"}
                        size={12}
                        className="size-6"
                        aria-pressed={lockedHere}
                        onClick={() => (lockedHere ? locked.lock(undefined) : locked.lock(range, field.kind))}
                      />
                    ) : null}
                  </div>
                  <p role="status" className="mt-1 font-mono text-bone">
                    {hover ?? `Point at the part to read the ${words.noun}.`}
                  </p>
                  <details className="mt-1">
                    <summary>What the colours mean</summary>
                    <p className="mt-1">
                      {part.cellMm
                        ? `Each triangle shows the ${words.most} of the part's own triangles that it stands for. `
                        : ""}
                      {words.explain}
                      {lockedHere ? " The range is locked, so versions compare on the same scale." : ""}
                    </p>
                  </details>
                </div>
              ) : null}
              {compact ? null : (
                <div
                  className="rounded-md border border-seam bg-iron px-2 py-1"
                  title={`${describe(part)}. It shows the shape only, not whether it passes.`}
                >
                  {caption ? <PartCaption caption={caption} /> : null}
                  <p className="font-mono text-xs text-ash max-lg:hidden">
                    {sizeOf(part)} mm{grid ? gridWords(part) : ""}
                  </p>
                </div>
              )}
            </div>
            {axes && !compact ? <AxesMark axes={axes} /> : null}
          </div>
        </>
      )}
    </Panel>
  );
}

const sizeOf = (part: LoadedPart) =>
  part.box.max.map((it, index) => (it - (part.box.min[index] as number)).toFixed(1)).join(" × ");

/** How far apart the grid's numbered lines are, and where the origin is when the grid doesn't reach it. */
function gridWords(part: LoadedPart) {
  const { step, hasOrigin } = gridFor(part.box);
  return ` · ${step} mm grid${hasOrigin ? "" : `, origin ${fromOrigin(part.box).toFixed(0)} mm away`}`;
}

function describe(part: LoadedPart) {
  const triangles = Math.round(part.positions.length / 9).toLocaleString("en-GB");
  const simplified = part.cellMm
    ? `, simplified for showing from ${part.fullTriangles.toLocaleString("en-GB")} triangles to ${triangles}, with corners merged within ${part.cellMm.toFixed(2)} mm`
    : `, ${triangles} triangles`;
  return `${sizeOf(part)} mm${simplified}`;
}
