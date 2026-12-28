import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memorySecrets, type Secrets } from "@patina/agent";
import { SettingsView } from "@patina/app-protocol";
import { readDefaults, readSettings, saveDefaults } from "./settings.ts";

let project: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "patina-settings-"));
});
afterEach(() => rm(project, { recursive: true, force: true }));

const ollama = (models: string[] | undefined) => async (url: string) => {
  if (models === undefined) throw new Error("connection refused");
  expect(url).toBe("http://localhost:11434/api/tags");
  return Response.json({ models: models.map((name) => ({ name })) });
};

const deps = (secrets: Secrets, models?: string[], claude: string | null = null) => ({
  secrets,
  which: (name: string) => (name === "claude" ? claude : null),
  fetch: ollama(models),
  materials: ["pla-fdm", "alsi10mg-lpbf"],
});

test("says which ways to a model are ready, in the order to try them, and never a key", async () => {
  const secrets = memorySecrets({ "key:anthropic": '{"apiKey":"sk-ant-secret"}' });
  await mkdir(join(project, ".claude", "skills", "patina"), { recursive: true });
  await writeFile(join(project, ".claude", "skills", "patina", "SKILL.md"), "Patina");
  const view = await readSettings(project, deps(secrets, ["qwen3:4b", "bad name; rm"], "/usr/bin/claude"));
  expect(SettingsView.parse(view)).toEqual(view);
  expect(view.claude).toEqual({ installed: true, connected: true });
  expect(view.chatgpt).toEqual({ signedIn: false });
  expect(view.keys.map((it) => [it.provider, it.kept])).toEqual([
    ["anthropic", true],
    ["openai", false],
    ["bedrock", false],
    ["openrouter", false],
    ["gateway", false],
  ]);
  // A model's name is shown only when it looks like one.
  expect(view.local).toEqual({ reachable: true, models: ["qwen3:4b"], url: "http://localhost:11434" });
  expect(view.keychain).toBe(true);
  expect(JSON.stringify(view)).not.toContain("sk-ant-secret");
});

test("without Claude Code, Ollama or a keychain, says so", async () => {
  const broken: Secrets = {
    get: async () => {
      throw new Error("no keychain");
    },
    set: async () => {
      throw new Error("no keychain");
    },
    delete: async () => false,
  };
  const view = await readSettings(project, deps(broken));
  expect(view.claude).toEqual({ installed: false, connected: false });
  expect(view.local.reachable).toBe(false);
  expect(view.keychain).toBe(false);
  expect(view.defaults).toEqual({});
});

test("defaults are kept with the keys, and a material Patina doesn't know is refused", async () => {
  const secrets = memorySecrets();
  await saveDefaults(secrets, { material: "pla-fdm", voxelMm: 0.4, timeSeconds: 300 }, ["pla-fdm"]);
  expect(await readDefaults(secrets)).toEqual({ material: "pla-fdm", voxelMm: 0.4, timeSeconds: 300 });
  await expect(saveDefaults(secrets, { material: "unobtainium" }, ["pla-fdm"])).rejects.toThrow("no material");
  await expect(saveDefaults(secrets, { voxelMm: 50 }, ["pla-fdm"])).rejects.toThrow();
  // Something else in the keychain's entry is ignored, rather than trusted.
  await secrets.set("settings:defaults", '{"voxelMm":-1}');
  expect(await readDefaults(secrets)).toEqual({});
  await secrets.set("settings:defaults", "not json");
  expect(await readDefaults(secrets)).toEqual({});
});
