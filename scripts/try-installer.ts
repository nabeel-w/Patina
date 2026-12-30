// Uses an installed Patina the way a person would (#64). It is compiled to one program, because a computer without our
// tools has no Bun. See .github/workflows/installers.yml.
//
//   try <the installed patina program> <version> <model.cs>
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { APP_PROTOCOL_VERSION } from "../packages/app-protocol/src/messages.ts";

const [program, version, model] = process.argv.slice(2);
if (!program || !version || !model) throw new Error("Usage: try <patina program> <version> <model.cs>");
const windows = process.platform === "win32";

// Only what the system itself has, so that a tool of ours can't help.
const system = windows
  ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32")]
  : ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const kept = ["HOME", "TMPDIR", "SystemRoot", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA"];
const environment = Object.fromEntries(kept.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));

const folder = await mkdtemp(join(tmpdir(), "patina try "));
const project = join(folder, "bracket");

async function patina(args: string[], { input = "", path = system }: { input?: string; path?: string[] } = {}) {
  const running = Bun.spawn([resolve(program as string), ...args], {
    cwd: folder,
    env: { ...environment, PATH: path.join(delimiter) },
    stdin: new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, errors, code] = await Promise.all([
    new Response(running.stdout).text(),
    new Response(running.stderr).text(),
    running.exited,
  ]);
  return { out, code, all: `${out}${errors}` };
}

function expect(good: boolean, what: string, said: string) {
  if (!good) throw new Error(`Failed: ${what}. It said:\n${said}`);
  console.log(`✓ ${what}`);
}
const lines = (...messages: object[]) =>
  messages.map((it) => `${JSON.stringify({ jsonrpc: "2.0", ...it })}\n`).join("");

try {
  await mkdir(join(project, "model"), { recursive: true });
  await copyFile(model, join(project, "model/Bracket.cs"));

  const about = await patina(["--version"]);
  expect(about.out.startsWith(`patina ${version} (protocol `), `is version ${version}`, about.all);

  const built = await patina(["build", join(project, "model/Bracket.cs"), "--voxel", "0.5"]);
  const volume = Number(/Volume\s+([\d.]+) mm³/.exec(built.out)?.[1]);
  expect(built.code === 0 && volume > 39_000 && volume < 40_000, "builds the example bracket", built.all);
  const saved = await patina(["save", "--project", project, "--voxel", "0.5"]);
  expect(saved.code === 0 || saved.out.includes("Not passed"), "saves a version", saved.all);
  // The last step from a download to a part that another program can open (#7). VDB also needs the worker.
  const part = join(folder, "bracket.3mf");
  const exported = await patina(["export", "1", "--project", project, "--out", part]);
  expect(exported.code === 0 && (await stat(part)).size > 100_000, "exports the part as 3MF", exported.all);
  expect((await readFile(part)).subarray(0, 4).toString("latin1") === "PK\x03\x04", "the 3MF is a 3MF", exported.all);
  const voxels = join(folder, "bracket.vdb");
  const asVoxels = await patina(["export", "1", "--project", project, "--format", "vdb", "--out", voxels]);
  expect(asVoxels.code === 0 && (await stat(voxels)).size > 100_000, "exports the part as VDB", asVoxels.all);
  const report = join(folder, "report.pdf");
  const reported = await patina(["report", "1", "--project", project, "--format", "pdf", "--out", report]);
  expect(reported.code === 0 && (await stat(report)).size > 20_000, "writes a report as PDF", reported.all);
  expect((await readFile(report)).subarray(0, 5).toString() === "%PDF-", "the report is a PDF", reported.all);

  const agent = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "try", version: "1" } };
  const tools = await patina(["mcp", "--project", project], {
    input: lines(
      { id: 1, method: "initialize", params: agent },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/list" },
    ),
  });
  expect(tools.out.includes('"name":"read_project"'), "offers its tools to an agent", tools.all);

  const served = await patina(["serve", "--project", project], {
    input: lines({ id: 0, method: "hello", params: { version: APP_PROTOCOL_VERSION } }),
  });
  expect(/"id":0,.*"result"/.test(served.out), "answers the desktop app", served.all);

  if (!windows) {
    // Stands in for Claude Code, to see what Patina would have it run.
    const claude = join(folder, "claude");
    await writeFile(claude, '#!/bin/sh\necho "$@" >> "$(dirname "$0")/asked.txt"\n');
    await chmod(claude, 0o755);
    const connected = await patina(["connect", "claude", "--project", project], { path: [folder, ...system] });
    const asked = await readFile(join(folder, "asked.txt"), "utf8");
    expect(
      connected.code === 0 && /-- \S*patina mcp --project/.test(asked) && !asked.includes("$bunfs"),
      "connects Claude Code to the installed program",
      `${connected.all}${asked}`,
    );
  }
  console.log("\nThe installed Patina works.");
} finally {
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
