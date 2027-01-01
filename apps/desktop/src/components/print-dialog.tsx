"use client";

import type { Result, Row } from "@patina/app-protocol";
import { Button, Dialog } from "@patina/ui";
import { useState } from "react";
import { FIELD, VersionPicker } from "@/components/version-dialogs.tsx";

type Estimate = Result<"print.estimate">;

export type PrintApi = {
  /** The core's estimate. The page names only the version and how many. */
  estimate(version: number, copies: number): Promise<Estimate>;
  /** Asks for a scan with the system's own dialog, and lets Patina's own command compare it. Null when none was chosen. */
  compareScan(version: number): Promise<string | null>;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What was estimated, in the core's words. It has no badge, because it is no result. */
function EstimateView({ estimate: { lines, notes, sources } }: { estimate: Estimate }) {
  return (
    <div role="status" className="flex flex-col gap-2 rounded-md bg-slag p-3 text-sm">
      <p className="text-xs text-ash">An estimate, not a result. Nothing passes or fails by it.</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
        {lines.map(({ name, text, more }) => (
          <div key={name} className="contents">
            <dt className="text-ash">{name}</dt>
            <dd>
              {text}
              {more ? <span className="block text-xs text-ash">{more}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
      {notes.map((note) => (
        <p key={note} className="text-xs">
          {note}
        </p>
      ))}
      {sources.length ? (
        <details className="text-xs text-ash">
          <summary>Where your numbers are from</summary>
          <ul className="mt-1">
            {sources.map(({ name, source }) => (
              <li key={name}>
                <span className="font-mono">{name}</span>: {source}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/**
 * What a print of a saved version would take (#272), and how a printed one came out (#270). Both are data, never a
 * result, so nothing here has a result's icon or colour.
 */
export function PrintDialog({
  versions,
  first,
  api,
  close,
  showScan,
}: {
  versions: Row[];
  first?: number | undefined;
  api: PrintApi;
  close: () => void;
  /** Shows this version, coloured by its scan. */
  showScan: (version: number) => void;
}) {
  const saved = versions.filter((it) => it.version !== undefined);
  const [number, setNumber] = useState(first ?? saved[0]?.version);
  const [copies, setCopies] = useState("1");
  const [busy, setBusy] = useState<"estimate" | "scan">();
  const [estimate, setEstimate] = useState<Estimate>();
  const [compared, setCompared] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const wanted = Number(copies);
  const countable = Number.isInteger(wanted) && wanted >= 1 && wanted <= 9999;
  const clear = () => {
    setEstimate(undefined);
    setCompared(undefined);
    setProblem(undefined);
  };
  const run = async (what: "estimate" | "scan", work: () => Promise<void>) => {
    setBusy(what);
    clear();
    try {
      await work();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };
  if (number === undefined)
    return (
      <Dialog title="Printing" close={close}>
        <p className="text-sm text-ash">Only a saved version can be printed and compared. Save one first.</p>
      </Dialog>
    );
  return (
    <Dialog title="Printing" close={close}>
      <div className="flex flex-col gap-4">
        <VersionPicker
          id="print-version"
          saved={saved}
          number={number}
          disabled={busy !== undefined}
          choose={(it) => {
            setNumber(it);
            clear();
          }}
        />
        <section aria-label="Estimate a print" className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Estimate a print</h3>
          <p className="text-xs text-ash">
            The supports, time and cost in a metal powder bed printer, with the numbers in your project's printer.yaml.
          </p>
          <form
            className="flex flex-wrap items-center gap-2 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              if (countable) void run("estimate", async () => setEstimate(await api.estimate(number, wanted)));
            }}
          >
            <label htmlFor="print-copies">Parts at once</label>
            <input
              id="print-copies"
              type="number"
              min={1}
              max={9999}
              className={`${FIELD} w-24`}
              value={copies}
              disabled={busy !== undefined}
              onChange={(event) => {
                setCopies(event.target.value);
                clear();
              }}
            />
            <Button type="submit" disabled={busy !== undefined || !countable}>
              {busy === "estimate" ? "Measuring…" : "Estimate"}
            </Button>
          </form>
          {estimate ? <EstimateView estimate={estimate} /> : null}
        </section>
        <section aria-label="Compare a scan" className="flex flex-col gap-2 border-t border-seam pt-3">
          <h3 className="text-sm font-medium">Compare a scan</h3>
          <p className="text-xs text-ash">
            How a scan of the printed part, as an STL file in mm, differs from this version. Patina lays it over the
            part by itself.
          </p>
          <div>
            <Button
              disabled={busy !== undefined}
              onClick={() => void run("scan", async () => setCompared((await api.compareScan(number)) ?? undefined))}
            >
              {busy === "scan" ? "Comparing…" : "Choose a scan…"}
            </Button>
          </div>
          {compared ? (
            <>
              <p role="status" className="rounded-md bg-slag p-3 font-mono text-xs whitespace-pre-wrap break-words">
                {compared}
              </p>
              <div>
                <Button variant="primary" onClick={() => showScan(number)}>
                  Show it on the part
                </Button>
              </div>
            </>
          ) : null}
        </section>
        {problem ? (
          <p role="alert" className="text-sm whitespace-pre-wrap break-words text-crimson">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
