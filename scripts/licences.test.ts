// The licences that may ship in Patina's installers (#64).
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAgreed, noticesOf, packagesOfPages } from "./licences.ts";

test.each([
  ["MIT", true],
  ["MIT/Apache-2.0", true],
  ["(MIT AND Zlib)", true],
  ["GPL-3.0-only OR MIT", true],
  ["Apache-2.0 WITH LLVM-exception OR GPL-2.0-only", true],
  ["(MIT OR GPL-3.0-only) AND Unicode-3.0", true],
  ["GPL-3.0-only", false],
  ["MIT AND LGPL-3.0-or-later", false],
  ["(MIT OR Apache-2.0) AND GPL-2.0-only", false],
  ["Apache-2.0 WITH Some-other-exception", false],
  ["MIT OR", false],
  ["MIT) OR (MIT", false],
  ["(MIT", false],
  ["SEE LICENSE IN file", false],
  ["", false],
])("licence %j may ship: %p", (licence, expected) => {
  expect(isAgreed(licence)).toBe(expected);
});

test("lists every package, and each different text once", async () => {
  const folder = await mkdtemp(join(tmpdir(), "patina-licences-"));
  try {
    await writeFile(join(folder, "LICENSE"), "Copyright someone\r\n");
    await writeFile(join(folder, "index.js"), "");
    const it = { version: "1.0.0", licence: "MIT", folder };
    const text = await noticesOf("Title", [
      { ...it, name: "b" },
      { ...it, name: "a" },
    ]);
    expect(text.indexOf("a 1.0.0: MIT")).toBeLessThan(text.indexOf("b 1.0.0: MIT"));
    expect(text).toContain("a 1.0.0, b 1.0.0\n");
    expect(text.match(/Copyright someone/g)).toHaveLength(1);

    const none = await noticesOf("Title", [{ ...it, name: "c", folder: tmpdir(), source: "https://example.com" }]);
    expect(none).toContain("c 1.0.0: MIT. Its package has no licence text. See https://example.com");
    await expect(noticesOf("Title", [{ ...it, name: "d", licence: "GPL-3.0-only" }])).rejects.toThrow(
      "d 1.0.0: GPL-3.0-only",
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("finds what the window's pages use, with licences that may ship", async () => {
  const packages = await packagesOfPages();
  expect(packages.map((it) => it.name)).toEqual(expect.arrayContaining(["next", "react", "react-dom", "three", "zod"]));
  expect(packages.filter((it) => !isAgreed(it.licence))).toEqual([]);
});
