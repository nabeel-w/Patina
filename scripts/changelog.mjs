#!/usr/bin/env node
// Validates CHANGELOG.md, extracts release notes and prepares releases.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const FILE = "CHANGELOG.md";
const REPO = "https://github.com/nabeel-w/Patina";
const HEADINGS = ["Check results", "Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"];
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const LINK = /^\[[^\]]+\]: \S+$/;

// Blanks out HTML comments but keeps line numbers.
const visible = (text) => text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ""));

export function parse(text) {
  const sections = [];
  visible(text)
    .split("\n")
    .forEach((line, i) => {
      if (line.startsWith("## ")) {
        const m = line.match(/^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?\s*$/);
        sections.push({ name: m?.[1], date: m?.[2], line: i + 1, body: [], valid: Boolean(m) });
      } else if (sections.length && !LINK.test(line)) {
        sections.at(-1).body.push(line);
      }
    });
  return sections;
}

export function compare(a, b) {
  const [x, y] = [a.match(SEMVER), b.match(SEMVER)];
  for (const i of [1, 2, 3]) if (x[i] !== y[i]) return Number(x[i]) - Number(y[i]);
  if (x[4] === y[4]) return 0;
  if (!x[4] || !y[4]) return x[4] ? -1 : 1; // 1.0.0 comes after 1.0.0-beta
  const [p, q] = [x[4].split("."), y[4].split(".")];
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === q[i]) continue;
    if (p[i] === undefined || q[i] === undefined) return p[i] === undefined ? -1 : 1;
    const [n, m] = [/^\d+$/.test(p[i]), /^\d+$/.test(q[i])];
    if (n && m) return Number(p[i]) - Number(q[i]);
    if (n !== m) return n ? -1 : 1;
    return p[i] < q[i] ? -1 : 1;
  }
  return 0;
}

export function check(text) {
  const errors = [];
  const sections = parse(text);
  if (sections[0]?.name !== "Unreleased") errors.push('The first section must be "## [Unreleased]".');
  let previous;
  for (const s of sections) {
    if (!s.valid) {
      errors.push(`Line ${s.line}: write versions as "## [1.2.3] - 2027-01-31".`);
      continue;
    }
    s.body.forEach((line, i) => {
      if (line.startsWith("### ") && !HEADINGS.includes(line.slice(4).trim()))
        errors.push(`Line ${s.line + i + 1}: unknown heading "${line.slice(4).trim()}". Use ${HEADINGS.join(", ")}.`);
    });
    if (s.name === "Unreleased") {
      if (s !== sections[0]) errors.push(`Line ${s.line}: Unreleased appears more than once.`);
      continue;
    }
    if (!SEMVER.test(s.name)) {
      errors.push(`Line ${s.line}: "${s.name}" is not a valid version.`);
      continue;
    }
    if (!s.date) errors.push(`Line ${s.line}: version ${s.name} needs a date.`);
    if (!s.body.some((l) => l.startsWith("- "))) errors.push(`Line ${s.line}: version ${s.name} has no entries.`);
    if (previous && compare(previous, s.name) <= 0)
      errors.push(`Line ${s.line}: versions must run from newest to oldest.`);
    previous = s.name;
  }
  return errors;
}

export function notes(text, version) {
  const section = parse(text).find((s) => s.name === version);
  if (!section) throw new Error(`CHANGELOG.md has no section for ${version}.`);
  const body = section.body.join("\n").trim();
  if (!/^- /m.test(body)) throw new Error(`The ${version} section has no entries.`);
  return body;
}

/** The newest version that isn't "Unreleased", which tag.yml releases if it has no tag yet. */
export const newest = (text) => parse(text).find((s) => SEMVER.test(s.name ?? ""))?.name;

/** The notes for a release's page, where a link such as docs/guide.md leads nowhere: to the files of that version. */
export function releaseNotes(text, version) {
  const files = `${REPO}/blob/${SEMVER.test(version) ? `v${version}` : "main"}`;
  return notes(text, version).replace(/\]\((?![a-z]+:|#)([^)\s]+)\)/gi, `](${files}/$1)`);
}

/** What each release up to `version` says under "Check results", the newest first, for the list of updates (#65). */
export function resultsChanges(text, version, section = version) {
  const sections = parse(text);
  const from = sections.findIndex((s) => s.name === section);
  return sections.slice(Math.max(from, 0)).flatMap((s) => {
    const body = s.body.join("\n");
    const said = body.match(/^### Check results\s*$([\s\S]*?)(?=^### |(?![\s\S]))/m)?.[1]?.trim();
    return said ? [{ version: s.name === section ? version : s.name, text: said }] : [];
  });
}

export function release(text, version, date) {
  if (!SEMVER.test(version)) throw new Error(`"${version}" is not a valid version. Use 1.2.3 or 1.2.3-beta.1.`);
  notes(text, "Unreleased");
  const versions = parse(text)
    .map((s) => s.name)
    .filter((n) => SEMVER.test(n ?? ""));
  if (versions.length && compare(version, versions[0]) <= 0)
    throw new Error(`${version} must be newer than ${versions[0]}.`);
  const all = [version, ...versions];
  const links = [
    `[Unreleased]: ${REPO}/compare/v${version}...HEAD`,
    ...all.map((v, i) => `[${v}]: ${REPO}/${all[i + 1] ? `compare/v${all[i + 1]}...v${v}` : `releases/tag/v${v}`}`),
  ];
  const body = text
    .split("\n")
    .filter((l) => !LINK.test(l))
    .join("\n")
    .trimEnd();
  return `${body.replace(/^## \[Unreleased\][ \t]*$/m, `## [Unreleased]\n\n## [${version}] - ${date}`)}\n\n${links.join("\n")}\n`;
}

function main([command, version]) {
  const text = readFileSync(FILE, "utf8").replace(/\r\n/g, "\n");
  if (command === "check") {
    const errors = check(text);
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("CHANGELOG.md is valid.");
  } else if (command === "notes" && version) {
    console.log(releaseNotes(text, version));
  } else if (command === "newest") {
    console.log(newest(text) ?? "");
  } else if (command === "release" && version) {
    const next = release(text, version, new Date().toISOString().slice(0, 10));
    const errors = check(next);
    if (errors.length) throw new Error(errors.join("\n"));
    writeFileSync(FILE, next);
    console.log(`Moved Unreleased into ${version}. Open a pull request. Merging it publishes the release.`);
  } else {
    throw new Error("Usage: node scripts/changelog.mjs check | newest | notes <version> | release <version>");
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
