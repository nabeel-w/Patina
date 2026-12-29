"use client";

import type { DiffLine, Row, VersionComparison } from "@patina/app-protocol";
import { Button, cn, Panel, ResultBadge } from "@patina/ui";
import { keysOf } from "@/lib/keys.ts";

type Compared = Exclude<VersionComparison, { problem: string }>;

const PREFIX: Record<Exclude<DiffLine["kind"], "skipped">, string> = { same: "  ", added: "+ ", removed: "- " };

/** A model's changed lines. Each starts with + or -, so that the change never shows by colour alone. */
function CodeChanges({ lines }: { lines: DiffLine[] }) {
  const keys = keysOf(lines, (it) => (it.kind === "skipped" ? `…${it.count}` : `${it.kind}${it.text}`));
  return (
    <pre className="max-h-96 overflow-auto rounded-md bg-soot p-2 font-mono text-xs">
      {lines.map((line, index) =>
        line.kind === "skipped" ? (
          <div key={keys[index]} className="text-ash">
            {`  … ${line.count} unchanged ${line.count === 1 ? "line" : "lines"}`}
          </div>
        ) : (
          <div
            key={keys[index]}
            className={cn(line.kind === "added" ? "text-bone" : line.kind === "removed" ? "text-copper" : "text-ash")}
          >
            {PREFIX[line.kind]}
            {line.text}
          </div>
        ),
      )}
    </pre>
  );
}

/** What was asked, in plain words when the core has them. */
function Asked({ words, short }: { words: string; short: Row["short"] }) {
  if (!short) return <span className="font-mono text-xs text-bone">{words}</span>;
  return (
    <span title={words}>
      <span className="block text-sm text-bone">{short.name}</span>
      {short.limit ? <span className="block text-xs text-ash">{short.limit}</span> : null}
    </span>
  );
}

/**
 * Two saved versions side by side (#56): each one's verdict, each requirement's result in both, the values and the
 * model's changed lines. Every word comes from the core, and a version shows a pass only when every requirement passed.
 */
export function ComparePanel({ compared, close }: { compared: Compared; close: () => void }) {
  const [from, to] = compared.versions;
  const changed = compared.parameters.filter((it) => it.from !== it.to);
  return (
    <Panel
      title={`Version ${from.version ?? "?"} and version ${to.version ?? "?"}`}
      className="h-full"
      actions={
        <Button variant="ghost" onClick={close}>
          Close the comparison
        </Button>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <table className="w-full table-fixed border-collapse text-left">
          <caption className="sr-only">Each requirement in both versions</caption>
          <thead>
            <tr className="border-b border-seam text-xs text-ash">
              <th scope="col" className="w-1/3 py-1 font-normal">
                Requirement
              </th>
              {[from, to].map((row) => (
                <th key={row.text} scope="col" className="py-1 font-normal">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-bone">v{row.version}</span>
                    <ResultBadge mark={row.mark} label={row.label} />
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {compared.results.length ? null : (
              <tr>
                <td colSpan={3} className="py-2 text-ash">
                  Neither version had requirements to check.
                </td>
              </tr>
            )}
            {compared.results.map((it, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two results can name the same requirement's words.
              <tr key={`${it.requirement}-${index}`} className="border-b border-seam align-top last:border-b-0">
                <th scope="row" className="py-2 pr-2 font-normal">
                  <Asked words={it.requirement} short={(it.to ?? it.from)?.short} />
                </th>
                {[it.from, it.to].map((row, side) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the two columns are always the same two.
                  <td key={side} className="py-2 pr-2">
                    {row ? (
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1" title={row.text}>
                        <ResultBadge mark={row.mark} label={row.label} />
                        <span className="font-mono text-xs text-bone">{row.short ? row.short.value : row.text}</span>
                      </span>
                    ) : (
                      <span className="text-xs text-ash">Not a requirement then</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>

        <section aria-label="Sizes">
          <h3 className="mb-1 font-semibold">Sizes</h3>
          {compared.parameters.length ? (
            <table className="w-full table-fixed border-collapse text-left font-mono text-xs">
              <caption className="sr-only">Each size in both versions</caption>
              <thead className="text-ash">
                <tr>
                  <th scope="col" className="w-1/3 font-normal">
                    Name
                  </th>
                  <th scope="col" className="font-normal">
                    v{from.version}
                  </th>
                  <th scope="col" className="font-normal">
                    v{to.version}
                  </th>
                </tr>
              </thead>
              <tbody>
                {compared.parameters.map((it) => (
                  <tr key={it.name} className={it.from === it.to ? "text-ash" : "text-bone"}>
                    <th scope="row" className="font-normal">
                      {it.name}
                      {it.from === it.to ? "" : " (changed)"}
                    </th>
                    <td>{it.from ?? "not in this version"}</td>
                    <td>{it.to ?? "not in this version"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-ash">Neither version has sizes to change.</p>
          )}
          {compared.parameters.length && !changed.length ? (
            <p className="mt-1 text-xs text-ash">The values are the same in both.</p>
          ) : null}
        </section>

        <section aria-label="Model">
          <h3 className="mb-1 font-semibold">Model</h3>
          {!compared.code.changed ? (
            <p className="text-ash">The model is the same in both.</p>
          ) : compared.code.lines ? (
            <CodeChanges lines={compared.code.lines} />
          ) : null}
        </section>

        {compared.notes.length ? (
          <ul className="flex flex-col gap-1 text-xs text-ash">
            {compared.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </Panel>
  );
}
