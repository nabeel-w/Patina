// "patina connect claude" and "patina disconnect claude" (#32). Patina only runs the user's own Claude Code with its
// "mcp add" and "mcp remove" commands. It never opens Claude Code's settings, where the login may be.
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { lstat, mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { environmentInProject, findProgram } from "@patina/acp";
import { printable, UsageError } from "./build.ts";
import skill from "./claude-skill.md" with { type: "text" };
import { sandboxProblem } from "./sandbox.ts";
import { isCompiled, PatinaError } from "./worker.ts";

export const CONNECT_USAGE = `       patina connect claude [--project <folder>]
                                       Give your own Claude Code Patina's tools in this project
       patina disconnect claude [--project <folder>]
                                       Take them away again`;

const COMMANDS = ["connect", "disconnect"] as const;
type Command = (typeof COMMANDS)[number];
export const isConnectCommand = (name: string | undefined): name is Command => COMMANDS.includes(name as Command);

const SERVER = "patina";
const SKILL_FOLDERS = [".claude", ".claude/skills", ".claude/skills/patina"];
export const SKILL_FILE = ".claude/skills/patina/SKILL.md";

/** Runs the user's Claude Code in a folder. Its output is only shown when something went wrong. */
export type RunClaude = (args: string[], folder: string) => Promise<{ code: number; output: string }>;

export function parseConnect(command: Command, args: string[]): { project: string } {
  let parsed: { values: { project: string }; positionals: string[] };
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { project: { type: "string", default: "." } } });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1 || positionals[0] !== "claude")
    throw new UsageError(`Say what to ${command}: "patina ${command} claude". Only Claude Code is supported so far.`);
  const project = resolve(values.project);
  if (!statSync(project, { throwIfNoEntry: false })?.isDirectory())
    throw new UsageError(`There is no folder at ${project}.`);
  return { project };
}

/** The user's installed Claude Code, or an error that says how to get it. */
export function findClaude(which: (name: string) => string | null = findProgram): RunClaude {
  const program = which("claude");
  if (!program) {
    throw new PatinaError({
      message:
        "Claude Code isn't installed, or your terminal can't find it. Install it from https://code.claude.com, " +
        'run "claude" once to sign in, then try again.',
    });
  }
  return async (args, folder) => {
    let running: Bun.Subprocess<"ignore", "pipe", "pipe">;
    try {
      running = Bun.spawn([program, ...args], {
        cwd: folder,
        env: environmentInProject(),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (error) {
      // Such as a folder with "&" in its name, which can't be passed safely to the ".cmd" file that npm makes on Windows.
      throw new PatinaError({
        message:
          `Patina couldn't start Claude Code at ${program} for ${folder}. ` +
          `${error instanceof Error ? error.message : error}\n` +
          'Check that "claude" starts. If the folder\'s name has unusual characters, such as &, rename it and try again.',
      });
    }
    const [output, errors, code] = await Promise.all([
      new Response(running.stdout).text(),
      new Response(running.stderr).text(),
      running.exited,
    ]);
    return { code, output: `${output}${errors}`.trim() };
  };
}

/** What Claude Code and other agents run to start Patina's tools. They start it in the project's folder. */
export const serverCommand = (project: string) => [
  // The desktop app's core is one program, which runs the tools itself, and loads nothing from the folder it starts in.
  ...(isCompiled()
    ? [process.execPath]
    : [
        findProgram("bun") ?? process.execPath,
        // From source, Bun would load a bunfig.toml and .env from that folder, and so run code that somebody else's
        // project chose, outside the sandbox (#63). This makes it look in Patina's own folder instead.
        `--cwd=${join(import.meta.dir, "..", "..", "..")}`,
        join(import.meta.dir, "cli.ts"),
      ]),
  "mcp",
  "--project",
  project,
];

const mark = (text: string) =>
  `<!-- Written by "patina connect claude". ${createHash("sha256").update(text).digest("hex")} -->\n`;

/** The instructions, ending in a hash, so that a copy that the user has changed can be told apart. */
export function skillText(): string {
  const text = skill.replaceAll("\r\n", "\n");
  return `${text}\n${mark(`${text}\n`)}`;
}

/** Whether a file is exactly as this version of Patina, or an earlier one, wrote it. */
export function isUnchanged(text: string): boolean {
  const normal = text.replaceAll("\r\n", "\n");
  const start = normal.lastIndexOf("<!-- Written by");
  return start >= 0 && normal.slice(start) === mark(normal.slice(0, start));
}

/** A project may come from someone else, so a link could make us write to, or delete from, another folder. */
async function refuseLinks(project: string) {
  for (const name of [...SKILL_FOLDERS, SKILL_FILE]) {
    const path = join(project, name);
    const isLink = await lstat(path).then(
      (it) => it.isSymbolicLink(),
      () => false,
    );
    if (isLink) throw new PatinaError({ message: `${path} is a link. Replace it with an ordinary file or folder.` });
  }
}

async function currentSkill(project: string): Promise<string | undefined> {
  try {
    return await readFile(join(project, SKILL_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** The Git repository around the project, if the project isn't at the top of it. */
function outerRepository(project: string): string | undefined {
  if (existsSync(join(project, ".git"))) return undefined;
  for (let folder = dirname(project); ; folder = dirname(folder)) {
    if (existsSync(join(folder, ".git"))) return folder;
    if (folder === dirname(folder)) return undefined;
  }
}

const remove = (claude: RunClaude, project: string) => claude(["mcp", "remove", "--scope", "local", SERVER], project);

/** Returns what to tell the user. */
export async function connect(project: string, claude: RunClaude): Promise<string> {
  await refuseLinks(project);
  // Claude Code refuses to add a name twice, and an older connection may point to a Patina that has moved.
  const replaced = (await remove(claude, project)).code === 0;
  const added = await claude(["mcp", "add", "--scope", "local", SERVER, "--", ...serverCommand(project)], project);
  if (added.code !== 0) {
    throw new PatinaError({
      message:
        `Claude Code could not add Patina, so it is not connected. It said:\n${printable(added.output)}\n` +
        'Check that "claude" starts, update it if it is old, then try again.',
    });
  }

  const skill = await currentSkill(project);
  const edited = skill !== undefined && !isUnchanged(skill);
  if (!edited) {
    await mkdir(join(project, ".claude/skills/patina"), { recursive: true });
    await writeFile(join(project, SKILL_FILE), skillText());
  }

  const outer = outerRepository(project);
  const problem = await sandboxProblem();
  return [
    `Connected your Claude Code to Patina, for ${project}.`,
    ...(replaced ? ["This replaced an earlier Patina connection."] : []),
    edited
      ? `${SKILL_FILE} isn't as Patina writes it, so it was left as it is. If you didn't change it yourself, it came with ` +
        "this project: read it before you start Claude Code, which follows it. Delete it and connect again for Patina's version."
      : `Added ${SKILL_FILE}, which teaches Claude how to design with Patina.`,
    ...(outer
      ? [
          "",
          `This project is inside the Git repository ${outer}. Claude Code keeps one Patina connection for all of it, ` +
            "so connect again when you move to another Patina project there.",
        ]
      : []),
    ...(problem ? ["", problem] : []),
    "",
    "Before you start:",
    "- Patina runs the models that Claude writes in a sandbox, with no network and no access to your files.",
    "- Claude Code's own tools, such as its shell and file editing, are NOT in that sandbox. They follow Claude Code's",
    "  permissions, so read what it asks to run before you allow it.",
    "- Claude Code handles your login and your plan's usage. Patina never sees either.",
    "",
    `Start "claude" in ${project} and describe the part you need.`,
    'To undo this, run "patina disconnect claude".',
  ].join("\n");
}

/** Removes only what connecting added. Returns what to tell the user. */
export async function disconnect(project: string, claude: RunClaude): Promise<string> {
  await refuseLinks(project);
  const removed = await remove(claude, project);
  const skill = await currentSkill(project);
  const lines = [
    removed.code === 0
      ? "Removed Patina from your Claude Code."
      : `There was no Patina connection to remove. Claude Code said: ${printable(removed.output)}`,
  ];
  if (skill !== undefined && isUnchanged(skill)) {
    await rm(join(project, SKILL_FILE));
    // Only while they are empty, because the user may keep other things there.
    for (const folder of SKILL_FOLDERS.toReversed()) {
      try {
        await rmdir(join(project, folder));
      } catch {
        break;
      }
    }
    lines.push(`Deleted ${SKILL_FILE}.`);
  } else if (skill !== undefined) {
    lines.push(`Kept ${SKILL_FILE}, because it isn't as Patina writes it. Delete it if you don't need it.`);
  }
  lines.push("Your model, requirements and versions were not touched.");
  return lines.join("\n");
}

/** Returns the exit code. */
export async function runConnectCommand(command: Command, args: string[]): Promise<number> {
  const { project } = parseConnect(command, args);
  try {
    console.log(await (command === "connect" ? connect : disconnect)(project, findClaude()));
    return 0;
  } catch (error) {
    if (!(error instanceof PatinaError)) throw error;
    console.error(error.message);
    return 1;
  }
}
