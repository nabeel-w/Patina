"use client";

import { cn } from "@patina/ui";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { keep, kept } from "@/lib/kept.ts";
import {
  areFolded,
  areWidths,
  FIRST_WIDTHS,
  type Folded,
  fitWidths,
  LEAST_SIDE_PX,
  NARROW_PX,
  NONE_FOLDED,
  type Widths,
} from "@/lib/layout.ts";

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

/** Which side columns are folded away, kept for the next time. */
export function useFolded() {
  const [folded, setFolded] = useState<Folded>(NONE_FOLDED);
  useEffect(() => {
    const before = kept("folded", areFolded);
    if (before) setFolded(before);
  }, []);
  const fold = useCallback((side: keyof Folded, away: boolean) => {
    setFolded((it) => {
      if (it[side] === away) return it;
      const next = { ...it, [side]: away };
      keep("folded", next);
      return next;
    });
  }, []);
  return { folded, fold };
}

/**
 * The bar between two columns: a button that folds the side one away and brings it back, and a handle that is dragged,
 * or moved with the arrow keys. Enter, or dragging it to the edge, folds the column too. A double press puts the first
 * width back.
 */
function Handle({
  name,
  folded,
  fold,
  area,
  value,
  most,
  move,
  reset,
  controls,
  grows,
}: {
  /** What the column is called, as in "Hide the chat". */
  name: string;
  folded: boolean;
  fold: (away: boolean) => void;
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
  const label = `Width of the ${name}`;
  const action = `${folded ? "Show" : "Hide"} the ${name}`;
  // It points the way that the column goes.
  const Icon = (grows === 1) === folded ? ChevronRight : ChevronLeft;
  const bar = (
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
      className="group flex min-h-0 flex-1 cursor-col-resize touch-none items-center justify-center rounded-md"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        from.current = { x: event.clientX, value };
      }}
      onPointerMove={(event) => {
        if (!from.current) return;
        const to = from.current.value + (event.clientX - from.current.x) * grows;
        if (to < LEAST_SIDE_PX / 2) {
          from.current = undefined;
          fold(true);
        } else move(to);
      }}
      onPointerUp={() => {
        from.current = undefined;
      }}
      onPointerCancel={() => {
        from.current = undefined;
      }}
      onDoubleClick={reset}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          // The bar goes away, so the button that brings the column back takes the focus.
          (event.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
          return fold(true);
        }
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
  return (
    <div style={{ gridArea: area }} className={cn("flex min-h-0 flex-col", folded && "px-1")}>
      <button
        type="button"
        aria-label={action}
        title={action}
        aria-expanded={!folded}
        aria-controls={controls}
        className={cn(
          "flex items-center justify-center rounded-md text-ash transition-colors hover:bg-slag hover:text-bone",
          folded ? "min-h-0 flex-1 flex-col gap-2 border border-seam bg-iron text-xs" : "h-10 shrink-0",
        )}
        onClick={() => fold(!folded)}
      >
        <Icon aria-hidden="true" size={14} className="shrink-0" />
        {folded ? <span className="[writing-mode:vertical-rl]">{action}</span> : null}
      </button>
      {folded ? null : bar}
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
  folded,
  fold,
}: {
  width: number;
  narrow: boolean;
  /** Which side columns are folded away. A narrow window has tabs instead, and takes no notice. */
  folded: Folded;
  fold: (side: keyof Folded, away: boolean) => void;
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
  const widths = fitWidths(wanted, width, folded);
  const change = (next: Partial<Widths>) => {
    const fitted = fitWidths({ ...widths, ...next }, width, folded);
    setWanted(fitted);
    keep("columns", fitted);
  };
  const cell = (name: "left" | "right" | "below", content: ReactNode) => (
    <div
      id={`column-${name}`}
      hidden={narrow ? shown !== name : name !== "below" && folded[name]}
      style={{ gridArea: narrow ? "panel" : name }}
      className="min-h-0 min-w-0"
    >
      {content}
    </div>
  );
  const sized = (side: keyof Folded) => {
    const [column, bar] = folded[side] ? ["0px", "36px"] : [`${widths[side]}px`, "14px"];
    return side === "left" ? `${column} ${bar}` : `${bar} ${column}`;
  };
  return (
    <div
      className={cn("grid min-h-0 flex-1 p-2", narrow ? "gap-x-2" : "gap-0")}
      style={{
        gridTemplate: narrow
          ? `${NARROW} / minmax(0, 1fr) minmax(0, 1.1fr)`
          : `${WIDE} / ${sized("left")} minmax(0, 1fr) ${sized("right")}`,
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
            name="chat"
            folded={folded.left}
            fold={(away) => fold("left", away)}
            area="h1"
            controls="column-left"
            grows={1}
            value={widths.left}
            most={fitWidths({ left: Number.MAX_SAFE_INTEGER, right: widths.right }, width, folded).left}
            move={(left) => change({ left })}
            reset={() => change({ left: FIRST_WIDTHS.left })}
          />
          <Handle
            name="requirements"
            folded={folded.right}
            fold={(away) => fold("right", away)}
            area="h2"
            controls="column-right"
            grows={-1}
            value={widths.right}
            most={fitWidths({ left: widths.left, right: Number.MAX_SAFE_INTEGER }, width, folded).right}
            move={(right) => change({ right })}
            reset={() => change({ right: FIRST_WIDTHS.right })}
          />
        </>
      )}
    </div>
  );
}
