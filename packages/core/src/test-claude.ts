#!/usr/bin/env bun
/**
 * A stand-in for Claude Code's "--print" mode, for tests only. It uses the tools it is given over MCP, and writes the
 * lines that Patina reads. The model's name says what else it does: "busy" fails, "poor" runs out of its budget, "slow"
 * works until it is asked to stop, "stuck" doesn't stop even then, "silent" exits without a result, and "untooled" couldn't start Patina's tools.
 */
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const args = process.argv.slice(2);
const option = (name: string) => args[args.indexOf(name) + 1] ?? "";
const say = (entry: object) => console.log(JSON.stringify(entry));
const model = option("--model");
const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const next = async () => JSON.parse((await lines.next()).value ?? "{}");
const prompt = (await next()).message.content;

say({
  type: "system",
  subtype: "init",
  mcp_servers: [{ name: "patina", status: model === "untooled" ? "failed" : "connected" }],
  test: { args, prompt, settings: process.env.CLAUDE_CONFIG_DIR },
});
if (model === "stuck" || model === "untooled") await Bun.sleep(60_000);
if (model === "slow") {
  const asked = await next();
  if (asked.request?.subtype === "interrupt")
    say({ type: "result", subtype: "error_during_execution", is_error: true, total_cost_usd: 0.7 });
  while (!(await lines.next()).done);
  process.exit(0);
}
if (model === "silent") {
  console.error("Something went wrong.");
  process.exit(3);
}
console.log("This line isn't JSON.");
const server = JSON.parse(option("--mcp-config")).mcpServers.patina;
const mcp = new Client({ name: "test-claude", version: "0" });
await mcp.connect(new StdioClientTransport({ command: server.command, args: server.args }));
for (const [name, input] of [
  ["write_model", { file: "Part.cs", code: "// by the stand-in\n" }],
  ["check", { voxelSizeMm: 1 }],
] as const) {
  say({ type: "assistant", message: { content: [{ type: "tool_use", name: `mcp__patina__${name}`, input }] } });
  await mcp.callTool({ name, arguments: input });
}
await mcp.close();
say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }] } });
const modelUsage = {
  a: { inputTokens: 10, outputTokens: 2, cacheReadInputTokens: 60, cacheCreationInputTokens: 30 },
  b: { inputTokens: 10, outputTokens: 3 },
};
const ended =
  model === "busy"
    ? { subtype: "success", is_error: true, result: "The API is overloaded." }
    : model === "poor"
      ? { subtype: "error_max_budget_usd", is_error: true, errors: ["Reached maximum budget ($1)"] }
      : { subtype: "success", is_error: false, result: "Done. Every requirement passes!" };
say({ type: "result", ...ended, total_cost_usd: 0.4, modelUsage });
// Like the real one, it waits for more until its input ends.
while (!(await lines.next()).done);
process.exit(0);
