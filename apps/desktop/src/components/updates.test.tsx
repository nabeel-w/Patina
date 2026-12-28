// Updates (#65), clicked as a person would. happy-dom stands in for the window's web view, only in this file.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";
import { type Answers, type Offer, type UpdatesApi, useUpdates } from "../lib/updates.ts";
import { UpdateBar, UpdatesPanel } from "./updates.tsx";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

let root: Root | undefined;
afterEach(async () => {
  const { act } = await import("react");
  await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const settle = async () => {
  const { act } = await import("react");
  await act(async () => new Promise((done) => setTimeout(done, 5)));
};

const OFFER: Offer = {
  version: "0.3.0",
  current: "0.1.0",
  notes: "### Added\n\n- [Sliders](docs/x.md) for `cell` (#2)",
  results: [
    { version: "0.3.0", text: "- `mass` is lower (#3)" },
    { version: "0.2.0", text: "- `min_wall` is stricter (#1)" },
  ],
  installs: true,
};

function Both({ api, answers }: { api: UpdatesApi; answers: Answers }) {
  const updates = useUpdates(api, answers);
  return (
    <>
      <UpdateBar updates={updates} />
      <UpdatesPanel updates={updates} />
    </>
  );
}

/** The window's bar and its settings, with a stand-in for the shell. */
async function show(options: Partial<UpdatesApi> & { answer?: boolean | null }) {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const calls: string[] = [];
  let answer = options.answer ?? null;
  const answers = {
    get: () => answer,
    set: (yes: boolean) => {
      answer = yes;
    },
  };
  const api: UpdatesApi = {
    version: options.version ?? (async () => "0.1.0"),
    check: async () => {
      calls.push("check");
      return options.check ? options.check() : OFFER;
    },
    install: async (version) => {
      calls.push(`install ${version}`);
      return options.install ? options.install(version) : new Promise(() => undefined);
    },
    listen: options.listen ?? (async () => () => undefined),
  };
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<Both api={api} answers={answers} />));
  await settle();
  const button = (label: string) => [...container.querySelectorAll("button")].find((it) => it.textContent === label);
  return {
    calls,
    answer: () => answer,
    text: () => container.textContent ?? "",
    button,
    click: async (label: string) => {
      const it = button(label);
      if (!it) throw new Error(`No button "${label}" in: ${container.textContent}`);
      await act(async () => it.click());
      await settle();
    },
  };
}

test("Patina asks before it looks, and looks only after a yes", async () => {
  const no = await show({});
  expect(no.text()).toContain("May Patina look for a new version each time it starts?");
  expect(no.calls).toEqual([]);
  await no.click("No");
  expect(no.answer()).toBe(false);
  expect(no.text()).not.toContain("May Patina look");
  expect(no.calls).toEqual([]);

  const yes = await show({});
  await yes.click("Yes, look");
  expect(yes.answer()).toBe(true);
  expect(yes.calls).toEqual(["check"]);
});

test("an update shows every change to check results since this copy, and installs only when asked", async () => {
  const window = await show({ answer: true });
  const text = window.text();
  expect(text).toContain("Patina 0.3.0 is available. You have 0.1.0.");
  expect(text).toContain("Some checks give different results from version 0.1.0.");
  expect(text).toContain("mass is lower");
  expect(text).toContain("min_wall is stricter");
  // The changes to results come before everything else that is new.
  expect(text.indexOf("min_wall")).toBeLessThan(text.indexOf("Sliders for cell"));
  expect(window.calls).toEqual(["check"]);
  await window.click("Install and restart");
  expect(window.calls).toEqual(["check", "install 0.3.0"]);
  expect(window.text()).toContain("Downloading Patina 0.3.0…");
});

test("it says when no result changes, and when the release doesn't tell", async () => {
  const none = await show({ answer: true, check: async () => ({ ...OFFER, results: [] }) });
  expect(none.text()).toContain("No check gives different results from version 0.1.0.");
  const unknown = await show({ answer: true, check: async () => ({ ...OFFER, results: null }) });
  expect(unknown.text()).toContain("doesn't say whether any check gives different results");
});

test("a refused download changes nothing, says why, and can be tried again", async () => {
  const window = await show({
    answer: true,
    install: async () => {
      throw "Nothing was installed. The download isn't signed by Patina's maintainer as version 0.3.0.";
    },
  });
  await window.click("Install and restart");
  expect(window.text()).toContain("isn't signed by Patina's maintainer");
  expect(window.button("Install and restart")).toBeDefined();
  await window.click("Not now");
  expect(window.text()).not.toContain("is available. You have");
});

test("on Linux, Patina saves the package and gives the command, safely quoted", async () => {
  const window = await show({
    answer: true,
    check: async () => ({ ...OFFER, installs: false }),
    install: async () => "/home/it's/patina-cad-0.3.0-linux-x64.deb",
  });
  await window.click("Download");
  expect(window.text()).toContain("sudo apt install '/home/it'\\''s/patina-cad-0.3.0-linux-x64.deb'");
});

test("being offline is silent at the start, and said when the person asked", async () => {
  const check = async () => {
    throw "Patina couldn't look for updates.";
  };
  const window = await show({ answer: true, check });
  expect(window.calls).toEqual(["check"]);
  expect(window.text()).not.toContain("couldn't look");
  await window.click("Look for updates now");
  expect(window.text()).toContain("Patina couldn't look for updates.");
});

test("a copy from source never asks and never looks", async () => {
  const window = await show({ answer: true, version: async () => "0.0.0" });
  expect(window.calls).toEqual([]);
  expect(window.text()).toContain("built from source");
  expect(window.text()).not.toContain("May Patina look");
});

test("a copy that is the newest says so only when asked", async () => {
  const window = await show({ answer: true, check: async () => null });
  expect(window.text()).not.toContain("newest version");
  await window.click("Look for updates now");
  expect(window.text()).toContain("This is the newest version.");
});
