// The panels in a document, clicked as a person would. happy-dom stands in for the window's web view, only in this file.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type {
  Choice,
  Decided,
  RequirementsFile,
  ReviewList,
  ReviewLook,
  SettingsView,
  Slider,
  WorkKind,
} from "@patina/app-protocol";
import type { Root } from "react-dom/client";
import type { WorkNotice } from "../lib/session.ts";
import type { TerminalBridge, TerminalEvent } from "../lib/terminal.ts";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

let root: Root | undefined;
afterEach(async () => {
  const { act } = await import("react");
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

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
  const button = [...container.querySelectorAll("button")].find((it) => it.textContent === label);
  if (!button) throw new Error(`No button "${label}" in: ${container.textContent}`);
  await act(async () => button.click());
  await act(async () => new Promise((done) => setTimeout(done, 5)));
}

const steps: ReviewList = {
  steps: [
    { id: 0, title: "Change 1 of 2" },
    { id: 1, title: "Proposal 2 of 2" },
  ],
  afterApproval: "",
};

test("the review goes through each step, and a step with nothing to decide can still be skipped", async () => {
  const { ReviewPanel } = await import("./review-panel.tsx");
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
  const container = await show(<ReviewPanel waiting={2} api={api} />);
  expect(container.textContent).not.toContain("Approve");
  await click(container, "Start review");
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
  expect(container.textContent).not.toContain("Approve");
});

test("Approve is offered only where the core says which change it is for, and goes to the window's own shell", async () => {
  const { ReviewPanel } = await import("./review-panel.tsx");
  const hash = "a".repeat(64);
  const looks: Record<number, ReviewLook> = {
    0: { text: "mass: at most 25 g", choices: ["reject", "skip"], approve: { target: "proposal-1", textHash: hash } },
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
  const container = await show(<ReviewPanel waiting={2} api={api} />);
  await click(container, "Start review");
  expect(container.textContent).toContain("Approving is done only here");
  // A refusal says why and leaves the step where it is.
  await click(container, "Approve");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("changed after it was shown");
  expect(container.textContent).toContain("mass: at most 25 g");
  refuse = false;
  await click(container, "Approve");
  expect(approved).toEqual([
    ["proposal-1", hash],
    ["proposal-1", hash],
  ]);
  expect(container.textContent).toContain("✓ Approved. requirements.yaml was updated. Check the part again.");
  // A proposal for an older file can't be approved, so there is no button.
  expect(container.textContent).toContain("Outdated.");
  expect([...container.querySelectorAll("button")].map((it) => it.textContent)).not.toContain("Approve");
});

test("a review that can't start, or a step that can't be shown, says why and can be skipped", async () => {
  const { ReviewPanel } = await import("./review-panel.tsx");
  const failing = {
    list: async (): Promise<ReviewList> => {
      throw new Error("Patina's core isn't ready.");
    },
    look: async () => ({ text: "", choices: [] }) as ReviewLook,
    decide: async () => ({ message: "", failed: false, approved: false }),
  };
  const first = await show(<ReviewPanel waiting={1} api={failing} />);
  await click(first, "Start review");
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
  const second = await show(<ReviewPanel waiting={1} api={lookFails} />);
  await click(second, "Start review");
  expect(second.querySelector('[role="alert"]')?.textContent).toBe("The proposal can't be read.");
  await click(second, "Skip");
  const alert = second.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe("Couldn't reject it.");
  expect(alert?.className).toContain("text-crimson");
});

test("nothing can be decided while the core is starting again", async () => {
  const { ReviewPanel } = await import("./review-panel.tsx");
  const api = { list: async () => steps, look: async () => ({ text: "", choices: [] }), decide: async () => ({}) };
  const container = await show(<ReviewPanel waiting={1} api={api as never} ready={false} />);
  const start = [...container.querySelectorAll("button")].find((it) => it.textContent === "Start review");
  expect(start?.disabled).toBe(true);
});

test("an edit is proposed with its reason, and a refusal says what is wrong", async () => {
  const { RequirementsPanel } = await import("./requirements-panel.tsx");
  const file: RequirementsFile = { text: "requirements: []\n", exists: true, approved: false };
  const proposed: [string, string][] = [];
  let answer: { ok: true } | { ok: false; problem: string } = { ok: false, problem: "requirements.yaml:1:1: No." };
  const propose = async (text: string, reason: string) => {
    proposed.push([text, reason]);
    return answer;
  };
  const view = { waiting: 0, notes: [], requirements: [], versions: [] };
  const container = await show(<RequirementsPanel view={view} readFile={async () => file} propose={propose} />);
  await click(container, "Edit limits");
  const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
  expect(document.activeElement).toBe(textarea);
  expect(container.textContent).toContain("which you haven't approved");
  const propose_ = [...container.querySelectorAll("button")].find((it) => it.textContent === "Propose this change");
  expect(propose_?.disabled).toBe(true);

  const { act } = await import("react");
  const type = async (element: HTMLTextAreaElement | HTMLInputElement, text: string) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set;
    await act(async () => {
      setter?.call(element, text);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await type(textarea, "requirements:\n  - { check: mass, max: 25, unit: g }\n");
  await type(container.querySelector("input") as HTMLInputElement, "Lighter");
  await click(container, "Propose this change");
  expect(proposed).toEqual([["requirements:\n  - { check: mass, max: 25, unit: g }\n", "Lighter"]]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("requirements.yaml:1:1: No.");

  answer = { ok: true };
  await click(container, "Propose this change");
  expect(container.querySelector("textarea")).toBeNull();
  expect(container.textContent).toContain("Your change waits in the review.");
});

test("a result with places offers to show where, and passes on the worst first", async () => {
  const { RequirementsPanel } = await import("./requirements-panel.tsx");
  const shown: [string, number[]][] = [];
  const view = {
    waiting: 0,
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
      readFile={async () => ({ text: "", exists: false, approved: false })}
      propose={async () => ({ ok: true })}
      show={(row, places) => void shown.push([row.text, places.map((it) => it.atMm[0])])}
    />,
  );
  const buttons = [...container.querySelectorAll("button")].filter((it) => it.textContent?.startsWith("Show where"));
  expect(buttons).toHaveLength(1);
  expect(buttons[0]?.textContent).toBe("Show where on the part (2 places)");
  await click(container, "Show where on the part (2 places)");
  expect(shown).toEqual([["min_wall: 0.5 mm, at least 1.5 mm", [1, 4]]]);
});

/** Types into a field, or moves a slider, as a person would. */
async function setValue(element: HTMLInputElement, text: string) {
  const { act } = await import("react");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set;
  await act(async () => {
    setter?.call(element, text);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const wait = async (ms: number) => {
  const { act } = await import("react");
  await act(async () => new Promise((done) => setTimeout(done, ms)));
};

function parametersApi(sliders: Slider[] | { problem: string }) {
  const started: [WorkKind, Record<string, number>, string | undefined][] = [];
  let listener: ((notice: WorkNotice) => void) | undefined;
  const api = {
    read: async () => ("problem" in sliders ? sliders : { sliders, voxelSizeMm: 1 }),
    start: async (kind: WorkKind, values: Record<string, number>, note?: string) => {
      started.push([kind, values, note]);
      return { id: started.length };
    },
    onWork: (it: (notice: WorkNotice) => void) => {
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
  return { api, started, say };
}

const SLIDERS: Slider[] = [
  { name: "Thickness", label: "Plate thickness", unit: "mm", min: 2, max: 20, default: 5, value: 6, saved: 6 },
  { name: "Holes", label: "Holes", default: 4, value: 4, saved: 4 },
];
const DELAYS = { previewMs: 5, checkMs: 30 };

test("without a build there are no sliders, and the panel says why", async () => {
  const { ParametersPanel } = await import("./parameters-panel.tsx");
  const { api, started, say } = parametersApi({
    problem: "Build the part once, and its parameters will show here as sliders.",
  });
  let builds = 0;
  const container = await show(<ParametersPanel api={api} ready changed="" built={() => builds++} delays={DELAYS} />);
  expect(container.textContent).toContain("Build the part once");
  // The example bracket, on a first run, is built and checked from here (#59).
  await click(container, "Build and check the part");
  expect(started).toEqual([["check", {}, undefined]]);
  expect(container.textContent).toContain("Checking…");
  await say({ method: "work.done", id: 1, kind: "check", ok: false, problem: "The model didn't compile." });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("The model didn't compile.");
  expect(builds).toBe(1);
});

test("the settings list subscriptions, then keys, then local models, and run each account step in a terminal", async () => {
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
  const container = await show(<SettingsPanel api={api} terminal={terminal} ready close={() => {}} />);
  const text = container.textContent ?? "";
  expect(text.indexOf("Subscriptions")).toBeLessThan(text.indexOf("API keys"));
  expect(text.indexOf("API keys")).toBeLessThan(text.indexOf("Local models"));
  expect(text).toContain("Connected to this project");
  expect(text).toContain("Ollama isn't running at http://localhost:11434");
  expect((container.querySelector("#default-voxel") as HTMLInputElement).value).toBe("0.4");
  expect((container.querySelector("#default-time") as HTMLInputElement).placeholder).toBe("120");

  // Each step runs Patina's own command in a terminal, where a key is typed: the page never holds one.
  // xterm.js loads before each step starts, which can take a while, so each is waited for before the next.
  const started = async (count: number) => {
    for (let tries = 0; opened.length < count && tries < 400; tries++) await wait(10);
  };
  await click(container, "Disconnect");
  await started(1);
  await click(container, "Add a key");
  await started(2);
  await click(container, "Sign in");
  await started(3);
  expect(opened).toEqual(["claude-disconnect", "keys-set:openai", "chatgpt-sign-in"]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("No terminal in this test.");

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
  const container = await show(<SettingsPanel api={api} terminal={terminal} ready close={() => {}} />);
  expect(container.textContent).toContain("couldn't read this computer's keychain");
  expect(container.textContent).toContain("Not installed.");
  expect(container.textContent).toContain("with qwen3:4b");
  const save = [...container.querySelectorAll("button")].find((it) => it.textContent === "Save the defaults");
  expect(save?.disabled).toBe(true);
});

test("moving a slider builds roughly, checks once it settles, and shows what the core said", async () => {
  const { ParametersPanel } = await import("./parameters-panel.tsx");
  const { api, started, say } = parametersApi(SLIDERS);
  let builds = 0;
  const container = await show(<ParametersPanel api={api} ready changed="" built={() => builds++} delays={DELAYS} />);
  const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
  expect(slider.min).toBe("2");
  expect(slider.max).toBe("20");
  expect(slider.step).toBe("0.1");
  // Without limits from the model, the value can only be typed.
  expect(container.textContent).toContain("The model gives no limits for this one, so type a value.");

  await setValue(slider, "7");
  await setValue(slider, "8");
  await wait(15);
  expect(started).toEqual([["preview", { Thickness: 8, Holes: 4 }, undefined]]);
  expect(container.textContent).toContain("Unsaved, was 6 mm");

  await say({ method: "work.stage", id: 1, kind: "preview", text: "Building, with 1 mm voxels…" });
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Building, with 1 mm voxels…");
  await wait(40);
  expect(started[1]).toEqual(["check", { Thickness: 8, Holes: 4 }, undefined]);

  // Word about older work is dropped.
  await say({
    method: "work.done",
    id: 1,
    kind: "preview",
    ok: false,
    problem: "Stopped, because newer work started.",
  });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await say({ method: "work.done", id: 2, kind: "check", ok: true, text: "All 1 requirement passed." });
  expect(container.querySelector('[role="status"]')?.textContent).toBe("All 1 requirement passed.");
  expect(builds).toBe(1);
});

test("a typed value is held to the model's ends, and a value can be reset", async () => {
  const { ParametersPanel } = await import("./parameters-panel.tsx");
  const { api, started, say } = parametersApi(SLIDERS);
  const container = await show(<ParametersPanel api={api} ready changed="" built={() => {}} delays={DELAYS} />);
  const typed = container.querySelector('input[aria-label="Plate thickness, typed"]') as HTMLInputElement;
  const { act } = await import("react");
  await setValue(typed, "99");
  await act(async () => typed.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await wait(40);
  expect(started[0]).toEqual(["preview", { Thickness: 20, Holes: 4 }, undefined]);
  expect(typed.value).toBe("20");

  await setValue(typed, "thick");
  await act(async () => typed.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(typed.value).toBe("20");

  await click(container, "Reset to 5 mm");
  await wait(40);
  expect(started.at(-1)?.[1]).toEqual({ Thickness: 5, Holes: 4 });
  await say({
    method: "work.done",
    id: started.length,
    kind: "check",
    ok: false,
    problem: "Approve requirements.yaml first.",
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Approve requirements.yaml first.");
});

test("saving sends the values and the note, and nothing can move until it is done", async () => {
  const { ParametersPanel } = await import("./parameters-panel.tsx");
  const { api, started, say } = parametersApi(SLIDERS);
  const container = await show(<ParametersPanel api={api} ready changed="" built={() => {}} delays={DELAYS} />);
  await setValue(container.querySelector("#version-note") as HTMLInputElement, "thicker");
  await click(container, "Save as a version");
  expect(started).toEqual([["save", { Thickness: 6, Holes: 4 }, "thicker"]]);
  const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
  expect(slider.disabled).toBe(true);
  await say({ method: "work.done", id: 1, kind: "save", ok: true, text: "Saved version 3. It passed." });
  expect(slider.disabled).toBe(false);
  expect(container.textContent).toContain("Saved version 3. It passed.");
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
    <VersionsPanel
      versions={rows}
      open={async () => ({ title: "", text: "" })}
      compare={(a, b) => compared.push([a, b])}
    />,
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
    <TerminalPanel kind="chat" bridge={bridge} intro="" startLabel="Start" ready ended={(code) => ended.push(code)} />,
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
