import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memorySecrets } from "@patina/agent";
import { AgentsState, REQUESTS } from "@patina/app-protocol";
import { agentsFor } from "./app-agents.ts";
import { listConcepts } from "./concepts.ts";
import { projectCore } from "./mcp.ts";
import { IDEAS, makeProject, maker, passing, reply } from "./test-agents.ts";

let project: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-app-agents-"));
  await makeProject(project);
});
afterEach(() => rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

function window(made = maker()) {
  const states: AgentsState[] = [];
  const agents = agentsFor(project, (state) => void states.push(AgentsState.parse(state)), {
    secrets: () => memorySecrets(),
    model: async () => ({ model: made.model }),
    core: (folder) => projectCore(folder, passing()),
    sandbox: async () => undefined,
  });
  const ended = async () => {
    for (let tries = 0; states.at(-1)?.running !== false && tries < 500; tries++) await Bun.sleep(10);
    return states.at(-1);
  };
  const suggest = async (more = {}) => {
    const answer = REQUESTS["agents.suggest"].result.parse(
      await agents.suggest({ model: "anthropic:claude-sonnet-5-6", count: 3, wishes: "", ...more }),
    );
    if ("problem" in answer) throw new Error(answer.problem);
    return answer;
  };
  return { agents, states, ended, suggest };
}

test("suggests, then starts only what the person settled on, and says how it goes", async () => {
  const { agents, ended, suggest } = window();
  const { team, ideas, before, spent } = await suggest();
  expect(ideas).toEqual(IDEAS);
  expect(before.join(" ")).toContain("under your own account");
  expect(spent).toContain("about $0.01");
  const changed = [{ name: "My own", idea: "As I like it" }, ...ideas.slice(1)];
  expect(await agents.start(team, changed, "")).toEqual({ ok: true });
  expect(await agents.start(team, changed, "")).toMatchObject({ ok: false });
  expect(await agents.suggest({ model: "local:x", count: 2, wishes: "" })).toMatchObject({
    problem: expect.stringContaining("still working"),
  });
  expect((await ended())?.agents.map((it) => it.status)).toEqual(["kept", "kept", "kept"]);
  expect((await listConcepts(project)).map((it) => it.name)).toContain("My own");
  // The ideas are used up. Starting again needs new ones.
  expect(await agents.start(team, changed, "")).toMatchObject({ ok: false });
  await agents.close();
});

test("leaves lines open when the model gives too few ideas, and doesn't start with them", async () => {
  const few = maker();
  const { generate } = few.model;
  few.model.generate = async (request) =>
    request.tools.length ? generate(request) : reply(JSON.stringify({ ideas: IDEAS.slice(0, 1) }));
  const { agents, suggest } = window(few);
  const { team, ideas } = await suggest();
  expect(ideas).toEqual([IDEAS[0] as never, { name: "", idea: "" }, { name: "", idea: "" }]);
  expect(await agents.start(team, ideas, "")).toMatchObject({ ok: false, problem: expect.stringContaining("a name") });
  await agents.close();
});

test("asking for ideas again counts towards the same limit, until agents start", async () => {
  const { agents, suggest, ended } = window();
  expect((await suggest()).spent).toContain("about $0.01");
  expect((await suggest({ maxCostUsd: 1 })).spent).toContain("about $0.02");
  const { team, ideas, spent } = await suggest();
  expect(spent).toContain("about $0.03");
  await agents.start(team, ideas, "");
  await ended();
  expect((await suggest({ count: 2 })).spent).toContain("about $0.01");
  await agents.close();
});

test("refuses a model that isn't in the list", async () => {
  const { agents } = window();
  for (const model of ["claude-sonnet", "http://elsewhere:x", "local:"])
    expect(await agents.suggest({ model, count: 2, wishes: "" })).toMatchObject({ problem: expect.any(String) });
  await agents.close();
});

test("closing the window ends the agents before it goes", async () => {
  const { agents, suggest, states } = window(
    maker(async (_, __, { signal }) => {
      await new Promise((_, stop) => signal.addEventListener("abort", () => stop(new Error("stopped"))));
      return reply("never");
    }),
  );
  const { team, ideas } = await suggest();
  await agents.start(team, ideas, "");
  await Bun.sleep(20);
  await agents.close();
  const count = states.length;
  await Bun.sleep(200);
  expect(states).toHaveLength(count);
  expect(await listConcepts(project)).toEqual([]);
});

test("stopping ends a request for ideas", async () => {
  const slow = maker();
  slow.model.generate = ({ signal }) =>
    new Promise((_, stop) => signal.addEventListener("abort", () => stop(new Error("stopped"))));
  const { agents } = window(slow);
  const asking = agents.suggest({ model: "local:x", count: 2, wishes: "" });
  await Bun.sleep(50);
  agents.stop();
  expect(await asking).toEqual({ problem: "Stopped, as you asked." });
  await agents.close();
});
