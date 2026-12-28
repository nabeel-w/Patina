"use client";

import type { ProjectView, VersionComparison } from "@patina/app-protocol";
import { Button, Panel } from "@patina/ui";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AgentPanel } from "@/components/agent-panel.tsx";
import { ComparePanel } from "@/components/compare-panel.tsx";
import { type ParametersApi, ParametersPanel } from "@/components/parameters-panel.tsx";
import { RequirementsPanel } from "@/components/requirements-panel.tsx";
import { type ReviewApi, ReviewPanel } from "@/components/review-panel.tsx";
import { VersionsPanel } from "@/components/versions-panel.tsx";
import { type LoadedPart, type Place, Viewer } from "@/components/viewer.tsx";
import { type CoreState, Session } from "@/lib/session.ts";
import { coreStatus, inWindow, openProject, restartCore, tauriBridge, terminalBridge } from "@/lib/tauri.ts";
import { decodeChunks, decodeStress, type Stress } from "@/lib/view.ts";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const CLOSED: CoreState = { status: "closed" };

/** The last part built, fetched in pieces from the core. */
async function fetchPart(
  session: Session,
  version?: number,
  stopped: () => boolean = () => false,
): Promise<LoadedPart | { problem: string }> {
  const mesh = await session.request("part.mesh", version === undefined ? {} : { version });
  if ("problem" in mesh) return mesh;
  const pieces = async (id: string, count: number) => {
    const chunks: string[] = [];
    for (let index = 0; index < count; index++) {
      // A part that is no longer wanted isn't fetched further, so that it can't push out the one that is.
      if (stopped()) throw new Error("The part is no longer wanted.");
      chunks.push((await session.request("part.chunk", { id, index })).data);
    }
    return chunks;
  };
  const positions = decodeChunks(await pieces(mesh.id, mesh.chunks), mesh.triangles);
  const stress: Stress[] = [];
  for (const it of mesh.stress)
    stress.push({
      load: it.load,
      highestMpa: it.highestMpa,
      ...decodeStress(await pieces(it.id, it.chunks), mesh.triangles),
    });
  return {
    positions,
    box: { min: mesh.min, max: mesh.max },
    cellMm: mesh.cellMm,
    fullTriangles: mesh.fullTriangles,
    stress,
    ...(mesh.madeBy ? { madeBy: mesh.madeBy } : {}),
  };
}

/** Changes whenever the core says something about the latest build or the versions, which is when the part may have. */
const partKey = (view: ProjectView) => JSON.stringify([view.notes, view.versions[0]]);

function OpenProject({ problem: shown }: { problem?: string }) {
  const [path, setPath] = useState("");
  const [problem, setProblem] = useState(shown);
  return (
    <form
      className="mx-auto mt-24 flex max-w-xl flex-col gap-3 rounded-md border border-seam bg-iron p-6"
      onSubmit={(event) => {
        event.preventDefault();
        openProject(path).catch((error) => setProblem(messageOf(error)));
      }}
    >
      <h1 className="text-lg font-semibold">Open a project</h1>
      <p className="text-sm text-ash">
        A project is a folder with a model, as for "patina watch --project". Type the folder&apos;s path.
      </p>
      <label className="text-xs text-ash" htmlFor="project-path">
        Project folder
      </label>
      <input
        id="project-path"
        className="rounded-md border border-seam bg-slag px-2 py-1 font-mono text-sm text-bone placeholder:text-ash"
        value={path}
        onChange={(event) => setPath(event.target.value)}
        placeholder="~/parts/bracket"
        spellCheck={false}
      />
      {problem ? (
        <p role="alert" className="text-sm text-crimson">
          {problem}
        </p>
      ) : null}
      <Button variant="primary" type="submit" disabled={!path.trim()}>
        Open
      </Button>
    </form>
  );
}

/** One line on the core, so that a restart is never silent. */
function CoreStatus({ state }: { state: CoreState }) {
  if (state.status === "ready")
    return (
      <span className="text-xs text-ash">{state.restarts ? `Core restarted ${state.restarts}×` : "Core running"}</span>
    );
  if (state.status === "starting" || state.status === "restarting")
    return (
      <span role="status" className="text-xs text-amber">
        <span className="mr-1 inline-block animate-pulse" aria-hidden="true">
          ●
        </span>
        {state.status === "starting" ? "Starting the core…" : "Starting the core again…"}
      </span>
    );
  return null;
}

export function Workbench() {
  const session = useMemo(() => (inWindow() ? new Session(tauriBridge) : undefined), []);
  const terminals = terminalBridge;
  const subscribe = useCallback(
    (listener: () => void) => (session ? session.subscribe(listener) : () => undefined),
    [session],
  );
  const state = useSyncExternalStore(
    subscribe,
    () => session?.state ?? CLOSED,
    () => CLOSED,
  );

  useEffect(() => {
    if (!session) return;
    let gone = false;
    void session.connect().then(async () => {
      // The core may have started, or stopped, before the window listened.
      const last = await coreStatus().catch(() => null);
      if (!gone) session.resume(last);
    });
    return () => {
      gone = true;
      session.disconnect();
    };
  }, [session]);

  const [focus, setFocus] = useState<Place>();
  const [side, setSide] = useState<"requirements" | "parameters">("requirements");
  /** Two versions side by side, or a reason they can't be. */
  const [compared, setCompared] = useState<VersionComparison>();
  /** One stress range for both parts, while comparing, when the person locks it. */
  const [range, setRange] = useState<[number, number]>();
  const locked = useMemo(() => ({ range, lock: setRange }), [range]);
  // Made once for each comparison, so that the viewers don't fetch their parts again on every change.
  const loaders = useMemo(
    () =>
      new Map(
        session && compared && "versions" in compared
          ? compared.versions.flatMap((row) =>
              row.version
                ? [[row.version, (stopped: () => boolean) => fetchPart(session, row.version, stopped)] as const]
                : [],
            )
          : [],
      ),
    [session, compared],
  );
  /** Counts the work that ended, each of which may have built the part again. */
  const [builds, setBuilds] = useState(0);
  const built = useCallback(() => setBuilds((it) => it + 1), []);
  const loadPart = useMemo(
    () => session && ((stopped: () => boolean) => fetchPart(session, undefined, stopped)),
    [session],
  );
  const parameters: ParametersApi | undefined = useMemo(
    () =>
      session && {
        read: () => session.request("parameters.read", {}),
        start: (kind, values, note) =>
          session.request("work.start", { kind, parameters: values, ...(note ? { note } : {}) }),
        onWork: session.onWork,
      },
    [session],
  );

  const review: ReviewApi | undefined = useMemo(
    () =>
      session && {
        list: () => session.request("review.list", {}),
        look: (id) => session.request("review.look", { id, columns: 100 }),
        decide: (id, choice) => session.request("review.decide", { id, choice }),
      },
    [session],
  );

  if (!session || !review || !loadPart || !parameters)
    return (
      <main className="p-6 text-sm text-ash">
        This page is Patina&apos;s desktop window. Open it with the Patina app, which starts the core beside it.
      </main>
    );

  if (state.status === "closed") return <OpenProject />;
  if (state.status === "stopped")
    return (
      <main className="mx-auto mt-24 flex max-w-xl flex-col gap-3">
        <p role="alert" className="text-sm text-crimson">
          {state.reason}
        </p>
        {state.project ? (
          <Button variant="primary" onClick={() => void restartCore()}>
            Start the core again
          </Button>
        ) : null}
        <OpenProject />
      </main>
    );

  // The panels stay while the core starts again, so nothing the person typed is lost. They can't send until it's back.
  const view = state.view;
  const ready = state.status === "ready";
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-seam bg-iron px-4 py-2">
        <h1 className="font-semibold">{state.status === "ready" ? state.name : state.project}</h1>
        <CoreStatus state={state} />
      </header>
      {state.status === "restarting" ? (
        <p role="status" className="border-b border-seam px-4 py-1 text-sm text-amber">
          {state.reason}
        </p>
      ) : null}
      {view ? (
        <main className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto p-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,2fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden">
          <div className="flex min-h-[32rem] flex-col gap-3 lg:min-h-0 [&>*]:flex-1">
            <AgentPanel bridge={terminals} ready={ready} />
          </div>
          <div className="flex min-h-0 flex-col gap-3 lg:overflow-y-auto [&>*]:shrink-0">
            {compared && "versions" in compared ? (
              <>
                <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                  {[...loaders].map(([number, load]) => (
                    <Viewer
                      key={number}
                      title={`Version ${number}`}
                      load={load}
                      version={`v${number}`}
                      locked={locked}
                    />
                  ))}
                </div>
                <ComparePanel compared={compared} close={() => setCompared(undefined)} />
              </>
            ) : (
              <Viewer
                load={loadPart}
                version={`${partKey(view)}|${builds}`}
                focus={focus}
                clearFocus={() => setFocus(undefined)}
                locked={locked}
              />
            )}
            {compared && "problem" in compared ? (
              <p role="alert" className="text-sm text-amber">
                {compared.problem}
              </p>
            ) : null}
            <VersionsPanel
              versions={view.versions}
              open={(number) => session.request("version.detail", { number })}
              compare={(from, to) =>
                void session
                  .request("version.compare", { from, to })
                  .then(setCompared, (error) =>
                    setCompared({ problem: error instanceof Error ? error.message : String(error) }),
                  )
              }
            />
          </div>
          <div className="flex min-h-0 flex-col gap-3 lg:overflow-y-auto [&>*]:shrink-0">
            <div role="tablist" aria-label="Side panel" className="flex gap-1">
              {(["requirements", "parameters"] as const).map((tab) => (
                <Button
                  key={tab}
                  role="tab"
                  id={`tab-${tab}`}
                  aria-selected={side === tab}
                  aria-controls={`side-${tab}`}
                  variant={side === tab ? "secondary" : "ghost"}
                  onClick={() => setSide(tab)}
                >
                  {tab === "requirements" ? "Requirements" : "Parameters"}
                </Button>
              ))}
            </div>
            <div
              id="side-requirements"
              role="tabpanel"
              aria-labelledby="tab-requirements"
              hidden={side !== "requirements"}
            >
              <RequirementsPanel
                ready={ready}
                view={view}
                readFile={() => session.request("requirements.read", {})}
                propose={(text, reason) => session.request("requirements.propose", { text, reason })}
                show={(row, places) => {
                  const [worst] = places;
                  if (!worst) return;
                  // The place is on the latest part, so the comparison makes way for it.
                  setCompared(undefined);
                  setFocus({ ...worst, label: row.text });
                }}
              />
            </div>
            {/* Kept while hidden, so that values the person moved stay. */}
            <div id="side-parameters" role="tabpanel" aria-labelledby="tab-parameters" hidden={side !== "parameters"}>
              <Panel title="Parameters">
                <ParametersPanel api={parameters} ready={ready} changed={`${partKey(view)}|${builds}`} built={built} />
              </Panel>
            </div>
            <ReviewPanel ready={ready} waiting={view.waiting} api={review} terminal={terminals} />
          </div>
        </main>
      ) : (
        <main className="p-6 text-sm text-ash">Reading the project…</main>
      )}
    </div>
  );
}
