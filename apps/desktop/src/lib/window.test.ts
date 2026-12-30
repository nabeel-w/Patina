import { expect, test } from "bun:test";
import type { GuideStep, ProjectView, Row } from "@patina/app-protocol";
import { nextFor } from "../components/guide.tsx";
import { matching } from "../components/palette.tsx";
import { formulaText } from "./formula.ts";
import { areWidths, FIRST_WIDTHS, fitWidths, LEAST_MIDDLE_PX, LEAST_SIDE_PX } from "./layout.ts";
import { mayTell, patinaOf, reached } from "./milestones.ts";
import { EMPTY, type Talk, talk } from "./use-chat.ts";
import { exactly, when } from "./when.ts";

const row = (version: number, mark: Row["mark"]): Row => ({ mark, label: "", text: `v${version}`, version });
const view = (more: Partial<ProjectView>): ProjectView => ({
  waiting: 0,
  notes: [],
  requirements: [],
  versions: [],
  guide: [],
  ...more,
});

test("columns always leave the part its room, whatever was kept from a larger window (#231)", () => {
  expect(fitWidths(FIRST_WIDTHS, 1280)).toEqual(FIRST_WIDTHS);
  for (const windowPx of [1000, 1100, 1280, 2560]) {
    const { left, right } = fitWidths({ left: 2000, right: 2000 }, windowPx);
    expect(windowPx - left - right).toBeGreaterThanOrEqual(LEAST_MIDDLE_PX);
    expect(Math.min(left, right)).toBeGreaterThanOrEqual(LEAST_SIDE_PX);
  }
  expect(fitWidths({ left: 1, right: 1 }, 1280)).toEqual({ left: LEAST_SIDE_PX, right: LEAST_SIDE_PX });
  for (const it of [null, 3, {}, { left: "3", right: 3 }, { left: 1 / 0, right: 3 }]) expect(areWidths(it)).toBe(false);
});

test("a time is said as people say it, and one that can't be read is left out", () => {
  const now = new Date(2026, 6, 15, 14, 30, 0);
  const ago = (seconds: number) => when(new Date(now.getTime() - seconds * 1000).toISOString(), now);
  expect(ago(3)).toBe("just now");
  expect(ago(-20)).toBe("just now");
  expect(ago(125)).toBe("2 min ago");
  expect(ago(2 * 3600)).toBe("today, 12:30");
  expect(ago(24 * 3600)).toBe("14 Jul, 14:30");
  expect(ago(365 * 24 * 3600)).toBe("15 Jul 2025, 14:30");
  expect(when("soon", now)).toBeUndefined();
  expect(exactly("soon")).toBe("soon");
});

test("the patina needs a saved version that passed, and grows over each only once (decision 46)", () => {
  expect(patinaOf(undefined, 0)).toBe("none");
  expect(patinaOf(3, 2)).toBe("spread");
  expect(patinaOf(3, 3)).toBe("kept");
  expect(patinaOf(2, 3)).toBe("kept");
});

test("a milestone names what was done, and only a version that passed reaches the last one", () => {
  expect(reached(view({}))).toEqual([]);
  // A check that passed isn't a version that passed.
  const standing = { mark: "pass" as const, text: "All passed", at: "", voxelSizeMm: 0.25 };
  expect(reached(view({ standing }))).toEqual([]);
  expect(reached(view({ versions: [row(1, "none")] }))).toEqual(["version"]);
  expect(reached(view({ versions: [row(2, "pass"), row(1, "none")] }))).toEqual(["version", "pass"]);
});

test("words about a pass never stand over a part that didn't pass (#240)", () => {
  expect(mayTell("pass", true)).toBe(true);
  for (const passed of [false, undefined]) expect(mayTell("pass", passed)).toBe(false);
  expect(mayTell("version", false)).toBe(true);
});

test("what to press next follows the core's own steps", () => {
  const act = { describe() {}, review() {}, agent() {}, check() {}, save() {}, sizes() {}, share() {} };
  const labels = (step: GuideStep["step"] | undefined, more: Partial<ProjectView> = {}) =>
    nextFor(view({ guide: step ? [{ step, state: "now", text: "" }] : [], ...more }), act).map((it) => it.label);
  const standing = (mark: Row["mark"]) => ({ standing: { mark, text: "", at: "", voxelSizeMm: 0.5 } });
  expect(labels("describe")).toEqual(["Start in the chat"]);
  expect(labels("approve", { waiting: 1 })).toEqual(["Read it over"]);
  expect(labels("approve", { waiting: 3 })).toEqual(["Read them (3)"]);
  expect(labels("check")).toEqual(["Check the part"]);
  expect(labels("check", { noModel: true })).toEqual(["Ask the agent"]);
  expect(labels("save", standing("pass"))).toEqual(["Save a version"]);
  expect(labels("save", standing("doubt"))).toEqual(["Save a version", "Change a size"]);
  // After a failure the part comes first, and saving it anyway stays possible.
  expect(labels("save", standing("fail"))).toEqual(["Change a size", "Save it as it is"]);
  expect(labels(undefined, { versions: [row(1, "pass")] })).toEqual(["Export or report…"]);
  expect(labels(undefined, { versions: [row(1, "none")] })).toEqual(["Export or report…", "Change a size"]);
});

test("a command is found by any of its words, in any order", () => {
  const commands = [
    { label: "Check the part", detail: "Build it and measure it", run() {} },
    { label: "Save a version", run() {} },
  ];
  expect(matching(commands, "")).toHaveLength(2);
  expect(matching(commands, "MEASURE check").map((it) => it.label)).toEqual(["Check the part"]);
  expect(matching(commands, "approve")).toEqual([]);
});

test("a simple formula reads as plain text, and what isn't known stays as it was", () => {
  expect(formulaText("\\sigma = \\frac{F}{A}")).toBe("σ = F/A");
  expect(formulaText("\\sigma_{12} \\leq \\frac{6 F L}{b h^2}")).toBe("σ₁₂ ≤ (6 F L)/(b h²)");
  expect(formulaText("\\sqrt{a+b} \\cdot 10^{-3}")).toBe("√(a+b) · 10⁻³");
  expect(formulaText("\\text{at most } 45^\\circ")).toBe("at most 45°");
  expect(formulaText("\\oiint x")).toBe("\\oiint x");
  expect(formulaText("\\constructor")).toBe("\\constructor");
});

const events = (from: Talk, ...all: Parameters<typeof talk>[1][]) => all.reduce(talk, from);
const event = (it: Extract<Parameters<typeof talk>[1], { type: "event" }>["event"]) =>
  ({ type: "event", event: it, now: 1000 }) as const;

test("a conversation shows words as they come, then the whole reply, and each step's end", () => {
  const during = events(
    EMPTY,
    { type: "sent", text: "a hook" },
    event({ type: "words", text: "I'll " }),
    event({ type: "words", text: "start" }),
  );
  expect(during).toMatchObject({ running: true, words: "I'll start", items: [{ kind: "you", text: "a hook" }] });
  const after = events(
    during,
    event({ type: "item", item: { kind: "agent", text: "I'll start." } }),
    event({ type: "item", item: { kind: "step", title: "Check the part", status: "running" } }),
    event({ type: "progress", text: "Building…" }),
  );
  expect(after.words).toBe("");
  expect(after.items.at(-1)).toMatchObject({ status: "running", progress: "Building…", since: 1000 });
  const ended = events(
    after,
    event({ type: "stepped", status: "done", result: "All passed" }),
    event({ type: "ended", spent: "7.1k tokens" }),
  );
  expect(ended).toMatchObject({ running: false, spent: "7.1k tokens" });
  expect(ended.items.at(-1)).toMatchObject({ status: "done", result: "All passed" });
  expect(new Set(ended.items.map((it) => it.key)).size).toBe(ended.items.length);
});

test("stopping keeps what was already read, and says which step stopped", () => {
  const stopped = events(
    EMPTY,
    { type: "sent", text: "a hook" },
    event({ type: "item", item: { kind: "step", title: "Check the part", status: "running" } }),
    event({ type: "words", text: "Half a" }),
    event({ type: "ended", message: "Stopped.", spent: "" }),
  );
  expect(stopped.items.map((it) => (it.kind === "step" ? it.status : `${it.kind}: ${it.text}`))).toEqual([
    "you: a hook",
    "stopped",
    "agent: Half a",
    "patina: Stopped.",
  ]);
  const refused = talk(stopped, { type: "refused", problem: "Choose a model first." });
  expect(refused.items.at(-1)).toMatchObject({ kind: "patina", text: "Choose a model first." });
});

test("a folded column gives its room to the other, and keeps its own width", () => {
  const wide = { left: 9_999, right: 360 };
  expect(fitWidths(wide, 1280, { left: false, right: true }).left).toBeGreaterThan(fitWidths(wide, 1280).left);
  expect(fitWidths({ left: 380, right: 360 }, 1280, { left: true, right: false })).toEqual({ left: 380, right: 360 });
});
