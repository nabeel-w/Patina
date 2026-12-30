// Three firsts of a project (decision 46), each told once and kept only in the window's storage. They name what was
// done. Whether a part is good is never theirs to say: "passed" here is the core's own verdict on a saved version.
import type { ProjectView } from "@patina/app-protocol";
import { useEffect, useRef, useState } from "react";
import { keep, kept } from "./kept.ts";

export const MILESTONES = {
  part: "Your first part is built. Turn it round and have a look.",
  version: "Your first version is saved. You can always come back to it.",
  pass: "First version to pass every check. Copper turns green with time, and so does your part.",
} as const;
export type Milestone = keyof typeof MILESTONES;

/** Whether it may stand over the part on screen: words about a pass never do over one that didn't pass (#240). */
export const mayTell = (it: Milestone, passed: boolean | undefined) => it !== "pass" || passed === true;

/** Whether a part that is on screen has the patina: only a saved version that the core says passed, and it grows once. */
export const patinaOf = (passed: number | undefined, seen: number): "none" | "kept" | "spread" =>
  passed === undefined ? "none" : passed > seen ? "spread" : "kept";

export function reached(view: ProjectView): Milestone[] {
  const saved = view.versions.filter((it) => it.version !== undefined);
  return [
    ...(view.part ? (["part"] as const) : []),
    ...(saved.length ? (["version"] as const) : []),
    ...(saved.some((it) => it.mark === "pass") ? (["pass"] as const) : []),
  ];
}

const isList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((it) => typeof it === "string");

/** The first that has just been reached, until it is dismissed. Those a project already had are kept without a word. */
export function useMilestones(project: string | undefined, view: ProjectView | undefined) {
  const [told, setTold] = useState<Milestone>();
  const known = useRef<{ project: string; has: Set<string> }>(undefined);
  useEffect(() => {
    if (!project || !view) return;
    const key = `milestones:${project}`;
    const now = reached(view);
    if (known.current?.project !== project) {
      known.current = { project, has: new Set([...(kept(key, isList) ?? []), ...now]) };
      setTold(undefined);
      keep(key, [...known.current.has]);
      return;
    }
    const { has } = known.current;
    const fresh = now.filter((it) => !has.has(it));
    if (!fresh.length) return;
    for (const it of fresh) has.add(it);
    keep(key, [...has]);
    setTold(fresh.at(-1));
  }, [project, view]);
  useEffect(() => {
    if (!told) return;
    const timer = setTimeout(() => setTold(undefined), 9_000);
    return () => clearTimeout(timer);
  }, [told]);
  return { told, dismiss: () => setTold(undefined) };
}
