"use client";

import { cn } from "@patina/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { keep, kept } from "@/lib/kept.ts";
import { areWidths, FIRST_WIDTHS, fitWidths, LEAST_SIDE_PX, NARROW_PX, type Widths } from "@/lib/layout.ts";

/** The width of the window, and whether its side columns share one place. */
export function useWindowWidth(): { width: number; narrow: boolean } {
  const [width, setWidth] = useState(1280);
  useEffect(() => {
    const read = () => setWidth(window.innerWidth);
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return { width, narrow: width < NARROW_PX };
}

/** The bar between two columns: dragged, or moved with the arrow keys. A double press puts the first width back. */
function Handle({
  label,
  area,
  value,
  most,
  move,
  reset,
  controls,
  grows,
}: {
  label: string;
  area: string;
  value: number;
  most: number;
  move: (to: number) => void;
  reset: () => void;
  controls: string;
  /** Which way the column grows: 1 when dragging right makes it wider. */
  grows: 1 | -1;
}) {
  const from = useRef<{ x: number; value: number }>(undefined);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a separator that moves is this role, which <hr> can't be.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuenow={value}
      aria-valuemin={LEAST_SIDE_PX}
      aria-valuemax={most}
      tabIndex={0}
      title={`${label}. Drag it, or use the arrow keys. Press twice to put it back.`}
      style={{ gridArea: area }}
      className="group flex cursor-col-resize touch-none items-center justify-center rounded-md"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        from.current = { x: event.clientX, value };
      }}
      onPointerMove={(event) => {
        if (from.current) move(from.current.value + (event.clientX - from.current.x) * grows);
      }}
      onPointerUp={() => {
        from.current = undefined;
      }}
      onPointerCancel={() => {
        from.current = undefined;
      }}
      onDoubleClick={reset}
      onKeyDown={(event) => {
        const to = {
          ArrowRight: value + 24 * grows,
          ArrowLeft: value - 24 * grows,
          Home: LEAST_SIDE_PX,
          End: most,
        }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        move(to);
      }}
    >
      <span className="h-10 w-1 rounded-full bg-seam transition-colors group-hover:bg-copper group-focus-visible:bg-copper" />
    </div>
  );
}

const WIDE = `"left h1 middle h2 right" minmax(0, 1fr) "left h1 below h2 right" auto`;
const NARROW = `"middle bar" auto "middle panel" minmax(0, 1fr)`;

/**
 * The window's columns (#231). They are one grid that changes its shape, rather than two pages, so that a terminal or
 * a conversation goes on when the window gets narrow.
 */
export function Columns({
  width,
  narrow,
  left,
  middle,
  below,
  right,
  bar,
  shown,
}: {
  width: number;
  narrow: boolean;
  left: ReactNode;
  middle: ReactNode;
  below: ReactNode;
  right: ReactNode;
  /** The tabs that choose between the side columns in a narrow window. */
  bar: ReactNode;
  /** Which of them is chosen there. */
  shown: "left" | "right" | "below";
}) {
  const [wanted, setWanted] = useState<Widths>(FIRST_WIDTHS);
  useEffect(() => {
    const before = kept("columns", areWidths);
    if (before) setWanted(before);
  }, []);
  const widths = fitWidths(wanted, width);
  const change = (next: Partial<Widths>) => {
    const fitted = fitWidths({ ...widths, ...next }, width);
    setWanted(fitted);
    keep("columns", fitted);
  };
  const cell = (name: "left" | "right" | "below", content: ReactNode) => (
    <div
      id={`column-${name}`}
      hidden={narrow && shown !== name}
      style={{ gridArea: narrow ? "panel" : name }}
      className="min-h-0 min-w-0"
    >
      {content}
    </div>
  );
  return (
    <div
      className={cn("grid min-h-0 flex-1 p-2", narrow ? "gap-x-2" : "gap-0")}
      style={{
        gridTemplate: narrow
          ? `${NARROW} / minmax(0, 1fr) minmax(0, 1.1fr)`
          : `${WIDE} / ${widths.left}px 12px minmax(0, 1fr) 12px ${widths.right}px`,
      }}
    >
      {narrow ? <div style={{ gridArea: "bar" }}>{bar}</div> : null}
      {cell("left", left)}
      <div style={{ gridArea: "middle" }} className="min-h-0 min-w-0">
        {middle}
      </div>
      {cell("below", below)}
      {cell("right", right)}
      {narrow ? null : (
        <>
          <Handle
            label="Width of the chat"
            area="h1"
            controls="column-left"
            grows={1}
            value={widths.left}
            most={fitWidths({ left: Number.MAX_SAFE_INTEGER, right: widths.right }, width).left}
            move={(left) => change({ left })}
            reset={() => change({ left: FIRST_WIDTHS.left })}
          />
          <Handle
            label="Width of the requirements"
            area="h2"
            controls="column-right"
            grows={-1}
            value={widths.right}
            most={fitWidths({ left: widths.left, right: Number.MAX_SAFE_INTEGER }, width).right}
            move={(right) => change({ right })}
            reset={() => change({ right: FIRST_WIDTHS.right })}
          />
        </>
      )}
    </div>
  );
}
