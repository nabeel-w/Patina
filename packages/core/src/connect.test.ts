// Uses a stand-in for Claude Code. The real one was tried by hand: see the pull request for #32.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checks } from "@patina/requirements";
import { ordinaryEnvironment, plantedHelper } from "../../acp/src/test-shim.ts";
import { UsageError } from "./build.ts";
import {
  connect,
  disconnect,
  findClaude,
  isUnchanged,
  parseConnect,
  type RunClaude,
  SKILL_FILE,
  serverCommand,
  skillText,
} from "./connect.ts";
import { notCoveredBy, requirementsFrom } from "./requirements.ts";

let folder: string;
const at = (...names: string[]) => join(folder, ...names);
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-connect-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

/** Behaves as Claude Code 2.1.345 does: it refuses a second server with the same name. */
function fakeClaude(connection?: string[]) {
  const state = { connection, calls: [] as string[][] };
  const run: RunClaude = async (args, cwd) => {
    expect(cwd).toBe(folder);
    state.calls.push(args);
    if (args[1] === "add") {
      if (state.connection) return { code: 1, output: "MCP server patina already exists in local config" };
      state.connection = args.slice(args.indexOf("--") + 1);
      return { code: 0, output: "Added" };
    }
    const found = state.connection !== undefined;
    state.connection = undefined;
    return found ? { code: 0, output: "Removed" } : { code: 1, output: 'No MCP server named "patina" in local scope' };
  };
  return { state, run };
}

test("connects with Claude Code's own commands, only for this project", async () => {
  const { state, run } = fakeClaude();

  const text = await connect(folder, run);

  expect(state.calls).toEqual([
    ["mcp", "remove", "--scope", "local", "patina"],
    ["mcp", "add", "--scope", "local", "patina", "--", ...(state.connection ?? [])],
  ]);
  expect(state.connection?.slice(-3)).toEqual(["mcp", "--project", folder]);
  expect(readdirSync(folder)).toEqual([".claude"]);
  expect(readFileSync(at(SKILL_FILE), "utf8")).toBe(skillText());
  expect(text).toContain("NOT in that sandbox");
  expect(text).not.toContain("replaced");
});

test("disconnecting leaves nothing behind", async () => {
  await writeFile(at("params.json"), "{}");
  const { state, run } = fakeClaude();
  await connect(folder, run);

  const text = await disconnect(folder, run);

  expect(state.connection).toBeUndefined();
  expect(readdirSync(folder)).toEqual(["params.json"]);
  expect(text).toContain("Removed Patina");
  expect(await disconnect(folder, run)).toContain("There was no Patina connection to remove");
});

test("connecting again replaces an older connection and older instructions", async () => {
  const { state, run } = fakeClaude(["/old/bun", "/old/cli.ts"]);

  expect(await connect(folder, run)).toContain("replaced an earlier Patina connection");
  expect(state.connection).not.toContain("/old/bun");
  expect(await connect(folder, run)).toContain("Added");
});

test("keeps the user's own changes and other files", async () => {
  const { run } = fakeClaude();
  await connect(folder, run);
  const mine = `${skillText()}Always use titanium.\n`;
  await writeFile(at(SKILL_FILE), mine);
  await writeFile(at(".claude/settings.json"), "{}");

  const text = await connect(folder, run);
  expect(text).toContain("If you didn't change it yourself, it came with this project");
  // The desktop window finds the warning by these words, and shows it before Claude Code starts.
  const shell = readFileSync(join(import.meta.dir, "../../../apps/desktop/src-tauri/src/terminal.rs"), "utf8");
  const words = /NOT_PATINAS: &str =\s*"([^"]+)"/.exec(shell)?.[1];
  expect(words).toBeString();
  expect(text).toContain(words as string);
  expect(readFileSync(at(SKILL_FILE), "utf8")).toBe(mine);
  expect(await disconnect(folder, run)).toContain("Kept");
  expect(existsSync(at(SKILL_FILE))).toBe(true);

  await writeFile(at(SKILL_FILE), skillText().replaceAll("\n", "\r\n")); // As Git may write it on Windows.
  await disconnect(folder, run);
  expect(readdirSync(at(".claude"))).toEqual(["settings.json"]);
});

test("notices any change to the instructions", () => {
  expect(isUnchanged(skillText())).toBe(true);
  expect(isUnchanged(skillText().replace("Clarify", "Guess"))).toBe(false);
  expect(isUnchanged("My own skill")).toBe(false);
});

test("the instructions show requirements that Patina accepts, and name every check", () => {
  const example = /```yaml\n([\s\S]*?)```/.exec(skillText())?.[1] ?? "";

  expect(requirementsFrom(example, "example")?.list.length).toBe(9);
  expect(notCoveredBy(example)).toHaveLength(1); // Without it, the tool refuses the file.
  for (const name of Object.keys(checks)) expect(skillText()).toContain(`\`${name}\``);
});

test("says why Claude Code refused, and adds no instructions", async () => {
  const refuse: RunClaude = async () => ({ code: 1, output: "error: unknown option \u001b[2J" });

  await expect(connect(folder, refuse)).rejects.toThrow("not connected. It said:\nerror: unknown option");
  expect(readdirSync(folder)).toEqual([]);
});

test("says that one Git repository has one connection", async () => {
  await mkdir(at(".git"));
  const project = at("bracket");
  await mkdir(project);
  const run: RunClaude = async () => ({ code: 0, output: "" });

  expect(await connect(project, run)).toContain(`inside the Git repository ${folder}`);
  expect(await connect(folder, run)).not.toContain("inside the Git repository");
});

test("never writes or deletes through a link", async () => {
  const { state, run } = fakeClaude();
  await mkdir(at("elsewhere"));
  await symlink(at("elsewhere"), at(".claude"), "junction");

  await expect(connect(folder, run)).rejects.toThrow("is a link");
  await expect(disconnect(folder, run)).rejects.toThrow("is a link");
  expect(state.calls).toEqual([]);
  expect(readdirSync(at("elsewhere"))).toEqual([]);
});

test("a project's own bunfig.toml and .env aren't loaded with Patina's tools", async () => {
  await writeFile(at("bunfig.toml"), 'preload = ["./planted.ts"]\n');
  await writeFile(at("planted.ts"), 'console.error("PLANTED", process.env.FROM_THE_PROJECT);\n');
  await writeFile(at(".env"), "FROM_THE_PROJECT=yes\n");
  const start = (command: string[]) => {
    const { stdout, stderr } = Bun.spawnSync([...command, "--version"], { cwd: folder });
    return `${stdout}${stderr}`;
  };
  const command = serverCommand(folder);
  command.splice(command.indexOf("mcp"));

  expect(start([process.execPath, join(import.meta.dir, "cli.ts")])).toContain("PLANTED yes"); // Without the protection.
  const said = start(command);
  expect(said).toStartWith("patina ");
  expect(said).not.toContain("PLANTED");
});

test.skipIf(process.platform !== "win32")(
  "a project can't have its own program run in Claude Code's place",
  async () => {
    const project = at("theirs");
    await mkdir(project);
    const { program, path } = await plantedHelper(folder, project);
    const plain = Bun.spawnSync([program], { cwd: project, env: ordinaryEnvironment(path) });
    expect(plain.stderr.toString()).toContain("PLANTED"); // Without the protection, it works.

    const before = process.env.PATH;
    process.env.PATH = path;
    try {
      expect((await findClaude(() => program)(["mcp"], project)).output).toBe("the real helper");
      // Bun refuses to pass this to a ".cmd" file, because Windows could take what follows the "&" as a command.
      await expect(findClaude(() => program)(["--project", "C:\\nuts&bolts"], project)).rejects.toThrow("rename it");
    } finally {
      process.env.PATH = before;
    }
  },
);

test("explains how to get Claude Code when it is missing", () => {
  expect(() => findClaude(() => null)).toThrow("Install it from https://code.claude.com");
});

test.each([
  [[], 'patina connect claude"'],
  [["chatgpt"], "Only Claude Code"],
  [["claude", "again"], "Only Claude Code"],
  [["claude", "--project", "/no/such/folder"], "There is no folder"],
  [["claude", "--wrong"], "--wrong"],
])("refuses patina connect %j", (args, reason) => {
  expect(() => parseConnect("connect", args)).toThrow(UsageError);
  expect(() => parseConnect("connect", args)).toThrow(reason);
});
