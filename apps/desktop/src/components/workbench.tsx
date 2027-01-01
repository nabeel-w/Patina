"use client";

import type { GuideStep, ProjectView, VersionComparison } from "@patina/app-protocol";
import { Button, cn, Dialog, IconButton, Menu, type MenuItem, Tabs, tabPanel } from "@patina/ui";
import { ChevronDown, FolderOpen, Search, Settings, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AgentPanel, type Route } from "@/components/agent-panel.tsx";
import { AgentsDialog } from "@/components/agents.tsx";
import { type ChatHandle, ChatPanel } from "@/components/chat-panel.tsx";
import { Columns, useFolded, useWindowWidth } from "@/components/columns.tsx";
import { ComparePanel } from "@/components/compare-panel.tsx";
import { ExplorePanel } from "@/components/explore-panel.tsx";
import { type NextActions, NextStep, Steps } from "@/components/guide.tsx";
import { type LimitsApi, LimitsDialog } from "@/components/limits-dialog.tsx";
import { type Command, Palette } from "@/components/palette.tsx";
import { captionOf, PartWindow, passedOf, usePatina } from "@/components/part-window.tsx";
import { type PrintApi, PrintDialog } from "@/components/print-dialog.tsx";
import { RequirementsPanel } from "@/components/requirements-panel.tsx";
import { type ReviewApi, ReviewDialog } from "@/components/review-panel.tsx";
import { type SettingsApi, SettingsPanel } from "@/components/settings-panel.tsx";
import { AskShapesDialog, ShapesPanel } from "@/components/shapes-panel.tsx";
import { SizesPanel } from "@/components/sizes-panel.tsx";
import { UpdateBar } from "@/components/updates.tsx";
import { SaveDialog, ShareDialog } from "@/components/version-dialogs.tsx";
import { VersionDialog, VersionsPanel } from "@/components/versions-panel.tsx";
import { type Caption, type LockedRange, type Place, Viewer } from "@/components/viewer.tsx";
import { type Recent, Welcome } from "@/components/welcome.tsx";
import { fetchPart } from "@/lib/fetch-part.ts";
import { MILESTONES, mayTell, useMilestones } from "@/lib/milestones.ts";
import type { CoreState, Session } from "@/lib/session.ts";
import {
  approveChange,
  coreStatus,
  inWindow,
  onlyPart,
  projectsApi,
  restartCore,
  shareApi,
  tauriBridge,
  terminalBridge,
  updatesApi,
} from "@/lib/tauri.ts";
import { type Updates, useUpdates } from "@/lib/updates.ts";
import { type AgentsApi, useAgents } from "@/lib/use-agents.ts";
import { type ChatApi, useChat } from "@/lib/use-chat.ts";
import { type DesignApi, useDesign, workFacts } from "@/lib/use-design.ts";
import { useSession } from "@/lib/use-session.ts";
import { type ShapesApi, useShapes } from "@/lib/use-shapes.ts";
import type { FieldKind } from "@/lib/view.ts";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The window, or outside Patina's app a word about where it belongs. */
export function Workbench() {
  // The page is made at build time, outside the window, so the first one drawn has to be the same (#240).
  const inside = useSyncExternalStore(never, inWindow, () => false);
  return inside ? <Inside /> : <Outside />;
}

const never = () => () => undefined;

const Outside = () => (
  <main className="p-6 text-sm text-ash">
    This page is Patina&apos;s desktop window. Open it with the Patina app, which starts the core beside it.
  </main>
);

/** The whole of Patina, or only the part in a window of its own, as the terminal app opens it (#276). */
function Inside() {
  const [alone, setAlone] = useState<boolean>();
  useEffect(() => {
    onlyPart().then(setAlone, () => setAlone(false));
  }, []);
  if (alone === undefined) return null;
  return alone ? <PartWindow bridge={tauriBridge} status={coreStatus} restart={restartCore} /> : <Whole />;
}

/** What there is to say about updates is above everything, whether or not a project is open. */
function Whole() {
  const updates = useUpdates(updatesApi);
  return (
    <div className="flex h-full flex-col">
      <UpdateBar updates={updates} />
      <div className="min-h-0 flex-1">
        <Window updates={updates} />
      </div>
    </div>
  );
}

function Window({ updates }: { updates: Updates }) {
  const { session, state } = useSession(tauriBridge, coreStatus);
  if (state.status === "closed") return <Welcome api={projectsApi} />;
  if (state.status === "stopped")
    return (
      <Welcome key={state.reason} api={projectsApi} problem={state.reason}>
        {state.project ? (
          <span>
            <Button onClick={() => void restartCore()}>Try {state.project} again</Button>
          </span>
        ) : null}
      </Welcome>
    );
  const { view, project } = state;
  if (!view)
    return (
      <main className="p-6">
        <p role="status" className="text-sm text-ash">
          Opening {project}…
        </p>
      </main>
    );
  // The panels stay while the core starts again, so nothing the person typed is lost. They can't send until it's back.
  return <Project key={project} session={session} state={{ ...state, view }} updates={updates} />;
}

type Side = "requirements" | "sizes" | "shapes";
type Narrow = "chat" | Side | "versions";
type Over =
  | { what: "review" | "limits" | "save" | "settings" | "palette" }
  | { what: "shapes"; count?: number; wishes?: string }
  | { what: "share" | "print"; version?: number }
  | { what: "agents"; count: number; wishes: string }
  | { what: "version"; number: number };

function Project({
  session,
  state,
  updates,
}: {
  session: Session;
  state: Exclude<CoreState, { status: "closed" | "stopped" }> & { view: ProjectView };
  updates: Updates;
}) {
  const { view, project } = state;
  const ready = state.status === "ready";
  const restarts = state.status === "ready" ? state.restarts : 0;
  const name = state.status === "ready" ? state.name : (project.split(/[\\/]/).at(-1) ?? project);
  const { width, narrow } = useWindowWidth();
  const { folded, fold } = useFolded();
  const [over, setOver] = useState<Over>();
  const close = useCallback(() => setOver(undefined), []);
  const [side, setSide] = useState<Side>("requirements");
  const [narrowTab, setNarrowTab] = useState<Narrow>("chat");
  const [route, setRoute] = useState<Route>("patina");
  const chatBox = useRef<ChatHandle>(null);

  const api = useMemo(() => {
    const ask = session.request.bind(session);
    const review: ReviewApi = {
      list: () => ask("review.list", {}),
      look: (id) => ask("review.look", { id, columns: 100 }),
      decide: (id, choice) => ask("review.decide", { id, choice }),
      approve: approveChange,
    };
    const design: DesignApi = {
      read: () => ask("parameters.read", {}),
      start: (kind, values, note, fine, search, more) =>
        ask("work.start", {
          kind,
          parameters: values,
          ...(note === undefined ? {} : { note }),
          ...(fine === undefined ? {} : { fine }),
          ...(search === undefined ? {} : { search }),
          ...more,
        }),
      stop: () => ask("work.stop", {}),
      onWork: session.onWork,
      facts: () => workFacts("view" in session.state ? session.state.view : undefined),
    };
    const shapes: ShapesApi = {
      read: () => ask("shapes.read", {}),
      remove: (id) => ask("shapes.remove", { id }),
      onWork: session.onWork,
    };
    const limits: LimitsApi = {
      readLimits: () => ask("limits.read", {}),
      proposeLimits: (asked) => ask("limits.propose", asked),
      readFile: () => ask("requirements.read", {}),
      proposeFile: (text, reason) => ask("requirements.propose", { text, reason }),
    };
    const chat: ChatApi = {
      models: () => ask("chat.models", {}),
      open: (asked) => ask("chat.open", asked),
      send: (id, text, shapes) => ask("chat.send", { session: id, text, ...(shapes ? { shapes } : {}) }),
      concerns: (id) => ask("chat.concerns", { session: id }),
      stop: (id) => ask("chat.stop", { session: id }),
      sessions: () => ask("chat.sessions", {}),
      onChat: (listener) => session.on("chat.event", listener),
    };
    const agents: AgentsApi = {
      models: () => ask("chat.models", {}),
      suggest: (asked) => ask("agents.suggest", asked),
      start: (asked) => ask("agents.start", asked),
      stop: (agent) => ask("agents.stop", agent === undefined ? {} : { agent }),
      onAgents: (listener) => session.on("agents.changed", listener),
    };
    const settings: SettingsApi = {
      read: () => ask("settings.read", {}),
      saveDefaults: (defaults) => ask("settings.defaults", { defaults }),
    };
    const detail = (number: number) => ask("version.detail", { number });
    const print: PrintApi = {
      estimate: (number, copies) => ask("print.estimate", { number, copies }),
      compareScan: shareApi.compareScan,
    };
    return { review, design, shapes, limits, chat, agents, settings, detail, print };
  }, [session]);

  const partKey = view.part?.key ?? "";
  // The sizes follow the part and anything the core has said about the files, such as a change to params.json.
  const signal = JSON.stringify([partKey, view.notes, view.guide, view.versions[0], restarts]);
  const design = useDesign(api.design, signal, restarts, undefined, workFacts(view));
  const chat = useChat(api.chat, ready, restarts);
  const agents = useAgents(api.agents, restarts);
  // An agent keeps a shape without changing the project, so what it does and says are signals too.
  const shapes = useShapes(
    api.shapes,
    `${signal}|${view.agent ?? ""}|${chat.items.length}|${agents.kept}|${side}`,
    restarts,
  );
  const { told, dismiss } = useMilestones(project, view);

  // Which part is on screen: the one the core shows, or a version the person chose. A newer part takes over from it.
  const [chosen, setChosen] = useState<number>();
  // A marked place was on the part before, so it goes too.
  const [focus, setFocus] = useState<Place>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new part is the signal to show it.
  useEffect(() => {
    setChosen(undefined);
    setFocus(undefined);
  }, [partKey]);
  /** Counts the scans to show, so that the part is fetched again with the newest one on it. */
  const [scanned, setScanned] = useState({ key: 0, wanted: false });
  const loadPart = useMemo(() => (stopped: () => boolean) => fetchPart(session, chosen, stopped), [session, chosen]);
  const chosenRow = view.versions.find((it) => it.version === chosen);
  const caption: Caption | undefined =
    chosenRow && chosen !== view.part?.version
      ? {
          label: `Version ${chosenRow.version}`,
          ...(chosenRow.version ? { version: chosenRow.version } : {}),
          ...(chosenRow.at ? { at: chosenRow.at } : {}),
          passed: passedOf(view, chosen),
        }
      : captionOf(view);

  const patina = usePatina(project, caption);

  /** Two versions side by side, or a reason they can't be. */
  const [compared, setCompared] = useState<VersionComparison>();
  /** One range for both parts, of one kind of value, while comparing, when the person locks it. */
  const [range, setRange] = useState<{ range: [number, number]; kind: FieldKind }>();
  const locked: LockedRange = useMemo(
    () => ({
      ...range,
      lock: (it?: [number, number], kind?: FieldKind) => setRange(it && kind ? { range: it, kind } : undefined),
    }),
    [range],
  );
  // Made once for each comparison, so that the viewers don't fetch their parts again on every change.
  const loaders = useMemo(
    () =>
      new Map(
        compared && "versions" in compared
          ? compared.versions.flatMap((row) =>
              row.version
                ? [[row.version, (stopped: () => boolean) => fetchPart(session, row.version, stopped)] as const]
                : [],
            )
          : [],
      ),
    [session, compared],
  );
  const comparing = compared && "versions" in compared ? compared : undefined;
  /** The comparison of shapes takes the middle while its tab is open. */
  const exploring = side === "shapes" && !comparing && shapes.exploration !== undefined;
  const shownPoint = exploring
    ? shapes.exploration?.points.find((it) => it.number === shapes.shown?.number)
    : undefined;
  const shownKey = shownPoint ? shapes.shown?.key : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another design that was built is another part to fetch.
  const loadShown = useMemo(
    () => (stopped: () => boolean) => fetchPart(session, "shown", stopped),
    [session, shownKey],
  );
  const shownCaption: Caption | undefined = shownPoint && {
    label: `${shapes.exploration?.explored?.shapes.find((it) => it.id === shownPoint.shape)?.name ?? "A shape"}, design ${shownPoint.number}`,
    doubt: "This design isn't in your project.",
    ...(shapes.exploration?.plot ? { voxelSizeMm: shapes.exploration.plot.voxelSizeMm } : {}),
  };
  const latest = () => {
    setCompared(undefined);
    setChosen(undefined);
  };
  /** What is beside the results when they aren't about it. */
  const beside = comparing
    ? "You are comparing two versions."
    : chosenRow && chosen !== view.part?.version
      ? `You are looking at version ${chosenRow.version}.`
      : undefined;
  const onScreen = beside === undefined ? undefined : { says: beside, back: latest };
  const compare = (from: number, to: number) =>
    void session
      .request("version.compare", { from, to })
      .then(setCompared, (error) => setCompared({ problem: messageOf(error) }));

  // The versions' pictures, asked for once each. The core draws them in its own time.
  const [pictures, setPictures] = useState<ReadonlyMap<number, string>>(new Map());
  useEffect(
    () => session.on("version.picture", ({ number, png }) => setPictures((it) => new Map(it).set(number, png))),
    [session],
  );
  const numbers = view.versions.flatMap((it) => (it.version ? [it.version] : [])).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: a core that started again has forgotten what was asked.
  useEffect(() => {
    if (!ready || !numbers) return;
    session.request("version.pictures", { numbers: numbers.split(",").map(Number) }).catch(() => undefined);
  }, [session, ready, numbers, restarts]);

  const [recent, setRecent] = useState<Recent[]>([]);
  useEffect(() => {
    projectsApi.recent().then(
      (all) => setRecent(all.filter((it) => it.path !== project)),
      () => undefined,
    );
  }, [project]);
  const [problem, setProblem] = useState<string>();
  const openOther = (work: () => Promise<unknown>) => () => {
    setProblem(undefined);
    work().catch((error) => setProblem(messageOf(error)));
  };

  const toSide = (which: Side) => {
    setSide(which);
    setNarrowTab(which);
    fold("right", false);
  };
  const toAgent = (which: Route) => {
    setRoute(which);
    setNarrowTab("chat");
    fold("left", false);
    // Once its panel is on screen.
    if (which === "patina") requestAnimationFrame(() => chatBox.current?.focus());
  };
  const act: NextActions = {
    describe: () => toAgent("patina"),
    review: () => setOver({ what: "review" }),
    agent: () => toAgent(route),
    check: () => void design.start("check"),
    save: () => setOver({ what: "save" }),
    sizes: () => toSide("sizes"),
    share: () => setOver({ what: "share" }),
  };
  const { fineVoxelMm, voxelSizeMm } = design;
  const finer =
    fineVoxelMm !== undefined && fineVoxelMm < voxelSizeMm
      ? { voxelMm: fineVoxelMm, go: () => void design.start("check", undefined, true) }
      : undefined;
  const go = (step: GuideStep["step"]) => {
    if (step === "describe") act.describe();
    else if (step === "approve") view.waiting || view.guide[1]?.state === "now" ? act.review() : toSide("requirements");
    else if (step === "check") toSide("requirements");
    else if (view.guide[3]?.state === "now") act.save();
    else setNarrowTab("versions");
  };

  const [colours, setColours] = useState<Command[]>([]);
  const commands: Command[] = [
    { label: "Check the part", detail: "Build it and measure it", run: act.check },
    ...(finer
      ? [{ label: "Check the part finely", detail: `With ${finer.voxelMm} mm voxels, slower`, run: finer.go }]
      : []),
    { label: "Save a version", run: act.save },
    { label: "Read what waits for approval", detail: `${view.waiting} waiting`, run: act.review },
    { label: "Edit the limits", run: () => setOver({ what: "limits" }) },
    { label: "Change sizes", detail: "Or let Patina look for lighter ones", run: act.sizes },
    { label: "Compare shapes", detail: "By mass and stiffness, without any AI", run: () => toSide("shapes") },
    { label: "Talk to Patina's agent", run: act.describe },
    { label: "Go to Claude Code", run: () => toAgent("claude") },
    { label: "Estimate a print", detail: "Supports, time and cost in metal", run: () => setOver({ what: "print" }) },
    { label: "Compare a scan", detail: "Of a printed part, with a version", run: () => setOver({ what: "print" }) },
    { label: "Export or report", detail: "3MF, STL, VDB, PDF, Markdown or your slicer", run: act.share },
    ...view.versions.flatMap((it) =>
      it.version
        ? [
            {
              label: `Open version ${it.version}`,
              detail: it.note,
              run: () => setOver({ what: "version" as const, number: it.version as number }),
            },
          ]
        : [],
    ),
    ...(comparing ? [] : colours),
    ...(narrow
      ? []
      : (["left", "right"] as const).map((it) => ({
          label: `${folded[it] ? "Show" : "Hide"} the ${it === "left" ? "chat" : "requirements"}`,
          run: () => fold(it, !folded[it]),
        }))),
    { label: "Open another project", detail: "Choose a folder", run: openOther(projectsApi.choose) },
    { label: "Settings", detail: "AI models, defaults and updates", run: () => setOver({ what: "settings" }) },
  ];
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey)
        return;
      // In Claude Code's terminal, Ctrl+K is the program's.
      if (!event.metaKey && (event.target as HTMLElement | null)?.closest?.(".xterm")) return;
      event.preventDefault();
      setOver((it) => it ?? { what: "palette" });
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);

  const projects: MenuItem[] = [
    { label: "Open a project…", icon: FolderOpen, select: openOther(projectsApi.choose) },
    {
      label: "Try the example",
      detail: "In ~/Patina/Example bracket",
      icon: Sparkles,
      select: openOther(() => projectsApi.makeExample("~/Patina/Example bracket")),
    },
    ...recent.map((it) => ({ label: it.name, detail: it.path, select: openOther(() => projectsApi.open(it.path)) })),
  ];

  const sides = [
    { id: "requirements" as const, label: "Requirements" },
    { id: "sizes" as const, label: "Sizes" },
    { id: "shapes" as const, label: "Shapes" },
  ];

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-seam bg-iron px-3 py-1.5">
        <span className="flex min-w-0 items-center gap-2">
          {/* biome-ignore lint/performance/noImgElement: the logo is a file of the app itself. */}
          <img src="/logo.svg" alt="Patina" className="size-6" />
          <h1 className="min-w-0">
            <Menu items={projects} className="max-w-56 border-transparent bg-transparent px-2">
              <span className="truncate font-semibold">{name}</span>
              <ChevronDown aria-hidden="true" size={14} className="shrink-0 text-ash" />
            </Menu>
          </h1>
        </span>
        <Steps guide={view.guide} go={go} />
        <span className="flex items-center gap-1">
          <IconButton
            icon={Search}
            label="Find anything (Ctrl or Cmd with K)"
            onClick={() => setOver({ what: "palette" })}
          />
          <IconButton icon={Settings} label="Settings" onClick={() => setOver({ what: "settings" })} />
        </span>
      </header>
      {state.status === "restarting" || state.status === "starting" ? (
        <p role="status" className="border-b border-seam px-4 py-1 text-sm text-amber">
          {state.status === "restarting"
            ? `${state.reason} Starting it again. What you typed is still here.`
            : "Starting Patina's core…"}
        </p>
      ) : null}
      {problem ? (
        <div className="flex items-start justify-between gap-3 border-b border-seam px-4 py-1">
          <p role="alert" className="text-sm whitespace-pre-wrap text-crimson">
            {problem}
          </p>
          <IconButton
            icon={X}
            size={14}
            className="size-6"
            label="Hide this message"
            onClick={() => setProblem(undefined)}
          />
        </div>
      ) : null}
      <NextStep
        view={view}
        act={act}
        status={design.status}
        ready={ready}
        stop={design.stop}
        dismiss={design.dismiss}
        finer={finer}
      />

      <Columns
        width={width}
        narrow={narrow}
        folded={folded}
        fold={fold}
        shown={narrowTab === "chat" ? "left" : narrowTab === "versions" ? "below" : "right"}
        bar={
          <Tabs
            name="narrow"
            label="Panels"
            className="mb-1 overflow-x-auto"
            tabs={[{ id: "chat", label: "Agent" }, ...sides, { id: "versions", label: "Versions" }]}
            value={narrowTab}
            change={(id: Narrow) => {
              setNarrowTab(id);
              if (id === "requirements" || id === "sizes" || id === "shapes") setSide(id);
            }}
          />
        }
        left={
          <AgentPanel bridge={terminalBridge} ready={ready} route={route} change={setRoute}>
            <ChatPanel
              handle={chatBox}
              api={api.chat}
              chat={chat}
              ready={ready}
              settings={() => setOver({ what: "settings" })}
              claude={() => toAgent("claude")}
            />
          </AgentPanel>
        }
        middle={
          comparing ? (
            <div className="grid h-full grid-rows-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
              <div className="grid min-h-0 grid-cols-2 gap-2">
                {[...loaders].map(([number, load]) => (
                  <Viewer
                    key={number}
                    title={`Version ${number}`}
                    compact
                    load={load}
                    version={`v${number}`}
                    locked={locked}
                    patina={passedOf(view, number) ? "kept" : "none"}
                  />
                ))}
              </div>
              <ComparePanel compared={comparing} close={() => setCompared(undefined)} />
            </div>
          ) : exploring ? (
            <div className="grid h-full grid-rows-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
              {shownCaption ? (
                <Viewer key="shown" load={loadShown} version={shownKey ?? ""} caption={shownCaption} locked={locked} />
              ) : (
                <Viewer
                  key="part"
                  load={loadPart}
                  version={`${partKey}|${restarts}`}
                  caption={caption}
                  locked={locked}
                />
              )}
              <ExplorePanel
                state={shapes}
                design={design}
                ready={ready}
                compareBy={(goal) => {
                  const { current } = shapes.last;
                  if (!current) return;
                  // The design at the start may have made way for another one since.
                  const still = current.shapes.filter((id) => shapes.shapes?.some((it) => it.id === id));
                  if (!still.length) return;
                  const explore = { ...current, shapes: still, goal };
                  shapes.begin(explore);
                  void design.start("explore", undefined, undefined, undefined, { explore });
                }}
              />
            </div>
          ) : (
            <Viewer
              key="part"
              load={loadPart}
              version={`${partKey}|${restarts}|${scanned.key}`}
              colourBy={scanned.wanted ? "scan" : undefined}
              coloured={() => setScanned((it) => ({ ...it, wanted: false }))}
              caption={caption}
              patina={patina}
              focus={focus}
              clearFocus={() => setFocus(undefined)}
              locked={locked}
              offer={setColours}
              news={(onScreen) =>
                told && mayTell(told, onScreen?.passed) ? (
                  <div
                    role="status"
                    className="patina-enter flex items-center gap-2 rounded-md border border-copper bg-slag py-1 pr-1 pl-3 text-sm"
                  >
                    <Sparkles aria-hidden="true" size={16} className="shrink-0 text-copper" />
                    {MILESTONES[told]}
                    <IconButton icon={X} size={14} className="size-6" label="Hide this message" onClick={dismiss} />
                  </div>
                ) : undefined
              }
              empty={
                view.part ? undefined : (
                  <div className="flex max-w-sm flex-col items-center gap-3">
                    <p className="text-base font-semibold text-bone">Your part will appear here</p>
                    <p>
                      {view.guide[1]?.state === "done"
                        ? view.noModel
                          ? "Ask the agent to make it. Then Patina builds it and measures it."
                          : "Press Check the part, and Patina builds it and measures it."
                        : "Tell the agent what you need, then read and approve what the part has to do."}
                    </p>
                  </div>
                )
              }
            />
          )
        }
        below={
          <div className={cn("flex h-full flex-col", !narrow && "pt-2")}>
            {compared && "problem" in compared ? (
              <p role="alert" className="pb-2 text-sm text-amber">
                {compared.problem}
              </p>
            ) : null}
            <VersionsPanel
              className={cn("flex-1", !narrow && "max-h-52")}
              versions={view.versions}
              folded={(comparing !== undefined || exploring) && !narrow}
              others={exploring ? "Versions" : "Compare others"}
              pictures={pictures}
              shown={caption?.version}
              open={(number) => setOver({ what: "version", number })}
              compare={compare}
            />
          </div>
        }
        right={
          <section
            aria-label="Requirements, sizes and shapes"
            className="flex h-full min-w-0 flex-col overflow-hidden rounded-md border border-seam bg-iron"
          >
            {narrow ? null : (
              <div className="flex min-h-10 items-end border-b border-seam px-3">
                <Tabs name="side" label="Requirements, sizes or shapes" tabs={sides} value={side} change={setSide} />
              </div>
            )}
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to take focus to scroll by keyboard. */}
            <div tabIndex={0} className="relative min-h-0 flex-1 overflow-y-auto p-3">
              <div {...tabPanel("side", "requirements")} hidden={side !== "requirements"}>
                <RequirementsPanel
                  view={view}
                  onScreen={onScreen}
                  show={(row, places) => {
                    const [worst] = places;
                    if (!worst) return;
                    // The place is on the part that was checked, so a comparison or an older version makes way for it.
                    setCompared(undefined);
                    setChosen(undefined);
                    setFocus({ ...worst, label: row.short?.name ?? row.text });
                  }}
                />
              </div>
              <div {...tabPanel("side", "sizes")} hidden={side !== "sizes"}>
                <SizesPanel design={design} ready={ready} />
              </div>
              <div {...tabPanel("side", "shapes")} hidden={side !== "shapes"}>
                <ShapesPanel
                  state={shapes}
                  design={design}
                  agents={agents}
                  ready={ready}
                  ask={() => setOver({ what: "shapes" })}
                />
              </div>
            </div>
            <footer className="flex flex-wrap gap-2 border-t border-seam p-2">
              <Button disabled={!ready || design.status?.running} onClick={act.check}>
                Check the part
              </Button>
              {side === "sizes" ? (
                <Button disabled={!ready || design.status?.running || !design.sliders} onClick={act.save}>
                  Save a version
                </Button>
              ) : (
                <Button disabled={!ready} onClick={() => setOver({ what: "limits" })}>
                  Edit limits
                </Button>
              )}
              {view.waiting ? (
                <Button disabled={!ready} onClick={act.review}>
                  Review ({view.waiting})
                </Button>
              ) : null}
            </footer>
          </section>
        }
      />

      {over?.what === "review" ? (
        <ReviewDialog
          api={api.review}
          close={close}
          ready={ready}
          next={view.noModel ? { label: "Ask the agent", go: act.agent } : { label: "Check the part", go: act.check }}
        />
      ) : null}
      {over?.what === "limits" ? (
        <LimitsDialog api={api.limits} close={close} ready={ready} sent={() => setOver({ what: "review" })} />
      ) : null}
      {over?.what === "shapes" ? (
        <AskShapesDialog
          first={{ count: over.count ?? 3, wishes: over.wishes ?? "" }}
          chat={chat}
          ready={ready}
          close={close}
          toChat={() => toAgent("patina")}
          toClaude={() => toAgent("claude")}
          toAgents={(count, wishes) => setOver({ what: "agents", count, wishes })}
          agentsWork={agents.state?.running === true}
        />
      ) : null}
      {over?.what === "agents" ? (
        <AgentsDialog
          api={api.agents}
          count={over.count}
          wishes={over.wishes}
          ready={ready}
          close={close}
          back={() => setOver({ what: "shapes", count: over.count, wishes: over.wishes })}
          settings={() => setOver({ what: "settings" })}
        />
      ) : null}
      {over?.what === "save" ? (
        <SaveDialog
          voxelSizeMm={design.voxelSizeMm}
          fineVoxelMm={design.fineVoxelMm}
          close={close}
          save={(note, fine) => void design.start("save", note, fine)}
        />
      ) : null}
      {over?.what === "share" ? (
        <ShareDialog
          versions={view.versions}
          {...(over.version === undefined ? {} : { first: over.version })}
          api={shareApi}
          close={close}
        />
      ) : null}
      {over?.what === "print" ? (
        <PrintDialog
          versions={view.versions}
          first={over.version}
          api={api.print}
          close={close}
          showScan={(number) => {
            setCompared(undefined);
            setFocus(undefined);
            setChosen(number);
            setScanned((it) => ({ key: it.key + 1, wanted: true }));
            // The comparison of shapes would stay over it.
            if (side === "shapes") setSide("requirements");
            setNarrowTab((it) => (it === "shapes" ? "requirements" : it));
            close();
          }}
        />
      ) : null}
      {over?.what === "version" ? (
        <VersionDialog
          number={over.number}
          read={api.detail}
          close={close}
          show={() => {
            setCompared(undefined);
            setFocus(undefined);
            setChosen(over.number);
            close();
          }}
          compare={(from, to) => {
            close();
            void compare(from, to);
          }}
          share={() => setOver({ what: "share", version: over.number })}
          print={() => setOver({ what: "print", version: over.number })}
        />
      ) : null}
      {over?.what === "settings" ? (
        <Dialog title="Settings" close={close}>
          <SettingsPanel
            api={api.settings}
            terminal={terminalBridge}
            ready={ready}
            updates={updates}
            {...(chat.opened ? { model: chat.opened.model } : {})}
            useClaude={() => {
              close();
              toAgent("claude");
            }}
            useChat={() => {
              close();
              toAgent("patina");
            }}
          />
        </Dialog>
      ) : null}
      {over?.what === "palette" ? <Palette commands={commands} close={close} /> : null}
    </div>
  );
}
