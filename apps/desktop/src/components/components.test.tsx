import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectView } from "@patina/app-protocol";
import { Button, ResultBadge } from "@patina/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { rustTarget } from "../../scripts/sidecar.ts";
import { RequirementsPanel } from "./requirements-panel.tsx";
import { VersionsPanel } from "./versions-panel.tsx";
import { Workbench } from "./workbench.tsx";

test("a result badge has an icon, a word and a colour", () => {
  for (const [mark, label, word, colour] of [
    ["pass", "✓ Pass", "Pass", "text-verdigris"],
    ["fail", "✕ Fail", "Fail", "text-crimson"],
    ["doubt", "? Inconclusive", "Inconclusive", "text-amber"],
    ["none", "– Not checked", "Not checked", "text-ash"],
  ] as const) {
    const html = renderToStaticMarkup(<ResultBadge mark={mark} label={label} />);
    expect(html).toContain("<svg");
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain(`<span>${word}</span>`);
    expect(html).toContain(colour);
    expect(html).not.toContain("✓");
  }
});

const VIEW: ProjectView = {
  waiting: 1,
  guide: [],
  notes: [{ mark: "doubt", text: "? Out of date. Changed since the latest check: requirements.yaml." }],
  requirements: [
    {
      mark: "fail",
      label: "✕ Fail",
      text: "mass: 34 g, at most 30 g",
      short: { name: "Mass", value: "34 g", limit: "at most 30 g" },
      detail: "Make it lighter.",
      facts: { method: "Volume × density", voxelSizeMm: 0.25, source: "Shelf limit" },
    },
    { mark: "pass", label: "✓ Pass", text: "size: 60 × 40 × 5 mm", facts: { method: "Bounds", voxelSizeMm: 0.25 } },
    { mark: "none", label: "– No check", text: "Two screw holes (look at it yourself)" },
  ],
  versions: [
    { mark: "pass", label: "✓ Pass", text: "v2 · all pass", version: 2 },
    { mark: "none", label: "", text: 'and 3 older. "patina versions" lists them.' },
  ],
};

test("the requirements show each result with its method, voxel size and source, in the core's words", () => {
  const html = renderToStaticMarkup(<RequirementsPanel view={VIEW} />);
  expect(html).toContain("Out of date.");
  expect(html).toContain("Mass");
  expect(html).toContain("at most 30 g");
  // The exact words stay behind the row, for whoever wants them.
  expect(html).toContain("mass: 34 g, at most 30 g");
  expect(html).toContain("Make it lighter.");
  expect(html).toContain("Volume × density");
  expect(html).toContain("0.25 mm");
  expect(html).toContain("Shelf limit");
  expect(html).toContain("Not given in requirements.yaml");
});

test("a version that can be opened is a button, and a note isn't", () => {
  const html = renderToStaticMarkup(<VersionsPanel versions={VIEW.versions} open={() => {}} />);
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).toContain("v2");
  expect(html).toContain("and 3 older.");
  expect(renderToStaticMarkup(<VersionsPanel versions={[]} open={() => {}} />)).toContain("No versions yet.");
});

test("only a version that passed has the patina, and it still says so in words", () => {
  const of = (mark: "pass" | "none", label: string) =>
    renderToStaticMarkup(
      <VersionsPanel
        versions={[{ mark, label, text: "v1", version: 1 }]}
        pictures={new Map([[1, "AAAA"]])}
        open={() => {}}
      />,
    );
  expect(of("pass", "✓ Passed")).toContain("bg-verdigris");
  expect(of("pass", "✓ Passed")).toContain("Passed");
  expect(of("none", "– Not passed")).not.toContain("bg-verdigris");
  expect(of("none", "– Not passed")).toContain("Not passed");
});

test("the window's logo is the project's own", () => {
  const read = (path: string) => readFileSync(join(import.meta.dir, "../../../..", path), "utf8");
  expect(read("apps/desktop/public/logo.svg")).toBe(read("docs/assets/logo.svg"));
});

test("a button is a button, not a form's submit, unless it says so", () => {
  expect(renderToStaticMarkup(<Button>Go</Button>)).toContain('type="button"');
  expect(renderToStaticMarkup(<Button type="submit">Go</Button>)).toContain('type="submit"');
});

test("outside Patina's window the page says so, and asks nothing of a core", () => {
  expect(renderToStaticMarkup(<Workbench />)).toContain("Open it with the Patina app");
});

test("the sidecar is named for the platform as Tauri expects", () => {
  expect(rustTarget("darwin", "arm64")).toBe("aarch64-apple-darwin");
  expect(rustTarget("linux", "x64")).toBe("x86_64-unknown-linux-gnu");
  expect(rustTarget("win32", "x64")).toBe("x86_64-pc-windows-msvc");
  expect(() => rustTarget("freebsd", "x64")).toThrow("isn't built for");
  expect(() => rustTarget("linux", "ia32")).toThrow("isn't built for");
});

test("without requirements, the panel says what they are and what to do, as separate sentences", () => {
  const empty = { ...VIEW, requirements: [] };
  const html = (waiting: number) => renderToStaticMarkup(<RequirementsPanel view={{ ...empty, waiting }} />);
  expect(html(0)).toContain("how much load it holds. Describe the part");
  expect(html(1)).toContain("how much load it holds. Read what waits");
});
