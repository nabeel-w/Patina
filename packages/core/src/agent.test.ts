import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { PassThrough, Writable } from "node:stream";
import type { FoundAgent } from "@patina/acp";
import { talk } from "@patina/acp";
import {
  type AgentDeps,
  beforeYouStart,
  listAgents,
  parseAgent,
  runAgentCommand,
  terminalConversation,
} from "./agent.ts";
import { UsageError } from "./build.ts";

const TEST_AGENT = join(import.meta.dir, "..", "..", "acp", "src", "test-agent.ts");
const bun = Bun.which("bun") ?? process.execPath;
const stand_in: FoundAgent = {
  id: "opencode",
  name: "OpenCode",
  command: "opencode",
  args: [TEST_AGENT],
  signIn: 'run "opencode auth login"',
  path: bun,
};

let project: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-agent-"));
});
afterEach(async () => {
  await rm(project, { recursive: true, force: true });
});

/** Runs the command with typed lines, each sent once the terminal asks for it. */
async function typing(lines: string[], args = ["opencode", "--project", project], found = [stand_in]) {
  let shown = "";
  const input = new PassThrough();
  const prompts = new Writable({
    write(chunk, _encoding, done) {
      shown += chunk.toString();
      done();
    },
  });
  const deps: AgentDeps = {
    find: () => found,
    talk,
    open: () => createInterface({ input, output: prompts, terminal: false }),
    write: (text) => {
      shown += text;
    },
  };
  let asked = 0;
  let done = false;
  const feeding = (async () => {
    while (!done) {
      const count = (shown.match(/(you|choose)> /g) ?? []).length;
      if (count > asked) {
        asked = count;
        const line = lines.shift();
        // With nothing left to type, the input ends, as with Ctrl-D.
        if (line === undefined) input.end();
        else input.write(`${line}\n`);
      }
      await Bun.sleep(5);
    }
  })();
  const code = await runAgentCommand(args, deps).finally(() => {
    done = true;
  });
  input.end();
  await feeding;
  return { code, shown };
}

describe("patina agent", () => {
  test("lists the agents it knows, and which are installed", () => {
    const text = listAgents([{ ...stand_in, path: "/usr/bin/opencode" }]);
    expect(text).toContain("✓ installed  opencode  OpenCode (opencode)");
    expect(text).toContain("✗ not found  gemini    Gemini CLI (gemini)");
    expect(text).toEndWith('Start one with "patina agent opencode".');
    expect(listAgents([])).toContain("None of them is installed");
  });

  test("refuses two names, and a folder that doesn't exist", () => {
    expect(() => parseAgent(["gemini", "codex"])).toThrow(UsageError);
    expect(() => parseAgent(["gemini", "--project", join(project, "missing")])).toThrow("There is no folder");
    expect(parseAgent(["--project", project])).toEqual({ name: undefined, project });
  });

  test("refuses an agent it doesn't know, and says how to get one that isn't installed", async () => {
    await expect(typing([], ["cursor", "--project", project])).rejects.toThrow('know an agent called "cursor"');
    const { code } = await typing([], ["gemini", "--project", project]);
    expect(code).toBe(1);
  });

  test("warns about the agent's own tools, then relays a conversation", async () => {
    const { code, shown } = await typing(["hello", "/exit"]);
    expect(code).toBe(0);
    expect(shown).toContain("OpenCode's own tools, such as its shell and file editing, are NOT in that sandbox");
    expect(shown).toContain("OpenCode handles your login and your plan's usage. Patina never sees either.");
    expect(shown).toContain("echo: hello");
    expect(shown).not.toContain("so that it asks before it changes a file");
    expect(beforeYouStart({ ...stand_in, name: "Codex", askFirstMode: "read-only" }, "/p")).toContain(
      'Patina sets Codex to its "read-only" mode, so that it asks before it changes a file.',
    );
  });

  test("asks the person which answer to give, with numbered choices", async () => {
    const { shown } = await typing(["ask", "1", "ask", "9"]);
    expect(shown).toContain(
      "The agent asks to: Delete model/Bracket.cs (delete)\n" +
        '    {\n      "command": "rm model/Bracket.cs\\u001b[2J"\n    }\n' +
        "  1. Allow (allows it this time)\n  2. Reject (refuses it this time)",
    );
    expect(shown).toContain("chose yes");
    // A number that isn't offered refuses, with the agent's own reject option.
    expect(shown).toContain("chose no");
  });

  test("shows the values a step would use, or says that the agent didn't give them", async () => {
    const late = (await typing(["ask late", "1"])).shown;
    expect(late).toContain(
      'The agent asks to: patina_set_params (other)\n    {\n      "values": {\n        "Plate": 7',
    );
    const silent = (await typing(["ask silent", "1"])).shown;
    expect(silent).toContain("patina_set_params (other)\n    The agent gave no details.");
    expect(silent).not.toContain("{}");
  });

  test("shows tool steps and plans as words, not colour", async () => {
    const { code, shown } = await typing(["tools"]);
    // The input ended, as with Ctrl-D, which ends the conversation cleanly.
    expect(code).toBe(0);
    expect(shown).toContain("  Plan:\n  1. Build it");
    expect(shown).toContain("  … build");
    expect(shown).toContain("  ✓ done: build");
    expect(shown).not.toContain("secret thoughts");
  });

  test("answers every line of piped input, even when it all arrives at once", async () => {
    const input = new PassThrough();
    input.end("hello\nask\n1\nagain\n");
    let shown = "";
    const sink = new Writable({
      write(chunk, _encoding, done) {
        shown += chunk.toString();
        done();
      },
    });
    const code = await runAgentCommand(["opencode", "--project", project], {
      find: () => [stand_in],
      talk,
      open: () => createInterface({ input, output: sink, terminal: false }),
      write: (text) => {
        shown += text;
      },
    });
    expect(code).toBe(0);
    expect(shown).toContain("echo: hello");
    expect(shown).toContain("chose yes");
    expect(shown).toContain("echo: again");
  });

  test("at a terminal, an answer typed before the question is shown doesn't answer it", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const lines = createInterface({ input, output, terminal: true });
    const conversation = terminalConversation(
      lines,
      () => {},
      () => {},
    );
    conversation.turn();
    input.write("1\r");
    await Bun.sleep(20);
    const permission = {
      title: "Delete model/Bracket.cs",
      options: [
        { id: "yes", name: "Allow", kind: "allow_once" as const },
        { id: "no", name: "Reject", kind: "reject_once" as const },
      ],
    };
    const choosing = conversation.choose(permission, new AbortController().signal);
    await Bun.sleep(20);
    input.write("2\r");
    expect(await choosing).toBe("no");
    // The early line waits for the next message instead.
    expect(await conversation.next()).toBe("1");
    lines.close();
  });

  test("a stopped question takes no answer", async () => {
    const lines = createInterface({ input: new PassThrough(), terminal: false });
    const conversation = terminalConversation(
      lines,
      () => {},
      () => {},
    );
    const stop = new AbortController();
    const choosing = conversation.choose(
      { title: "Run rm", options: [{ id: "yes", name: "Allow", kind: "allow_once" }] },
      stop.signal,
    );
    stop.abort();
    expect(await choosing).toBeUndefined();
    lines.close();
  });

  test("asks questions that arrive together one at a time, and each gets its own answer", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const lines = createInterface({ input, output, terminal: true });
    let shown = "";
    const conversation = terminalConversation(
      lines,
      (text) => {
        shown += text;
      },
      () => {},
    );
    const step = (title: string) => ({
      title,
      options: [
        { id: `${title}: yes`, name: "Allow", kind: "allow_once" as const },
        { id: `${title}: no`, name: "Reject", kind: "reject_once" as const },
      ],
    });
    const stop = new AbortController();
    const [first, second, third, fourth] = ["one", "two", "three", "four"].map((title) =>
      conversation.choose(step(title), stop.signal),
    );
    await Bun.sleep(20);
    expect(shown).toContain("asks to: one");
    expect(shown).not.toContain("asks to: two");
    input.write("1\r");
    expect(await first).toBe("one: yes");
    await Bun.sleep(20);
    expect(shown).toContain("asks to: two");
    input.write("2\r");
    expect(await second).toBe("two: no");
    await Bun.sleep(20);
    // Stopping the turn ends the open question, and the last one is never shown.
    stop.abort();
    expect(await Promise.all([third, fourth])).toEqual([undefined, undefined]);
    expect(shown).not.toContain("asks to: four");
    lines.close();
  });

  test("a second Ctrl-C ends a turn the agent won't stop", async () => {
    const lines = createInterface({ input: new PassThrough(), terminal: false });
    let ended = 0;
    const conversation = terminalConversation(
      lines,
      () => {},
      () => ended++,
    );
    const turn = conversation.turn();
    lines.emit("SIGINT");
    expect(turn.aborted).toBe(true);
    expect(ended).toBe(0);
    lines.emit("SIGINT");
    expect(ended).toBe(1);
    lines.close();
  });

  // Windows has no such signals: ending a process there gives it no chance to do anything.
  test.if(process.platform !== "win32").each([
    ["SIGTERM", 143],
    ["SIGHUP", 129],
    ["SIGINT", 130],
  ] as const)(
    "ends an agent that ignores a polite stop when Patina itself is ended with %s",
    async (name, code) => {
      const program = join(project, "opencode");
      await writeFile(program, `#!/bin/sh\nexec "${bun}" "${TEST_AGENT}" --stubborn\n`, { mode: 0o755 });
      const cli = join(import.meta.dir, "cli.ts");
      const running = Bun.spawn([bun, cli, "agent", "opencode", "--project", project], {
        env: { ...process.env, PATH: `${project}:${process.env.PATH}` },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
      });
      let agent: number | undefined;
      const alive = () => {
        try {
          return process.kill(agent as number, 0);
        } catch {
          return false;
        }
      };
      try {
        running.stdin.write("pid\nwait\n");
        await running.stdin.flush();
        let shown = "";
        for await (const chunk of running.stdout) {
          shown += new TextDecoder().decode(chunk);
          if (shown.includes("waiting")) break;
        }
        agent = Number(/pid (\d+)\./.exec(shown)?.[1]);
        expect(alive()).toBe(true);
        running.kill(name);
        expect(await running.exited).toBe(code);
        expect(alive()).toBe(false);
      } finally {
        running.kill("SIGKILL");
        if (agent && alive()) process.kill(agent, "SIGKILL");
      }
    },
    20_000,
  );

  test("gives the agent Patina's real tools, which it can call", async () => {
    const { shown } = await typing(["patina"]);
    expect(shown).toContain(
      "read_project read_docs propose_requirements write_model build check set_params restore_best keep_concept compare estimate render",
    );
    expect(shown).toContain("Offset");
  }, 30_000);
});
