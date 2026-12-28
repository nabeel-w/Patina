#!/usr/bin/env node
// Writes latest.json, the list that Patina's window reads to look for updates (#65), beside a release's signed files.
//
//   node scripts/latest.mjs <folder> <version> [changelog section]
//
// It runs in release.yml after signing, in the job that builds nothing, so it uses only Node. The list isn't signed:
// each file's own signature is in it, and names the version it is for.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { notes, resultsChanges } from "./changelog.mjs";

const RELEASES = "https://github.com/nabeel-w/Patina/releases/download";
/** Tauri's name for each system, and the file that updates it. */
const FILES = {
  "darwin-aarch64": (version) => `patina-cad-${version}-macos-arm64.app.tar.gz`,
  "windows-x86_64": (version) => `patina-cad-${version}-windows-x64.exe`,
  "linux-x86_64": (version) => `patina-cad-${version}-linux-x64.deb`,
};

/** `read` gives a file of the release as text. `section` is the changelog's, which a rehearsal calls "Unreleased". */
export function latest(changelog, version, read, section = version) {
  const platforms = {};
  for (const [target, name] of Object.entries(FILES)) {
    const file = name(version);
    const signature = read(`${file}.minisig`);
    // The app refuses a signature without its version, so nobody could update.
    const comment = signature.split("\n").find((it) => it.startsWith("trusted comment: ")) ?? "";
    if (!comment.split("\t").includes(`version:${version}`))
      throw new Error(`The signature of ${file} doesn't say that it is for version ${version}.`);
    platforms[target] = {
      url: `${RELEASES}/v${version}/${file}`,
      signature: Buffer.from(signature).toString("base64"),
    };
  }
  return { version, notes: notes(changelog, section), results: resultsChanges(changelog, version, section), platforms };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [folder, version, section] = process.argv.slice(2);
  if (!folder || !version) {
    console.error("Usage: node scripts/latest.mjs <folder> <version> [changelog section]");
    process.exit(2);
  }
  const changelog = readFileSync("CHANGELOG.md", "utf8").replace(/\r\n/g, "\n");
  const list = latest(changelog, version, (name) => readFileSync(join(folder, name), "utf8"), section);
  writeFileSync(join(folder, "latest.json"), `${JSON.stringify(list, null, 2)}\n`);
  console.log(`Wrote latest.json for ${version}. ${list.results.length} releases change check results.`);
}
