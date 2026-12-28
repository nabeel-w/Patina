// The guided mode's pieces with the real core and worker, so that the C# it writes for each block really builds (#68).
// Building needs the sandbox, so this runs only on macOS. It needs "bun run build" first. See "test" in scripts/dev.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type Model, type Reply, SessionStore } from "@patina/agent";
import { GUIDED_EXAMPLE } from "@patina/mcp";
import { hashText, RequirementsStore } from "@patina/requirements";
import { projectCore } from "./mcp.ts";

let folder: string;

const REQUIREMENTS = `requirements:
  - { check: size, max: [60, 40, 50], unit: mm }
  - { check: single_body }
  - { check: through_holes, count: 2, min: 4.9, max: 5.1, unit: mm }
  - { check: min_wall, min: 2, unit: mm, region: seat }
not_covered: []
`;

/** A new project with these requirements, as the user would approve them in the desktop app. */
async function newProject(name: string, requirements: string) {
  const project = join(folder, name);
  await mkdir(project);
  await writeFile(join(project, "requirements.yaml"), requirements);
  await new RequirementsStore(project).approveAsIs({ approvedBy: "user", shownTextHash: hashText(requirements) });
  return project;
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-guided-e2e-"));
});

afterAll(() => rm(folder, { recursive: true, force: true }));

const calls: [string, Record<string, unknown>][] = [
  ["put_plate", { name: "base", from: [0, 0, 0], to: [60, 40, 5], cornerRadius: 3 }],
  ["put_plate", { name: "wall", from: [0, 0, 0], to: [5, 40, 40], region: "back", face: "-x" }],
  [
    "put_rib",
    {
      name: "rib",
      at: [5, 20, 5],
      first: "+x",
      firstLength: 15,
      second: "+z",
      secondLength: 30,
      thickness: 4,
      region: "slope",
    },
  ],
  ["put_post", { name: "peg", at: [50, 20, 5], along: "+z", diameter: 8, length: 6, region: "seat" }],
  ["put_lattice", { name: "light", from: [22, 2, 4], to: [38, 18, 20], cell: 8, beam: 2 }],
  [
    "put_gyroid",
    { name: "light_too", from: [22, 21, 4], to: [38, 39, 20], cell: 8, wall: 1.5, region: "top", face: "+z" },
  ],
  ["put_cut", { name: "slot", from: [-1, 18, 38], to: [6, 22, 41] }],
  ["put_hole", { name: "a", at: [0, 10, 25], along: "+x", diameter: 5, length: 5, round: true, region: "screws" }],
  ["put_hole", { name: "b", at: [0, 30, 25], along: "+x", diameter: 5, length: 5, round: true, region: "screws" }],
  ["check", { voxelSizeMm: 0.25 }],
];

/** Runs these calls through the loop, as if a model had made them, and returns why it stopped and the last reply. */
async function run(project: string, calls: [string, Record<string, unknown>][]) {
  const usage = { inputTokens: 1, outputTokens: 1 };
  const replies = calls.map(
    ([name, input], index): Reply => ({ text: "", toolCalls: [{ id: `${index}`, name, input }], usage }),
  );
  const model: Model = {
    name: "stand-in",
    generate: async () => replies.shift() ?? { text: "Done.", toolCalls: [], usage },
  };
  const store = new SessionStore(project);
  const agent = await Agent.start({ project, core: projectCore(project), model, store, guided: true });
  try {
    const stop = await agent.send("Make a part", new AbortController().signal);
    const results = agent.messages.flatMap((it) => (it.role === "tool" ? [it] : []));
    expect(results.filter((it) => it.isError).map((it) => it.text)).toEqual([]);
    return { stop, last: results.at(-1)?.text ?? "" };
  } finally {
    await agent.close();
    store.close();
  }
}

test.if(process.platform === "darwin")(
  "a part made of every block builds, and the worker checks it",
  async () => {
    const { stop, last } = await run(await newProject("blocks", REQUIREMENTS), calls);
    for (const region of ["back", "slope", "seat", "top", "screws"]) expect(last).toContain(`- ${region}: `);
    expect(stop).toMatchObject({ kind: "passed" });
  },
  300_000,
);

test.if(process.platform === "darwin")(
  "the example that a small model is shown builds, and prints without supports",
  async () => {
    const requirements = `requirements:
  - { check: size, max: [44, 50, 80], unit: mm }
  - { check: single_body }
  - { check: overhang_angle, min: 45, unit: deg }
  - { check: min_wall, min: 2, unit: mm }
not_covered: []
`;
    const example = GUIDED_EXAMPLE.map(({ block, ...given }): [string, Record<string, unknown>] => [
      `put_${block}`,
      given,
    ]);
    const { stop, last } = await run(await newProject("example", requirements), [
      ...example,
      ["check", { voxelSizeMm: 0.25 }],
    ]);
    expect(stop, last).toMatchObject({ kind: "passed" });
  },
  300_000,
);
