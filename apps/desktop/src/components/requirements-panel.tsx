"use client";

import type { ProjectView, ResultPlace, Row } from "@patina/app-protocol";
import { Button, cn, IconButton, MARK_STYLE, ResultBadge } from "@patina/ui";
import { ChevronRight, CircleHelp, LocateFixed } from "lucide-react";
import { useId, useState } from "react";
import { keysOf } from "@/lib/keys.ts";
import { exactly, when } from "@/lib/when.ts";

/** What the core said, the way the terminal app shows it. Every word comes from the core. */
export function Notes({ notes }: { notes: ProjectView["notes"] }) {
  if (!notes.length) return null;
  const keys = keysOf(notes, (it) => it.text);
  return (
    <ul className="space-y-1">
      {notes.map((note, index) => (
        <li key={keys[index]} className={cn("text-xs", MARK_STYLE[note.mark].text)}>
          {note.text}
        </li>
      ))}
    </ul>
  );
}

/** Called with a row's places, worst first, when the person asks to see where its problem is. */
export type ShowPlaces = (row: Row, places: ResultPlace[]) => void;

/** One requirement on two lines, with the rest behind it for whoever wants to know. */
function ResultRow({ row, show }: { row: Row; show?: ShowPlaces }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { short, places = [], facts } = row;
  const details = Boolean(row.detail || facts || short);
  return (
    <li className="border-b border-seam py-2 last:border-b-0">
      <div className="flex items-start gap-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          disabled={!details}
          onClick={() => setOpen((it) => !it)}
          className="group flex min-w-0 flex-1 items-start gap-2 rounded-md text-left"
        >
          <span className="flex w-28 shrink-0">
            {row.label ? <ResultBadge mark={row.mark} label={row.label} /> : null}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="text-sm font-medium text-bone">{short?.name ?? row.text}</span>
              {short?.value ? <span className="font-mono text-sm text-bone">{short.value}</span> : null}
            </span>
            {short?.limit ? <span className="block text-xs text-ash">{short.limit}</span> : null}
          </span>
          <ChevronRight
            aria-hidden="true"
            size={14}
            className={cn("mt-1 shrink-0 text-ash transition-transform", open && "rotate-90", !details && "invisible")}
          />
        </button>
        {show && places.length ? (
          <IconButton
            icon={LocateFixed}
            className="-my-1 text-copper"
            label={places.length === 1 ? "Show where on the part" : `Show where on the part (${places.length} places)`}
            onClick={() => show(row, places)}
          />
        ) : null}
      </div>
      <div id={id} hidden={!open} className="mt-2 flex flex-col gap-2 rounded-md bg-slag p-2 text-xs text-ash">
        {short ? <p className="font-mono text-bone">{row.text}</p> : null}
        {row.detail ? <p className="text-bone">{row.detail}</p> : null}
        {short?.asks ? (
          <p className="flex gap-1.5">
            <CircleHelp aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
            <span>
              {short.asks}
              {short.misses ? (
                <span className="mt-1 block">
                  <span className="text-bone">A pass doesn&apos;t tell you:</span> {short.misses}
                </span>
              ) : null}
            </span>
          </p>
        ) : null}
        {facts ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            <dt>Method</dt>
            <dd className="text-bone">{facts.method}</dd>
            <dt>Voxel size</dt>
            <dd className="font-mono text-bone">{facts.voxelSizeMm} mm</dd>
            <dt>Source</dt>
            <dd className="text-bone">{facts.source ?? "Not given in requirements.yaml"}</dd>
          </dl>
        ) : null}
      </div>
    </li>
  );
}

/** Results as rows that open. Every word and mark comes from the core. */
export function Results({ rows, show }: { rows: Row[]; show?: ShowPlaces }) {
  const keys = keysOf(rows, (it) => `${it.label}|${it.text}`);
  return (
    <ul className="border-t border-seam">
      {rows.map((row, index) => (
        <ResultRow key={keys[index]} row={row} show={show} />
      ))}
    </ul>
  );
}

/**
 * How the part stands against what was asked, in the core's words. Nothing here decides a result. `onScreen` says what
 * is shown beside it when the person chose something else than the latest part, because the results aren't about that.
 */
export function RequirementsPanel({
  view,
  show,
  onScreen,
}: {
  view: ProjectView;
  show?: ShowPlaces;
  onScreen?: { says: string; back: () => void } | undefined;
}) {
  const { standing, notes, requirements } = view;
  if (!requirements.length)
    return (
      <div className="flex flex-col gap-3">
        <Notes notes={notes} />
        <p className="text-sm text-ash">
          Requirements are the promises your part has to keep, such as how heavy it may be or how much load it holds.{" "}
          {view.waiting
            ? "Read what waits, and approve it if it is what you need."
            : "Describe the part in the chat, and the agent suggests them."}{" "}
          Nothing counts until you approve it.
        </p>
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      {standing && onScreen ? (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-md bg-slag p-2 text-xs text-amber"
        >
          <span>These results are from the latest check. {onScreen.says}</span>
          <Button className="shrink-0 px-2 py-1 text-xs" onClick={onScreen.back}>
            Show the latest part
          </Button>
        </div>
      ) : null}
      {standing ? (
        <p className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className={cn("text-base font-semibold", MARK_STYLE[standing.mark].text)}>{standing.text}</span>
          <span className="text-xs text-ash" title={exactly(standing.at)}>
            checked {when(standing.at)}, {standing.voxelSizeMm} mm voxels
          </span>
        </p>
      ) : null}
      <Notes notes={standing ? notes.filter((it) => !it.standing) : notes} />
      <Results rows={requirements} show={show} />
    </div>
  );
}
