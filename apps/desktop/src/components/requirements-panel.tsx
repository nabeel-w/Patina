"use client";

import type { ProjectView, RequirementsFile, ResultPlace, Row } from "@patina/app-protocol";
import { Button, cn, MARK_STYLE, Panel, ResultBadge } from "@patina/ui";
import { useRef, useState } from "react";
import { keysOf } from "@/lib/keys.ts";

/** What the core said, the way the terminal app shows it. Every word comes from the core. */
export function Notes({ notes }: { notes: ProjectView["notes"] }) {
  if (!notes.length) return null;
  const keys = keysOf(notes, (it) => it.text);
  return (
    <ul className="mb-3 space-y-1">
      {notes.map((note, index) => (
        <li key={keys[index]} className={cn("text-sm", MARK_STYLE[note.mark].text)}>
          {note.text}
        </li>
      ))}
    </ul>
  );
}

/** Called with a row's places, worst first, when the person asks to see where its problem is. */
export type ShowPlaces = (row: Row, places: ResultPlace[]) => void;

function ResultRow({ row, show }: { row: Row; show?: ShowPlaces }) {
  const places = row.places ?? [];
  return (
    <li className="border-b border-seam py-2 last:border-b-0">
      <div className="flex items-start gap-2">
        {row.label ? <ResultBadge mark={row.mark} label={row.label} /> : null}
        <span className="font-mono text-sm text-bone">{row.text}</span>
      </div>
      {row.detail ? <p className="mt-1 text-sm text-ash">{row.detail}</p> : null}
      {show && places.length ? (
        <Button variant="ghost" className="mt-1 px-0 text-copper" onClick={() => show(row, places)}>
          {places.length === 1 ? "Show where on the part" : `Show where on the part (${places.length} places)`}
        </Button>
      ) : null}
      {row.facts ? (
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-xs text-ash">
          <dt>Method</dt>
          <dd className="text-bone">{row.facts.method}</dd>
          <dt>Voxel size</dt>
          <dd className="font-mono text-bone">{row.facts.voxelSizeMm} mm</dd>
          <dt>Source</dt>
          <dd className="text-bone">{row.facts.source ?? "Not given in requirements.yaml"}</dd>
        </dl>
      ) : null}
    </li>
  );
}

export type Propose = (text: string, reason: string) => Promise<{ ok: true } | { ok: false; problem: string }>;

/**
 * The person's edit of requirements.yaml. It is sent as a proposal, which waits in the review like an agent's, so
 * nothing here changes a requirement by itself. Once one is approved, the latest results say they are out of date.
 */
export function RequirementsEditor({
  file,
  propose,
  done,
  ready = true,
}: {
  file: RequirementsFile;
  propose: Propose;
  done: (message: string) => void;
  ready?: boolean;
}) {
  const [text, setText] = useState(file.text);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string>();
  const [sending, setSending] = useState(false);
  const send = async () => {
    setSending(true);
    setProblem(undefined);
    try {
      const result = await propose(text, reason);
      if (result.ok)
        done(
          "Your change waits in the review. Results stay as they are until it is approved and the part is checked again.",
        );
      else setProblem(result.problem);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <label className="text-xs text-ash" htmlFor="requirements-text">
        requirements.yaml
      </label>
      {file.exists && !file.approved ? (
        <p className="text-sm text-amber">
          ? This is the file as it is now, which you haven't approved. Your change is compared with the last approved
          one in the review.
        </p>
      ) : null}
      <textarea
        id="requirements-text"
        // biome-ignore lint/a11y/noAutofocus: the person just asked to edit, so the keyboard goes where they will type.
        autoFocus
        className="min-h-64 rounded-md border border-seam bg-slag p-2 font-mono text-sm text-bone"
        spellCheck={false}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <label className="text-xs text-ash" htmlFor="requirements-reason">
        Why (shown in the review)
      </label>
      <input
        id="requirements-reason"
        className="rounded-md border border-seam bg-slag px-2 py-1 text-sm text-bone placeholder:text-ash"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      {problem ? (
        <p role="alert" className="text-sm text-crimson">
          {problem}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button variant="primary" type="submit" disabled={sending || !ready || text === file.text}>
          Propose this change
        </Button>
        <Button variant="ghost" onClick={() => done("")}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function RequirementsPanel({
  view,
  readFile,
  propose,
  ready = true,
  show,
}: {
  view: ProjectView;
  readFile: () => Promise<RequirementsFile>;
  propose: Propose;
  ready?: boolean;
  show?: ShowPlaces;
}) {
  const [editing, setEditing] = useState<RequirementsFile>();
  const [message, setMessage] = useState("");
  const editButton = useRef<HTMLButtonElement>(null);
  const edit = async () => {
    setMessage("");
    try {
      setEditing(await readFile());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <Panel
      title="Requirements"
      actions={
        editing ? null : (
          <Button ref={editButton} variant="ghost" disabled={!ready} onClick={() => void edit()}>
            Edit limits
          </Button>
        )
      }
    >
      {message ? (
        <p role="status" className="mb-3 text-sm text-ash">
          {message}
        </p>
      ) : null}
      {editing ? (
        <RequirementsEditor
          file={editing}
          propose={propose}
          ready={ready}
          done={(text) => {
            setEditing(undefined);
            setMessage(text);
            // Back to where the person started, now that the editor has gone.
            requestAnimationFrame(() => editButton.current?.focus());
          }}
        />
      ) : (
        <>
          <Notes notes={view.notes} />
          <ul>
            {keysOf(view.requirements, (it) => `${it.label}|${it.text}`).map((key, index) => (
              <ResultRow key={key} row={view.requirements[index] as Row} show={show} />
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}
