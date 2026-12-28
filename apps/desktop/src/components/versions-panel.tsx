"use client";

import type { Row } from "@patina/app-protocol";
import { Panel, ResultBadge } from "@patina/ui";
import { useState } from "react";
import { keysOf } from "@/lib/keys.ts";

/** The saved versions, newest first, as the core describes them. Opening one shows its results and what changed. */
export function VersionsPanel({
  versions,
  open,
}: {
  versions: Row[];
  open: (number: number) => Promise<{ title: string; text: string }>;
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
  return (
    <Panel title="Versions">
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
