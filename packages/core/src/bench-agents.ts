// The agents that "patina bench" can run with nobody at the keyboard (#40): Patina's own, Codex over ACP, and Claude
// Code with an API key. bench/README.md says why there are no others.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { environmentInProject, type FoundAgent, type Permission, talk } from "@patina/acp";
import { Agent, type Model, SessionStore, type Stop } from "@patina/agent";
import type { BenchAgent, Ended, Task, Worked } from "@patina/bench";
import { z } from "zod";
import { serverCommand, skillText } from "./connect.ts";
import { projectCore } from "./mcp.ts";
import { recordChecks } from "./record-checks.ts";

/** Patina's tools, by name. A test keeps this in step with the server. */
export const TOOLS = [
  "build",
  "check",
  "compare",
  "estimate",
  "keep_concept",
  "propose_requirements",
  "read_docs",
  "read_project",
  "render",
  "restore_best",
  "set_params",
  "write_model",
];

/** The ways agents write the name of a tool of Patina's server, such as "patina: build" and "mcp__patina__build". */
const PATINA_TOOL = new RegExp(`^(?:mcp__patina__|patina(?:_|: |\\.|/))(?:${TOOLS.join("|")})$`);
export const isPatinaTool = (title: string) => PATINA_TOOL.test(title);

/** Patina's tools, as another agent starts them, with a record of each check. */
export const toolsFor = ({
  project,
  checksFolder,
  withoutSimulation,
}: Pick<Task, "project" | "checksFolder" | "withoutSimulation">) => [
  ...serverCommand(project),
  "--record-checks",
  checksFolder,
  ...(withoutSimulation ? ["--without-simulation"] : []),
];

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const ENDED: Record<Stop["kind"], Ended["kind"]> = {
  answered: "finished",
  passed: "passed",
  // Never asked for in the benchmark.
  shapes: "finished",
  attempts: "attempts",
  tokens: "tokens",
  steps: "steps",
  no_improvement: "no_improvement",
  cost: "cost",
  cancelled: "stopped",
  failed: "error",
};

/** Patina's own agent, with the same tools, loop and limits as "patina chat". */
export const builtInAgent = (model: Model, core: typeof projectCore = projectCore, guided = false): BenchAgent => ({
  async work({ project, prompt, checksFolder, withoutSimulation, signal, budgetUsd, log }): Promise<Worked> {
    const store = new SessionStore(project);
    let agent: Agent | undefined;
    try {
      agent = await Agent.start({
        project,
        core: recordChecks(core(project, undefined, undefined, withoutSimulation), project, checksFolder),
        model,
        store,
        guided,
        ...(budgetUsd === undefined ? {} : { limits: { costUsd: budgetUsd } }),
        onEvent: (event) => {
          // The words come again as a whole reply, and the total is in the result.
          if (event.type !== "words" && event.type !== "usage") log(event);
        },
      });
      const stop = await agent.send(prompt, signal);
      const { inputTokens, outputTokens, costUsd } = agent.usage;
      return {
        ended: { kind: ENDED[stop.kind], ...(stop.kind === "answered" ? {} : { message: stop.message }) },
        tokens: { inputTokens, outputTokens },
        // Without a reply nothing was charged, so a failed first request doesn't count as a cost that isn't known.
        ...(agent.costUnknown ? {} : { costUsd: costUsd ?? 0 }),
        ownTools: 0,
      };
    } finally {
      await agent?.close();
      store.close();
    }
  },
});

/** Allows one step, and only one of Patina's tools. A step that isn't clearly that is refused. */
export function answerFor({ title, kind, tool, options }: Permission): string | undefined {
  // A title can be a shell command's own words, so it counts only for a kind of step that isn't one. Codex calls every
  // step "execute", but names the server and the tool apart from the title.
  const other = kind === "execute" || kind === "edit" || kind === "delete" || kind === "move";
  const patinas = tool ? tool.server === "patina" && TOOLS.includes(tool.name) : !other && isPatinaTool(title);
  if (!patinas) return undefined;
  return options.find((it) => it.kind === "allow_once")?.id;
}

/** An agent over ACP. It uses its own login and settings, which Patina never sees. */
export const acpAgent = (agent: FoundAgent, start: typeof talk = talk): BenchAgent => ({
  async work(task): Promise<Worked> {
    const { project, prompt, signal, log } = task;
    let ended: Ended = { kind: "error", message: `${agent.name} ended without an answer.` };
    let costUsd: number | undefined;
    const own = new Set<string>();
    let sent = false;
    const result = await start({
      agent,
      project,
      tools: toolsFor(task),
      signal,
      conversation: {
        next: async () => {
          if (sent) return undefined;
          sent = true;
          return prompt;
        },
        turn: () => new AbortController().signal, // `signal` stops the agent as a whole.
        choose: async (permission) => {
          const answer = answerFor(permission);
          log({ type: "permission", title: permission.title, input: permission.input, allowed: answer !== undefined });
          return answer;
        },
        show: (event) => {
          log(event);
          if (event.type === "tool" && event.title && !isPatinaTool(event.title)) own.add(event.id);
          else if (event.type === "cost" && event.currency === "USD") costUsd = event.amount;
          else if (event.type === "failed") ended = { kind: "error", message: event.message };
          else if (event.type === "stopped")
            ended =
              event.reason === "end_turn"
                ? { kind: "finished" }
                : { kind: "finished", message: `It stopped early: ${event.reason.replaceAll("_", " ")}.` };
        },
      },
    });
    if (!result.ok) ended = { kind: "error", message: result.message };
    return { ended: signal.aborted ? { kind: "stopped" } : ended, costUsd, ownTools: own.size };
  },
});

/** The lines of Claude Code's "stream-json" output that matter here. Everything else is only kept in the transcript. */
const ClaudeLine = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("system"),
    subtype: z.string(),
    mcp_servers: z.array(z.object({ name: z.string(), status: z.string() })).optional(),
  }),
  z.object({
    type: z.literal("assistant"),
    message: z.object({ content: z.array(z.object({ type: z.string(), name: z.string().optional() })) }),
  }),
  z.object({
    type: z.literal("result"),
    subtype: z.string(),
    is_error: z.boolean().optional(),
    result: z.string().optional(),
    errors: z.array(z.string()).optional(),
    total_cost_usd: z.number().optional(),
    /** By model, for the whole run. "usage" leaves out the last reply when the budget runs out. */
    modelUsage: z
      .record(
        z.string(),
        z.object({
          inputTokens: z.number(),
          outputTokens: z.number(),
          cacheReadInputTokens: z.number().default(0),
          cacheCreationInputTokens: z.number().default(0),
        }),
      )
      .optional(),
  }),
]);

/** What starts Claude Code with only Patina's tools, and only ever with an API key: "--bare" never reads a login. */
export function claudeArguments(
  task: Pick<Task, "project" | "checksFolder" | "withoutSimulation" | "budgetUsd">,
  model: string,
): string[] {
  const [command, ...args] = toolsFor(task);
  return [
    "--bare",
    "--print",
    "--verbose", // "stream-json" needs it.
    ...["--output-format", "stream-json"],
    ...["--input-format", "stream-json"], // So that it can be asked to stop, and still say what it cost.
    ...["--model", model],
    ...["--mcp-config", JSON.stringify({ mcpServers: { patina: { command, args } } })],
    "--strict-mcp-config",
    ...["--tools", ""],
    ...["--allowedTools", "mcp__patina"],
    ...["--permission-prompts", "none"],
    "--no-session-persistence",
    // What "patina connect claude" gives the user's own Claude Code, without its heading.
    ...["--append-system-prompt", skillText().replace(/^---\n.*?\n---\n/s, "")],
    ...(task.budgetUsd === undefined ? [] : ["--max-budget-usd", String(task.budgetUsd)]),
  ];
}

/** How long Claude Code gets to stop by itself, and then to exit, before Patina ends it. */
const STOP_MS = 10_000;
const EXIT_MS = 3_000;

/** `program` is the user's own Claude Code, as a command. */
export const claudeAgent = (program: string[], model: string, stopMs = STOP_MS): BenchAgent => ({
  async work(task): Promise<Worked> {
    const { project, prompt, scratch, signal, log } = task;
    if (signal.aborted) return { ended: { kind: "stopped" }, costUsd: 0 };
    let running: Bun.Subprocess<"pipe", "pipe", "pipe">;
    try {
      running = Bun.spawn([...program, ...claudeArguments(task, model)], {
        cwd: project,
        // An empty settings folder, so that neither a login nor the user's own settings can be used by mistake.
        env: { ...environmentInProject(), CLAUDE_CONFIG_DIR: scratch },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (error) {
      return { ended: { kind: "error", message: `Claude Code couldn't be started. ${messageOf(error)}` }, costUsd: 0 };
    }
    const send = (entry: object) => {
      try {
        running.stdin.write(`${JSON.stringify(entry)}\n`);
        running.stdin.flush();
      } catch {} // It has already ended, which the output shows.
    };
    const timers: Timer[] = [];
    const kill = () => {
      running.kill();
      timers.push(setTimeout(() => running.kill("SIGKILL"), EXIT_MS));
    };
    // Asked first, because a process that is killed never says what it cost. This is how Anthropic's SDK interrupts it.
    const end = () => {
      send({ type: "control_request", request_id: "stop", request: { subtype: "interrupt" } });
      timers.push(setTimeout(kill, stopMs));
    };
    signal.addEventListener("abort", end, { once: true });
    send({ type: "user", message: { role: "user", content: prompt } });
    const worked: Worked = { ended: { kind: "error" }, ownTools: 0 };
    let started = false;
    let finished = false;
    let problem: string | undefined;
    const read = (text: string) => {
      if (!text.trim()) return;
      let entry: unknown;
      try {
        entry = JSON.parse(text);
      } catch {
        log({ type: "unreadable", text: text.slice(0, 2000) });
        return;
      }
      log(entry);
      const parsed = ClaudeLine.safeParse(entry);
      if (!parsed.success) return;
      const it = parsed.data;
      if (it.type === "system") {
        started ||= it.subtype === "init";
        const failed = it.mcp_servers?.find((server) => server.name === "patina" && server.status === "failed");
        if (failed) {
          problem = "Claude Code couldn't start Patina's tools.";
          worked.costUsd = 0; // It hasn't asked the model anything yet.
          kill();
        }
      } else if (it.type === "assistant") {
        const own = it.message.content.filter((part) => part.type === "tool_use" && !isPatinaTool(part.name ?? ""));
        worked.ownTools = (worked.ownTools ?? 0) + own.length;
      } else {
        finished = true;
        running.stdin.end(); // There is nothing more to ask, so it exits.
        timers.push(setTimeout(kill, stopMs));
        worked.costUsd = it.total_cost_usd;
        const models = Object.values(it.modelUsage ?? {});
        if (models.length)
          worked.tokens = {
            inputTokens: models.reduce(
              (sum, used) => sum + used.inputTokens + used.cacheReadInputTokens + used.cacheCreationInputTokens,
              0,
            ),
            outputTokens: models.reduce((sum, used) => sum + used.outputTokens, 0),
          };
        const said = it.result || it.errors?.join(" ") || it.subtype;
        if (it.subtype === "error_max_budget_usd") worked.ended = { kind: "cost", message: said };
        else if (it.is_error || it.subtype !== "success") worked.ended = { kind: "error", message: said };
        else worked.ended = { kind: "finished" };
      }
    };
    const reading = (async () => {
      const decoder = new TextDecoder();
      let rest = "";
      for await (const chunk of running.stdout) {
        const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
        rest = lines.pop() ?? "";
        lines.forEach(read);
      }
      read(rest);
    })();
    const errors = new Response(running.stderr).text();
    try {
      const code = await running.exited;
      // Something it started may still hold the output open, which must not hold up the run.
      const wait = <T>(work: Promise<T>) => Promise.race([work, Bun.sleep(EXIT_MS).then(() => undefined)]);
      await wait(reading);
      if (problem) worked.ended = { kind: "error", message: problem };
      else if (signal.aborted) worked.ended = { kind: "stopped" };
      else if (!finished) {
        const words = ((await wait(errors)) ?? "").trim().slice(-500);
        worked.ended = { kind: "error", message: `Claude Code stopped with exit code ${code}. ${words}`.trim() };
        if (!started) worked.costUsd = 0;
      }
      return worked;
    } catch (error) {
      return { ...worked, ended: { kind: "error", message: messageOf(error) } };
    } finally {
      signal.removeEventListener("abort", end);
      timers.forEach(clearTimeout);
      reading.catch(() => {});
      errors.catch(() => {});
    }
  },
});

/** Only whether there is a key. Claude Code reads it itself. */
export const hasAnthropicKey = (env: Record<string, string | undefined> = process.env) =>
  Boolean(env.ANTHROPIC_API_KEY?.trim());

/** What can change a result. A run's own folder, or a note elsewhere in the repository, can't. */
const SOURCES = ["packages", "worker", "sandbox", "bench/problems", "package.json", "bun.lock"];

/**
 * The commit that Patina runs from, because its instructions, tools and checks all change the result. Changes that
 * aren't committed add a hash of their own, so that two different sets of them never look the same.
 */
export async function sourceOf(root: string): Promise<string> {
  const git = async (...args: string[]) => {
    const running = Bun.spawn(["git", ...args], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const text = await new Response(running.stdout).text();
    if ((await running.exited) !== 0) throw new Error(`git ${args[0]} failed.`);
    return text;
  };
  try {
    const commit = (await git("rev-parse", "--short=12", "HEAD")).trim();
    const changes = await git("diff", "HEAD", "--binary", "--no-ext-diff", "--no-color", "--", ...SOURCES);
    const added = (await git("ls-files", "--others", "--exclude-standard", "-z", "--", ...SOURCES))
      .split("\0")
      .filter(Boolean);
    if (!changes && !added.length) return commit;
    const hash = createHash("sha256").update(changes);
    for (const name of added.sort()) hash.update(`\0${name}\0`).update(await readFile(join(root, name)));
    return `${commit} with changes ${hash.digest("hex").slice(0, 12)}`;
  } catch {
    return "unknown";
  }
}
