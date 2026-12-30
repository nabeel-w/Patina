// The desktop app's settings (#58): which ways to an AI model are ready, and the person's own defaults for new
// projects. Everything here is read from this computer. Keys and sign-ins are added, changed and removed only in a
// terminal panel, with "patina keys" and "patina chatgpt". The page only passes the keystrokes on, as for any terminal,
// and "patina serve" never sees a key: it learns only whether one is kept.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { keyName, loadChatGptAccount, OLLAMA_URL, PROVIDER_NAMES, PROVIDERS, type Secrets } from "@patina/agent";
import type { SettingsView } from "@patina/app-protocol";
import { DEFAULT_LIMITS } from "@patina/protocol";
import { z } from "zod";
import { SKILL_FILE } from "./connect.ts";

/** The person's defaults for new projects. Kept with the keys, not in a project, as the model picked last is. */
export const Defaults = z.object({
  material: z.string().min(1).max(100).optional(),
  voxelMm: z.number().min(0.05).max(5).optional(),
  timeSeconds: z
    .number()
    .positive()
    .max(7 * 24 * 60 * 60)
    .optional(),
  memoryMb: z.number().min(256).max(1_048_576).optional(),
});
export type Defaults = z.infer<typeof Defaults>;

const DEFAULTS = "settings:defaults";

/** The person's defaults, or none where the keychain can't be read or holds something that isn't them. */
export async function readDefaults(secrets: Secrets): Promise<Defaults> {
  try {
    const parsed = Defaults.safeParse(JSON.parse((await secrets.get(DEFAULTS)) ?? "{}"));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** Keeps the defaults. A material that Patina doesn't know is refused, so that a new project can't start with one. */
export async function saveDefaults(secrets: Secrets, defaults: Defaults, materials: string[]): Promise<void> {
  if (defaults.material !== undefined && !materials.includes(defaults.material))
    throw new Error(`There is no material "${defaults.material}". Choose one from the list.`);
  await secrets.set(DEFAULTS, JSON.stringify(Defaults.parse(defaults)));
}

export type SettingsDeps = {
  secrets: Secrets;
  /** Where a program is on the PATH, as `findProgram` says. */
  which: (name: string) => string | null;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  materials: string[];
};

/**
 * What the settings show, in the order the person would use them (#58): subscriptions first, then API keys, then
 * local models, then the defaults. Nothing secret is in it, only whether each is there.
 */
export async function readSettings(project: string, deps: SettingsDeps): Promise<SettingsView> {
  let keychain = true;
  const has = async (name: string) =>
    deps.secrets.get(name).then(
      (it) => it !== undefined,
      () => {
        keychain = false;
        return false;
      },
    );
  const keys = await Promise.all(
    PROVIDER_NAMES.map(async (provider) => ({
      provider,
      label: PROVIDERS[provider].label,
      kept: await has(keyName(provider)),
    })),
  );
  const chatgpt = await loadChatGptAccount(deps.secrets).then(
    (it) => it !== undefined,
    () => false,
  );
  return {
    claude: {
      installed: deps.which("claude") !== null,
      // "patina connect claude" leaves these instructions in the project, and "patina disconnect claude" takes them out.
      connected: existsSync(join(project, SKILL_FILE)),
    },
    chatgpt: { signedIn: chatgpt },
    keys,
    local: await localModels(deps.fetch),
    defaults: await readDefaults(deps.secrets),
    builtIn: { voxelMm: 0.5, timeSeconds: DEFAULT_LIMITS.timeSeconds, memoryMb: DEFAULT_LIMITS.memoryMb },
    materials: deps.materials,
    keychain,
  };
}

/** Ollama on this computer, and its models, or why it can't be reached. Quick, so the settings never wait long. */
async function localModels(fetch: SettingsDeps["fetch"]): Promise<SettingsView["local"]> {
  const root = OLLAMA_URL.replace(/\/v1$/, "");
  try {
    const response = await fetch(`${root}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return { reachable: false, models: [], url: root };
    const body = (await response.json()) as { models?: { name?: unknown }[] };
    const models = (body.models ?? [])
      .map((it) => it.name)
      .filter((it): it is string => typeof it === "string" && /^[\w.:/-]{1,100}$/.test(it))
      .slice(0, 100);
    return { reachable: true, models, url: root };
  } catch {
    return { reachable: false, models: [], url: root };
  }
}
