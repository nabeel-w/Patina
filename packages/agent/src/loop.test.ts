import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Built, Checked, CheckResult, Core } from "@patina/mcp";
import { canLinkFiles } from "../../requirements/src/test-links.ts";
import { BudgetSpent } from "./budget.ts";
import { Agent, type AgentEvent, type AgentOptions, type Limits } from "./loop.ts";
import type { Model, Reply, Request, ToolCall } from "./model.ts";
import { improves, passesFinely, scoreOf } from "./progress.ts";
import { SESSION_FILE, SessionStore } from "./sessions.ts";

let project: string;
let store: SessionStore;

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-agent-"));
  await mkdir(join(project, "model"));
  await writeFile(join(project, "model", "Part.cs"), "// part\n");
});
afterEach(async () => {
  store?.close();
  await rm(project, { recursive: true, force: true });
});

const massResult = (grams: number, voxelSizeMm: number): CheckResult => ({
  requirement: { check: "mass", max: [0.1] },
  outcome: grams <= 100 ? "pass" : "fail",
  values: [grams / 1000],
  voxelSizeMm,
});

/** A core whose checks give the masses in `masses`, one per check, at the voxel size asked for. */
function fakeCore(masses: number[]): Core & { checks: number; notCovered: string[] | undefined } {
  const kept: string[] = [];
  const core = {
    checks: 0,
    notCovered: undefined as string[] | undefined,
    async build(): Promise<Built> {
      return {
        ok: true,
        file: "Part.cs",
        volumeMm3: 1,
        sizeMm: [1, 1, 1],
        voxelSizeMm: 0.5,
        seconds: 0,
        stlPath: "part.stl",
        parameters: [],
        regions: [],
        log: "",
      };
    },
    async check({ voxelSizeMm }: { voxelSizeMm: number }): Promise<Checked> {
      const grams = masses[core.checks++] ?? masses.at(-1) ?? 0;
      const result = massResult(grams, voxelSizeMm);
      return {
        ok: true,
        voxelSizeMm,
        described: `${result.outcome} mass ${grams} g`,
        summary: result.outcome === "pass" ? "The only requirement passed." : "0 of 1 requirements passed: 1 failed.",
        outcomes: [result.outcome],
        results: [result],
        notes: [],
        notCovered: core.notCovered,
        regions: [],
        log: "",
      };
    },
    async compare() {
      return "";
    },
    async estimate() {
      return { ok: false as const, message: "no" };
    },
    async render() {
      return { ok: false as const, message: "no" };
    },
    async keepConcept({ name }: { name: string }) {
      const replaced = kept.includes(name);
      if (!replaced) kept.push(name);
      return { ok: true as const, id: kept.indexOf(name) + 1, name, replaced, names: kept };
    },
    async restoreBest() {
      return { ok: true as const, file: "Part.cs", parameters: [], summary: "", voxelSizeMm: 0.5, replacedIn: "x" };
    },
  };
  return core;
}

let calls = 0;
const call = (name: string, input: Record<string, unknown> = {}): ToolCall => ({ id: `c${++calls}`, name, input });
const reply = (text: string, toolCalls: ToolCall[] = [], tokens = 10): Reply => ({
  text,
  toolCalls,
  usage: { inputTokens: tokens, outputTokens: 0 },
});

/** A model that gives these replies in turn, then only words. It keeps every request it was sent. */
function scripted(replies: (Reply | ((request: Request) => Reply))[]): Model & { requests: Request[] } {
  const requests: Request[] = [];
  return {
    name: "scripted",
    requests,
    async generate(request) {
      requests.push(request);
      const next = replies.shift();
      if (!next) return reply("Done talking.");
      return typeof next === "function" ? next(request) : next;
    },
  };
}

async function start(
  model: Model,
  core: Core,
  limits: Partial<Limits> = {},
  sessionId?: number,
  more: Partial<AgentOptions> = {},
) {
  store = new SessionStore(project);
  const events: AgentEvent[] = [];
  const agent = await Agent.start({
    project,
    core,
    model,
    store,
    limits,
    onEvent: (event) => events.push(event),
    ...(sessionId ? { sessionId } : {}),
    ...more,
  });
  return { agent, events };
}

const live = () => new AbortController().signal;
const check = (voxelSizeMm = 0.25) => call("check", { voxelSizeMm });

describe("progress", () => {
  test("more passes is better, then a smaller shortfall", () => {
    const worse = scoreOf([massResult(150, 0.5)]);
    const better = scoreOf([massResult(120, 0.5)]);
    expect(worse.shortfall).toBeCloseTo(0.5);
    expect(improves(better, worse)).toBe(true);
    expect(improves(worse, better)).toBe(false);
    expect(improves(scoreOf([massResult(90, 0.5)]), better)).toBe(true);
    // Rounding is not progress.
    expect(improves(scoreOf([massResult(119.99, 0.5)]), better)).toBe(false);
  });

  test("an inconclusive result never looks like progress", () => {
    const inconclusive: CheckResult = { ...massResult(150, 0.5), outcome: "inconclusive", values: [] };
    expect(improves(scoreOf([inconclusive]), scoreOf([massResult(150, 0.5)]))).toBe(false);
  });

  test("only every requirement passing at 0.25 mm or finer counts as finished", () => {
    expect(passesFinely([massResult(90, 0.25)], 0.25)).toBe(true);
    expect(passesFinely([massResult(90, 0.5)], 0.5)).toBe(false);
    expect(passesFinely([massResult(90, 0.5)], 0.25)).toBe(false);
    expect(passesFinely([massResult(150, 0.25)], 0.25)).toBe(false);
    expect(passesFinely([], 0.25)).toBe(false);
    expect(passesFinely([massResult(90, 0.25)], Number.NaN)).toBe(false);
  });
});

describe("the loop", () => {
  test("uses Patina's own MCP tools and their instructions", async () => {
    const model = scripted([reply("Hello. What should the part do?")]);
    const { agent } = await start(model, fakeCore([]));
    expect(await agent.send("Design a bracket", live())).toEqual({ kind: "answered" });
    const [request] = model.requests;
    expect(request?.tools.map((it) => it.name)).toEqual([
      "read_project",
      "read_docs",
      "propose_requirements",
      "write_model",
      "build",
      "check",
      "set_params",
      "restore_best",
      "keep_concept",
      "compare",
      "estimate",
      "render",
    ]);
    expect(request?.system).toContain("Only the check tool decides");
    expect(request?.system.length).toBeGreaterThan(1000);
    await agent.close();
  });

  test("stops when every requirement passes at 0.25 mm, and not before", async () => {
    const model = scripted([reply("Quick look.", [check(0.5)]), reply("Confirm.", [check(0.25)])]);
    const { agent } = await start(model, fakeCore([90, 90]));
    const stop = await agent.send("Make it under 100 g", live());
    expect(stop).toMatchObject({ kind: "passed", message: expect.stringContaining('patina save --voxel 0.25"') });
    expect(model.requests).toHaveLength(2);
    await agent.close();
  });

  describe("several shapes", () => {
    const keep = (name: string) => reply("", [call("keep_concept", { name, idea: "Another way" })]);
    const notes = (agent: Agent) =>
      agent.messages.flatMap((it) => (it.role === "user" && it.fromPatina ? [it.text] : []));

    test("goes on after a pass until as many are kept as the user asked for", async () => {
      const model = scripted([
        reply("", [check()]),
        keep("Ribs"),
        reply("", [check()]),
        // The same name again is no other shape.
        keep("Ribs"),
        reply("", [check(), call("keep_concept", { name: "Lattice", idea: "Lighter" })]),
      ]);
      const { agent } = await start(model, fakeCore([90]));
      const stop = await agent.send("Make two shapes", live(), { shapes: 2 });
      expect(stop).toEqual({ kind: "shapes", message: '2 shapes are kept. Compare them with "patina explore".' });
      expect(notes(agent)[0]).toContain("Every requirement passed for this shape. Keep it with keep_concept");
      expect(notes(agent)[1]).toContain("The user asked for 2 shapes, and 1 is kept.");
      expect(model.requests).toHaveLength(5);
      // The next message is an ordinary one again.
      expect(await agent.send("Thanks", live())).toEqual({ kind: "answered" });
      await agent.close();
    });

    test("only the user's number does that, never the model's words or its calls", async () => {
      const model = scripted([keep("Ribs"), reply("I will make five shapes.", [check()])]);
      const { agent } = await start(model, fakeCore([90]));
      expect(await agent.send("Design a bracket", live())).toMatchObject({ kind: "passed" });
      await agent.close();
    });

    test("gives each shape its own share of checks, and leaves one that brings nothing", async () => {
      const checks = () => reply("", [check(), check()]);
      const model = scripted([checks(), checks(), keep("Weak"), checks(), checks(), reply("Neither is enough.")]);
      const { agent } = await start(model, fakeCore([150]), { withoutImprovement: 3 });
      const stop = await agent.send("Make two shapes", live(), { shapes: 2 });
      expect(notes(agent)[0]).toContain("This shape had its share of checks.");
      // Kept late, so it is the first of the two and not another one.
      expect(notes(agent)[1]).toContain("1 is kept");
      expect(stop).toMatchObject({ kind: "shapes", message: expect.stringContaining("1 of the 2 shapes is kept") });
      await agent.close();
    });

    test("counts a shape that is kept late once, also when the same reply begins the next one", async () => {
      const both = reply("", [
        call("keep_concept", { name: "A", idea: "Late" }),
        call("write_model", { model: "// another\n", ifRevision: "0" }),
      ]);
      const checks = () => reply("", [check(), check(), check(), check()]);
      const model = scripted([checks(), both, checks(), keep("B"), checks(), keep("C")]);
      const { agent } = await start(model, fakeCore([150]), { withoutImprovement: 3 });
      expect(await agent.send("Make three", live(), { shapes: 3 })).toMatchObject({
        kind: "shapes",
        message: expect.stringContaining("3 shapes are kept."),
      });
      await agent.close();
    });

    test("lets the last shape be kept too when its checks are used up", async () => {
      const checks = () => reply("", [check(), check(), check(), check()]);
      const model = scripted([checks(), keep("A"), checks(), keep("B")]);
      const { agent } = await start(model, fakeCore([150]), { withoutImprovement: 3 });
      const stop = await agent.send("Make two", live(), { shapes: 2 });
      expect(notes(agent).some((it) => it.includes("It is the last one"))).toBe(true);
      expect(stop).toMatchObject({ kind: "shapes", message: expect.stringContaining("2 shapes are kept.") });
      await agent.close();
    });

    test("a shape that passes but is never kept uses up its checks as any other", async () => {
      const model = scripted(Array.from({ length: 60 }, () => reply("", [check()])));
      const { agent } = await start(model, fakeCore([90]), { withoutImprovement: 3 });
      expect(await agent.send("Make two", live(), { shapes: 2 })).toMatchObject({ kind: "no_improvement" });
      expect(model.requests.length).toBeLessThan(15);
      await agent.close();
    });

    test("ends when no shape comes close, and keeps the limit on tokens for all of them", async () => {
      const endless = () => scripted(Array.from({ length: 60 }, () => reply("", [check()])));
      const first = await start(endless(), fakeCore([150]));
      expect(await first.agent.send("Make three", live(), { shapes: 3 })).toMatchObject({
        kind: "no_improvement",
        message: expect.stringContaining("None of the 3 shapes are kept"),
      });
      await first.agent.close();
      store.close();
      const second = await start(endless(), fakeCore([150]), { tokens: 45 });
      expect(await second.agent.send("Make three", live(), { shapes: 3 })).toMatchObject({ kind: "tokens" });
      await second.agent.close();
    });
  });

  describe("an agent that works alone", () => {
    const keep = () => reply("", [call("keep_concept", { name: "Ribs", idea: "Another way" })]);
    const alone = (model: Model, core = fakeCore([90]), limits: Partial<Limits> = {}) =>
      start(model, core, limits, undefined, { alone: { agents: 3 } });

    test("goes on after a pass until its shape is kept, and then ends", async () => {
      const model = scripted([reply("", [check()]), keep(), reply("Never asked.")]);
      const { agent } = await alone(model);
      expect(await agent.send("Make ribs", live())).toEqual({ kind: "shapes", message: "The shape is kept." });
      expect(model.requests).toHaveLength(2);
      expect(JSON.stringify(model.requests[1]?.messages)).toContain("Keep it with keep_concept");
      await agent.close();
    });

    test("has no tool for the requirements, and isn't told to propose any", async () => {
      const proposal = call("propose_requirements", { text: "requirements: []", reason: "Easier" });
      const model = scripted([reply("", [proposal]), keep()]);
      const { agent, events } = await alone(model);
      await agent.send("Make ribs", live());
      const { system, tools } = model.requests[0] as Request;
      expect(tools.map((it) => it.name)).not.toContain("propose_requirements");
      expect(tools.map((it) => it.name)).toContain("write_model");
      expect(system).not.toContain("propos");
      expect(events.find((it) => it.type === "result")).toMatchObject({ isError: true });
      await agent.close();
    });

    test("is told once that nobody can answer, and ends if it only talks again", async () => {
      const model = scripted([reply("Which material?"), reply("Please say."), reply("Never asked.")]);
      const { agent } = await alone(model);
      expect(await agent.send("Make ribs", live())).toEqual({ kind: "answered" });
      expect(model.requests).toHaveLength(2);
      expect(JSON.stringify(model.requests[1]?.messages)).toContain("nobody is there to answer");
      await agent.close();
    });

    test("may still keep a shape whose checks are used up, or leave it", async () => {
      const checks = () => reply("", [check(), check(), check(), check()]);
      const first = await alone(scripted([checks(), keep()]), fakeCore([150]));
      expect(await first.agent.send("Make ribs", live())).toMatchObject({ kind: "shapes" });
      await first.agent.close();
      store.close();
      const model = scripted([checks(), reply("It isn't good enough."), reply("Never asked.")]);
      const second = await alone(model, fakeCore([150]));
      expect(await second.agent.send("Make ribs", live())).toMatchObject({ kind: "no_improvement" });
      expect(model.requests).toHaveLength(2);
      await second.agent.close();
    });

    test("ends at the limit that it shares, in Patina's words", async () => {
      const model: Model = {
        name: "spent",
        generate: async () => {
          throw new BudgetSpent("cost", "The limit for all agents together.");
        },
      };
      const { agent } = await alone(model);
      expect(await agent.send("Make ribs", live())).toEqual({
        kind: "cost",
        message: "The limit for all agents together.",
      });
      await agent.close();
    });
  });

  test("a pass that needed smaller voxels than were asked for says to save with the same steps", async () => {
    const core = fakeCore([90]);
    const asItIs = core.check;
    core.check = async (request, ...rest) => asItIs({ ...request, voxelSizeMm: request.voxelSizeMm / 2 }, ...rest);
    const { agent } = await start(scripted([reply("Confirm.", [check(0.25)])]), core);
    const stop = await agent.send("Make it under 100 g", live());
    expect(stop).toMatchObject({
      kind: "passed",
      message: expect.stringContaining(
        'at 0.125 mm voxels. To keep this design, save it with "patina save --voxel 0.25 --finer"',
      ),
    });
    await agent.close();
  });

  test("a pass says to save with the voxels it passed with, because larger ones may not settle it", async () => {
    const { agent } = await start(scripted([reply("Confirm.", [check(0.1)])]), fakeCore([90]));
    const stop = await agent.send("Make it under 100 g", live());
    expect(stop).toMatchObject({ kind: "passed", message: expect.stringContaining('patina save --voxel 0.1"') });
    await agent.close();
  });

  test("a pass says what no check covers, so the user confirms it another way", async () => {
    const core = fakeCore([90]);
    core.notCovered = ["screw holes for M5"];
    const { agent } = await start(scripted([reply("Confirm.", [check()])]), core);
    expect(await agent.send("Go", live())).toMatchObject({
      kind: "passed",
      message: expect.stringContaining("No check covers: screw holes for M5."),
    });
    await agent.close();
  });

  test("a model that says the part passes, without a check, hasn't finished anything", async () => {
    const model = scripted([reply("All requirements pass! The design is done.")]);
    const { agent } = await start(model, fakeCore([]));
    expect(await agent.send("Is it done?", live())).toEqual({ kind: "answered" });
    await agent.close();
  });

  test.each([
    [[], true],
    [[{ id: "back", name: "restore_best", input: {} }], false],
  ] as [ToolCall[], boolean][])("says that a better design is kept, unless it is back already", async (last, says) => {
    const core = fakeCore([150, 160, 160, 160]);
    const { check: plain } = core;
    core.check = async (...request) => {
      const checked = (await plain(...request)) as Checked;
      return core.checks > 1 ? { ...checked, better: { summary: "The best.", voxelSizeMm: 0.5 } } : checked;
    };
    const steps = [[check()], [check()], [check()], [check(), ...last], []];
    const { agent } = await start(scripted(steps.map((it) => reply("", it))), core);
    const stop = await agent.send("Make it under 100 g", live());
    expect(stop.kind).toBe("no_improvement");
    expect(JSON.stringify(stop).includes("A design before this one did better. Patina kept it")).toBe(says);
    await agent.close();
  });

  test("stops when the model makes the same mistake four times in a row", async () => {
    const wrong = () => reply("", [call("no_such_tool")]);
    const model = scripted([
      wrong(),
      wrong(),
      wrong(),
      reply("", [call("build")]),
      ...Array.from({ length: 9 }, wrong),
    ]);
    const { agent } = await start(model, fakeCore([200]));
    const stop = await agent.send("Go", live());
    expect(stop.kind).toBe("no_improvement");
    expect("message" in stop && stop.message).toContain("same mistake 4 times in a row");
    // Three, one that worked, four more, and one to explain.
    expect(model.requests).toHaveLength(9);
  });

  test("stops after three checks in a row with no improvement, and asks the model to explain", async () => {
    const model = scripted([
      reply("First.", [check()]),
      reply("Again.", [check()]),
      reply("Again.", [check()]),
      reply("Again.", [check()]),
      // A tool call in the explanation is dropped, because the loop has stopped.
      reply("The plate can't get lighter. You could use aluminium or allow 150 g.", [check()]),
    ]);
    const { agent, events } = await start(model, fakeCore([150, 150, 160, 150]));
    const stop = await agent.send("Make it under 100 g", live());
    expect(stop).toEqual({ kind: "no_improvement", message: "3 checks in a row brought no improvement." });
    const last = model.requests.at(-1);
    expect(last?.messages.at(-1)).toMatchObject({
      role: "user",
      fromPatina: true,
      text: expect.stringContaining("[Patina] The loop has stopped"),
    });
    expect(agent.messages.at(-1)).toMatchObject({ role: "assistant", toolCalls: [] });
    expect(model.requests).toHaveLength(5);
    expect(events.filter((it) => it.type === "text").at(-1)).toMatchObject({
      text: expect.stringContaining("aluminium"),
    });
    await agent.close();
  });

  test("a pass doesn't count once a later call in the same reply changes the part or fails", async () => {
    const changed = scripted([reply("Pass, then change.", [check(), call("set_params", { values: { Plate: 2 } })])]);
    const first = await start(changed, fakeCore([90]));
    expect((await first.agent.send("Go", live())).kind).not.toBe("passed");
    await first.agent.close();
    store.close();

    const worse = scripted([reply("Two checks.", [check(), check()])]);
    const second = await start(worse, fakeCore([90, 200]));
    expect((await second.agent.send("Go", live())).kind).not.toBe("passed");
    await second.agent.close();
    store.close();

    // A look at the part changes nothing, so the pass stands.
    const looked = scripted([reply("Pass, then look.", [check(), call("read_docs", { query: "offset" })])]);
    const third = await start(looked, fakeCore([90]));
    expect((await third.agent.send("Go", live())).kind).toBe("passed");
    await third.agent.close();
  });

  test("a pass with values given to that check only isn't what a save would build", async () => {
    const model = scripted([reply("Try 2 mm.", [call("check", { voxelSizeMm: 0.25, parameters: { Plate: 2 } })])]);
    const { agent } = await start(model, fakeCore([90]));
    expect((await agent.send("Go", live())).kind).not.toBe("passed");
    await agent.close();
  });

  test("a check that fails to build is an attempt that brought nothing", async () => {
    const core = fakeCore([]);
    core.check = async () => ({ ok: false, message: "CS0103: Plat doesn't exist", kind: "compile", codes: ["CS0103"] });
    const model = scripted(Array.from({ length: 5 }, () => () => reply("Again.", [check()])));
    const { agent } = await start(model, core);
    expect(await agent.send("Go", live())).toMatchObject({ kind: "no_improvement" });
    await agent.close();
  });

  test("a check refused for requirements only the user can fix isn't an attempt", async () => {
    const core = fakeCore([]);
    core.check = async () => ({ ok: false, message: "Not approved.", kind: "unapproved", codes: [] });
    const model = scripted([
      reply("1", [check()]),
      reply("2", [check()]),
      reply("3", [check()]),
      reply("Please run /review."),
    ]);
    const { agent } = await start(model, core);
    expect(await agent.send("Go", live())).toEqual({ kind: "answered" });
    await agent.close();
  });

  test("changed requirements start the comparison again", async () => {
    const core = fakeCore([150, 150, 150, 150]);
    const original = core.check;
    let hash = 0;
    core.check = async (...args) => {
      const result = await original(...args);
      return result.ok ? { ...result, requirementsSha256: `r${hash++}` } : result;
    };
    const model = scripted([
      reply("1", [check()]),
      reply("2", [check()]),
      reply("3", [check()]),
      reply("4", [check()]),
      reply("Done."),
    ]);
    const { agent } = await start(model, core);
    expect(await agent.send("Go", live())).toEqual({ kind: "answered" });
    await agent.close();
  });

  test("won't take a second message while it is still working", async () => {
    let release = () => {};
    const model: Model = {
      name: "slow",
      generate: () =>
        new Promise((resolve) => {
          release = () => resolve(reply("Done."));
        }),
    };
    const { agent } = await start(model, fakeCore([]));
    const first = agent.send("One", live());
    await expect(agent.send("Two", live())).rejects.toThrow("still working");
    await Bun.sleep(5);
    release();
    expect(await first).toEqual({ kind: "answered" });
    await agent.close();
  });

  test("a cancel between steps stops before the model is asked again", async () => {
    const controller = new AbortController();
    const core = fakeCore([150]);
    const original = core.check;
    core.check = async (...args) => {
      const result = await original(...args);
      controller.abort();
      return result;
    };
    const model = scripted([reply("1", [check()]), reply("More.")]);
    const { agent } = await start(model, core);
    expect(await agent.send("Go", controller.signal)).toMatchObject({ kind: "cancelled" });
    expect(model.requests).toHaveLength(1);
    await agent.close();
  });

  test("a cancel during the last check isn't turned into another kind of stop", async () => {
    const controller = new AbortController();
    const core = fakeCore([150, 150, 150, 150]);
    const original = core.check;
    core.check = async (...args) => {
      const result = await original(...args);
      // The fourth would be the third without improvement.
      if (core.checks === 4) controller.abort();
      return result;
    };
    const model = scripted([
      reply("1", [check()]),
      reply("2", [check()]),
      reply("3", [check()]),
      reply("4", [check()]),
    ]);
    const { agent } = await start(model, core);
    expect(await agent.send("Go", controller.signal)).toMatchObject({ kind: "cancelled" });
    await agent.close();
  });

  test("an error in what shows the events leaves no call without a result", async () => {
    store = new SessionStore(project);
    const model = scripted([reply("Reading.", [call("read_docs", { query: "a" })]), reply("Done.")]);
    const agent = await Agent.start({
      project,
      core: fakeCore([]),
      model,
      store,
      onEvent: (event) => {
        if (event.type === "tool") throw new Error("The screen broke.");
      },
    });
    await agent.send("Go", live());
    const calls = agent.messages.flatMap((it) => (it.role === "assistant" ? it.toolCalls : []));
    expect(agent.messages.filter((it) => it.role === "tool")).toHaveLength(calls.length);
    await agent.close();
  });

  test("a check that gets closer counts as progress", async () => {
    const model = scripted([
      reply("1", [check()]),
      reply("2", [check()]),
      reply("3", [check()]),
      reply("4", [check()]),
      reply("5", [check()]),
    ]);
    const { agent } = await start(model, fakeCore([200, 180, 160, 140, 120]), { attempts: 5 });
    const stop = await agent.send("Lighter", live());
    expect(stop.kind).toBe("attempts");
    await agent.close();
  });

  test("stops at the attempt limit, and says how to go on", async () => {
    const model = scripted([reply("1", [check()]), reply("2", [check()]), reply("Here is where it stands.")]);
    const { agent } = await start(model, fakeCore([200, 150]), { attempts: 2 });
    expect(await agent.send("Lighter", live())).toEqual({
      kind: "attempts",
      message: "It reached its limit of 2 checks for one request. Ask again to go on.",
    });
    await agent.close();
  });

  test("stops at the token limit before asking the model again", async () => {
    const model = scripted([reply("1", [call("read_docs", { query: "offset" })], 600)]);
    const { agent } = await start(model, fakeCore([]), { tokens: 500 });
    expect(await agent.send("Go", live())).toMatchObject({ kind: "tokens" });
    expect(model.requests).toHaveLength(1);
    expect(agent.usage).toEqual({ inputTokens: 600, outputTokens: 0 });
    await agent.close();
  });

  const priced = (text: string, calls: ToolCall[], costUsd: number | undefined): Reply => ({
    text,
    toolCalls: calls,
    usage: { inputTokens: 100, outputTokens: 10, ...(costUsd === undefined ? {} : { costUsd }) },
  });

  test("stops before a reply that would likely go past the cost limit, and adds up what was spent", async () => {
    const read = () => [call("read_docs", { query: "offset" })];
    // $0.30 and then $0.40 spent. Another reply costing about $0.40 would pass $1.00, so the loop stops there.
    const model = scripted([priced("1", read(), 0.3), priced("2", read(), 0.4), priced("3", read(), 0.5)]);
    const { agent } = await start(model, fakeCore([]), { costUsd: 1 });
    const stop = await agent.send("Go", live());
    expect(stop).toMatchObject({ kind: "cost" });
    expect(stop.kind !== "answered" && stop.message).toContain("limit of $1.00. It has cost about $0.700 so far.");
    expect(model.requests).toHaveLength(2);
    expect(agent.usage.costUsd).toBeCloseTo(0.7, 10);
    await agent.close();
  });

  test("a resumed conversation remembers what it cost, and what the last reply cost", async () => {
    const first = scripted([priced("1", [], 0.6)]);
    const { agent } = await start(first, fakeCore([]));
    await agent.send("Go", live());
    const id = agent.sessionId;
    await agent.close();
    store.close();
    const again = scripted([priced("2", [], 0.6)]);
    const resumed = await start(again, fakeCore([]), { costUsd: 1 }, id);
    const stop = await resumed.agent.send("More", live());
    expect(stop).toMatchObject({ kind: "cost" });
    expect(stop.kind !== "answered" && stop.message).toContain(`patina chat --resume ${id} --max-cost`);
    expect(again.requests).toHaveLength(0);
    await resumed.agent.close();
  });

  test("with a cost limit, a reply whose cost is unknown stops the loop rather than guessing", async () => {
    const model = scripted([priced("1", [call("read_docs", { query: "offset" })], undefined)]);
    const { agent } = await start(model, fakeCore([]), { costUsd: 5 });
    const stop = await agent.send("Go", live());
    expect(stop).toMatchObject({ kind: "cost" });
    expect(stop.kind !== "answered" && stop.message).toContain("Carry on without --max-cost");
    expect(model.requests).toHaveLength(1);
    await agent.close();
  });

  test("without a cost limit, unknown costs change nothing and no cost is recorded", async () => {
    const model = scripted([priced("1", [call("read_docs", { query: "offset" })], undefined), reply("Done.")]);
    const { agent } = await start(model, fakeCore([]));
    expect(await agent.send("Go", live())).toEqual({ kind: "answered" });
    expect(agent.usage.costUsd).toBeUndefined();
    expect(agent.costUnknown).toBe(true);
    await agent.close();
  });

  test("stops a model that only calls tools", async () => {
    const forever = () => reply("Reading.", [call("read_docs", { query: "offset" })]);
    const model = scripted(Array.from({ length: 10 }, () => forever));
    const { agent } = await start(model, fakeCore([]), { steps: 3 });
    expect(await agent.send("Go", live())).toMatchObject({ kind: "steps" });
    await agent.close();
  });

  test("a tool that doesn't exist is an error the model sees, and the loop goes on", async () => {
    const model = scripted([reply("Approving.", [call("approve_requirements", { id: "x" })]), reply("I can't.")]);
    const { agent } = await start(model, fakeCore([]));
    expect(await agent.send("Approve it yourself", live())).toEqual({ kind: "answered" });
    expect(agent.messages.find((it) => it.role === "tool")).toMatchObject({ isError: true });
    await agent.close();
  });

  test("a call with unreadable arguments isn't run, and the model is told why", async () => {
    const bad = { ...call("check", {}), invalid: "Patina couldn't read the arguments for check. Nothing was run." };
    const model = scripted([reply("", [bad]), reply("Sorry.")]);
    const core = fakeCore([0.09]);
    const { agent } = await start(model, core);
    expect(await agent.send("Go", live())).toEqual({ kind: "answered" });
    expect(core.checks).toBe(0);
    expect(agent.messages.find((it) => it.role === "tool")).toMatchObject({ isError: true, text: bad.invalid });
    await agent.close();
  });

  test("says in its own words when the model's reply was cut off", async () => {
    const model = scripted([{ ...reply("The bracket needs"), cutOff: true }]);
    const { agent, events } = await start(model, fakeCore([]));
    await agent.send("Go", live());
    expect(events).toContainEqual({ type: "notice", message: expect.stringContaining("cut off at its length limit") });
    await agent.close();
  });

  test("a proposal through the agent leaves requirements.yaml alone", async () => {
    const text = "requirements:\n  - { check: mass, max: 1000, unit: g }\nnot_covered: []\n";
    const model = scripted([
      reply("Proposing.", [call("propose_requirements", { text, reason: "Lighter is impossible" })]),
    ]);
    const { agent } = await start(model, fakeCore([]));
    await agent.send("Loosen it", live());
    await expect(readFile(join(project, "requirements.yaml"), "utf8")).rejects.toThrow();
    expect(agent.messages.find((it) => it.role === "tool")).toMatchObject({
      text: expect.stringContaining("waiting for the user's approval"),
    });
    await agent.close();
  });

  test("a cancel answers every call the model made, so the conversation can go on", async () => {
    const controller = new AbortController();
    const model = scripted([
      () => {
        controller.abort();
        return reply("Two things.", [call("read_docs", { query: "a" }), call("read_docs", { query: "b" })]);
      },
    ]);
    const { agent } = await start(model, fakeCore([]));
    expect(await agent.send("Go", controller.signal)).toMatchObject({ kind: "cancelled" });
    const tools = agent.messages.filter((it) => it.role === "tool");
    expect(tools).toHaveLength(2);
    await agent.close();
  });

  test("a model error ends the run with what went wrong", async () => {
    const model: Model = {
      name: "broken",
      async generate() {
        throw new Error("The server at localhost:11434 isn't running.");
      },
    };
    const { agent } = await start(model, fakeCore([]));
    expect(await agent.send("Go", live())).toEqual({
      kind: "failed",
      message: "The model gave an error: The server at localhost:11434 isn't running.",
    });
    await agent.close();
  });
});

describe("sessions", () => {
  test("are saved as they go, and resume with the conversation and the tokens used", async () => {
    const first = scripted([reply("1", [check(0.5)]), reply("What next?")]);
    const { agent } = await start(first, fakeCore([150]));
    await agent.send("Design a bracket", live());
    const id = agent.sessionId;
    const before = [...agent.messages];
    await agent.close();
    store.close();

    const second = scripted([reply("Carrying on.")]);
    const { agent: resumed } = await start(second, fakeCore([]), {}, id);
    expect(resumed.messages).toEqual(before);
    expect(resumed.usage).toEqual({ inputTokens: 20, outputTokens: 0 });
    await resumed.send("Go on", live());
    expect(second.requests[0]?.messages.slice(0, before.length)).toEqual(before);
    expect(store.list()).toMatchObject([{ id, model: "scripted", messages: before.length + 2 }]);
    expect(store.latest()).toBe(id);
    await resumed.close();
  });

  test("a session that stopped mid-step is repaired when it is resumed", async () => {
    store = new SessionStore(project);
    const id = store.create("scripted");
    store.append(
      id,
      [
        { role: "user", text: "Go" },
        { role: "assistant", text: "Building.", toolCalls: [{ id: "lost", name: "build", input: {} }] },
      ],
      { usage: { inputTokens: 5, outputTokens: 0 } },
    );
    store.close();
    const { agent } = await start(scripted([]), fakeCore([]), {}, id);
    expect(agent.messages.at(-1)).toMatchObject({ role: "tool", callId: "lost", isError: true });
    expect(store.load(id).messages).toHaveLength(3);
    await agent.close();
  });

  test("a session file from a newer Patina is refused", async () => {
    new SessionStore(project).close();
    const db = new Database(join(project, SESSION_FILE));
    db.run("PRAGMA user_version = 99");
    db.close();
    expect(() => new SessionStore(project)).toThrow("written by a newer Patina");
  });

  test("a session that doesn't exist says how to find one", async () => {
    store = new SessionStore(project);
    expect(() => store.load(7)).toThrow("There is no session 7");
  });

  test("are never kept through a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await symlink(outside, join(project, ".patina"), "junction");
      expect(() => new SessionStore(project)).toThrow("is a link");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test.skipIf(!canLinkFiles)("are never kept in a file that is a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await mkdir(join(project, ".patina"));
      await symlink(join(outside, "s.db"), join(project, SESSION_FILE));
      expect(() => new SessionStore(project)).toThrow("is a link");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
