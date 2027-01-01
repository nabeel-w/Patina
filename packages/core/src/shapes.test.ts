import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { PassThrough } from "node:stream";
import { memorySecrets } from "@patina/agent";
import { UsageError } from "./build.ts";
import { listConcepts } from "./concepts.ts";
import { projectCore } from "./mcp.ts";
import { ideaFrom, parseShapes, runShapes, type ShapesDeps } from "./shapes.ts";
import { makeProject, maker, passing } from "./test-agents.ts";

let project: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-shapes-"));
  await makeProject(project);
});
afterEach(() => rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const MODEL = ["--provider", "anthropic", "--model", "claude-sonnet-5-6"];

/** A person who types a line each time they are asked, and "early" before anything is asked. */
function terminal(typed: string[], more: Partial<ShapesDeps> = {}, early = "") {
  const out: string[] = [];
  const made = maker();
  const deps: ShapesDeps = {
    write: (text) => void out.push(text),
    open: () => {
      const input = new PassThrough();
      const lines = createInterface({ input });
      const left = [...typed];
      lines.prompt = () => {
        const next = left.shift();
        setTimeout(() => (next === undefined ? input.end() : input.write(`${next}\n`)));
      };
      input.write(early);
      return lines;
    },
    interactive: true,
    secrets: () => memorySecrets(),
    model: async () => ({ model: made.model }),
    core: (folder) => projectCore(folder, passing()),
    sandbox: async () => undefined,
    ...more,
  };
  return { deps, requests: made.requests, text: () => out.join("") };
}

describe("patina shapes", () => {
  test("reads its options, with the same rules for the model as patina chat", () => {
    expect(parseShapes([...MODEL, "--project", project, "--max-cost", "2", "--wish", "Light"])).toMatchObject({
      provider: "anthropic",
      count: 3,
      maxCostUsd: 2,
      wishes: "Light",
      ideas: [],
    });
    expect(parseShapes([...MODEL, "--idea", "A: b", "--idea", "C: d"])).toMatchObject({ count: 2 });
    for (const wrong of [
      [],
      ["--model", "x", "--count", "1"],
      ["--model", "x", "--count", "6"],
      ["--model", "x", "--count", "2.5"],
      ["--model", "x", "--idea", "only one"],
      ["--model", "x", "--count", "2", "--idea", "a", "--idea", "b"],
      ["--model", "x", "--max-cost", "3"],
      ["--provider", "claude", "--model", "x"],
      ["--model", "x", "--project", join(project, "nowhere")],
      ["--model", "x", "extra"],
    ])
      expect(() => parseShapes(wrong)).toThrow(UsageError);
  });

  test("an idea is a name and how it works", () => {
    expect(ideaFrom(" Two ribs:  they carry\nit ")).toEqual({ name: "Two ribs", idea: "they carry it" });
    expect(ideaFrom("a box with very thin walls")).toEqual({
      name: "a box with very",
      idea: "a box with very thin walls",
    });
  });

  test("says where things go, lets the person change an idea, and starts when they say so", async () => {
    const { deps, text } = terminal(["2", "My box: as I like it", "maybe", "y"]);
    expect(await runShapes([...MODEL, "--project", project], deps)).toBe(0);
    expect(text()).toContain("go to Anthropic, under your own account");
    expect(text()).toContain("2. My box: as I like it");
    expect(text()).toContain("My box  … Check the part");
    expect(text()).toContain("None of these is a result.");
    expect((await listConcepts(project)).map((it) => it.name).sort()).toEqual(["Lattice", "My box", "Two ribs"]);
  });

  test("starts nothing when the person leaves, or when there is nobody", async () => {
    for (const typed of [["n"], []]) {
      const { deps, text, requests } = terminal(typed);
      expect(await runShapes([...MODEL, "--project", project], deps)).toBe(1);
      expect(text()).toContain("Nothing was started.");
      expect(requests).toHaveLength(1);
    }
    const { deps, requests } = terminal(["y"], { interactive: false });
    expect(await runShapes([...MODEL, "--project", project, "--idea", "A: b", "--idea", "C: d"], deps)).toBe(1);
    expect(requests).toHaveLength(0);
  });

  test("a yes that was typed before the ideas were shown starts nothing", async () => {
    const { deps, text, requests } = terminal(["n"], {}, "y\ny\n");
    expect(await runShapes([...MODEL, "--project", project], deps)).toBe(1);
    expect(text()).toContain("Nothing was started.");
    expect(requests).toHaveLength(1);
  });

  test("asks no model for ideas that the person gave", async () => {
    const { deps, requests } = terminal(["y"]);
    expect(await runShapes([...MODEL, "--project", project, "--idea", "A: b", "--idea", "C: d"], deps)).toBe(0);
    expect(requests.every((it) => it.tools.length > 0)).toBe(true);
  });
});
