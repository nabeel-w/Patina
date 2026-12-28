"use client";

import type { ProjectView, RequirementsFile, Row } from "@patina/app-protocol";
import { Button, cn, MARK_STYLE, Panel, ResultBadge } from "@patina/ui";
import { useState } from "react";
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

function ResultRow({ row }: { row: Row }) {
  return (
    <li className="border-b border-seam py-2 last:border-b-0">
      <div className="flex items-start gap-2">
        {row.label ? <ResultBadge mark={row.mark} label={row.label} /> : null}
        <span className="font-mono text-sm text-bone">{row.text}</span>
      </div>
      {row.detail ? <p className="mt-1 text-sm text-ash">{row.detail}</p> : null}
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
}: {
  file: RequirementsFile;
  propose: Propose;
  done: (message: string) => void;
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
      <textarea
        id="requirements-text"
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
        className="rounded-md border border-seam bg-slag px-2 py-1 text-sm text-bone"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      {problem ? (
        <p role="alert" className="text-sm text-crimson">
          {problem}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button variant="primary" type="submit" disabled={sending || text === file.text}>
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
}: {
  view: ProjectView;
  readFile: () => Promise<RequirementsFile>;
  propose: Propose;
}) {
  const [editing, setEditing] = useState<RequirementsFile>();
  const [message, setMessage] = useState("");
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
          <Button variant="ghost" onClick={() => void edit()}>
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
          done={(text) => {
            setEditing(undefined);
            setMessage(text);
          }}
        />
      ) : (
        <>
          <Notes notes={view.notes} />
          <ul>
            {keysOf(view.requirements, (it) => `${it.label}|${it.text}`).map((key, index) => (
              <ResultRow key={key} row={view.requirements[index] as Row} />
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}
