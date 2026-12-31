// The shapes that can be compared, and the comparison on screen (#79). The slow work itself goes through useDesign, so that
// there is one status and one Stop for everything.
import type { ExploreAsked, Result } from "@patina/app-protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Exploration, withNotice } from "./explore.ts";
import type { WorkNotice } from "./session.ts";

export type ShapesApi = {
  read: () => Promise<Result<"shapes.read">>;
  remove: (id: number) => Promise<unknown>;
  onWork: (listener: (notice: WorkNotice) => void) => () => void;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** `changed` is any sign that the project changed, and `core` counts how often the core started again. */
export function useShapes(api: ShapesApi, changed: string, core: number) {
  const [read, setRead] = useState<Result<"shapes.read">>();
  const [problem, setProblem] = useState<string>();
  const [reads, setReads] = useState(0);
  /** Those the person took out. New ones are ticked. */
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
  const [exploration, setExploration] = useState<Exploration>();
  const [selected, setSelected] = useState<number>();
  /** The design that was built to look at, and which work built it. */
  const [shown, setShown] = useState<{ number: number; key: string }>();
  const asked = useRef<number>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `changed` and `reads` are only the signal to read again.
  useEffect(() => {
    let live = true;
    api.read().then(
      (it) => {
        if (!live) return;
        setProblem(undefined);
        setRead(it);
      },
      (error) => live && setProblem(messageOf(error)),
    );
    return () => {
      live = false;
    };
  }, [api, changed, reads, core]);

  // A core that started again has forgotten the comparison, and counts its work from the start.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `core` is the signal.
  useEffect(() => {
    setExploration(undefined);
    setSelected(undefined);
    setShown(undefined);
  }, [core]);

  useEffect(
    () =>
      api.onWork((notice) => {
        setExploration((it) => withNotice(it, notice));
        if (notice.method !== "work.done") return;
        if (notice.kind === "show" && notice.ok && asked.current !== undefined)
          setShown({ number: asked.current, key: `${core}|${notice.id}` });
        if (notice.used) setShown(undefined);
        // An agent can keep a shape without changing anything else that the window sees.
        setReads((it) => it + 1);
      }),
    [api, core],
  );

  const refresh = useCallback(() => setReads((it) => it + 1), []);
  const remove = useCallback(
    (id: number) =>
      void api.remove(id).then(refresh, (error) => {
        setProblem(messageOf(error));
      }),
    [api, refresh],
  );
  const tick = useCallback((id: number, isIn: boolean) => {
    setLeft((it) => {
      const next = new Set(it);
      if (isIn) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const last = useRef<ExploreAsked>(undefined);
  /** Before a new comparison: what was selected belongs to the one before. */
  const begin = useCallback((asks: ExploreAsked) => {
    last.current = asks;
    setExploration(undefined);
    setSelected(undefined);
    setShown(undefined);
  }, []);
  const showing = useCallback((number: number) => {
    asked.current = number;
  }, []);

  const ticked = useMemo(() => (read?.shapes ?? []).map((it) => it.id).filter((it) => !left.has(it)), [read, left]);
  const { explored } = exploration ?? {};
  const outdated = explored !== undefined && read !== undefined && explored.about !== read.about;
  return {
    shapes: read?.shapes,
    problem: problem ?? read?.problem,
    ticked,
    tick,
    remove,
    refresh,
    exploration,
    outdated,
    selected,
    select: setSelected,
    shown,
    showing,
    begin,
    /** What the comparison on screen was asked with. */
    last,
  };
}
export type ShapesState = ReturnType<typeof useShapes>;
