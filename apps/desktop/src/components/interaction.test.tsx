// The panels in a document, clicked as a person would. happy-dom stands in for the window's web view, only in this file.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Choice, Decided, RequirementsFile, ReviewList, ReviewLook } from "@patina/app-protocol";
import type { Root } from "react-dom/client";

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
