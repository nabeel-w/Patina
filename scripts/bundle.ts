// Puts the desktop app together with everything beside it. installer.ts uses it for a release, and try-update.ts for
// the copy that its test updates.
import { readdir, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { root, run } from "./tools.ts";

export const desktop = join(root, "apps/desktop");
const shell = join(desktop, "src-tauri");

/**
 * Bundles the app with the files of `packaged`, from pages that are built already. Returns the folder of the bundle.
 * Everything in `packaged` goes beside the app: in Resources on macOS, /usr/lib/patina-cad on Linux, and the program's
 * own folder on Windows. "installationFor" in packages/core/src/worker.ts looks in exactly these places.
 */
export async function bundleApp(
  version: string,
  bundle: "app" | "nsis" | "deb",
  packaged: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const files = await readdir(packaged, { withFileTypes: true });
  const resources = Object.fromEntries(
    files.map((it) => {
      const end = it.isDirectory() ? "/" : "";
      return [`${relative(shell, join(packaged, it.name)).replaceAll("\\", "/")}${end}`, `${it.name}${end}`];
    }),
  );
  const bundles = join(shell, "target/release/bundle", bundle === "app" ? "macos" : bundle);
  await rm(bundles, { recursive: true, force: true }); // An older version's installer may still be there.
  const config = { version, build: { beforeBuildCommand: "" }, bundle: { resources }, ...extra };
  await run(["bun", "x", "tauri", "build", "--ci", "--bundles", bundle, "--config", JSON.stringify(config)], desktop);
  return bundles;
}
