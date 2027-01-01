"use client";

import type { Result, Row } from "@patina/app-protocol";
import { Button, cn, Dialog, Panel, ResultBadge } from "@patina/ui";
import { Box as BoxIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Results } from "@/components/requirements-panel.tsx";
import { keysOf } from "@/lib/keys.ts";
import { exactly, when } from "@/lib/when.ts";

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
      <Button
        variant="ghost"
        className="px-2 py-1 text-xs"
        disabled={chosen[0] === chosen[1]}
        onClick={() => compare(...chosen)}
      >
        Compare
      </Button>
    </span>
  );
}

/** A version's shape, in copper. One that passed keeps its patina, as the part does (decision 46), beside the badge that says it. */
function Picture({ png, passed }: { png?: string; passed: boolean }) {
  return (
    <span className="relative flex h-20 w-32 items-center justify-center overflow-hidden rounded-md bg-soot">
      {png ? (
        // biome-ignore lint/performance/noImgElement: a picture the core drew, which there is no server to resize.
        <img alt="" src={`data:image/png;base64,${png}`} className="size-full object-cover" />
      ) : (
        <BoxIcon aria-hidden="true" size={24} strokeWidth={1} className="text-seam" />
      )}
      {png ? (
        <span
          aria-hidden="true"
          className={cn("absolute inset-0 mix-blend-multiply", passed ? "bg-verdigris" : "bg-copper")}
        />
      ) : null}
    </span>
  );
}

/** The saved versions, newest first, as small pictures. Pressing one opens what the core has on it. */
export function VersionsPanel({
  versions,
  pictures = new Map(),
  shown,
  open,
  compare,
  folded = false,
  others = "Compare others",
  className,
}: {
  versions: Row[];
  /** Each version's picture as a PNG in base64, once the core has drawn it. */
  pictures?: ReadonlyMap<number, string>;
  /** The version whose part is on screen. */
  shown?: number;
  open: (number: number) => void;
  /** Shows two versions side by side. */
  compare?: (from: number, to: number) => void;
  /** Only which two to compare, to leave the room to the comparison. */
  folded?: boolean;
  /** What stands beside the picker while it is folded. */
  others?: string;
  className?: string;
}) {
  const keys = keysOf(versions, (it) => `${it.version ?? ""}|${it.text}`);
  const numbers = versions.flatMap((it) => (it.version ? [it.version] : []));
  const picker = compare && numbers.length > 1 ? <ComparePicker numbers={numbers} compare={compare} /> : undefined;
  if (folded)
    return (
      <section
        aria-label="Versions"
        className="flex items-center justify-between rounded-md border border-seam bg-iron px-3 py-1.5 text-sm"
      >
        <span className="text-ash">{others}</span>
        {picker}
      </section>
    );
  return (
    <Panel title="Versions" className={className} actions={picker}>
      {versions.length ? null : (
        <p className="text-sm text-ash">
          No versions yet. Save one when you like where the part is, and you can always come back to it.
        </p>
      )}
      <ul className="flex flex-wrap gap-3">
        {versions.map((row, index) => (
          <li key={keys[index]} className={row.version ? "w-32" : "max-w-64 self-center text-xs text-ash"}>
            {row.version ? (
              <button
                type="button"
                onClick={() => open(row.version as number)}
                aria-current={shown === row.version ? "true" : undefined}
                title={[row.at ? exactly(row.at) : undefined, row.note].filter(Boolean).join("\n")}
                className="group flex w-full flex-col gap-1 rounded-md text-left"
              >
                <span
                  className={cn(
                    "rounded-md border transition-colors group-hover:border-ash",
                    shown === row.version ? "border-copper" : "border-seam",
                  )}
                >
                  <Picture png={pictures.get(row.version)} passed={row.mark === "pass"} />
                </span>
                <span className="flex items-center justify-between gap-1">
                  <span className="font-mono text-xs text-bone">v{row.version}</span>
                  <ResultBadge mark={row.mark} label={row.label} className="px-1 py-0" />
                </span>
                <span className="truncate text-xs text-ash">{row.note ?? (row.at ? when(row.at) : row.text)}</span>
              </button>
            ) : (
              <span className="flex flex-col items-start gap-1">
                {row.label ? <ResultBadge mark={row.mark} label={row.label} /> : null}
                {row.text}
              </span>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

type Detail = Result<"version.detail">;

/** One version in the core's words: its verdict, each result, its sizes, and what changed since the one before. */
function VersionDetails({ detail }: { detail: Detail }) {
  const { version, reason, results, sizes, since } = detail;
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-col gap-1">
        <p className="flex flex-wrap items-center gap-2">
          <ResultBadge mark={version.mark} label={version.label} />
          <span>{reason}</span>
        </p>
        <p className="text-xs text-ash">
          {version.at ? <span title={exactly(version.at)}>Saved {when(version.at)}, built</span> : "Built"} with{" "}
          {detail.voxelSizeMm} mm voxels.
        </p>
      </div>
      {results.length ? (
        <section aria-label="Results">
          <Results rows={results} />
        </section>
      ) : null}
      {sizes.length ? (
        <section aria-label="Sizes">
          <h3 className="mb-1 font-semibold">Sizes</h3>
          <dl className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2">
            {sizes.map((it) => (
              <div key={it.name} className="rounded-md bg-slag px-2 py-1">
                <dt className="truncate text-xs text-ash">{it.name}</dt>
                <dd className="font-mono">
                  {it.value}
                  {it.was === undefined ? null : <span className="ml-2 text-xs text-copper">was {it.was}</span>}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      <p className="text-xs text-ash">{since}</p>
    </div>
  );
}

/** What the core has on one version, with the ways on from there. */
export function VersionDialog({
  number,
  read,
  close,
  show,
  compare,
  share,
  print,
}: {
  number: number;
  read: (number: number) => Promise<Detail>;
  close: () => void;
  show: () => void;
  /** Puts it beside the version before it. */
  compare: (from: number, to: number) => void;
  share: () => void;
  /** What printing it takes, and how a printed one came out. */
  print: () => void;
}) {
  const [detail, setDetail] = useState<Detail>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    let live = true;
    read(number).then(
      (it) => live && setDetail(it),
      (error) => live && setProblem(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      live = false;
    };
  }, [read, number]);
  const before = detail?.before;
  const note = detail?.version.note;
  return (
    <Dialog
      title={note ? `Version ${number}: ${note}` : `Version ${number}`}
      close={close}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={share}>Export or report…</Button>
          <Button onClick={print}>Printing…</Button>
          {before === undefined ? null : (
            <Button onClick={() => compare(before, number)}>Compare with version {before}</Button>
          )}
          <Button variant="primary" onClick={show}>
            Show this part
          </Button>
        </div>
      }
    >
      {problem ? (
        <p role="alert" className="text-sm text-crimson">
          {problem}
        </p>
      ) : detail ? (
        <VersionDetails detail={detail} />
      ) : (
        <p role="status" className="text-sm text-ash">
          Reading it…
        </p>
      )}
    </Dialog>
  );
}
