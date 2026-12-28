import assert from "node:assert/strict";
import { test } from "node:test";
import { latest } from "./latest.mjs";

const changelog = `# Changelog

## [Unreleased]

### Check results

- \`mass\` is lower (#3)

### Fixed

- A crash (#4)

## [0.2.0] - 2027-02-01

### Added

- Sliders (#2)

## [0.1.0] - 2027-01-01

### Check results

- First checks (#1)
`;
const signed = (version) => (name) =>
  `untrusted comment: x\nRUabc\ntrusted comment: Patina ${version}, ${name}\tversion:${version}\nabc\n`;

test("lists each system's file with its signature, and the notes", () => {
  const list = latest(changelog, "0.2.0", signed("0.2.0"));
  assert.equal(list.version, "0.2.0");
  assert.equal(list.notes, "### Added\n\n- Sliders (#2)");
  assert.deepEqual(Object.keys(list.platforms), ["darwin-aarch64", "windows-x86_64", "linux-x86_64"]);
  const mac = list.platforms["darwin-aarch64"];
  assert.equal(
    mac.url,
    "https://github.com/nabeel-w/Patina/releases/download/v0.2.0/patina-cad-0.2.0-macos-arm64.app.tar.gz",
  );
  assert.match(Buffer.from(mac.signature, "base64").toString(), /version:0\.2\.0/);
});

test("says which releases change results, for people who skipped some, and never later ones", () => {
  assert.deepEqual(latest(changelog, "0.2.0", signed("0.2.0")).results, [
    { version: "0.1.0", text: "- First checks (#1)" },
  ]);
  assert.deepEqual(latest(changelog, "0.3.0", signed("0.3.0"), "Unreleased").results, [
    { version: "0.3.0", text: "- `mass` is lower (#3)" },
    { version: "0.1.0", text: "- First checks (#1)" },
  ]);
});

test("refuses a signature for another version, or for none", () => {
  assert.throws(() => latest(changelog, "0.2.0", signed("0.1.0")), /doesn't say that it is for version 0\.2\.0/);
  assert.throws(() => latest(changelog, "0.2.0", () => "trusted comment: Patina 0.2.0\n"), /doesn't say/);
});
