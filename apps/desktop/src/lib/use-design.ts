// The values the person has moved, and the slow work that uses them (#55, #235). It is kept above the panels, so that
// "Check" means the same wherever it is pressed. Every build, check and version is the core's: nothing here decides one.
import type { ExploreAsked, ProjectView, Proposal, Result, SearchAsked, Slider, WorkKind } from "@patina/app-protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Search, withTrial } from "./search.ts";
import type { WorkNotice } from "./session.ts";

/** What comparing shapes, or taking one of them, needs (#79). */
export type Shapes = { explore?: ExploreAsked; point?: number };

export type DesignApi = {
  read: () => Promise<Result<"parameters.read">>;
  start: (
    kind: WorkKind,
    parameters: Record<string, number>,
    note?: string,
    fine?: boolean,
    search?: SearchAsked,
    more?: Shapes,
  ) => Promise<{ id: number }>;
  stop: () => Promise<unknown>;
  onWork: (listener: (notice: WorkNotice) => void) => () => void;
  /** `workFacts` of the project as it is this moment, which can be newer than what was drawn last. */
  facts?: () => string;
};

/** How long to wait after a change before a rough build, and before a check once the person lets go. */
export type Delays = { previewMs: number; checkMs: number };
const DELAYS: Delays = { previewMs: 150, checkMs: 900 };

export type WorkStatus = {
  kind: WorkKind;
  text: string;
  running: boolean;
  problem?: boolean;
  /** Whether smaller voxels could help with the problem, as the core says. */
  finerHelps?: boolean;
  /** `workFacts` when the work ended. */
  about?: string;
};

/**
 * What the end of some work can be about: the approval, the model, the part, the latest check and the newest version.
 * Once any of them changes, what was said before may not be true any more (#240).
 */
export const workFacts = (view: ProjectView | undefined) =>
  JSON.stringify([
    view?.approved ?? false,
    view?.noModel ?? false,
    view?.part?.key ?? "",
    view?.standing?.at ?? "",
    view?.versions[0]?.version ?? 0,
  ]);

/** A value the person moved, and what params.json had then, to see whether that changed since. */
export type Moved = Record<string, { value: number; from: number }>;

/** The moved values that still count: those of fields the model has, and that differ from params.json. */
export function stillMoved(moved: Moved, sliders: Slider[]): Moved {
  const saved = new Map(sliders.map((it) => [it.name, it.saved]));
  return Object.fromEntries(
    Object.entries(moved).filter(([name, { value }]) => saved.has(name) && saved.get(name) !== value),
  );
}

/** The values of the latest check that params.json doesn't have. */
export const triedValues = (sliders: Slider[]): Moved =>
  Object.fromEntries(
    sliders.flatMap(({ name, trying, saved }) =>
      trying === undefined ? [] : [[name, { value: trying, from: saved }] as const],
    ),
  );

const NO_SEARCH: Search = { from: {}, tried: 0, good: 0, recent: [] };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * `core` changes when the core starts again, which ends the work it was doing without a word. `facts` is `workFacts` of
 * the project on screen.
 */
export function useDesign(api: DesignApi, changed: string, core = 0, delays: Delays = DELAYS, facts = "") {
  const [sliders, setSliders] = useState<Slider[]>();
  /** The voxel size that checks and saves start from: the project's, or Patina's 0.5 mm. */
  const [voxelSizeMm, setVoxelSizeMm] = useState(0.5);
  /** The largest voxels with which a version can pass, once the core has said. */
  const [fineVoxelMm, setFineVoxelMm] = useState<number>();
  const [problem, setProblem] = useState<string>();
  const [moved, setMoved] = useState<Moved>({});
  const [last, setLast] = useState<WorkStatus>();
  /** The search for lighter sizes that runs, or what the last one proposed. */
  const [search, setSearch] = useState<Search>();
  /** The state of the project's files, and a count to read them again. A proposal is for one state only. */
  const [about, setAbout] = useState<string>();
  const [reads, setReads] = useState(0);
  const setStatus = useCallback(
    (it: WorkStatus) => setLast(it.running ? it : { ...it, about: api.facts?.() ?? "" }),
    [api],
  );
  // What was said about finished work goes away once it may not be true any more.
  const outdated = last !== undefined && !last.running && last.about !== facts;
  const status = outdated ? undefined : last;
  useEffect(() => {
    if (outdated) setLast(undefined);
  }, [outdated]);
  const latest = useRef(0);
  const timers = useRef<{ preview?: ReturnType<typeof setTimeout>; check?: ReturnType<typeof setTimeout> }>({});
  const holding = useRef(false);
  const current = useRef(moved);
  current.current = moved;
  /** The tried values that were already taken over, so that putting one back isn't undone. */
  const taken = useRef("{}");

  // The sliders, again whenever the project changes. Only what the person moved stays as they put it, so that a value
  // that changed outside the window, such as in params.json, is shown and is never written over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `changed` and `reads` are only the signal to read again.
  useEffect(() => {
    let live = true;
    api.read().then(
      (read) => {
        if (!live) return;
        if (read.startVoxelMm !== undefined) setVoxelSizeMm(read.startVoxelMm);
        setFineVoxelMm(read.fineVoxelMm);
        if ("problem" in read) {
          setProblem(read.problem);
          setSliders(undefined);
          return;
        }
        setProblem(undefined);
        setSliders(read.sliders);
        setAbout(read.about);
        // The results on screen can be about values that someone tried without saving, such as an agent, or this window
        // before it was closed. The sliders show those too, unless the person has moved one here.
        const tried = triedValues(read.sliders);
        const news = JSON.stringify(tried);
        const old = news === taken.current;
        taken.current = news;
        setMoved((it) => {
          const mine = stillMoved(it, read.sliders);
          return Object.keys(mine).length || old ? mine : tried;
        });
      },
      (error) => live && setProblem(messageOf(error)),
    );
    return () => {
      live = false;
    };
  }, [api, changed, reads]);

  useEffect(
    () =>
      api.onWork((notice) => {
        if (notice.id !== latest.current) return;
        if (notice.method === "work.stage") {
          const { trial } = notice;
          if (trial) setSearch((it) => withTrial(it ?? NO_SEARCH, trial));
          return setStatus({ kind: notice.kind, text: notice.text, running: true });
        }
        if (notice.kind === "optimise") {
          const proposal = notice.ok ? notice.proposal : undefined;
          setSearch((it) => (proposal ? { ...(it ?? NO_SEARCH), proposal } : undefined));
          // What was read last can be older than the search.
          setAbout(undefined);
          setReads((it) => it + 1);
        }
        if (notice.used) {
          // The design has sizes of its own, so what was moved on the one before doesn't go with it.
          current.current = {};
          setMoved({});
          setSearch(undefined);
          setReads((it) => it + 1);
        }
        setStatus(
          notice.ok
            ? { kind: notice.kind, text: notice.text, running: false }
            : {
                kind: notice.kind,
                text: notice.problem,
                problem: true,
                running: false,
                finerHelps: notice.finerHelps === true,
              },
        );
        // After a save, params.json has the moved values too, and reading the sliders again lets go of them.
      }),
    [api, setStatus],
  );

  const settle = useCallback(() => {
    clearTimeout(timers.current.preview);
    clearTimeout(timers.current.check);
  }, []);
  const working = useRef<WorkKind>(undefined);
  working.current = last?.running ? last.kind : undefined;
  const known = useRef(core);
  useEffect(() => {
    if (known.current === core) return;
    known.current = core;
    settle();
    if (!working.current) return;
    if (working.current === "optimise") setSearch(undefined);
    setStatus({
      kind: working.current,
      text:
        working.current === "save"
          ? "Patina's core stopped while it saved. See whether the version is in the list before you save again."
          : "Patina's core stopped before this was done. Start it again.",
      problem: true,
      running: false,
    });
  }, [core, settle, setStatus]);
  // A slider let go of outside itself still counts as let go.
  useEffect(() => {
    const letGo = () => {
      holding.current = false;
    };
    window.addEventListener("pointerup", letGo);
    window.addEventListener("pointercancel", letGo);
    return () => {
      window.removeEventListener("pointerup", letGo);
      window.removeEventListener("pointercancel", letGo);
      settle();
    };
  }, [settle]);

  /** Starts work with the moved values. The core takes every other one from params.json. */
  const start = useCallback(
    async (kind: WorkKind, note?: string, fine?: boolean, asked?: SearchAsked, more?: Shapes) => {
      if (kind !== "preview") settle();
      setStatus({ kind, text: kind === "save" ? "Saving…" : "Starting…", running: true });
      const values = Object.fromEntries(Object.entries(current.current).map(([name, it]) => [name, it.value]));
      if (kind === "optimise") setSearch({ ...NO_SEARCH, from: values });
      try {
        latest.current = (
          await (more
            ? api.start(kind, values, note, fine, asked, more)
            : asked
              ? api.start(kind, values, note, fine, asked)
              : api.start(kind, values, note, fine))
        ).id;
      } catch (error) {
        setStatus({ kind, text: messageOf(error), problem: true, running: false });
      }
    },
    [api, settle, setStatus],
  );

  /** A rough build soon, and a check once nothing has moved for a while and the person has let go. */
  const schedule = useCallback(() => {
    settle();
    timers.current.preview = setTimeout(() => void start("preview"), delays.previewMs);
    const check = () => {
      if (holding.current) timers.current.check = setTimeout(check, delays.checkMs);
      else void start("check");
    };
    timers.current.check = setTimeout(check, delays.checkMs);
  }, [delays, settle, start]);

  const change = useCallback((next: Moved) => {
    current.current = next;
    setMoved(next);
  }, []);
  /** Moves a value, or puts it back when it is the one in params.json. */
  const set = useCallback(
    (slider: Slider, value: number) => {
      const { [slider.name]: before, ...rest } = current.current;
      change(value === slider.saved ? rest : { ...rest, [slider.name]: { value, from: before?.from ?? slider.saved } });
      schedule();
    },
    [change, schedule],
  );
  /** Keeps a moved value although params.json changed under it. */
  const keepMine = useCallback(
    (slider: Slider) => {
      const mine = current.current[slider.name];
      if (mine) change({ ...current.current, [slider.name]: { value: mine.value, from: slider.saved } });
    },
    [change],
  );
  /** Looks for lighter sizes, from where the sliders are now. */
  const optimise = useCallback((asked: SearchAsked) => start("optimise", undefined, undefined, asked), [start]);
  const forget = useCallback(() => setSearch(undefined), []);
  /** Puts the proposed sizes on the sliders and checks the part as finely as it was found. Saving stays the person's own step. */
  const adopt = useCallback(
    async (proposal: Proposal) => {
      // Asked again now, because not every change to a file is a signal.
      let read: Result<"parameters.read">;
      try {
        read = await api.read();
      } catch (error) {
        return setStatus({ kind: "optimise", text: messageOf(error), problem: true, running: false });
      }
      if ("problem" in read) return setProblem(read.problem);
      if (read.about !== proposal.about) return setAbout(read.about);
      const next: typeof current.current = {};
      const all = { ...search?.from, ...Object.fromEntries(proposal.sizes.map((it) => [it.name, it.value])) };
      for (const [name, value] of Object.entries(all)) {
        const slider = read.sliders.find((it) => it.name === name);
        if (slider && value !== slider.saved) next[name] = { value, from: slider.saved };
      }
      change(next);
      setSearch(undefined);
      void start("check", undefined, true);
    },
    [api, change, search, setStatus, start],
  );
  const outdatedSearch = about !== undefined && !!search?.proposal && search.proposal.about !== about;
  const hold = useCallback(() => {
    holding.current = true;
  }, []);
  const dismiss = useCallback(() => setLast((it) => (it?.running ? it : undefined)), []);
  const stop = useCallback(() => {
    settle();
    void api.stop().catch(() => undefined);
  }, [api, settle]);

  return useMemo(
    () => ({
      sliders,
      voxelSizeMm,
      fineVoxelMm,
      problem,
      moved,
      status,
      search,
      outdatedSearch,
      start,
      optimise,
      adopt,
      forget,
      stop,
      set,
      keepMine,
      hold,
      dismiss,
    }),
    [
      sliders,
      voxelSizeMm,
      fineVoxelMm,
      problem,
      moved,
      status,
      search,
      outdatedSearch,
      start,
      optimise,
      adopt,
      forget,
      stop,
      set,
      keepMine,
      hold,
      dismiss,
    ],
  );
}
export type Design = ReturnType<typeof useDesign>;
