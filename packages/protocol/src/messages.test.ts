import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import { generate } from "../scripts/generate-csharp.ts";
import * as messages from "./messages.ts";

// The C# tests in worker/tests/Patina.Protocol.Tests read the same files.
const folder = join(import.meta.dir, "../samples");
const files = readdirSync(folder);

type Sample = { envelope: "Request" | "Response"; body?: string; message: { params?: unknown; result?: unknown } };
const read = (file: string): Sample => JSON.parse(readFileSync(join(folder, file), "utf8"));
const schemaFor = (name: string) => (messages as unknown as Record<string, z.ZodType>)[name] as z.ZodType;

test.each(files)("reads %s without losing anything", (file) => {
  const { envelope, body, message } = read(file);
  expect(schemaFor(envelope).parse(message)).toEqual(message);
  if (body) {
    const content = envelope === "Request" ? message.params : message.result;
    expect(schemaFor(body).parse(content)).toEqual(content);
  }
});

test("every method has a sample", () => {
  const seen = files.map((file) => (read(file).message as { method?: string }).method);
  expect(seen).toEqual(expect.arrayContaining(Object.values(messages.METHODS)));
});

test("compile errors need a line, column, code and message", () => {
  const diagnostic = { line: 14, column: 22, code: "CS1061", message: "No such method" };
  expect(messages.Diagnostic.safeParse(diagnostic).success).toBe(true);
  for (const field of Object.keys(diagnostic)) {
    expect(messages.Diagnostic.safeParse({ ...diagnostic, [field]: undefined }).success).toBe(false);
  }
});

test("generates C# for required, optional and fixed values", () => {
  const code = generate();
  expect(code).toContain(`public const int Current = ${messages.PROTOCOL_VERSION};`);
  expect(code).toContain("public required double VoxelSizeMm { get; init; }");
  expect(code).toContain("public IReadOnlyList<Diagnostic>? Diagnostics { get; init; }");
  expect(code).toContain('public string Jsonrpc { get; init; } = "2.0";');
});
