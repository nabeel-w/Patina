"use client";

import type { Row } from "@patina/app-protocol";
import { Button, Dialog, ResultBadge } from "@patina/ui";
import { useState } from "react";

export const FIELD = "rounded-md border border-seam bg-slag px-2 py-1.5 text-sm text-bone placeholder:text-ash";

/** Keeping the design as it is now. The save itself, its checks and its verdict are the core's. */
export function SaveDialog({
  voxelSizeMm,
  fineVoxelMm,
  close,
  save,
}: {
  voxelSizeMm: number;
  /** The largest voxels with which a version can pass. Unknown, no choice is offered. */
  fineVoxelMm?: number | undefined;
  close: () => void;
  save: (note: string | undefined, fine: boolean) => void;
}) {
  const [note, setNote] = useState("");
  const [fine, setFine] = useState(true);
  const choice = fineVoxelMm !== undefined && fineVoxelMm < voxelSizeMm;
  return (
    <Dialog title="Save this design as a version" size="small" close={close}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          close();
          save(note.trim() || undefined, choice && fine);
        }}
      >
        <p className="text-sm text-ash">
          Patina builds and checks the part again, and decides whether the version passes. It is kept either way, so you
          can always come back to it.
        </p>
        <label className="flex flex-col gap-1 text-xs text-ash" htmlFor="version-note">
          What is this one? You can leave it empty.
          <input
            id="version-note"
            data-first
            className={FIELD}
            placeholder="Thicker plate, smaller holes"
            maxLength={2_000}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        {choice ? (
          <label className="flex items-start gap-2 text-sm" htmlFor="version-fine">
            <input
              id="version-fine"
              type="checkbox"
              className="mt-1 accent-copper"
              checked={fine}
              onChange={(event) => setFine(event.target.checked)}
            />
            <span>
              Check it finely, with {fineVoxelMm} mm voxels
              <span className="block text-xs text-ash">
                Slower. A version can pass only with voxels this small or smaller. Without it, Patina starts at{" "}
                {voxelSizeMm} mm.
              </span>
            </span>
          </label>
        ) : null}
        <Button type="submit" variant="primary">
          Save as a version
        </Button>
      </form>
    </Dialog>
  );
}

export type Format = "3mf" | "stl" | "vdb" | "pdf" | "md";
export type ShareApi = {
  /**
   * Asks where to put the file, then lets Patina's own command write it. Resolves with what it said, or null when the
   * person chose no place.
   */
  share(version: number, format: Format): Promise<string | null>;
  /** Opens the version in the first slicer that Patina's own command finds. Resolves with what it said. */
  slice(version: number): Promise<string>;
};

/** Which saved version a dialog is about, with its verdict beside it. */
export function VersionPicker({
  id,
  saved,
  number,
  choose,
  disabled = false,
}: {
  id: string;
  saved: Row[];
  number: number;
  choose: (number: number) => void;
  disabled?: boolean;
}) {
  const row = saved.find((it) => it.version === number);
  return (
    <label className="flex flex-wrap items-center gap-2 text-sm" htmlFor={id}>
      Version
      <select
        id={id}
        className={FIELD}
        value={number}
        disabled={disabled}
        onChange={(event) => choose(Number(event.target.value))}
      >
        {saved.map((it) => (
          <option key={it.version} value={it.version}>
            v{it.version}
            {it.note ? `, ${it.note}` : ""}
          </option>
        ))}
      </select>
      {row ? <ResultBadge mark={row.mark} label={row.label} /> : null}
    </label>
  );
}

const FORMATS: { format: Format; name: string; about: string }[] = [
  { format: "3mf", name: "3MF", about: "For a slicer. It has the shape, its unit and what Patina found." },
  { format: "stl", name: "STL", about: "The shape only, for programs that take nothing else." },
  { format: "vdb", name: "VDB", about: "The voxels, for PicoGK and other voxel programs." },
  { format: "pdf", name: "Report, PDF", about: "The requirements and results, to print or send." },
  { format: "md", name: "Report, Markdown", about: "The same as text, for a repository." },
];

/** A saved version as a file (#212). The files, their contents and any refusal are "patina export" and "patina report"'s. */
export function ShareDialog({
  versions,
  first,
  api,
  close,
}: {
  versions: Row[];
  first?: number;
  api: ShareApi;
  close: () => void;
}) {
  const saved = versions.filter((it) => it.version !== undefined);
  const [number, setNumber] = useState(first ?? saved[0]?.version);
  const [busy, setBusy] = useState<Format | "slicer">();
  const [said, setSaid] = useState<{ text: string; failed: boolean }>();
  const run = async (what: Format | "slicer") => {
    if (number === undefined) return;
    setBusy(what);
    setSaid(undefined);
    try {
      const text = what === "slicer" ? await api.slice(number) : await api.share(number, what);
      if (text !== null) setSaid({ text, failed: false });
    } catch (error) {
      setSaid({ text: error instanceof Error ? error.message : String(error), failed: true });
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <Dialog title="Export or report" close={close}>
      {number !== undefined ? (
        <div className="flex flex-col gap-3">
          <VersionPicker
            id="share-version"
            saved={saved}
            number={number}
            choose={(it) => {
              setNumber(it);
              setSaid(undefined);
            }}
          />
          <ul className="flex flex-col">
            <li className="flex items-center justify-between gap-3 border-b border-seam py-2">
              <span>
                <span className="block text-sm font-medium">Open in a slicer</span>
                <span className="block text-xs text-ash">
                  PrusaSlicer, OrcaSlicer or Bambu Studio, whichever you have. It knows your printer, supports and time.
                </span>
              </span>
              <Button disabled={busy !== undefined} aria-label="Open in a slicer" onClick={() => void run("slicer")}>
                {busy === "slicer" ? "Opening…" : "Open"}
              </Button>
            </li>
            {FORMATS.map(({ format, name, about }) => (
              <li
                key={format}
                className="flex items-center justify-between gap-3 border-b border-seam py-2 last:border-b-0"
              >
                <span>
                  <span className="block text-sm font-medium">{name}</span>
                  <span className="block text-xs text-ash">{about}</span>
                </span>
                <Button disabled={busy !== undefined} aria-label={`Save as ${name}`} onClick={() => void run(format)}>
                  {busy === format ? "Writing…" : "Save as…"}
                </Button>
              </li>
            ))}
          </ul>
          {said ? (
            <p
              role={said.failed ? "alert" : "status"}
              className={`text-sm whitespace-pre-wrap break-words ${said.failed ? "text-crimson" : "text-bone"}`}
            >
              {said.text}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-ash">
          Only a saved version can be exported, so that a file always goes with its results. Save one first.
        </p>
      )}
    </Dialog>
  );
}
