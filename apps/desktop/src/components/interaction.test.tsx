// The panels in a document, clicked as a person would. happy-dom stands in for the window's web view, only in this file.
import { afterAll, afterEach, beforeAll, expect, jest, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type {
  ChatEvent,
  Choice,
  Decided,
  LimitForm,
  ProjectView,
  RequirementsFile,
  Result,
  ReviewList,
  ReviewLook,
  SearchAsked,
  SettingsView,
  Slider,
  WorkKind,
} from "@patina/app-protocol";
import { type AgentsState, APP_PROTOCOL_VERSION } from "@patina/app-protocol";
import type { Root } from "react-dom/client";
import type { LoadedPart } from "../lib/fetch-part.ts";
import type { Bridge, CoreEvent, WorkNotice } from "../lib/session.ts";
import type { TerminalBridge, TerminalEvent } from "../lib/terminal.ts";
import type { AgentsApi } from "../lib/use-agents.ts";
import type { ChatApi } from "../lib/use-chat.ts";
import type { DesignApi, Shapes } from "../lib/use-design.ts";
import type { ShapesApi } from "../lib/use-shapes.ts";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

let root: Root | undefined;
afterEach(async () => {
  const { act } = await import("react");
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  holdClock(false);
});

let clockHeld = false;
/** Held, no time passes for the window except what a test asks for, however slow the computer is (#210). */
function holdClock(held: boolean) {
  if (held === clockHeld) return;
  clockHeld = held;
  if (held) jest.useFakeTimers();
  else jest.useRealTimers();
}

async function show(element: React.ReactElement) {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(element));
  return container;
}

async function click(container: HTMLElement, label: string) {
  const { act } = await import("react");
  const button = [...container.querySelectorAll("button")].find(
    (it) => it.textContent === label || it.getAttribute("aria-label") === label,
  );
  if (!button) throw new Error(`No button "${label}" in: ${container.textContent}`);
  await act(async () => button.click());
  await wait(clockHeld ? 0 : 5);
}

const steps: ReviewList = {
  steps: [
    { id: 0, title: "Change 1 of 2" },
    { id: 1, title: "Proposal 2 of 2" },
  ],
  afterApproval: "",
};

const NOTHING = () => {};
const labels = (container: HTMLElement) => [...container.querySelectorAll("button")].map((it) => it.textContent);

test("the review goes through each step, and a step with nothing to decide can still be skipped", async () => {
  const { ReviewDialog } = await import("./review-panel.tsx");
  const decided: [number, Choice][] = [];
  const looks: Record<number, ReviewLook> = {
    0: { text: "A link, which Patina won't follow.", choices: [] },
    1: { text: "mass: at most 25 g", choices: ["reject", "skip"] },
  };
  const api = {
    list: async () => steps,
    look: async (id: number) => looks[id] as ReviewLook,
    decide: async (id: number, choice: Choice): Promise<Decided> => {
      decided.push([id, choice]);
      return {
        message: choice === "reject" ? "Rejected." : "Skipped. It is still waiting.",
        failed: false,
        approved: false,
      };
    },
  };
  const container = await show(<ReviewDialog api={api} close={NOTHING} next={{ label: "Check", go: NOTHING }} />);
  await wait(5);
  expect(container.textContent).toContain("A link, which Patina won't follow.");
  await click(container, "Skip");
  expect(container.textContent).toContain("mass: at most 25 g");
  await click(container, "Reject");
  expect(decided).toEqual([
    [0, "skip"],
    [1, "reject"],
  ]);
  expect(container.textContent).toContain("Rejected.");
  expect(container.textContent).toContain("That was the last one.");
  // Nothing was approved, so nothing new has to be checked.
  expect(labels(container)).not.toContain("Approve");
  expect(labels(container)).not.toContain("Check");
});

test("Approve sends the hash of exactly the text shown, and is offered only where the core says for what", async () => {
  const { ReviewDialog } = await import("./review-panel.tsx");
  const hash = "a".repeat(64);
  const looks: Record<number, ReviewLook> = {
    0: {
      text: "All of it",
      choices: ["reject", "skip"],
      approve: { target: "proposal-1", textHash: hash },
      parts: {
        by: "an agent",
        reason: "Lighter",
        about: [],
        changes: [
          { direction: "looser", description: "Mass: at most 25 g, was 20 g" },
          { direction: "stricter", description: "Wall: at least 2 mm, was 1 mm" },
          { description: "Requirement added: size" },
        ],
        file: "requirements: [the whole file]",
      },
    },
    1: { text: "Outdated.", choices: ["reject", "skip"] },
  };
  const approved: [string, string][] = [];
  let refuse = true;
  const api = {
    list: async (): Promise<ReviewList> => ({ ...steps, afterApproval: "Check the part again." }),
    look: async (id: number) => looks[id] as ReviewLook,
    decide: async (): Promise<Decided> => ({ message: "Skipped.", failed: false, approved: false }),
    approve: async (target: string, textHash: string) => {
      approved.push([target, textHash]);
      if (refuse) throw new Error("Nothing was approved, because requirements.yaml changed after it was shown.");
      return "Approved. requirements.yaml was updated.";
    },
  };
  let checks = 0;
  let closed = 0;
  const container = await show(
    <ReviewDialog api={api} close={() => closed++} next={{ label: "Check the part", go: () => checks++ }} />,
  );
  await wait(5);
  const text = container.textContent ?? "";
  // What changes, which way, why, and the whole file that is approved: all are on screen beside the button.
  for (const it of ["Easier", "Stricter", "Lighter", "requirements: [the whole file]", "Approving is done only here"])
    expect(text).toContain(it);
  // A direction isn't a result, so it never borrows a result's colour.
  expect(container.querySelector(".text-verdigris")).toBeNull();
  // A refusal says why and leaves the step where it is.
  await click(container, "Approve");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("changed after it was shown");
  expect(container.textContent).toContain("requirements: [the whole file]");
  refuse = false;
  await click(container, "Approve");
  expect(approved).toEqual([
    ["proposal-1", hash],
    ["proposal-1", hash],
  ]);
  expect(container.textContent).toContain("✓ Approved. requirements.yaml was updated. Check the part again.");
  // A proposal for an older file can't be approved, so there is no button.
  expect(container.textContent).toContain("Outdated.");
  expect(labels(container)).not.toContain("Approve");
  await click(container, "Skip");
  await click(container, "Check the part");
  expect([closed, checks]).toEqual([1, 1]);
});

test("a review that can't start, or a step that can't be shown, says why and can be skipped", async () => {
  const { ReviewDialog } = await import("./review-panel.tsx");
  const failing = {
    list: async (): Promise<ReviewList> => {
      throw new Error("Patina's core isn't ready.");
    },
    look: async () => ({ text: "", choices: [] }) as ReviewLook,
    decide: async () => ({ message: "", failed: false, approved: false }),
  };
  const first = await show(<ReviewDialog api={failing} close={NOTHING} />);
  await wait(5);
  expect(first.querySelector('[role="alert"]')?.textContent).toBe("Patina's core isn't ready.");

  const { act } = await import("react");
  await act(async () => root?.unmount());
  const lookFails = {
    list: async () => steps,
    look: async (id: number): Promise<ReviewLook> => {
      if (id === 0) throw new Error("The proposal can't be read.");
      return { text: "mass: at most 25 g", choices: ["reject", "skip"] };
    },
    decide: async (): Promise<Decided> => ({ message: "Couldn't reject it.", failed: true, approved: false }),
  };
  const second = await show(<ReviewDialog api={lookFails} close={NOTHING} />);
  await wait(5);
  expect(second.querySelector('[role="alert"]')?.textContent).toBe("The proposal can't be read.");
  await click(second, "Skip");
  const alert = second.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe("Couldn't reject it.");
  expect(alert?.className).toContain("text-crimson");
});

test("nothing can be decided while the core is starting again", async () => {
  const { ReviewDialog } = await import("./review-panel.tsx");
  const api = {
    list: async () => steps,
    look: async (): Promise<ReviewLook> => ({
      text: "",
      choices: ["reject", "skip"],
      approve: { target: "current", textHash: "b".repeat(64) },
    }),
    decide: async () => ({}) as Decided,
    approve: async () => "",
  };
  const container = await show(<ReviewDialog api={api} close={NOTHING} ready={false} />);
  await wait(5);
  for (const label of ["Reject", "Skip", "Approve"])
    expect([...container.querySelectorAll("button")].find((it) => it.textContent === label)?.disabled).toBe(true);
});

const LIMITS: LimitForm[] = [
  {
    index: 0,
    name: "Mass",
    asks: "How heavy is it?",
    unit: "g",
    fields: [{ field: "max", label: "at most", value: 30 }],
  },
  {
    index: 2,
    name: "Size",
    asks: "Does it fit?",
    unit: "mm",
    fields: [
      { field: "max", axis: 0, label: "x", value: 60 },
      { field: "max", axis: 1, label: "y", value: 40 },
    ],
  },
];

test("only numbers that differ are sent, and an empty or strange one stops the edit", async () => {
  const { editsOf } = await import("./limits-dialog.tsx");
  expect(editsOf(LIMITS, {})).toEqual([]);
  expect(editsOf(LIMITS, { "0-0": "30.0" })).toEqual([]);
  expect(editsOf(LIMITS, { "0-0": "25,5", "2-1": "45" })).toEqual([
    { index: 0, field: "max", value: 25.5 },
    { index: 2, field: "max", value: 45, axis: 1 },
  ]);
  // "1,000" is a thousand to some, and must never become a limit of 1.
  for (const text of ["", " ", "heavy", "1e999", "1,000"]) expect(editsOf(LIMITS, { "0-0": text })).toBeUndefined();
});

test("an edit is proposed with its reason, and a refusal says what is wrong", async () => {
  const { LimitsDialog } = await import("./limits-dialog.tsx");
  const file: RequirementsFile = { text: "requirements: []\n", exists: true, approved: false };
  const proposed: unknown[] = [];
  let answer: { ok: true } | { ok: false; problem: string } = { ok: false, problem: "requirements.yaml:1:1: No." };
  let sent = 0;
  const api = {
    readLimits: async () => ({ limits: LIMITS, textHash: "c".repeat(64) }),
    proposeLimits: async (asked: unknown) => {
      proposed.push(asked);
      return answer;
    },
    readFile: async () => file,
    proposeFile: async (text: string, reason: string) => {
      proposed.push([text, reason]);
      return answer;
    },
  };
  const container = await show(<LimitsDialog api={api} close={NOTHING} sent={() => sent++} />);
  await wait(5);
  const button = () => [...container.querySelectorAll("button")].find((it) => it.textContent === GO);
  const GO = "Read it over and approve";
  expect(button()?.disabled).toBe(true);
  const mass = container.querySelector("#limits-numbers input") as HTMLInputElement;
  await setValue(mass, "light");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("isn't a number yet");
  expect(button()?.disabled).toBe(true);
  await setValue(mass, "25");
  await setValue(container.querySelector('input[aria-label="Why you change it"]') as HTMLInputElement, "Lighter");
  await click(container, GO);
  expect(proposed).toEqual([
    { textHash: "c".repeat(64), edits: [{ index: 0, field: "max", value: 25 }], reason: "Lighter" },
  ]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("requirements.yaml:1:1: No.");
  expect(sent).toBe(0);

  await click(container, "Whole file");
  expect(container.textContent).toContain("which you haven't approved");
  expect(button()?.disabled).toBe(true);
  await setValue(container.querySelector("textarea") as HTMLTextAreaElement, "requirements: [new]\n");
  answer = { ok: true };
  await click(container, GO);
  expect(proposed[1]).toEqual(["requirements: [new]\n", "Lighter"]);
  expect(sent).toBe(1);
});

test("a result with places offers to show where, and passes on the worst first", async () => {
  const { RequirementsPanel } = await import("./requirements-panel.tsx");
  const shown: [string, number[]][] = [];
  const view = {
    waiting: 0,
    guide: [],
    notes: [],
    versions: [],
    requirements: [
      {
        mark: "fail" as const,
        label: "✕ Fail",
        text: "min_wall: 0.5 mm, at least 1.5 mm",
        places: [
          { atMm: [1, 2, 3] as [number, number, number], radiusMm: 2 },
          { atMm: [4, 5, 6] as [number, number, number], radiusMm: 1 },
        ],
      },
      { mark: "pass" as const, label: "✓ Pass", text: "mass: 20 g, at most 30 g" },
    ],
  };
  const container = await show(
    <RequirementsPanel
      view={view}
      show={(row, places) => void shown.push([row.text, places.map((it) => it.atMm[0])])}
    />,
  );
  const buttons = [...container.querySelectorAll("button")].filter((it) =>
    it.getAttribute("aria-label")?.startsWith("Show where"),
  );
  expect(buttons).toHaveLength(1);
  await click(container, "Show where on the part (2 places)");
  expect(shown).toEqual([["min_wall: 0.5 mm, at least 1.5 mm", [1, 4]]]);
});

/** Types into a field, or moves a slider, as a person would. */
async function setValue(element: HTMLInputElement | HTMLTextAreaElement, text: string) {
  const { act } = await import("react");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set;
  await act(async () => {
    setter?.call(element, text);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const wait = async (ms: number) => {
  const { act } = await import("react");
  await act(async () => {
    if (clockHeld) jest.advanceTimersByTime(ms);
    else await new Promise((done) => setTimeout(done, ms));
  });
};

type Read = Result<"parameters.read">;
/** Holds the clock, because the window waits before it starts work. */
function designApi(first: Slider[] | { problem: string }) {
  holdClock(true);
  const started: [WorkKind, Record<string, number>, string | undefined, boolean | undefined][] = [];
  const searches: SearchAsked[] = [];
  let about = "as it was";
  let listener: ((notice: WorkNotice) => void) | undefined;
  let now = first;
  const api: DesignApi = {
    read: async (): Promise<Read> =>
      "problem" in now
        ? { ...now, startVoxelMm: 0.5, fineVoxelMm: 0.25 }
        : { sliders: now, about, voxelSizeMm: 1, startVoxelMm: 0.5, fineVoxelMm: 0.25 },
    start: async (kind, values, note, fine, search) => {
      started.push([kind, values, note, fine]);
      if (search) searches.push(search);
      return { id: started.length };
    },
    stop: async () => ({}),
    onWork: (it) => {
      listener = it;
      return () => {
        listener = undefined;
      };
    },
  };
  const say = async (notice: WorkNotice) => {
    const { act } = await import("react");
    await act(async () => listener?.(notice));
  };
  return {
    api,
    started,
    searches,
    say,
    /** What the core reads next, as if params.json changed outside the window. */
    change: (sliders: Slider[]) => {
      now = sliders;
    },
    /** As if the model or the requirements changed, which the sliders needn't show. */
    changeFiles: () => {
      about = "changed";
    },
  };
}

const SLIDERS: Slider[] = [
  { name: "Thickness", label: "Plate thickness", unit: "mm", min: 2, max: 20, default: 5, value: 6, saved: 6 },
  { name: "Holes", label: "Holes", default: 4, value: 4, saved: 4 },
];
const DELAYS = { previewMs: 5, checkMs: 30 };

/** The sizes with what the window keeps above them, and a button that tells it the project changed. */
async function showSizes(api: DesignApi) {
  const { useState } = await import("react");
  const { SizesPanel } = await import("./sizes-panel.tsx");
  const { useDesign } = await import("../lib/use-design.ts");
  // biome-ignore lint/correctness/noComponentHookFactories: React may only load once happy-dom has given it a document.
  function Sizes() {
    const [turn, setTurn] = useState(0);
    const [core, setCore] = useState(0);
    const design = useDesign(api, String(turn), core, DELAYS);
    return (
      <>
        <button type="button" onClick={() => setTurn((it) => it + 1)}>
          changed
        </button>
        <button type="button" onClick={() => setCore((it) => it + 1)}>
          core started again
        </button>
        <button type="button" onClick={() => void design.start("save", "thicker", true)}>
          save
        </button>
        <output>{design.status?.text}</output>
        <SizesPanel design={design} ready />
      </>
    );
  }
  const container = await show(<Sizes />);
  await wait(1);
  return container;
}

test("without a check there are no sliders, and the panel says why", async () => {
  const { api } = designApi({ problem: "Check the part once, and its sizes show here, to change with a slider." });
  expect((await showSizes(api)).textContent).toContain("Check the part once");
});

test("moving a slider builds roughly, checks once it settles, and sends only what was moved", async () => {
  const { api, started, say } = designApi(SLIDERS);
  const container = await showSizes(api);
  const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
  expect([slider.min, slider.max, slider.step]).toEqual(["2", "20", "0.1"]);
  // Without limits from the model, the value can only be typed.
  expect(container.textContent).toContain("The model gives no limits for this one, so type a value.");

  await setValue(slider, "7");
  await wait(DELAYS.previewMs - 1);
  await setValue(slider, "8");
  await wait(DELAYS.previewMs - 1);
  expect(started).toEqual([]);
  await wait(1);
  expect(started).toEqual([["preview", { Thickness: 8 }, undefined, undefined]]);
  expect(container.textContent).toContain("was 6 mm");
  expect(container.textContent).toContain("Not saved yet: Plate thickness.");

  await say({ method: "work.stage", id: 1, kind: "preview", text: "Building, with 1 mm voxels…" });
  expect(container.querySelector("output")?.textContent).toBe("Building, with 1 mm voxels…");
  await wait(40);
  expect(started[1]).toEqual(["check", { Thickness: 8 }, undefined, undefined]);
  // Word about older work is dropped.
  await say({ method: "work.done", id: 1, kind: "preview", ok: false, problem: "Stopped, newer work started." });
  expect(container.querySelector("output")?.textContent).toBe("Starting…");
  await say({ method: "work.done", id: 2, kind: "check", ok: true, text: "All 1 requirement passed." });
  expect(container.querySelector("output")?.textContent).toBe("All 1 requirement passed.");
});

/** Presses the button that says this, wherever it is on the page, such as in a dialog. */
async function pressed(label: string) {
  const { act } = await import("react");
  const button = [...document.querySelectorAll("button")].find((it) => it.textContent === label);
  if (!button) throw new Error(`There is no button "${label}".`);
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
}

test("looks for lighter sizes, shows how it goes, and puts them on the sliders only when asked (#259)", async () => {
  const { api, started, searches, say } = designApi(SLIDERS);
  const container = await showSizes(api);
  await pressed("Make it lighter…");
  expect(document.body.textContent).toContain("It knows only your requirements.");
  await setValue(document.querySelector('[aria-label="Plate thickness, largest"]') as HTMLInputElement, "30");
  await pressed("Start looking");
  expect(document.body.textContent).toContain("The model allows 2 to 20 for Plate thickness.");
  expect(started).toEqual([]);
  await setValue(document.querySelector('[aria-label="Plate thickness, largest"]') as HTMLInputElement, "9");
  await pressed("Start looking");
  expect(started).toEqual([["optimise", {}, undefined, undefined]]);
  expect(searches).toEqual([{ limits: { Thickness: { min: 2, max: 9 } }, trials: 100, minutes: 60 }]);

  const trial = {
    number: 1,
    sizes: [{ name: "Thickness", value: 4 }],
    volumeMm3: 24_000,
    good: true,
    text: "Looks good",
  };
  await say({ method: "work.stage", id: 1, kind: "optimise", text: "Tried 1 design…", trial });
  expect(container.textContent).toContain("1 design tried, 1 worth a closer look.");
  expect(container.textContent).toContain("24.00 cm³");
  // Moving a slider would stop it.
  const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
  expect(slider.disabled).toBe(true);

  const proposal = {
    confirmed: true,
    open: [],
    sizes: [{ name: "Thickness", was: 6, value: 4 }],
    volumeMm3: { was: 36_000, value: 24_000 },
    presentHolds: true,
    voxelSizeMm: 0.25,
    about: "as it was",
  };
  await say({ method: "work.done", id: 1, kind: "optimise", ok: true, text: "Found sizes.", proposal });
  expect(container.textContent).toContain("6 → 4 mm");
  expect(container.textContent).toContain("36.00 cm³ → 24.00 cm³, 33.3% less");
  expect(container.textContent).toContain("It isn't a result until you save a version.");
  expect(container.textContent).not.toMatch(/passed/i);
  // Nothing moves and nothing is built until the person says so.
  expect(slider.value).toBe("6");
  expect(started).toHaveLength(1);
  // What moved since the search isn't part of what it proposes.
  const holes = container.querySelector("#size-Holes") as HTMLInputElement;
  await setValue(holes, "5");
  const { act } = await import("react");
  await act(async () => holes.dispatchEvent(new Event("focusout", { bubbles: true })));
  expect(container.textContent).toContain("Not saved yet: Holes.");

  await pressed("Use these sizes");
  expect(slider.value).toBe("4");
  expect(container.textContent).toContain("Not saved yet: Plate thickness.");
  expect(container.textContent).not.toContain("Lighter sizes found");
  // As finely as it was found, and only a check: saving stays the person's own step.
  expect(started.slice(1)).toEqual([["check", { Thickness: 4 }, undefined, true]]);
});

test("a candidate names what is still open, and leaving it changes nothing (#259)", async () => {
  const { api, started, say } = designApi(SLIDERS);
  const container = await showSizes(api);
  await pressed("Make it lighter…");
  await setValue(document.querySelector('[aria-label="Plate thickness, smallest"]') as HTMLInputElement, "3");
  await pressed("Start looking");
  const proposal = {
    confirmed: false,
    open: ["max_temperature, at most 80 °C"],
    sizes: [{ name: "Thickness", was: 6, value: 7 }],
    volumeMm3: { was: 36_000, value: 42_000 },
    presentHolds: false,
    voxelSizeMm: 0.25,
    about: "as it was",
  };
  await say({ method: "work.done", id: 1, kind: "optimise", ok: true, text: "Found sizes.", proposal });
  expect(container.textContent).toContain("Only a candidate.");
  expect(container.textContent).toContain("max_temperature, at most 80 °C");
  expect(container.textContent).toContain("so this one may be heavier");
  await pressed("Leave them");
  expect(container.textContent).not.toContain("Only a candidate.");
  expect(started).toHaveLength(1);

  // One that is stopped, or whose core stopped, leaves nothing behind either.
  await pressed("Make it lighter…");
  // As it was typed the last time.
  expect((document.querySelector('[aria-label="Plate thickness, smallest"]') as HTMLInputElement).value).toBe("3");
  await pressed("Start looking");
  await say({ method: "work.done", id: 2, kind: "optimise", ok: false, problem: "Stopped." });
  expect(container.textContent).not.toContain("tried");
  expect((container.querySelector('input[type="range"]') as HTMLInputElement).disabled).toBe(false);
});

test("a proposal for a project that changed since can't be used any more (#259)", async () => {
  const { api, started, say, changeFiles } = designApi(SLIDERS);
  const container = await showSizes(api);
  const proposal = {
    confirmed: true,
    open: [],
    sizes: [{ name: "Thickness", was: 6, value: 4 }],
    volumeMm3: { was: 36_000, value: 24_000 },
    voxelSizeMm: 0.25,
    about: "as it was",
  };
  const hasButton = () => [...container.querySelectorAll("button")].some((it) => it.textContent === "Use these sizes");
  await pressed("Make it lighter…");
  await pressed("Start looking");
  await say({ method: "work.done", id: 1, kind: "optimise", ok: true, text: "Found sizes.", proposal });
  await wait(1);
  expect(container.textContent).toContain("isn't known whether it is good enough itself");
  expect(hasButton()).toBe(true);

  // Nothing told the window yet, so it asks again when the button is pressed.
  changeFiles();
  await pressed("Use these sizes");
  await wait(1);
  expect(container.textContent).toContain("changed since this search");
  expect(hasButton()).toBe(false);
  expect((container.querySelector('input[type="range"]') as HTMLInputElement).value).toBe("6");
  expect(started).toHaveLength(1);
});

test("what was said about finished work goes away once it may not be true any more (#240)", async () => {
  const { NextStep } = await import("./guide.tsx");
  const { useDesign, workFacts } = await import("../lib/use-design.ts");
  const { act, useState } = await import("react");
  const { api, say } = designApi(SLIDERS);
  const view = (more: Partial<ProjectView>): ProjectView => ({
    waiting: 0,
    notes: [],
    requirements: [],
    versions: [],
    guide: [{ step: "check", state: "now", text: "Check it." }],
    ...more,
  });
  let now = view({});
  let show2: (it: ProjectView) => void = NOTHING;
  const change = (it: ProjectView) =>
    act(async () => {
      now = it;
      show2(it);
    });
  const go = { describe() {}, review() {}, agent() {}, check() {}, save() {}, sizes() {}, share() {} };
  const watched: DesignApi = { ...api, facts: () => workFacts(now) };
  // biome-ignore lint/correctness/noComponentHookFactories: React may only load once happy-dom has given it a document.
  function Line() {
    const [seen, setSeen] = useState(now);
    show2 = setSeen;
    const design = useDesign(watched, "", 0, DELAYS, workFacts(seen));
    return (
      <>
        <button type="button" onClick={() => void design.start("check")}>
          start
        </button>
        <NextStep
          view={seen}
          act={go}
          status={design.status}
          ready
          stop={NOTHING}
          dismiss={design.dismiss}
          finer={{ voxelMm: 0.25, go: NOTHING }}
        />
      </>
    );
  }
  const container = await show(<Line />);
  const alert = () => container.querySelector('[role="alert"]')?.textContent;
  const refuse = async (id: number, more = {}) => {
    await click(container, "start");
    await say({ method: "work.done", id, kind: "check", ok: false, problem: "Not approved.", ...more });
  };
  await refuse(1);
  expect(alert()).toBe("Not approved.");
  // Finer voxels don't help with an approval, so they aren't offered.
  expect(container.textContent).not.toContain("Try with 0.25 mm voxels");
  // A new note alone doesn't change what was said.
  await change(view({ notes: [{ mark: "none", text: "Something else." }] }));
  expect(alert()).toBe("Not approved.");
  await change(view({ approved: true }));
  expect(alert()).toBeUndefined();

  // An agent's check does the same.
  await refuse(2, { finerHelps: true });
  expect(container.textContent).toContain("Try with 0.25 mm voxels");
  const standing = { mark: "pass" as const, text: "1 of 1 passed", at: "2026-01-01T00:00:00.000Z", voxelSizeMm: 0.5 };
  await change(view({ approved: true, standing }));
  expect(alert()).toBeUndefined();

  // The project as the work left it can come in the same moment as the end of the work, and that end is new.
  await click(container, "start");
  await act(async () => {
    now = view({ approved: true, standing: { ...standing, at: "2026-01-02T00:00:00.000Z" } });
    show2(now);
    await say({ method: "work.done", id: 3, kind: "check", ok: true, text: "All 1 requirement passed." });
  });
  expect(container.textContent).toContain("All 1 requirement passed.");
});

test("an agent at work shows beside the steps, and leaves no main button (#240)", async () => {
  const { NextStep } = await import("./guide.tsx");
  const go = { describe() {}, review() {}, agent() {}, check() {}, save() {}, sizes() {}, share() {} };
  const view: ProjectView = {
    waiting: 0,
    notes: [],
    requirements: [],
    versions: [],
    standing: { mark: "pass", text: "", at: "2026-01-01T00:00:00.000Z", voxelSizeMm: 0.5 },
    guide: [{ step: "save", state: "now", text: "Save it." }],
  };
  const line = (it: ProjectView) => <NextStep view={it} act={go} ready stop={NOTHING} dismiss={NOTHING} />;
  const container = await show(line(view));
  expect(container.querySelectorAll(".bg-rust")).toHaveLength(1);
  const { act } = await import("react");
  await act(async () => root?.render(line({ ...view, agent: "An agent is checking the part." })));
  expect(container.querySelector('[role="status"]')?.textContent).toBe("An agent is checking the part.");
  expect(container.querySelectorAll(".bg-rust")).toHaveLength(0);
  // Any program could have written that word, so it takes nothing away.
  expect(labels(container)).toContain("Save a version");
});

test("results beside another part than their own say so, with a way back (#240)", async () => {
  const { RequirementsPanel } = await import("./requirements-panel.tsx");
  let back = 0;
  const view: ProjectView = {
    waiting: 0,
    guide: [],
    notes: [],
    versions: [],
    standing: { mark: "fail", text: "0 of 1 passed", at: "2026-01-01T00:00:00.000Z", voxelSizeMm: 0.25 },
    requirements: [{ mark: "fail", label: "✕ Fail", text: "size: 6.58 mm" }],
  };
  const container = await show(
    <RequirementsPanel view={view} onScreen={{ says: "You are looking at version 1.", back: () => back++ }} />,
  );
  expect(container.querySelector('[role="status"]')?.textContent).toContain("You are looking at version 1.");
  await click(container, "Show the latest part");
  expect(back).toBe(1);
  const { act } = await import("react");
  await act(async () => root?.render(<RequirementsPanel view={view} />));
  expect(container.querySelector('[role="status"]')).toBeNull();
});

test("work that a stopped core never finished ends, and says so", async () => {
  const { api, started } = designApi(SLIDERS);
  const container = await showSizes(api);
  await click(container, "core started again");
  expect(container.querySelector("output")?.textContent).toBe("");
  await click(container, "save");
  expect(container.querySelector("output")?.textContent).toBe("Saving…");
  await click(container, "core started again");
  expect(container.querySelector("output")?.textContent).toContain("before you save again");
  // Nothing is saved twice by itself.
  await wait(40);
  expect(started.length).toBe(1);
});

test("a value that changes outside the window is shown, and never written over (#235)", async () => {
  const { api, started, change } = designApi(SLIDERS);
  const container = await showSizes(api);
  const [thickness, holes] = [...container.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')];
  await setValue(container.querySelector('input[type="range"]') as HTMLInputElement, "8");
  // Someone else changes both in params.json: one that was moved here, and one that wasn't.
  change(SLIDERS.map((it) => ({ ...it, saved: it.name === "Holes" ? 6 : 7 })));
  await click(container, "changed");
  expect(holes?.value).toBe("6");
  expect(thickness?.value).toBe("8");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("This changed to 7 mm in the project");
  await click(container, "Keep my 8 mm");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await click(container, "save");
  // The hole count that changed outside isn't sent, so it can't be put back by accident.
  expect(started.at(-1)).toEqual(["save", { Thickness: 8 }, "thicker", true]);

  change(SLIDERS.map((it) => ({ ...it, saved: it.name === "Holes" ? 6 : 9 })));
  await click(container, "changed");
  await click(container, "Use 9 mm");
  expect(thickness?.value).toBe("9");
  await wait(40);
  expect(started.at(-1)?.[1]).toEqual({});
});

test("a typed value is held to the model's ends, and a value can be put back", async () => {
  const { api, started } = designApi(SLIDERS);
  const container = await showSizes(api);
  const typed = container.querySelector('input[aria-label="Plate thickness, typed"]') as HTMLInputElement;
  const { act } = await import("react");
  const leave = () => act(async () => typed.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await setValue(typed, "99");
  await leave();
  await wait(40);
  expect(started[0]).toEqual(["preview", { Thickness: 20 }, undefined, undefined]);
  expect(typed.value).toBe("20");
  await setValue(typed, "thick");
  await leave();
  expect(typed.value).toBe("20");
  await click(container, "Put back 6 mm");
  expect(typed.value).toBe("6");
  await click(container, "Use the model's own value, 5 mm");
  await wait(40);
  expect(started.at(-1)?.[1]).toEqual({ Thickness: 5 });
});

test("nothing can move while a version is saved, and then the sizes are the saved ones", async () => {
  const { api, started, say, change } = designApi(SLIDERS);
  const container = await showSizes(api);
  const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
  await setValue(slider, "8");
  await click(container, "save");
  await wait(40);
  // The save took the moved value, so no rough build or check runs after it.
  expect(started).toEqual([["save", { Thickness: 8 }, "thicker", true]]);
  expect(slider.disabled).toBe(true);
  await say({ method: "work.done", id: 1, kind: "save", ok: true, text: "Saved version 3. It passed." });
  expect(slider.disabled).toBe(false);
  expect(slider.value).toBe("8");
  change(SLIDERS.map((it) => (it.name === "Thickness" ? { ...it, saved: 8 } : it)));
  await click(container, "changed");
  expect(slider.value).toBe("8");
  expect(container.textContent).not.toContain("Not saved yet");
});

test("values tried without saving are taken over once, and never over what the person moved", async () => {
  const { stillMoved, triedValues } = await import("../lib/use-design.ts");
  const tried = SLIDERS.map((it) => (it.name === "Thickness" ? { ...it, trying: 9 } : it));
  expect(triedValues(tried)).toEqual({ Thickness: { value: 9, from: 6 } });
  expect(stillMoved({ Thickness: { value: 6, from: 5 }, Gone: { value: 1, from: 2 } }, SLIDERS)).toEqual({});
  const { api } = designApi(tried);
  const container = await showSizes(api);
  const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
  expect(slider.value).toBe("9");
  await click(container, "Put back 6 mm");
  await click(container, "changed");
  expect(slider.value).toBe("6");
});

test("a save is checked finely unless the person says otherwise, and no choice is offered when it is anyway", async () => {
  const { SaveDialog } = await import("./version-dialogs.tsx");
  const saved: [string | undefined, boolean][] = [];
  const dialog = (voxelSizeMm: number) => (
    <SaveDialog
      voxelSizeMm={voxelSizeMm}
      fineVoxelMm={0.25}
      close={NOTHING}
      save={(note, fine) => saved.push([note, fine])}
    />
  );
  const { act } = await import("react");
  const container = await show(dialog(0.5));
  const submit = () =>
    act(async () => {
      container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  await setValue(container.querySelector("#version-note") as HTMLInputElement, " thicker ");
  await submit();
  await act(async () => (container.querySelector("#version-fine") as HTMLInputElement).click());
  await submit();
  expect(saved).toEqual([
    ["thicker", true],
    ["thicker", false],
  ]);
  await act(async () => root?.render(dialog(0.2)));
  expect(container.querySelector("#version-fine")).toBeNull();
});

test("the settings ask what the person has, and run each account step in a terminal", async () => {
  const { SettingsPanel } = await import("./settings-panel.tsx");
  const saved: unknown[] = [];
  let reads = 0;
  const view: SettingsView = {
    claude: { installed: true, connected: true },
    chatgpt: { signedIn: false },
    keys: [
      { provider: "anthropic", label: "Anthropic", kept: true },
      { provider: "openai", label: "OpenAI", kept: false },
    ],
    local: { reachable: false, models: [], url: "http://localhost:11434" },
    defaults: { voxelMm: 0.4 },
    builtIn: { voxelMm: 0.5, timeSeconds: 120, memoryMb: 4096 },
    materials: ["pla-fdm"],
    keychain: true,
  };
  const api = {
    read: async () => {
      reads++;
      return view;
    },
    saveDefaults: async (defaults: unknown) => {
      saved.push(defaults);
      return saved.length === 1
        ? ({ ok: false, problem: "Patina has no material called x." } as const)
        : ({ ok: true } as const);
    },
  };
  const opened: string[] = [];
  const terminal: TerminalBridge = {
    open: async (kind) => {
      opened.push(kind);
      throw new Error("No terminal in this test.");
    },
    write: async () => {},
    resize: async () => {},
    close: async () => {},
    listen: async () => () => {},
  };
  const container = await show(
    <SettingsPanel api={api} terminal={terminal} ready useClaude={NOTHING} useChat={NOTHING} />,
  );
  await wait(1);
  const pick = async (label: string) => {
    const { act } = await import("react");
    const choice = [...container.querySelectorAll("label")].find((it) => it.textContent === label);
    await act(async () => choice?.querySelector("input")?.click());
  };
  expect(container.textContent).toContain("Connected to this project");
  expect((container.querySelector("#default-voxel") as HTMLInputElement).value).toBe("0.4");
  expect((container.querySelector("#default-time") as HTMLInputElement).placeholder).toBe("120");

  // Each step runs Patina's own command in a terminal, where a key is typed: the page never holds one.
  // xterm.js loads before each step starts, which can take a while, so each is waited for before the next.
  const started = async (count: number) => {
    for (let tries = 0; opened.length < count && tries < 400; tries++) await wait(10);
  };
  await click(container, "Disconnect");
  await started(1);
  await pick("An API key");
  await click(container, "Add a key");
  await started(2);
  await pick("A ChatGPT plan");
  // The key's terminal belongs to the keys, so it isn't shown here.
  expect(container.querySelector("#settings-models > div[hidden]")).not.toBeNull();
  await click(container, "Sign in");
  await started(3);
  expect(container.querySelector("#settings-models > div[hidden]")).toBeNull();
  expect(opened).toEqual(["claude-disconnect", "keys-set:openai", "chatgpt-sign-in"]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("No terminal in this test.");
  await pick("A model on this computer");
  expect(container.textContent).toContain("Ollama isn't running at http://localhost:11434");

  await click(container, "Save the defaults");
  expect(container.textContent).toContain("Patina has no material called x.");
  await click(container, "Save the defaults");
  expect(saved).toEqual([{ voxelMm: 0.4 }, { voxelMm: 0.4 }]);
  expect(container.textContent).toContain("Saved. Projects that Patina makes, such as the example, start with these.");
  expect(reads).toBe(2);
});

test("without a keychain, the settings say so and keep nothing", async () => {
  const { SettingsPanel } = await import("./settings-panel.tsx");
  const terminal = {
    open: async () => 1,
    write: async () => {},
    resize: async () => {},
    close: async () => {},
    listen: async () => () => {},
  };
  const api = {
    read: async (): Promise<SettingsView> => ({
      claude: { installed: false, connected: false },
      chatgpt: { signedIn: false },
      keys: [],
      local: { reachable: true, models: ["qwen3:4b"], url: "http://localhost:11434" },
      defaults: {},
      builtIn: { voxelMm: 0.5, timeSeconds: 120, memoryMb: 4096 },
      materials: [],
      keychain: false,
    }),
    saveDefaults: async () => ({ ok: true }) as const,
  };
  const container = await show(
    <SettingsPanel api={api} terminal={terminal} ready useClaude={NOTHING} useChat={NOTHING} />,
  );
  await wait(1);
  expect(container.textContent).toContain("couldn't read this computer's keychain");
  // It opens on what is already there: a model on this computer.
  expect(container.textContent).toContain("with qwen3:4b");
  const save = [...container.querySelectorAll("button")].find((it) => it.textContent === "Save the defaults");
  expect(save?.disabled).toBe(true);
});

test("two versions are picked from the list, the newest two to begin with", async () => {
  const { VersionsPanel } = await import("./versions-panel.tsx");
  const compared: [number, number][] = [];
  const rows = [3, 2, 1].map((version) => ({
    mark: "none" as const,
    label: "– Not passed",
    text: `v${version}`,
    version,
  }));
  const container = await show(
    <VersionsPanel versions={rows} open={NOTHING} compare={(a, b) => compared.push([a, b])} />,
  );
  await click(container, "Compare");
  const first = container.querySelector('select[aria-label="First version to compare"]') as HTMLSelectElement;
  const { act } = await import("react");
  await act(async () => {
    first.value = "1";
    first.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click(container, "Compare");
  expect(compared).toEqual([
    [2, 3],
    [1, 3],
  ]);
  // The same version twice is nothing to compare.
  await act(async () => {
    first.value = "3";
    first.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const button = [...container.querySelectorAll("button")].find((it) => it.textContent === "Compare");
  expect(button?.disabled).toBe(true);
});

test("a comparison shows each version's verdict, each result in both, the values and the changed lines", async () => {
  const { ComparePanel } = await import("./compare-panel.tsx");
  let closed = false;
  const container = await show(
    <ComparePanel
      close={() => {
        closed = true;
      }}
      compared={{
        versions: [
          { mark: "none", label: "– Not passed", text: "v1", version: 1 },
          { mark: "pass", label: "✓ Passed", text: "v2", version: 2 },
        ],
        results: [
          {
            requirement: "mass: at most 30 g",
            from: { mark: "fail", label: "✕ Fail", text: "mass: 32 g, at most 30 g" },
            to: { mark: "pass", label: "✓ Pass", text: "mass: 28 g, at most 30 g" },
          },
          { requirement: "size: at most 70 mm", to: { mark: "pass", label: "✓ Pass", text: "size" } },
        ],
        parameters: [
          { name: "Plate", from: 4, to: 6 },
          { name: "Hole", from: 4.5, to: 4.5 },
        ],
        code: {
          changed: true,
          lines: [
            { kind: "skipped", count: 4 },
            { kind: "removed", text: "float Plate = 4f;" },
            { kind: "added", text: "float Plate = 6f;" },
          ],
        },
        notes: ["Volume 1200.0 mm³ in v1, 1300.0 mm³ in v2."],
      }}
    />,
  );
  const text = container.textContent ?? "";
  expect(text).toContain("Version 1 and version 2");
  // Each badge has its word, beside an icon, so that no result shows by colour alone.
  expect(text).toContain("v1Not passedv2Passed");
  expect(text).toContain("Failmass: 32 g");
  expect(text).toContain("Not a requirement then");
  expect(text).toContain("Plate (changed)");
  expect(text).not.toContain("Hole (changed)");
  // Changed lines carry + and -, not only a colour.
  expect(container.querySelector("pre")?.textContent).toBe(
    "  … 4 unchanged lines- float Plate = 4f;+ float Plate = 6f;",
  );
  expect(text).toContain("Volume 1200.0 mm³ in v1");
  await click(container, "Close the comparison");
  expect(closed).toBe(true);
});

/** A stand-in shell that holds each "open" until the test lets it go, and records what the panel asks. */
function heldBridge() {
  const calls: string[] = [];
  let listener: ((event: TerminalEvent) => void) | undefined;
  let release: ((id: number) => void) | undefined;
  const bridge: TerminalBridge = {
    open: (kind) => {
      calls.push(`open ${kind}`);
      return new Promise((done) => {
        release = done;
      });
    },
    write: async (id, data) => void calls.push(`write ${id} ${data}`),
    resize: async () => {},
    close: async (id) => void calls.push(`close ${id}`),
    listen: async (it) => {
      listener = it;
      return () => {
        listener = undefined;
      };
    },
  };
  const say = async (event: TerminalEvent) => {
    const { act } = await import("react");
    await act(async () => listener?.(event));
  };
  const open = async (id: number) => {
    const { act } = await import("react");
    await act(async () => release?.(id));
    await wait(5);
  };
  return { bridge, calls, say, open };
}

test("a terminal hears only its own program, including what it said before its id arrived", async () => {
  const { TerminalPanel } = await import("./terminal-panel.tsx");
  const { bridge, say, open } = heldBridge();
  const ended: (number | null)[] = [];
  const container = await show(
    <TerminalPanel
      kind="claude"
      bridge={bridge}
      intro=""
      startLabel="Start"
      ready
      ended={(code) => ended.push(code)}
    />,
  );
  await click(container, "Start");
  // Another panel's program ends, and this one's ends before the shell has said which id it has.
  await say({ event: "exited", id: 8, code: 3 });
  await say({ event: "exited", id: 7, code: 0 });
  await open(7);
  expect(ended).toEqual([0]);
  expect(container.textContent).toContain("It has finished.");
});

test("a program that starts after its panel has gone is stopped, not left running hidden", async () => {
  const { TerminalPanel } = await import("./terminal-panel.tsx");
  const { bridge, calls, open } = heldBridge();
  const container = await show(<TerminalPanel kind="claude" bridge={bridge} intro="" startLabel="Start" ready />);
  await click(container, "Start");
  const { act } = await import("react");
  await act(async () => root?.unmount());
  root = undefined;
  await open(4);
  expect(calls).toEqual(["open claude", "close 4"]);
});

async function press(key: string) {
  const { act } = await import("react");
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

test("tabs are one stop for the Tab key, and the arrow keys move between them", async () => {
  const { useState } = await import("react");
  const { Tabs } = await import("@patina/ui");
  // biome-ignore lint/correctness/noComponentHookFactories: React may only load once happy-dom has given it a document.
  function Two() {
    const [value, change] = useState<"a" | "b">("a");
    const tabs = [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ] as const;
    return <Tabs name="t" label="Two" tabs={tabs} value={value} change={change} />;
  }
  const container = await show(<Two />);
  const state = () =>
    [...container.querySelectorAll('[role="tab"]')].map((it) => [
      it.getAttribute("aria-selected"),
      it.getAttribute("tabindex"),
    ]);
  expect(state()).toEqual([
    ["true", "0"],
    ["false", "-1"],
  ]);
  (container.querySelector("#t-tab-a") as HTMLElement).focus();
  await press("ArrowRight");
  expect(document.activeElement?.id).toBe("t-tab-b");
  expect(state()[1]).toEqual(["true", "0"]);
  await press("ArrowRight");
  expect(document.activeElement?.id).toBe("t-tab-a");
});

test("a menu moves with the arrow keys, skips what can't be pressed, and gives the focus back", async () => {
  const { Menu } = await import("@patina/ui");
  const chosen: string[] = [];
  const items = ["One", "Two", "Three"].map((label) => ({
    label,
    disabled: label === "Two",
    select: () => void chosen.push(label),
  }));
  const container = await show(<Menu items={items}>Open</Menu>);
  await click(container, "Open");
  expect(document.activeElement?.textContent).toBe("One");
  await press("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Three");
  await press("Escape");
  expect(container.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement?.textContent).toBe("Open");
  await click(container, "Open");
  await click(container, "Three");
  expect(chosen).toEqual(["Three"]);
  expect(container.querySelector('[role="menu"]')).toBeNull();
});

test("a dialog starts where it says, and typing in the list of commands finds one", async () => {
  const { Palette } = await import("./palette.tsx");
  const ran: string[] = [];
  let closed = 0;
  const commands = ["Check the part", "Save a version"].map((label) => ({ label, run: () => void ran.push(label) }));
  const container = await show(<Palette commands={commands} close={() => closed++} />);
  const field = container.querySelector("input") as HTMLInputElement;
  expect(document.activeElement).toBe(field);
  await setValue(field, "save");
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
  await press("Enter");
  await wait(5);
  expect([closed, ran]).toEqual([1, ["Save a version"]]);
});

test("the chat says where messages go before the first one, sends on Enter, and has no way to approve", async () => {
  const { ChatPanel } = await import("./chat-panel.tsx");
  const { useChat } = await import("../lib/use-chat.ts");
  const sent: string[] = [];
  let say: ((event: ChatEvent) => void) | undefined;
  let stopped = 0;
  const api: ChatApi = {
    models: async () => ({
      models: [
        { id: "local/small", provider: "On this computer", model: "small", detail: "Free", priced: false },
        {
          id: "openai/x",
          provider: "OpenAI",
          model: "x",
          detail: "",
          priced: true,
          unavailable: "Nothing answered (REFUSED: Can't connect. Is it on?). Start it.",
        },
      ],
    }),
    open: async ({ model }) => ({
      session: 4,
      model,
      local: true,
      goes: ["Your messages stay on this computer."],
      items: [],
      spent: "",
    }),
    send: async (session, text) => {
      expect(session).toBe(4);
      sent.push(text);
      return { ok: true };
    },
    concerns: async () => ({ ok: true }),
    stop: async () => void stopped++,
    sessions: async () => ({ sessions: [] }),
    onChat: (listener) => {
      say = listener;
      return () => {
        say = undefined;
      };
    },
  };
  // biome-ignore lint/correctness/noComponentHookFactories: React may only load once happy-dom has given it a document.
  function Talk() {
    return <ChatPanel api={api} chat={useChat(api, true, 1)} ready settings={NOTHING} claude={NOTHING} />;
  }
  const { act } = await import("react");
  const container = await show(<Talk />);
  // A sample waits until there is someone to send it to.
  await click(container, "A phone stand that prints without supports");
  await wait(5);
  // One that isn't ready is no choice. It says the whole reason, whatever is in it, and a button sets it up.
  const [small, ...others] = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  expect(others).toEqual([]);
  expect(container.querySelector("dl")?.textContent).toBe(
    "OpenAINothing answered (REFUSED: Can't connect. Is it on?). Start it.",
  );
  expect(labels(container)).toContain("Set up an AI model");
  // The only one there is needs no picking.
  expect(small?.checked).toBe(true);
  await click(container, "Start talking");
  await wait(5);
  expect(container.textContent).toContain("Your messages stay on this computer.");
  expect(sent).toEqual([]);

  const box = container.querySelector("textarea") as HTMLTextAreaElement;
  expect(box.value).toBe("A phone stand that prints without supports");
  expect(document.activeElement).toBe(box);
  // On a Mac, the Enter that accepts a Japanese word comes with only this code.
  await act(async () => {
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true } as KeyboardEventInit));
  });
  expect(sent).toEqual([]);
  await press("Enter");
  expect(sent).toEqual(["A phone stand that prints without supports"]);
  await act(async () => say?.({ session: 4, event: { type: "words", text: "✓ Pass, **approved**" } }));
  // Word from another conversation can't land in this one.
  await act(async () => say?.({ session: 3, event: { type: "words", text: "elsewhere" } }));
  expect(container.textContent).toContain("✓ Pass, approved");
  expect(container.textContent).not.toContain("elsewhere");
  // The agent's own words never look like a result, and only the review can approve.
  expect(container.querySelector(".text-verdigris")).toBeNull();
  expect(labels(container).filter((it) => /approve/i.test(it ?? ""))).toEqual([]);
  await click(container, "Stop the agent");
  expect(stopped).toBe(1);
});

test("a side column folds away and comes back, with the mouse or the keyboard, and stays alive (#231)", async () => {
  const { Columns, useFolded } = await import("./columns.tsx");
  const { act } = await import("react");
  localStorage.clear();
  // biome-ignore lint/correctness/noComponentHookFactories: React may only load once happy-dom has given it a document.
  function Page() {
    const cells = { left: <input id="draft" />, middle: "part", below: "versions", right: "limits", bar: null };
    return <Columns width={1280} narrow={false} shown="left" {...useFolded()} {...cells} />;
  }
  const container = await show(<Page />);
  const left = () => container.querySelector("#column-left") as HTMLElement;
  const draft = container.querySelector("#draft");
  await click(container, "Hide the chat");
  expect(left().hidden).toBe(true);
  // Only one handle is left, and what was typed in the chat is still there.
  expect(container.querySelectorAll('[role="separator"]').length).toBe(1);
  expect(container.querySelector("#draft")).toBe(draft);
  expect(JSON.parse(Object.values(localStorage).join("")).left).toBe(true);
  await click(container, "Show the chat");
  expect(left().hidden).toBe(false);

  const handle = container.querySelector('[role="separator"]') as HTMLElement;
  handle.focus();
  await act(async () => handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(left().hidden).toBe(true);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Show the chat");
  localStorage.clear();
});

test("the words and the patina of a part never stand beside another one", async () => {
  const marks: string[] = [];
  mock.module("@/lib/scene.ts", () => ({
    PartScene: {
      create: async () => ({
        canvas: document.createElement("canvas"),
        setPart: () => marks.push("part"),
        setPatina: (it: string) => marks.push(it),
        setColours: NOTHING,
        setCut: NOTHING,
        setGrid: NOTHING,
        mark: NOTHING,
        stop: NOTHING,
      }),
    },
  }));
  const { act, useState } = await import("react");
  const { Viewer } = await import("./viewer.tsx");
  const part = { positions: new Float32Array(9), box: { min: [0, 0, 0], max: [1, 1, 1] }, triangles: 1, fields: [] };
  const answers: ((it: LoadedPart | Error) => void)[] = [];
  const loads = [0, 1].map(
    () => () =>
      new Promise<LoadedPart>((done, fail) => {
        answers.push((it) => (it instanceof Error ? fail(it) : done(it)));
      }),
  );
  // biome-ignore lint/correctness/noComponentHookFactories: React may only load once happy-dom has given it a document.
  function Two() {
    const [at, setAt] = useState(0);
    return (
      <>
        <button type="button" onClick={() => setAt(1)}>
          next
        </button>
        <Viewer
          load={loads[at] as () => Promise<LoadedPart>}
          version="1"
          caption={{ label: `Version ${at + 2}`, version: at + 2, passed: at === 1 }}
          patina={at === 1 ? "kept" : "none"}
        />
      </>
    );
  }
  const container = await show(<Two />);
  const answer = async (it: LoadedPart | Error) => {
    await act(async () => answers.shift()?.(it));
    await wait(5);
  };
  await answer(part as unknown as LoadedPart);
  expect(container.textContent).toContain("Version 2");
  await click(container, "next");
  // Version 3 passed, but the part on screen is still version 2.
  expect(container.textContent).toContain("Version 2");
  expect(container.textContent).not.toContain("Passed");
  await answer(new Error("The part is gone."));
  expect(container.textContent).toContain("The part is gone.");
  expect(container.textContent).not.toContain("Passed");
  expect(marks).toEqual(["part", "none"]);
});

test("a version opens as its verdict, its results and its sizes, with a way to the one before (#235)", async () => {
  const { VersionDialog } = await import("./versions-panel.tsx");
  const detail: Result<"version.detail"> = {
    title: "Version 2",
    text: "PLAIN TEXT FOR THE TERMINAL",
    version: { mark: "none", label: "– Not passed", text: "v2", version: 2, note: "Thinner <b>plates</b>" },
    reason: "It didn't pass. 1 inconclusive.",
    voxelSizeMm: 0.25,
    results: [{ mark: "doubt", label: "? Inconclusive", text: "min_wall: at least 1 mm" }],
    sizes: [
      { name: "Plate", value: 4, was: 7 },
      { name: "Hole", value: 4.5 },
    ],
    before: 1,
    since: "Since version 1: The model is the same.",
  };
  const compared: number[][] = [];
  const container = await show(
    <VersionDialog
      number={2}
      read={async () => detail}
      close={NOTHING}
      show={NOTHING}
      share={NOTHING}
      print={NOTHING}
      compare={(from, to) => compared.push([from, to])}
    />,
  );
  await click(container, "Compare with version 1");
  expect(compared).toEqual([[1, 2]]);
  const text = container.textContent;
  for (const words of ["Version 2: Thinner <b>plates</b>", "Not passed", "Inconclusive", "4was 7", "Since version 1"])
    expect(text).toContain(words);
  expect(text).not.toContain("Passed");
  expect(text).not.toContain("PLAIN TEXT");
});

const SAVED: ProjectView["versions"] = [
  { mark: "pass", label: "✓ Passed", text: "v2", version: 2 },
  { mark: "none", label: "– Not passed", text: "v1", version: 1, note: "First" },
];

async function change(container: HTMLElement, id: string, value: string) {
  const { act } = await import("react");
  const field = container.ownerDocument.getElementById(id) as HTMLInputElement | HTMLSelectElement;
  const type = field instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(type.prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

test("a version opens in a slicer by its number alone, and a refusal is said (#269)", async () => {
  const { ShareDialog } = await import("./version-dialogs.tsx");
  const asked: unknown[][] = [];
  const api = {
    share: async (...it: unknown[]) => {
      asked.push(["share", ...it]);
      return null;
    },
    slice: async (...it: unknown[]) => {
      asked.push(["slice", ...it]);
      if (it[0] === 2) throw new Error("Patina found no slicer in the Applications folder.");
      return "Opened  in PrusaSlicer";
    },
  };
  const container = await show(<ShareDialog versions={SAVED} api={api} close={NOTHING} />);
  await click(container, "Open in a slicer");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("found no slicer");
  await change(container, "share-version", "1");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await click(container, "Open in a slicer");
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Opened  in PrusaSlicer");
  expect(asked).toEqual([
    ["slice", 2],
    ["slice", 1],
  ]);
});

test("a print is estimated from a version and a number, and looks like no result (#272)", async () => {
  const { PrintDialog } = await import("./print-dialog.tsx");
  const asked: number[][] = [];
  const api = {
    estimate: async (version: number, copies: number): Promise<Result<"print.estimate">> => {
      asked.push([version, copies]);
      if (copies === 5) throw new Error("printer.yaml has a mistake.");
      return {
        lines: [{ name: "Supports", text: "none needed", more: "Patina's defaults." }],
        notes: ["Without a time or a cost, because this is missing: layer_height."],
        sources: [{ name: "scan_rate", source: "parameter <b>sheet</b>" }],
      };
    },
    compareScan: async () => null,
  };
  const container = await show(<PrintDialog versions={SAVED} first={1} api={api} close={NOTHING} showScan={NOTHING} />);
  await change(container, "print-copies", "3");
  await click(container, "Estimate");
  const text = container.textContent;
  for (const words of [
    "An estimate, not a result",
    "none needed",
    "is missing: layer_height",
    "parameter <b>sheet</b>",
  ])
    expect(text).toContain(words);
  // Only the version's own verdict has a badge, and the estimate none.
  expect(container.querySelector('[role="status"]')?.innerHTML).not.toMatch(/verdigris|crimson|amber|✓|✕/);

  // Another number makes the old answer go, and one that can't be is never asked about.
  for (const copies of ["0", "1.5", "", "10000"]) {
    await change(container, "print-copies", copies);
    expect(container.textContent).not.toContain("none needed");
    await click(container, "Estimate");
  }
  await change(container, "print-copies", "5");
  await click(container, "Estimate");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("printer.yaml has a mistake");
  expect(asked).toEqual([
    [1, 3],
    [1, 5],
  ]);

  // While one is worked out, the number can't change, so its answer never stands beside another number.
  let answer = NOTHING;
  const slow = {
    ...api,
    estimate: () =>
      new Promise<Result<"print.estimate">>((resolve) => {
        answer = () => resolve({ lines: [], notes: [], sources: [] });
      }),
  };
  const other = await show(<PrintDialog versions={SAVED} api={slow} close={NOTHING} showScan={NOTHING} />);
  const locked = () => other.querySelector<HTMLInputElement>("#print-copies")?.disabled;
  await click(other, "Estimate");
  expect(locked()).toBe(true);
  const { act } = await import("react");
  await act(async () => answer());
  expect(locked()).toBe(false);
});

test("a scan is chosen outside the page, and then shown on its own version (#270)", async () => {
  const { PrintDialog } = await import("./print-dialog.tsx");
  const answers: (string | null)[] = [null, "A comparison, not a result."];
  const asked: unknown[][] = [];
  const shown: number[] = [];
  const api = {
    estimate: async () => {
      throw new Error("not used");
    },
    compareScan: async (...it: unknown[]) => {
      asked.push(it);
      return answers.shift() ?? null;
    },
  };
  const container = await show(
    <PrintDialog versions={SAVED} api={api} close={NOTHING} showScan={(it) => shown.push(it)} />,
  );
  await click(container, "Choose a scan…");
  // Nothing was chosen, so nothing is said.
  expect(labels(container)).not.toContain("Show it on the part");
  await change(container, "print-version", "1");
  await click(container, "Choose a scan…");
  expect(container.textContent).toContain("A comparison, not a result.");
  await click(container, "Show it on the part");
  expect([asked, shown]).toEqual([[[2], [1]], [1]]);
});

test("the part is coloured by a scan when that is asked for, once (#270)", async () => {
  const colours: (number | undefined)[] = [];
  mock.module("@/lib/scene.ts", () => ({
    PartScene: {
      create: async () => ({
        canvas: document.createElement("canvas"),
        setPart: NOTHING,
        setPatina: NOTHING,
        setColours: (it?: Float32Array) => colours.push(it?.length),
        setCut: NOTHING,
        setGrid: NOTHING,
        mark: NOTHING,
        stop: NOTHING,
      }),
    },
  }));
  const { useState } = await import("react");
  const { Viewer } = await import("./viewer.tsx");
  const field = { name: "", values: Float32Array.from([0.3]), unsure: new Uint8Array(1) };
  const part = {
    positions: new Float32Array(9),
    box: { min: [0, 0, 0], max: [1, 1, 1] },
    fullTriangles: 1,
    fields: [
      { ...field, kind: "stress", name: "shelf", lowest: 0, highest: 80 },
      { ...field, kind: "scan", lowest: -0.5, highest: 0.5 },
    ],
  } as unknown as LoadedPart;
  const load = async () => part;
  // biome-ignore lint/correctness/noComponentHookFactories: React may only load once happy-dom has given it a document.
  function Scanned() {
    const [key, setKey] = useState(0);
    const [wanted, setWanted] = useState(false);
    const [again, setAgain] = useState(0);
    return (
      <>
        <button
          type="button"
          onClick={() => {
            setKey(1);
            setWanted(true);
          }}
        >
          scan
        </button>
        <button type="button" onClick={() => setAgain((it) => it + 1)}>
          again
        </button>
        <Viewer
          key={Math.floor(again / 2)}
          load={load}
          version={`${key}|${again}`}
          colourBy={wanted ? "scan" : undefined}
          coloured={() => setWanted(false)}
        />
      </>
    );
  }
  const container = await show(<Scanned />);
  await wait(5);
  expect(container.textContent).not.toContain("+0.50");
  await click(container, "scan");
  await wait(5);
  expect(container.textContent).toContain("−0.50");
  expect(container.textContent).toContain("+0.50 mm");
  expect(container.textContent).toContain("it isn't a result");
  expect(colours.at(-1)).toBe(9);
  // The person's own choice stays when the part is fetched again.
  await click(container, "Colour the part by");
  await click(container, "Shape only");
  await click(container, "again");
  await wait(5);
  expect(container.textContent).not.toContain("+0.50 mm");
  // So it does when the viewer made way for a comparison and comes back.
  await click(container, "again");
  await wait(5);
  expect(container.textContent).not.toContain("+0.50 mm");
});

/** The shapes and their comparison, with what the window keeps above them. */
async function showShapes() {
  const { SizesPanel } = await import("./sizes-panel.tsx");
  const { ShapesPanel } = await import("./shapes-panel.tsx");
  const { ExplorePanel } = await import("./explore-panel.tsx");
  const { useDesign } = await import("../lib/use-design.ts");
  const { useShapes } = await import("../lib/use-shapes.ts");
  const started: [WorkKind, Shapes | undefined][] = [];
  const listeners = new Set<(notice: WorkNotice) => void>();
  const onWork = (it: (notice: WorkNotice) => void) => {
    listeners.add(it);
    return () => void listeners.delete(it);
  };
  const state = { about: "as it was", removed: [] as number[] };
  const { api } = designApi(SLIDERS);
  const design: DesignApi = {
    ...api,
    onWork,
    start: async (kind, _values, _note, _fine, _search, more) => {
      started.push([kind, more]);
      return { id: started.length };
    },
  };
  const shapes: ShapesApi = {
    onWork,
    read: async () => ({
      shapes: [
        { id: 0, name: "Your design at the start" },
        { id: 1, name: "Two ribs", idea: "A rib on each side" },
      ],
      about: state.about,
    }),
    remove: async (id) => state.removed.push(id),
  };
  // biome-ignore lint/correctness/noComponentHookFactories: React may only load once happy-dom has given it a document.
  function Shapes() {
    const work = useDesign(design, "", 0, DELAYS);
    const kept = useShapes(shapes, "", 0);
    return (
      <>
        <output>{work.status?.text}</output>
        <span id="moved">{Object.keys(work.moved).join(",")}</span>
        <SizesPanel design={work} ready />
        <ShapesPanel
          state={kept}
          design={work}
          agents={{ state: undefined, stop: NOTHING, clear: NOTHING, kept: "" }}
          ready
          ask={() => undefined}
        />
        <ExplorePanel
          state={kept}
          design={work}
          ready
          compareBy={(goal) => {
            const { current } = kept.last;
            if (current) void work.start("explore", undefined, undefined, undefined, { explore: { ...current, goal } });
          }}
        />
      </>
    );
  }
  const container = await show(<Shapes />);
  await wait(1);
  const say = async (notice: WorkNotice) => {
    const { act } = await import("react");
    await act(async () => {
      for (const it of [...listeners]) it(notice);
    });
    await wait(1);
  };
  return { container, started, state, say };
}

const GOALS = [
  { index: 2, check: "stiffness", name: "Stiffness", unit: "N/mm", isMore: true },
  { index: 3, check: "deflection", name: "Movement", unit: "mm", isMore: false },
] as const;
const plotOf = { goal: GOALS[0], goals: [...GOALS], gramsPerMm3: 0.001, voxelSizeMm: 0.5 };
const pointsOf = [
  { number: 1, shape: 0, volumeMm3: 50_000, goal: 900, good: true, text: "Looks good" },
  { number: 2, shape: 1, volumeMm3: 30_000, goal: 800, good: true, text: "Looks good" },
  { number: 3, shape: 1, volumeMm3: 10_000, goal: 200, good: false, text: "Not good enough: stiffness" },
].map((it) => ({ ...it, sizes: [{ name: "Rib", value: it.number }] }));

test("compares shapes, shows a design first, and puts it in the project only when asked (#79)", async () => {
  const { container, started, state, say } = await showShapes();
  expect(container.textContent).toContain("Your design as it is now");
  expect(container.textContent).toContain("A rib on each side");
  await pressed("Compare shapes");
  expect(started).toEqual([["explore", { explore: { shapes: [0, 1], trials: 150, minutes: 60 } }]]);
  await say({ method: "work.stage", id: 1, kind: "explore", text: "Comparing the shapes…", plot: plotOf });
  for (const point of pointsOf)
    await say({ method: "work.stage", id: 1, kind: "explore", text: `Tried ${point.number} designs…`, point });
  expect(container.querySelector("output")?.textContent).toBe("Tried 3 designs…");
  // Nothing can be built meanwhile, because that would stop it.
  expect((container.querySelector('input[type="range"]') as HTMLInputElement).disabled).toBe(true);
  const shapes = [0, 1].map((id) => ({ id, name: ["Your design at the start", "Two ribs"][id] as string, tried: 1 }));
  const explored = { best: [2, 1], shapes: shapes.map((it) => ({ ...it, beaten: false })), about: "as it was" };
  await say({ method: "work.done", id: 1, kind: "explore", ok: true, text: "Compared 3 designs.", explored });
  const table = container.querySelector("table") as HTMLTableElement;
  expect([...table.querySelectorAll("tbody tr")].map((it) => it.textContent)).toEqual([
    "Two ribs30 g800 N/mmShow",
    "Your design at the start50 g900 N/mmShow",
  ]);
  expect(container.textContent).toContain("Estimates with 0.5 mm voxels, not results.");
  // Neither the word nor the colour of a result.
  expect(container.textContent).not.toMatch(/\bpass/i);
  expect(container.innerHTML.toLowerCase()).not.toContain("5dae98");
  expect(container.innerHTML).not.toContain("verdigris");

  await click(container, "Show design 2");
  expect(started.at(-1)).toEqual(["show", { point: 2 }]);
  expect(container.textContent).toContain("Two ribs, design 2");
  await say({ method: "work.done", id: 2, kind: "show", ok: true, text: "Showing design 2." });
  expect(started).toHaveLength(2);

  // A value moved on the design before doesn't go with the one that is used.
  await setValue(container.querySelector('input[type="range"]') as HTMLInputElement, "8");
  expect(container.querySelector("#moved")?.textContent).toBe("Thickness");
  await wait(DELAYS.checkMs * 2);
  await say({ method: "work.done", id: started.length, kind: "check", ok: true, text: "Checked." });
  await pressed("Use this design");
  expect(started.at(-1)).toEqual(["use", { point: 2 }]);
  await say({ method: "work.done", id: started.length, kind: "use", ok: true, text: "It is in.", used: true });
  expect(container.querySelector("#moved")?.textContent).toBe("");

  // Once the requirements or a shape changed, its points say nothing any more.
  state.about = "changed";
  await click(container, "Take away Two ribs");
  expect(state.removed).toEqual([1]);
  expect(container.textContent).toContain("changed since, so they say nothing about them any more");
  const buttons = [...container.querySelectorAll("button")].filter((it) => /^(Use this|Show)/.test(it.textContent));
  expect(buttons.length).toBeGreaterThan(1);
  expect(buttons.every((it) => it.disabled)).toBe(true);
});

test("the plot can be used with the keyboard, and compares by another number on request (#79)", async () => {
  const { act } = await import("react");
  const { container, started, say } = await showShapes();
  await pressed("Compare shapes");
  await say({ method: "work.stage", id: 1, kind: "explore", text: "", plot: plotOf });
  for (const point of pointsOf) await say({ method: "work.stage", id: 1, kind: "explore", text: "", point });
  const plot = container.querySelector('svg[role="group"]') as SVGSVGElement;
  const key = (name: string) =>
    act(async () => void plot.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })));
  // While it runs, a design can be read but not built. The lightest is first, and says why it isn't good enough.
  await key("ArrowRight");
  expect(container.textContent).toContain("? Not good enough: stiffness");
  await key("Enter");
  expect(started).toHaveLength(1);
  const explored = { best: [2, 1], shapes: [], about: "as it was" };
  await say({ method: "work.done", id: 1, kind: "explore", ok: true, text: "", explored });
  await key("End");
  expect(container.textContent).toContain("Your design at the start, design 1");
  await key("ArrowLeft");
  await key("Enter");
  expect(started.at(-1)).toEqual(["show", { point: 2 }]);
  await say({ method: "work.done", id: 2, kind: "show", ok: true, text: "" });

  const goal = container.querySelector("select") as HTMLSelectElement;
  await act(async () => {
    goal.value = "3";
    goal.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(started.at(-1)).toEqual([
    "explore",
    { explore: { shapes: [0, 1], trials: 150, minutes: 60, goal: { check: "deflection", index: 3 } } },
  ]);
});

test("asks for shapes in Patina's chat, or only copies the words for Claude Code (#79)", async () => {
  const { AskShapesDialog } = await import("./shapes-panel.tsx");
  const sent: [string, number | undefined][] = [];
  const went: string[] = [];
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  const chat = {
    opened: { session: 1, model: "m", local: true, goes: [], items: [], spent: "" },
    running: false,
    guided: false,
    send: async (text: string, shapes?: number) => void sent.push([text, shapes]),
  };
  const dialog = (more: object = {}, first = { count: 3, wishes: "" }) => (
    <AskShapesDialog
      first={first}
      chat={{ ...chat, ...more }}
      ready
      close={() => went.push("closed")}
      toChat={() => went.push("chat")}
      toClaude={() => went.push("claude")}
      toAgents={(count, wishes) => went.push(`agents ${count} ${wishes}`)}
      agentsWork={false}
    />
  );
  await show(dialog());
  await pressed("Send to Patina's agent");
  expect(sent).toEqual([[expect.stringContaining("Make 3 shapes"), 3]]);
  await pressed("Copy for Claude Code");
  expect(copied).toEqual([sent[0]?.[0] as string]);
  expect(went).toEqual(["chat", "closed", "claude", "closed"]);
  await pressed("One agent for each…");
  expect(went.at(-1)).toBe("agents 3 ");
  // What was typed comes back with the person.
  const { act } = await import("react");
  await act(async () => root?.render(null));
  await act(async () => root?.render(dialog({}, { count: 5, wishes: "No supports" })));
  await pressed("One agent for each…");
  expect(went.at(-1)).toBe("agents 5 No supports");
  for (const [more, why] of [
    [{ opened: undefined }, "choose an AI model there first"],
    [{ guided: true }, "only puts building blocks together"],
    [{ running: true }, "still working"],
  ] as const) {
    await act(async () => root?.render(dialog(more)));
    expect(document.body.textContent).toContain(why);
    const send = [...document.querySelectorAll("button")].find((it) => it.textContent === "Send to Patina's agent");
    expect(send?.disabled).toBe(true);
  }
});

test("starts one agent for each shape only with the ideas that the person settled on (#265)", async () => {
  const { AgentsDialog } = await import("./agents.tsx");
  const suggested: unknown[] = [];
  const started: unknown[] = [];
  let closed = 0;
  let stopped = 0;
  const api: AgentsApi = {
    models: async () => ({
      models: [
        {
          id: "local:",
          provider: "This computer",
          model: "",
          detail: "",
          unavailable: "Ollama isn't running.",
          priced: false,
        },
        { id: "openai:dear", provider: "OpenAI", model: "dear", detail: "US$5", priced: true },
        { id: "anthropic:good", provider: "Anthropic", model: "good", detail: "US$2", priced: true },
      ],
      last: "anthropic:good",
    }),
    suggest: async (asked) => {
      suggested.push(asked);
      return {
        team: 7,
        ideas: [
          { name: "Two ribs", idea: "To the wall." },
          { name: "Box", idea: "Thin walls." },
          { name: "", idea: "" },
        ],
        before: ["Your messages go to Anthropic.", "All agents together may use 1,500,000 tokens."],
        spent: "900 tokens, about $0.01",
      };
    },
    start: async (asked) => {
      started.push(asked);
      return started.length === 1 ? { ok: false as const, problem: "No room." } : { ok: true as const };
    },
    stop: async () => void stopped++,
    onAgents: () => NOTHING,
  };
  await show(
    <AgentsDialog api={api} count={3} wishes="Light" ready close={() => closed++} back={NOTHING} settings={NOTHING} />,
  );
  await wait(1);
  expect(document.querySelectorAll("option")).toHaveLength(2);
  await setValue(document.querySelector('input[inputmode="decimal"]') as HTMLInputElement, "3");
  await pressed("Suggest ideas");
  expect(suggested).toEqual([{ model: "anthropic:good", count: 3, wishes: "Light", maxCostUsd: 3 }]);
  // Nothing has started, and the limits are on screen.
  expect(started).toEqual([]);
  expect(document.body.textContent).toContain("1,500,000 tokens");
  const button = () => [...document.querySelectorAll("button")].find((it) => it.textContent?.startsWith("Start "));
  expect(button()?.disabled).toBe(true);
  await setValue(document.querySelector('[aria-label="Name of shape 2"]') as HTMLInputElement, "My box");
  const { act } = await import("react");
  await act(async () => (document.querySelector('[aria-label="Leave out shape 3"]') as HTMLButtonElement).click());
  await pressed("Start 2 agents");
  expect(document.body.textContent).toContain("No room.");
  expect(closed).toBe(0);
  await pressed("Start 2 agents");
  expect(started[1]).toEqual({
    team: 7,
    ideas: [
      { name: "Two ribs", idea: "To the wall." },
      { name: "My box", idea: "Thin walls." },
    ],
    wishes: "Light",
  });
  expect(closed).toBe(1);
  expect(stopped).toBe(0);
});

test("shows what each agent does, stops one or all, and never calls a shape passed (#265)", async () => {
  const { AgentsAtWork } = await import("./agents.tsx");
  const { useAgents } = await import("../lib/use-agents.ts");
  const stops: (number | undefined)[] = [];
  let say: (state: AgentsState) => void = NOTHING;
  const api: AgentsApi = {
    models: async () => ({ models: [] }),
    suggest: async () => ({ problem: "" }),
    start: async () => ({ ok: true as const }),
    stop: async (agent) => void stops.push(agent),
    onAgents: (listener) => {
      say = listener;
      return NOTHING;
    },
  };
  // biome-ignore lint/correctness/noComponentHookFactories: React may only load once happy-dom has given it a document.
  function Agents() {
    const agents = useAgents(api, 0);
    return (
      <>
        <output>{agents.kept}</output>
        <AgentsAtWork agents={agents} />
      </>
    );
  }
  const container = await show(<Agents />);
  expect(container.textContent).toBe("");
  const { act } = await import("react");
  const step = { title: "Check the part", status: "running" as const };
  const ribs = { id: 1, name: "Two ribs", idea: "To the wall.", status: "working" as const, steps: [step] };
  const box = { id: 2, name: "Box", idea: "Thin walls.", status: "kept" as const, steps: [], shape: 4 };
  await act(async () =>
    say({
      running: true,
      spent: "900 tokens",
      agents: [{ ...ribs, doing: "Waiting for another agent's build…" }, box],
    }),
  );
  expect(container.textContent).toContain("Working: Waiting for another agent's build…");
  expect(container.textContent).toContain("Kept a shape");
  expect(container.querySelector("output")?.textContent).toBe("0,4");
  expect(container.innerHTML).not.toContain("verdigris");
  expect(container.textContent?.toLowerCase()).not.toContain("passed");
  await act(async () => (container.querySelector('[aria-label="Stop Two ribs"]') as HTMLButtonElement).click());
  expect(container.querySelector('[aria-label="Stop Box"]')).toBeNull();
  await pressed("Stop all");
  expect(stops).toEqual([1, undefined]);
  const ended = { ...ribs, status: "stopped" as const, message: "Stopped, as you asked." };
  await act(async () => say({ running: false, spent: "950 tokens", agents: [ended, box] }));
  expect(container.textContent).toContain("Two ribs: Stopped, as you asked.");
  await act(async () => (container.querySelector('[aria-label="Close this list"]') as HTMLButtonElement).click());
  expect(container.querySelector("section")).toBeNull();
});

test("the part's own window shows only the part, follows a new build, and remembers the grid (#276)", async () => {
  localStorage.clear();
  const shown: string[] = [];
  mock.module("@/lib/scene.ts", () => ({
    PartScene: {
      create: async () => ({
        canvas: document.createElement("canvas"),
        setPart: () => shown.push("part"),
        setGrid: (it: boolean) => shown.push(`grid ${it}`),
        setPatina: NOTHING,
        setColours: NOTHING,
        setCut: NOTHING,
        mark: NOTHING,
        stop: NOTHING,
      }),
    },
  }));
  const { act } = await import("react");
  const { PartWindow } = await import("./part-window.tsx");
  const started = { kind: "started", generation: 1, project: "/parts/bracket", restarts: 0 } as const;
  let hear: (event: CoreEvent) => void = NOTHING;
  const tell = (message: object) =>
    hear({ kind: "line", generation: 1, line: JSON.stringify({ jsonrpc: "2.0", ...message }) });
  const view = (key?: string): ProjectView => ({
    waiting: 2,
    notes: [],
    requirements: [],
    versions: [],
    guide: [],
    ...(key ? { part: { key, label: `Build ${key}`, voxelSizeMm: 0.5 } } : {}),
  });
  const triangle = new Uint8Array(new Float32Array([0, 0, 0, 60, 0, 0, 60, 40, 10]).buffer);
  let built = false;
  const asked: string[] = [];
  const answers: Record<string, () => object> = {
    "project.view": () => view(),
    "part.mesh": () =>
      built
        ? {
            id: "1",
            chunks: 1,
            triangles: 1,
            fullTriangles: 1,
            min: [0, 0, 0],
            max: [60, 40, 10],
            stress: [],
          }
        : { problem: "No part has been built yet. Build it first." },
    "part.chunk": () => ({ data: btoa(String.fromCharCode(...triangle)) }),
  };
  const bridge: Bridge = {
    listen: async (listener) => {
      hear = listener;
      return NOTHING;
    },
    send: async (_generation, line) => {
      const { id, method } = JSON.parse(line);
      asked.push(method);
      const result =
        method === "hello"
          ? { version: APP_PROTOCOL_VERSION, project: started.project, name: "bracket" }
          : answers[method]?.();
      queueMicrotask(() => tell({ id, result: result ?? {} }));
    },
  };
  const container = await show(<PartWindow bridge={bridge} status={async () => started} restart={async () => {}} />);
  await act(() => wait(30));
  expect(container.textContent).toContain("The part will appear here");
  built = true;
  await act(async () => tell({ method: "project.changed", params: view("one") }));
  await act(() => wait(30));
  expect(container.textContent).toContain("Build one");
  expect(container.textContent).toContain("60.0 × 40.0 × 10.0 mm · 10 mm grid");
  expect(shown.slice(0, 2)).toEqual(["grid true", "part"]);
  await act(async () => tell({ method: "project.changed", params: view("two") }));
  await act(() => wait(30));
  expect(container.textContent).toContain("Build two");
  expect(shown.filter((it) => it === "part").length).toBe(2);
  // Two changes wait, and nothing here offers to approve, check or save.
  expect(labels(container).join(" ")).not.toMatch(/approve|review|check|save/i);
  expect(asked.filter((it) => !/^(hello|project|part)/.test(it))).toEqual([]);

  await click(container, "Hide the grid and the origin");
  expect(shown.at(-1)).toBe("grid false");
  expect(container.textContent).not.toContain("mm grid");
  expect(localStorage.getItem("patina.grid")).toBe("false");
  localStorage.clear();
});
