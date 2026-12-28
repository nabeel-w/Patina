import { expect, test } from "bun:test";
import { COLOURS } from "@patina/ui";
import { bytesOf, endedText, TERMINAL_THEME } from "./terminal.ts";

test("output comes as bytes, so that a character split between two pieces joins up", () => {
  const pound = new TextEncoder().encode("£");
  const [first, second] = [pound.slice(0, 1), pound.slice(1)].map((it) => Buffer.from(it).toString("base64"));
  const joined = new Uint8Array([...bytesOf(first ?? ""), ...bytesOf(second ?? "")]);
  expect(new TextDecoder().decode(joined)).toBe("£");
});

test("a program's end is said plainly", () => {
  expect(endedText(0)).toBe("It has finished.");
  expect(endedText(2)).toBe("It stopped with code 2.");
  expect(endedText(null)).toBe("It was stopped.");
});

test("the terminal uses Patina's colours", () => {
  expect(TERMINAL_THEME.background).toBe(COLOURS.soot);
  expect(TERMINAL_THEME.foreground).toBe(COLOURS.bone);
  expect(TERMINAL_THEME.cursor).toBe(COLOURS.rust);
  expect(TERMINAL_THEME.selectionBackground).toBe(COLOURS.seam);
});

test('the shell knows the same providers as "patina keys"', async () => {
  const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();
  const names = (list: string | undefined) => list?.split(",").map((it) => it.trim().replaceAll('"', ""));
  const rust = (await read("../../src-tauri/src/terminal.rs")).match(
    /pub const PROVIDERS: \[&str; \d+\] = \[([^\]]*)\]/,
  );
  const agent = (await read("../../../../packages/agent/src/providers.ts")).match(/PROVIDER_NAMES = \[([^\]]*)\]/);
  expect(names(rust?.[1])).toEqual(names(agent?.[1]) ?? ["missing"]);
  expect(names(rust?.[1])).toContain("anthropic");
});
