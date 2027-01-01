"use client";

import type { ProjectView } from "@patina/app-protocol";
import { Button } from "@patina/ui";
import { useEffect, useMemo, useState } from "react";
import { type Caption, Viewer } from "@/components/viewer.tsx";
import { fetchPart } from "@/lib/fetch-part.ts";
import { keep, kept } from "@/lib/kept.ts";
import { patinaOf } from "@/lib/milestones.ts";
import type { Bridge, CoreEvent } from "@/lib/session.ts";
import { useSession } from "@/lib/use-session.ts";

const isNumber = (value: unknown): value is number => typeof value === "number";

/** What the core says about the part on screen, with its verdict when it is a saved version. */
export function captionOf(view: ProjectView): Caption | undefined {
  if (!view.part) return undefined;
  const { key: _, ...rest } = view.part;
  return { ...rest, passed: passedOf(view, rest.version) };
}
export const passedOf = (view: ProjectView, version: number | undefined) =>
  version !== undefined && view.versions.find((it) => it.version === version)?.mark === "pass";

/** The patina grows only over a version that has just passed, once. Any that passed before simply has it. */
export function usePatina(project: string, caption: Caption | undefined): "none" | "kept" | "spread" {
  const version = caption?.passed ? caption.version : undefined;
  const [patina, setPatina] = useState<"none" | "kept" | "spread">("none");
  useEffect(() => {
    if (version === undefined) return setPatina("none");
    const key = `patina:${project}`;
    const seen = kept(key, isNumber) ?? 0;
    setPatina(patinaOf(version, seen));
    if (version > seen) keep(key, version);
  }, [version, project]);
  return patina;
}

/**
 * Only the part, in a window of its own, for work in a terminal (#276). It shows each new build by itself. Everything
 * else about the project is in the terminal, and approving is in the whole of Patina.
 */
export function PartWindow({
  bridge,
  status,
  restart,
}: {
  bridge: Bridge;
  status: () => Promise<CoreEvent | null>;
  restart: () => Promise<void>;
}) {
  const { session, state } = useSession(bridge, status);
  const view = "view" in state ? state.view : undefined;
  const caption = view && captionOf(view);
  const patina = usePatina(state.status === "closed" ? "" : (state.project ?? ""), caption);
  const load = useMemo(() => (stopped: () => boolean) => fetchPart(session, undefined, stopped), [session]);
  const [problem, setProblem] = useState<string>();
  const restarts = state.status === "ready" ? state.restarts : 0;

  if (state.status === "stopped" || state.status === "closed")
    return (
      <main className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm">
        <p role="alert" className="max-w-md text-amber">
          {state.status === "stopped"
            ? state.reason
            : "There is no project here. Close this window, and open the part from a project's folder."}
        </p>
        {problem ? <p className="max-w-md text-amber">{problem}</p> : null}
        {state.status === "stopped" && state.project ? (
          <Button onClick={() => restart().catch((error) => setProblem(String(error)))}>Try again</Button>
        ) : null}
      </main>
    );
  if (!view)
    return (
      <main className="p-6">
        <p role="status" className="text-sm text-ash">
          Opening {state.project}…
        </p>
      </main>
    );
  return (
    <main className="h-full p-2">
      <Viewer
        load={load}
        version={`${view.part?.key ?? ""}|${restarts}`}
        caption={caption}
        patina={patina}
        empty={
          view.part ? undefined : (
            <div className="flex max-w-sm flex-col items-center gap-3">
              <p className="text-base font-semibold text-bone">The part will appear here</p>
              <p>Nothing has been built yet. This window shows the part as soon as it is.</p>
            </div>
          )
        }
      />
    </main>
  );
}
