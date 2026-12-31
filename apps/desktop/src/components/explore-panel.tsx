"use client";

import type { Point } from "@patina/app-protocol";
import { Button, COLOURS, cn, Panel } from "@patina/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { type Exploration, goalText, markerOf, massText, massUnit, nearest, place, tickText } from "@/lib/explore.ts";
import type { Design } from "@/lib/use-design.ts";
import type { ShapesState } from "@/lib/use-shapes.ts";

/** A shape's own marker, for a list or a table. Its name is always beside it. */
export function Marker({ shape }: { shape: number }) {
  const { path, colour } = markerOf(shape);
  return (
    <svg viewBox="-1.4 -1.4 2.8 2.8" className="size-3 shrink-0" aria-hidden="true">
      <path d={path} fill={COLOURS[colour]} />
    </svg>
  );
}

const EDGE = { left: 56, right: 14, top: 12, bottom: 40 };

/** Mass against the number that was chosen. Every value in it is also in words beside it and in the table. */
function Plot({
  exploration,
  selected,
  names,
  select,
  show,
}: {
  exploration: Exploration & { plot: NonNullable<Exploration["plot"]> };
  selected: number | undefined;
  names: Map<number, string>;
  select: (number: number) => void;
  /** Selects one and builds it to look at. */
  show: (point: Point) => void;
}) {
  const { points, plot, explored } = exploration;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  const height = 300;
  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([it]) => it && it.contentRect.width > 0 && setWidth(it.contentRect.width));
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  const [w, h] = [Math.max(120, width - EDGE.left - EDGE.right), height - EDGE.top - EDGE.bottom];
  const { x, y, placed } = useMemo(() => place(points, plot, w, h), [points, plot, w, h]);
  const [hovered, setHovered] = useState<number>();
  const best = useMemo(() => new Set(explored?.best), [explored]);
  const line = (explored?.best ?? []).flatMap((number) => placed.find((it) => it.point.number === number) ?? []);
  const under = placed.find((it) => it.point.number === hovered);
  const { goal } = plot;
  const near = (event: React.MouseEvent<SVGSVGElement>) => {
    const at = event.currentTarget.getBoundingClientRect();
    return nearest(placed, event.clientX - at.left - EDGE.left, event.clientY - at.top - EDGE.top);
  };
  /** Left and right go from one design to the next by mass, along the best ones once they are known. */
  const move = (event: React.KeyboardEvent) => {
    const row = (line.length ? line : [...placed].sort((a, b) => a.x - b.x)).map((it) => it.point);
    const at = row.findIndex((it) => it.number === selected);
    if (event.key === "Enter" && row[at]) {
      event.preventDefault();
      return show(row[at]);
    }
    const to = { ArrowRight: at + 1, ArrowLeft: at < 0 ? 0 : at - 1, Home: 0, End: row.length - 1 }[event.key];
    const next = to === undefined ? undefined : row[Math.min(Math.max(to, 0), row.length - 1)];
    if (!next) return;
    event.preventDefault();
    select(next.number);
  };
  return (
    <div ref={box} className="relative min-w-0 flex-[2_1_20rem]">
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset holds fields, and this is a drawing to move through. */}
      <svg
        width="100%"
        height={height}
        role="group"
        aria-label={`${goal.name} against mass, ${placed.length} designs. The arrow keys go through them, and Enter shows one. The same numbers are in the table.`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys go through the designs.
        tabIndex={0}
        className="block"
        style={{ cursor: hovered === undefined ? undefined : "pointer" }}
        onKeyDown={move}
        onMouseMove={(event) => setHovered(near(event)?.point.number)}
        onMouseLeave={() => setHovered(undefined)}
        onClick={(event) => {
          const it = near(event);
          if (it) show(it.point);
        }}
      >
        <g transform={`translate(${EDGE.left} ${EDGE.top})`}>
          {y.ticks.map((it) => (
            <g key={it} transform={`translate(0 ${(1 - y.at(it)) * h})`}>
              <line x2={w} className="stroke-seam" strokeWidth={1} />
              <text x={-8} className="fill-ash font-mono" fontSize={11} textAnchor="end" dominantBaseline="central">
                {tickText(it)}
              </text>
            </g>
          ))}
          <line y1={h} x2={w} y2={h} className="stroke-ash" strokeWidth={1} />
          {x.ticks.map((it) => (
            <text key={it} x={x.at(it) * w} y={h + 16} className="fill-ash font-mono" fontSize={11} textAnchor="middle">
              {tickText(it)}
            </text>
          ))}
          <text x={w} y={h + 33} className="fill-ash" fontSize={11} textAnchor="end">
            Mass, {massUnit(plot)}
            {x.isLog ? ", in powers of ten" : ""}
          </text>
          {line.length > 1 ? (
            <polyline
              points={line.map((it) => `${it.x},${it.y}`).join(" ")}
              fill="none"
              className="stroke-ash"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
          ) : null}
          {/* The best ones last, so that none is hidden. */}
          {[...placed]
            .sort((a, b) => Number(best.has(a.point.number)) - Number(best.has(b.point.number)))
            .map(({ point, x: left, y: top }) => {
              const { path, colour } = markerOf(point.shape);
              const size = best.has(point.number) ? 5.5 : 4;
              return (
                <path
                  key={point.number}
                  d={path}
                  transform={`translate(${left} ${top}) scale(${size})`}
                  vectorEffect="non-scaling-stroke"
                  fill={point.good ? COLOURS[colour] : COLOURS.iron}
                  fillOpacity={point.good && explored && !best.has(point.number) ? 0.45 : 1}
                  stroke={point.good ? COLOURS.iron : COLOURS.ash}
                  strokeWidth={point.good ? 1.5 : 1}
                />
              );
            })}
          {[selected, hovered].map((number, index) => {
            const it = placed.find(({ point }) => point.number === number);
            return it ? (
              <circle
                // biome-ignore lint/suspicious/noArrayIndexKey: always these two.
                key={index}
                cx={it.x}
                cy={it.y}
                r={10}
                fill="none"
                className={index ? "stroke-ash" : "stroke-rust"}
                strokeWidth={index ? 1 : 2}
              />
            ) : null;
          })}
        </g>
      </svg>
      <p className="mt-1 text-xs text-ash">
        Up: {goal.name}, {goal.unit}. {goal.isMore ? "Higher" : "Lower"} and further left is better.
        {y.isLog ? " In powers of ten." : ""} An empty marker isn&apos;t good enough.
      </p>
      {under ? (
        <div
          role="presentation"
          className="pointer-events-none absolute z-10 max-w-56 rounded-md border border-seam bg-slag px-2 py-1 text-xs"
          style={{
            top: Math.max(0, under.y + EDGE.top - 8),
            ...(under.x > w / 2 ? { right: width - EDGE.left - under.x + 16 } : { left: EDGE.left + under.x + 16 }),
          }}
        >
          <span className="block font-mono text-bone">
            {massText(plot, under.point.volumeMm3 as number)}, {goalText(plot, under.point.goal as number)}
          </span>
          <span className="text-ash">{names.get(under.point.shape)}</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * What a comparison of shapes found (#79). All of it is estimates, so nothing here says "passed" or wears its colour (row 60 in
 * docs/decisions.md).
 */
export function ExplorePanel({
  state,
  design,
  ready,
  compareBy,
}: {
  state: ShapesState;
  design: Design;
  ready: boolean;
  /** Starts again with another number beside mass. */
  compareBy: (goal: { check: string; index: number }) => void;
}) {
  const { exploration, outdated, selected, shown } = state;
  const names = useMemo(
    () =>
      new Map([
        ...(state.shapes ?? []).map((it) => [it.id, it.name] as const),
        ...(exploration?.explored?.shapes ?? []).map((it) => [it.id, it.name] as const),
        [0, "Your design at the start"] as const,
      ]),
    [state.shapes, exploration],
  );
  if (!exploration) return null;
  const { points, plot, explored } = exploration;
  const running = design.status?.running === true;
  const point = points.find((it) => it.number === selected);
  const off = !ready || running || outdated || !explored;
  const show = (it: Point) => {
    state.select(it.number);
    // Building one would stop the comparison, so its numbers have to do until that is done.
    if (off || it.volumeMm3 === undefined || shown?.number === it.number) return;
    state.showing(it.number);
    void design.start("show", undefined, undefined, undefined, { point: it.number });
  };
  const best = (explored?.best ?? []).flatMap((number) => points.find((it) => it.number === number) ?? []);
  return (
    <Panel
      title="Shapes compared"
      className="h-full"
      actions={
        plot && plot.goals.length > 1 ? (
          <label className="flex items-center gap-2 text-xs text-ash">
            Mass against
            <select
              className="max-w-48 rounded-md border border-seam bg-slag px-1.5 py-1 text-xs text-bone"
              disabled={!ready || running}
              value={plot.goal.index}
              onChange={(event) => {
                const goal = plot.goals.find((it) => it.index === Number(event.target.value));
                if (goal) compareBy({ check: goal.check, index: goal.index });
              }}
            >
              {plot.goals.map((it) => (
                <option key={it.index} value={it.index}>
                  {it.name}
                </option>
              ))}
            </select>
          </label>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <p className="text-xs text-amber">
          ? Estimates{plot ? ` with ${plot.voxelSizeMm} mm voxels` : ""}, not results. They know only your requirements.
          {outdated
            ? " The requirements or the shapes changed since, so they say nothing about them any more. Compare again."
            : ""}
        </p>
        {plot && points.length ? (
          <div className="flex flex-wrap gap-4">
            <Plot
              exploration={{ ...exploration, plot }}
              selected={selected}
              names={names}
              select={state.select}
              show={show}
            />
            <div className="flex min-w-0 flex-[1_1_12rem] flex-col gap-3">
              <ul aria-label="Shapes" className="flex flex-col gap-1 text-xs">
                {[...new Set(points.map((it) => it.shape))]
                  .sort((a, b) => a - b)
                  .map((id) => {
                    const about = explored?.shapes.find((it) => it.id === id);
                    const mine = points.filter((it) => it.shape === id);
                    return (
                      <li key={id} className="flex items-baseline gap-1.5">
                        <Marker shape={id} />
                        <span className="min-w-0 break-words">
                          {names.get(id) ?? `Shape ${id}`}
                          <span className="text-ash">
                            , {mine.length} tried
                            {about?.beaten ? ", others beat it everywhere" : ""}
                            {about && !mine.some((it) => it.good) ? ", none good enough" : ""}
                          </span>
                        </span>
                      </li>
                    );
                  })}
              </ul>
              <section aria-label="The design you selected" aria-live="polite" className="flex flex-col gap-2">
                {point ? (
                  <>
                    <h3 className="font-semibold">
                      {names.get(point.shape)}, design {point.number}
                    </h3>
                    <p className="font-mono text-xs">
                      {point.volumeMm3 === undefined ? "No mass" : massText(plot, point.volumeMm3)}
                      {point.goal === undefined ? "" : `, ${goalText(plot, point.goal)}`}
                    </p>
                    <p className={cn("text-xs", point.good ? "text-ash" : "text-amber")}>
                      {point.good ? "Looks good enough. Only a check and a save say whether it is." : `? ${point.text}`}
                    </p>
                    <dl className="grid grid-cols-[1fr_auto] gap-x-3 text-xs">
                      {point.sizes.map((it) => (
                        <div key={it.name} className="contents">
                          <dt className="truncate text-ash">{it.label ?? it.name}</dt>
                          <dd className="text-right font-mono">
                            {it.value}
                            {it.unit ? ` ${it.unit}` : ""}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    {point.volumeMm3 === undefined ? null : (
                      <span className="flex flex-wrap gap-2">
                        {shown?.number === point.number ? null : (
                          <Button disabled={off} onClick={() => show(point)}>
                            Show it
                          </Button>
                        )}
                        <Button
                          disabled={off}
                          onClick={() =>
                            void design.start("use", undefined, undefined, undefined, { point: point.number })
                          }
                        >
                          Use this design
                        </Button>
                      </span>
                    )}
                    <p className="text-xs text-ash">
                      Using it puts its model and sizes in your project, keeps a copy of what it replaces, and checks it
                      finely. It isn&apos;t saved by that.
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-ash">
                    {explored ? "Choose a design to see it." : "You can choose designs once the comparison is done."}
                  </p>
                )}
              </section>
            </div>
          </div>
        ) : (
          <p className="text-ash">Building each shape as it is first…</p>
        )}
        {explored?.shapes.some((it) => it.problem) ? (
          <ul className="flex flex-col gap-1 text-xs text-amber">
            {explored.shapes.map((it) =>
              it.problem ? (
                <li key={it.id}>
                  ? {it.name} was left out, because it couldn&apos;t be built. {it.problem}
                </li>
              ) : null,
            )}
          </ul>
        ) : null}
        {plot && best.length ? (
          <table className="w-full border-collapse text-left text-xs">
            <caption className="pb-1 text-left text-sm font-semibold">Designs that no other one beats in both</caption>
            <thead className="text-ash">
              <tr className="border-b border-seam">
                <th scope="col" className="py-1 font-normal">
                  Shape
                </th>
                <th scope="col" className="py-1 text-right font-normal">
                  Mass
                </th>
                <th scope="col" className="py-1 pl-3 text-right font-normal">
                  {plot.goal.name}
                </th>
                <th scope="col" className="py-1 pl-3">
                  <span className="sr-only">Show it</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {best.map((it) => (
                <tr key={it.number} className={cn("border-b border-seam", it.number === selected && "bg-slag")}>
                  <td className="py-1">
                    <span className="flex items-center gap-1.5">
                      <Marker shape={it.shape} />
                      {names.get(it.shape)}
                    </span>
                  </td>
                  <td className="py-1 text-right font-mono">{massText(plot, it.volumeMm3 as number)}</td>
                  <td className="py-1 pl-3 text-right font-mono">{goalText(plot, it.goal as number)}</td>
                  <td className="py-1 pl-3 text-right">
                    <button
                      type="button"
                      className="text-copper hover:underline disabled:opacity-60"
                      disabled={off}
                      aria-label={`Show design ${it.number}`}
                      onClick={() => show(it)}
                    >
                      Show
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </Panel>
  );
}
