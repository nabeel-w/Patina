"use client";

import type { Row } from "@patina/app-protocol";
import { Button, Panel, ResultBadge } from "@patina/ui";
import { useState } from "react";
import { keysOf } from "@/lib/keys.ts";

/** Two versions to compare, the newest two to begin with. `numbers` are newest first. */
function ComparePicker({ numbers, compare }: { numbers: number[]; compare: (from: number, to: number) => void }) {
  const [from, setFrom] = useState<number>();
  const [to, setTo] = useState<number>();
  const chosen = [from ?? numbers[1], to ?? numbers[0]] as [number, number];
  const pick = (label: string, value: number, set: (it: number) => void) => (
    <select
      aria-label={label}
      className="rounded-md border border-seam bg-slag px-1 py-0.5 font-mono text-xs text-bone"
      value={value}
      onChange={(event) => set(Number(event.target.value))}
    >
      {numbers.map((number) => (
        <option key={number} value={number}>
          v{number}
        </option>
      ))}
    </select>
  );
  return (
    <span className="flex items-center gap-1 text-xs text-ash">
      {pick("First version to compare", chosen[0], setFrom)}
      <span>and</span>
      {pick("Second version to compare", chosen[1], setTo)}
      <Button variant="ghost" disabled={chosen[0] === chosen[1]} onClick={() => compare(...chosen)}>
        Compare
      </Button>
    </span>
  );
}

/** The saved versions, newest first, as the core describes them. Opening one shows its results and what changed. */
export function VersionsPanel({
  versions,
  open,
  compare,
}: {
  versions: Row[];
  open: (number: number) => Promise<{ title: string; text: string }>;
  /** Shows two versions side by side. */
  compare?: (from: number, to: number) => void;
}) {
  const keys = keysOf(versions, (it) => `${it.version ?? ""}|${it.text}`);
  const [shown, setShown] = useState<{ title: string; text: string }>();
  const [problem, setProblem] = useState<string>();
  const show = async (number: number) => {
    setProblem(undefined);
    try {
      setShown(await open(number));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };
  const numbers = versions.flatMap((it) => (it.version ? [it.version] : []));
  return (
    <Panel
      title="Versions"
      actions={compare && numbers.length > 1 ? <ComparePicker numbers={numbers} compare={compare} /> : undefined}
    >
      {problem ? (
        <p role="alert" className="mb-2 text-sm text-crimson">
          {problem}
        </p>
      ) : null}
      {versions.length ? null : <p className="text-sm text-ash">No versions are saved yet.</p>}
      <ul>
        {versions.map((row, index) => (
          <li key={keys[index]} className="flex items-start gap-2 py-1">
            {row.label ? <ResultBadge mark={row.mark} label={row.label} /> : null}
            {row.version ? (
              <button
                type="button"
                className="text-left font-mono text-sm text-copper underline-offset-2 hover:underline"
                onClick={() => void show(row.version as number)}
              >
                {row.text}
              </button>
            ) : (
              <span className="font-mono text-sm text-ash">{row.text}</span>
            )}
          </li>
        ))}
      </ul>
      {shown ? (
        <div className="mt-3 border-t border-seam pt-3">
          <h3 className="text-sm font-semibold">{shown.title}</h3>
          <pre className="mt-1 font-mono text-xs whitespace-pre-wrap text-bone">{shown.text}</pre>
        </div>
      ) : null}
    </Panel>
  );
}
