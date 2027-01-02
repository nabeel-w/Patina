// Several agents at once (#265), with stand-ins for the model and the build. What matters most: each has a folder of its own,
// one builds at a time, and nothing of the person's project changes but the shapes that are kept.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Model, memorySecrets, type Reply, type Request } from "@patina/agent";
import { AgentsState } from "@patina/app-protocol";
import { listConcepts, MOST_CONCEPTS } from "./concepts.ts";
import { projectCore } from "./mcp.ts";
import {
  type Asked,
  oneByOne,
  openTeam,
  removeLeftCopies,
  type ShapeAgentsDeps,
  startAgents,
  suggestIdeas,
} from "./shape-agents.ts";
import { type Built, IDEAS, makeProject, maker, passing, REQUIREMENTS, reply } from "./test-agents.ts";

let project: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-agents-"));
  await makeProject(project);
});
afterEach(() => rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const asked = (more: Partial<Asked> = {}): Asked => ({
  project,
  provider: "anthropic",
  model: "claude-sonnet-5-6",
  url: "",
  thinking: undefined,
  count: 3,
  ...more,
});
const deps = (model: Model, build = passing()): ShapeAgentsDeps => ({
  secrets: () => memorySecrets(),
  model: async () => ({ model }),
  core: (folder) => projectCore(folder, build),
  sandbox: async () => undefined,
});
const live = () => new AbortController().signal;
/** Far longer than an agent takes to start, even on a busy computer. */
const MOST_WAIT_MS = 20_000;
const until = async (happened: () => boolean) => {
  const end = Date.now() + MOST_WAIT_MS;
  while (!happened() && Date.now() < end) await Bun.sleep(5);
};

/** The bytes of everything in the project that isn't Patina's own. */
async function contents() {
  const names = (await readdir(project, { recursive: true })).filter((it) => !it.startsWith(".patina")).sort();
  return Promise.all(
    names.map(async (it) => [it, await readFile(join(project, it), "utf8").catch(() => "a folder")] as const),
  );
}

describe("several agents", () => {
  test("each keeps a shape of its own, and the project stays as it was", async () => {
    const before = await contents();
    const seen: Built[] = [];
    let building = 0;
    let most = 0;
    const build = passing(seen, async () => {
      most = Math.max(most, ++building);
      await Bun.sleep(5);
      building--;
    });
    const { model, requests } = maker();
    const it = deps(model, build);
    const team = await openTeam(asked(), it);
    expect(team.before.join(" ")).toContain("1,500,000 tokens");
    expect(team.before.join(" ")).toContain("There is no limit in dollars.");
    const ideas = await suggestIdeas(team, "Light", live());
    expect(ideas).toEqual(IDEAS);

    const states: AgentsState[] = [];
    const running = await startAgents(team, ideas, "Light", it, (state) => states.push(AgentsState.parse(state)));
    const last = await running.done;
    expect(last.running).toBe(false);
    expect(last.agents.map((agent) => agent.status)).toEqual(["kept", "kept", "kept"]);
    expect(last.agents[0]?.steps.map((step) => step.title)).toEqual([
      "Read the project",
      "Write the model",
      "Check the part",
      "Keep this shape to compare",
    ]);
    expect(states.length).toBeGreaterThan(5);

    const kept = await listConcepts(project);
    // Under the names that the person saw, not what the agent said.
    expect(kept.map((shape) => shape.name).sort()).toEqual(IDEAS.map((idea) => idea.name).sort());
    expect(kept.find((shape) => shape.name === "Lattice")?.model).toBe("// Lattice\n");
    expect(await contents()).toEqual(before);

    expect(most).toBe(1);
    const folders = seen.map((one) => dirname(dirname(one.modelPath)));
    expect(new Set(folders).size).toBe(3);
    expect(folders.some((folder) => folder.startsWith(project) || existsSync(folder))).toBe(false);

    // Each is told what the others make, and none gets a tool for the requirements.
    const own = requests.filter((request) => request.tools.length);
    expect(own.length).toBe(12);
    for (const request of own) expect(request.tools.some((tool) => /propose|approve/.test(tool.name))).toBe(false);
    expect(JSON.stringify(own[0]?.messages[0])).toContain("don't make one of them");
    expect(last.spent).toContain("1,300 tokens, about $0.13");
  });

  test("starts nothing without approved requirements, a sandbox, room, or a price for the limit", async () => {
    const { model, requests } = maker();
    const it = deps(model);
    await expect(openTeam(asked(), { ...it, sandbox: async () => "No sandbox here." })).rejects.toThrow("No sandbox");
    await expect(openTeam(asked({ count: 1 }), it)).rejects.toThrow("from 2 to 5");
    await expect(openTeam(asked({ count: 6 }), it)).rejects.toThrow("from 2 to 5");
    await expect(openTeam(asked({ model: "unheard-of", maxCostUsd: 1 }), it)).rejects.toThrow("can't tell what");
    await expect(openTeam(asked({ provider: "chatgpt", maxCostUsd: 1 }), it)).rejects.toThrow("can't tell what");

    const team = await openTeam(asked(), it);
    await writeFile(join(project, "requirements.yaml"), REQUIREMENTS.replace("30", "90"));
    await expect(openTeam(asked(), it)).rejects.toThrow("nothing was");
    await expect(startAgents(team, IDEAS, "", it)).rejects.toThrow("nothing was");
    await writeFile(join(project, "requirements.yaml"), REQUIREMENTS);

    const concept = {
      format: 1,
      idea: "",
      keptAt: new Date().toISOString(),
      modelFile: "A.cs",
      model: "",
      parameters: [],
    };
    await startAgents(team, [IDEAS[0] as never], "", it).then((running) => running.done);
    for (let id = 2; id < MOST_CONCEPTS; id++)
      await writeFile(
        join(project, ".patina", "concepts", `${id}.json`),
        JSON.stringify({ ...concept, name: `${id}` }),
      );
    await expect(openTeam(asked(), it)).rejects.toThrow("room for 1 more");
    expect(requests.filter((request) => !request.tools.length)).toHaveLength(0);
  });

  test("two shapes never get the same name, and one that is there already is never replaced", async () => {
    const it = deps(maker().model);
    const team = await openTeam(asked(), it);
    const [ribs, box] = IDEAS as [(typeof IDEAS)[0], (typeof IDEAS)[0]];
    await expect(startAgents(team, [ribs, { ...box, name: " two  RIBS" }], "", it)).rejects.toThrow("can't both");
    await expect(startAgents(team, [ribs, { ...box, idea: " " }], "", it)).rejects.toThrow("a name and an idea");
    await (await startAgents(team, [ribs], "", it)).done;
    await expect(startAgents(team, [ribs, box], "", it)).rejects.toThrow('called "Two ribs"');
  });

  test("a name that somebody else took meanwhile loses no shape, and replaces none", async () => {
    const { model } = maker((name, step) => {
      if (name !== "Two ribs" || step !== 3) return undefined;
      const theirs = { name: "two ribs", model: "// theirs\n", idea: "", keptAt: new Date().toISOString() };
      const file = { format: 1, modelFile: "Part.cs", parameters: [], ...theirs };
      mkdirSync(join(project, ".patina", "concepts"), { recursive: true });
      writeFileSync(join(project, ".patina", "concepts", "1.json"), JSON.stringify(file));
      return undefined;
    });
    const it = deps(model);
    const last = await (await startAgents(await openTeam(asked(), it), IDEAS.slice(0, 1), "", it)).done;
    expect(last.agents[0]?.status).toBe("kept");
    const shapes = (await listConcepts(project)).map((one) => [one.name, one.model]);
    expect(shapes).toEqual([
      ["two ribs", "// theirs\n"],
      ["Two ribs 2", "// Two ribs\n"],
    ]);
  });

  test("copies of a Patina that was ended are removed, and those of one that runs stay", async () => {
    const ended = Bun.spawn([process.execPath, "--version"], { stdout: "ignore" });
    await ended.exited;
    const left = await mkdtemp(join(tmpdir(), `patina-shape-${ended.pid}-`));
    const used = await mkdtemp(join(tmpdir(), `patina-shape-${process.pid}-`));
    await writeFile(join(left, "requirements.yaml"), "");
    await removeLeftCopies();
    expect([existsSync(left), existsSync(used)]).toEqual([false, true]);
    await rm(used, { recursive: true });
  });

  test("the user's own model, kept again, is no shape", async () => {
    const { model } = maker((name, step, request) =>
      name === "Two ribs" && step === 1
        ? reply("", ["check", { voxelSizeMm: 0.25 }])
        : name === "Two ribs" && step >= 2
          ? request.messages.some((it) => it.role === "tool" && it.text.includes("exactly this model already"))
            ? reply("I have nothing else.")
            : reply("", ["keep_concept", { name: "Mine", idea: "The same" }])
          : undefined,
    );
    const it = deps(model);
    const last = await (await startAgents(await openTeam(asked(), it), IDEAS, "", it)).done;
    expect(last.agents.map((agent) => agent.status)).toEqual(["none", "kept", "kept"]);
    expect(last.agents[0]?.message).toBe("It ended without keeping a shape.");
  });

  test("one that fails doesn't stop the others, and leaves nothing behind", async () => {
    const seen: Built[] = [];
    const { model } = maker((name) => {
      if (name === "Closed box") throw new Error("The provider is down.");
      return undefined;
    });
    const it = deps(model, passing(seen));
    const last = await (await startAgents(await openTeam(asked(), it), IDEAS, "", it)).done;
    expect(last.agents.map((agent) => agent.status)).toEqual(["kept", "failed", "kept"]);
    expect(last.agents[1]?.message).toContain("The provider is down.");
    expect(seen.some((one) => existsSync(dirname(one.modelPath)))).toBe(false);
  });

  test("stops one or all of them, also while they wait for a build, and keeps what is kept", async () => {
    let begun = () => {};
    const isBuilding = new Promise<void>((done) => {
      begun = done;
    });
    const seen: Built[] = [];
    const build = passing(seen, async (signal) => {
      if (seen.length === 1) return;
      begun();
      await new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true }));
      throw new Error("cancelled");
    });
    const it = deps(maker().model, build);
    const states: AgentsState[] = [];
    const running = await startAgents(await openTeam(asked(), it), IDEAS, "", it, (state) => states.push(state));
    await isBuilding;
    const working = () => states.at(-1)?.agents.filter((agent) => agent.status === "working") ?? [];
    const waits = () => working().some((agent) => agent.doing === "Waiting for another agent's build…");
    // Until it happened, because a busy computer can take longer than any fixed wait.
    await until(() => working().length === 2 && waits());
    expect(working()).toHaveLength(2);
    expect(waits()).toBe(true);
    const waiting = working().find((agent) => agent.doing?.startsWith("Waiting"));
    running.stop(waiting?.id);
    await until(() => working().length === 1);
    expect(working()).toHaveLength(1);
    expect(seen).toHaveLength(2);
    running.stop();
    const last = await running.done;
    expect(last.agents.map((agent) => agent.status).sort()).toEqual(["kept", "stopped", "stopped"]);
    expect(await listConcepts(project)).toHaveLength(1);
  }, 60_000);

  test("local models take turns, and cloud models think side by side", async () => {
    const most = async (provider: Asked["provider"]) => {
      let now = 0;
      let highest = 0;
      let allAsked = () => {};
      const together = new Promise<void>((done) => {
        allAsked = done;
      });
      // One limit for all three, so that agents which wrongly take turns fail the test instead of hanging it.
      let atMost: Promise<void> | undefined;
      const made = maker(async () => {
        highest = Math.max(highest, ++now);
        if (now === IDEAS.length) allAsked();
        if (provider === "local") await Bun.sleep(5);
        // Each waits for the others, because one can take long to start: it copies the project first (#290).
        else {
          atMost ??= Bun.sleep(MOST_WAIT_MS);
          await Promise.race([together, atMost]);
        }
        now--;
        return reply("Nothing to make.");
      });
      const it = deps(made.model);
      await (await startAgents(await openTeam(asked({ provider }), it), IDEAS, "", it)).done;
      return highest;
    };
    expect(await most("local")).toBe(1);
    expect(await most("anthropic")).toBe(3);
  }, 60_000);

  test("the limit in dollars holds for all of them together, with the request for ideas", async () => {
    const endless = (_: string, step: number, request: Request): Reply | undefined =>
      step > 0 && request.messages.length < 200 ? reply("", ["read_project", {}]) : undefined;
    const it = deps(maker(endless).model);
    const team = await openTeam(asked({ maxCostUsd: 0.2 }), it);
    expect(team.before.join(" ")).toContain("past $0.20");
    await suggestIdeas(team, "", live());
    const last = await (await startAgents(team, IDEAS, "", it)).done;
    expect(last.agents.map((agent) => agent.status)).toEqual(["none", "none", "none"]);
    expect(last.agents[0]?.message).toContain("for all agents together");
    expect(team.budget.usage.costUsd).toBeLessThanOrEqual(0.2);
    expect(team.budget.usage.costUsd).toBeGreaterThan(0.15);
  });
});

test("work in line starts in order, and one that is stopped while it waits never starts", async () => {
  const turn = oneByOne(5);
  const done: string[] = [];
  let waits = 0;
  const work = (name: string) => async () => {
    await Bun.sleep(20);
    done.push(name);
  };
  const first = turn(live(), () => {}, work("first"));
  const controller = new AbortController();
  const second = turn(controller.signal, () => {}, work("second"));
  const third = turn(live(), () => waits++, work("third"));
  controller.abort();
  await expect(second).rejects.toThrow();
  await Promise.all([first, third]);
  expect(done).toEqual(["first", "third"]);
  expect(waits).toBeGreaterThan(1);
  await expect(
    turn(
      live(),
      () => {},
      () => Promise.reject(new Error("broken")),
    ),
  ).rejects.toThrow("broken");
  await turn(live(), () => {}, work("after"));
  expect(done.at(-1)).toBe("after");
});
