// Lets a real copy of Patina update itself (#65), on macOS and Windows. Needs "bun run installer 0.0.2" first.
//
//   bun scripts/try-update.ts
//
// It makes version 0.0.1 of the app, which trusts a key made here and a stand-in for GitHub on this computer. A small
// script in that copy's page presses the buttons. On Windows it installs Patina for this user, so run it on CI only.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { bundleApp, desktop } from "./bundle.ts";
import { root } from "./tools.ts";

/** Its own settings, so that a developer's own copy keeps theirs. */
const IDENTIFIER = "io.github.nabeel-w.patina-cad.updatetest";
const windows = process.platform === "win32";
if (!windows && process.platform !== "darwin") throw new Error("On Linux, Patina doesn't install its updates itself.");
if (windows && !process.env.CI) throw new Error("On Windows this installs Patina for you, so it runs only on CI.");
const [from, to] = ["0.0.1", "0.0.2"];
const name = windows ? "windows-x64" : "macos-arm64";
const target = windows ? "windows-x86_64" : "darwin-aarch64";
const update = join(root, "dist/release", `patina-cad-${to}-${name}.${windows ? "exe" : "app.tar.gz"}`);
const bytes = await readFile(update);

// The same as minisign's own files, so that no key has to be kept anywhere for this.
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const id = randomBytes(8);
const base64 = (...parts: Uint8Array[]) => Buffer.concat(parts).toString("base64");
const rawKey = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
const pubkey = Buffer.from(`untrusted comment: test\n${base64(Buffer.from("Ed"), id, rawKey)}\n`).toString("base64");
const comment = `Patina ${to}, test\tversion:${to}`;
const signature = sign(null, createHash("blake2b512").update(bytes).digest(), privateKey);
const whole = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
const signed = Buffer.from(
  `untrusted comment: test\n${base64(Buffer.from("ED"), id, signature)}\ntrusted comment: ${comment}\n${base64(whole)}\n`,
).toString("base64");

const asked: string[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    asked.push(path);
    if (path === "/update") return new Response(bytes);
    if (path !== "/latest.json") return new Response("", { status: 404 });
    const platforms = { [target]: { url: new URL("/update", request.url).href, signature: signed } };
    return Response.json({ version: to, notes: "- A test", results: [], platforms });
  },
});

const work = join(root, "dist/update");
await rm(work, { recursive: true, force: true });
await mkdir(join(work, "project/model"), { recursive: true });
await cp(join(root, "examples/bracket/model/Bracket.cs"), join(work, "project/model/Bracket.cs"));

// The person's part: they let Patina look, and press Install. Only this copy's page has it.
const page = join(desktop, "out/index.html");
const original = await readFile(page, "utf8");
const presses = `<script>setInterval(() => { for (const it of document.querySelectorAll("button"))
  if (["Yes, look", "Install and restart"].includes(it.textContent) && !it.disabled) it.click(); }, 1000)</script>`;
let bundles: string;
try {
  await writeFile(page, original.replace("</head>", `${presses}</head>`));
  bundles = await bundleApp(from, windows ? "nsis" : "app", join(root, `dist/patina-${name}`), {
    identifier: IDENTIFIER,
    plugins: {
      updater: {
        pubkey,
        endpoints: [new URL("/latest.json", server.url).href.replace("localhost", "127.0.0.1")],
        requireSignedVersion: true,
        dangerousInsecureTransportProtocol: true,
      },
    },
  });
} finally {
  await writeFile(page, original);
}

let folder: string;
if (windows) {
  const [setup] = (await readdir(bundles)).filter((it) => it.endsWith(".exe"));
  if (!setup) throw new Error("There is no installer for the test copy.");
  await Bun.$`${join(bundles, setup)} /S`;
  folder = join(process.env.LOCALAPPDATA ?? "", "Patina");
} else {
  await cp(join(bundles, "Patina.app"), join(work, "Patina.app"), { recursive: true, verbatimSymlinks: true });
  folder = join(work, "Patina.app/Contents/MacOS");
}
const end = windows ? ".exe" : "";
const command = join(folder, `patina${end}`);
const versionNow = async () => {
  const said = await Bun.$`${command} --version`
    .nothrow()
    .quiet()
    .catch(() => undefined);
  return said?.exitCode === 0 ? said.stdout.toString().trim() : "";
};
/** The ids of the windows that run from the installed copy. */
const running = async (program: string): Promise<number[]> => {
  const said = windows
    ? await Bun.$`powershell -NoProfile -Command ${`Get-Process ${program} -ErrorAction SilentlyContinue | ForEach-Object Id`}`
        .nothrow()
        .quiet()
    : await Bun.$`pgrep -f ${join(folder, program)}`.nothrow().quiet();
  return said.stdout.toString().split(/\s+/).filter(Boolean).map(Number);
};
const until = async (what: string, seconds: number, done: () => Promise<boolean>) => {
  const started = performance.now();
  while (!(await done())) {
    if (performance.now() - started > seconds * 1000)
      throw new Error(`${what} didn't happen in ${seconds} s. It asked for: ${asked.join(", ") || "nothing"}.`);
    await Bun.sleep(1000);
  }
  console.log(`${what} after ${((performance.now() - started) / 1000).toFixed(0)} s.`);
};

const before = await versionNow();
if (!before) throw new Error("The test copy doesn't run.");
const first = Bun.spawn([join(folder, `patina-desktop${end}`), join(work, "project")], {
  stdio: ["ignore", "inherit", "inherit"],
});
try {
  await until("The old window closed", 120, async () => first.exitCode !== null || first.signalCode !== null);
  await until("The new window opened", 180, async () =>
    (await running("patina-desktop")).some((it) => it !== first.pid),
  );
  await until("Its core started", 60, async () => (await running(windows ? "patina" : "patina serve")).length > 0);
  // Not earlier: on Windows, running the command while the installer replaces it would be in its way.
  const after = await versionNow();
  if (!after.startsWith(`patina ${to} `)) throw new Error(`The command says that it is ${after || "broken"}.`);
  if (!windows) await Bun.$`codesign --verify --deep --strict ${join(work, "Patina.app")}`;
  await Bun.sleep(5000);
  if (!(await running("patina-desktop")).length) throw new Error("The new window closed again.");
  console.log(`\nPatina updated itself from ${from} to ${to}.`);
} finally {
  for (const id of await running("patina-desktop")) process.kill(id);
  server.stop(true);
  // Only what the test copy kept, under the name that only it has.
  if (!windows)
    for (const kept of ["WebKit", "Caches"])
      await rm(join(homedir(), "Library", kept, IDENTIFIER), { recursive: true, force: true });
}
