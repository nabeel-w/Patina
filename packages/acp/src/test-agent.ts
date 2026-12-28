#!/usr/bin/env bun
/**
 * A stand-in for an ACP agent, for tests only. What it does depends on the message it gets:
 * "servers" sends back what Patina offered it, "ask" asks for permission, "ask late" says what the
 * step would do only just after asking, as OpenCode does, "ask silent" never says, "ask tool" asks as Codex does for an MCP tool, "wait" runs until it is cancelled,
 * "fail" fails that turn, "fail with details" says why apart from the message, "crash" exits, "tools" reports a tool call and a plan, and "patina" calls Patina's tools over MCP.
 * With "--design" it takes any message as a request, asks to run a shell command, and writes and checks a model.
 * Anything else is echoed. "--modes a,b" offers those session modes, starting in the first, and "--stuck" makes it refuse
 * to change it. "--auth" makes it ask for a sign-in, and "--protocol N" sets its ACP version.
 * "--stubborn" makes it ignore a polite stop and the end of its input, and "pid" says which process it is.
 */
import { agent, methods, ndJsonStream, RequestError } from "@agentclientprotocol/sdk";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const flags = process.argv.slice(2);
const protocol = flags.includes("--protocol") ? Number(flags[flags.indexOf("--protocol") + 1]) : undefined;

if (flags.includes("--stubborn")) {
  process.on("SIGTERM", () => {}).on("SIGHUP", () => {});
  setInterval(() => {}, 1000);
}

type Server = { name: string; command: string; args: string[] };
let offered: { capabilities?: unknown; servers?: Server[]; mode?: string } = {};
const modes = flags.includes("--modes") ? (flags[flags.indexOf("--modes") + 1] ?? "").split(",") : [];
const waiting = new Map<string, () => void>();

const app = agent({ name: "test-agent" })
  .onRequest(methods.agent.initialize, ({ params }) => {
    offered.capabilities = params.clientCapabilities;
    return { protocolVersion: protocol ?? params.protocolVersion, agentCapabilities: {} };
  })
  .onRequest(methods.agent.session.new, ({ params }) => {
    if (flags.includes("--auth")) throw RequestError.authRequired();
    offered = { ...offered, servers: params.mcpServers as Server[] };
    const [currentModeId] = modes;
    if (!currentModeId) return { sessionId: "session-1" };
    offered.mode = currentModeId;
    const availableModes = modes.map((id) => ({ id, name: id }));
    return { sessionId: "session-1", modes: { currentModeId, availableModes } };
  })
  .onRequest(methods.agent.session.setMode, ({ params }) => {
    if (flags.includes("--stuck")) throw new RequestError(-32603, "The mode is locked.");
    offered.mode = params.modeId;
    return {};
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => waiting.get(params.sessionId)?.())
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const text = params.prompt.map((it) => (it.type === "text" ? it.text : "")).join("");
    const say = (words: string) =>
      client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: words } },
      });
    if (flags.includes("--design")) {
      const update = (value: object) =>
        client.notify(methods.client.session.update, { sessionId: params.sessionId, update: value as never });
      const ask = (toolCallId: string, title: string) =>
        client.request(methods.client.session.requestPermission, {
          sessionId: params.sessionId,
          toolCall: { toolCallId, title, rawInput: { asked: title } },
          options: [
            { optionId: "always", name: "Always", kind: "allow_always" },
            { optionId: "yes", name: "Allow", kind: "allow_once" },
            { optionId: "no", name: "Reject", kind: "reject_once" },
          ],
        });
      await update({ sessionUpdate: "tool_call", toolCallId: "own", title: "whoami", status: "pending" });
      const shell = await ask("own", "whoami");
      const own = await ask("mcp", "patina: write_model");
      await say(JSON.stringify([shell.outcome, own.outcome]));
      const server = offered.servers?.[0];
      if (!server) throw new Error("No MCP server was offered.");
      const mcp = new Client({ name: "test-agent", version: "0" });
      await mcp.connect(new StdioClientTransport({ command: server.command, args: server.args }));
      await update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "patina: write_model", status: "completed" });
      await mcp.callTool({ name: "write_model", arguments: { file: "Part.cs", code: "// by the test agent\n" } });
      await mcp.callTool({ name: "check", arguments: { voxelSizeMm: 1 } });
      await mcp.close();
      await update({ sessionUpdate: "usage_update", used: 10, size: 100, cost: { amount: 0.25, currency: "USD" } });
    } else if (text === "servers") await say(JSON.stringify(offered));
    else if (text === "ask") {
      const answer = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: "call-1",
          title: "Delete model/Bracket.cs",
          kind: "delete",
          rawInput: { command: "rm model/Bracket.cs\u001b[2J" },
        },
        options: [
          { optionId: "yes", name: "Allow", kind: "allow_once" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      });
      await say(answer.outcome.outcome === "selected" ? `chose ${answer.outcome.optionId}` : "chose nothing");
    } else if (text === "ask late" || text === "ask silent") {
      const step = { toolCallId: "call-2", title: "patina_set_params", kind: "other" as const };
      const update = (value: object) =>
        client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { ...step, ...value } as never,
        });
      await update({ sessionUpdate: "tool_call", status: "pending", rawInput: {} });
      const asking = client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { ...step, status: "pending", rawInput: {} },
        options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
      });
      const rawInput = text === "ask late" ? { values: { Plate: 7 } } : {};
      await update({ sessionUpdate: "tool_call_update", status: "in_progress", rawInput });
      const { outcome } = await asking;
      await say(outcome.outcome === "selected" ? `chose ${outcome.optionId}` : "chose nothing");
    } else if (text === "ask tool") {
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call-3",
          title: "patina: write_model",
          kind: "execute",
          status: "in_progress",
          rawInput: { server: "patina", tool: "write_model", arguments: { file: "Part.cs" } },
        },
      });
      const { outcome } = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: "call-3", kind: "execute", status: "pending" },
        options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
      });
      await say(outcome.outcome === "selected" ? `chose ${outcome.optionId}` : "chose nothing");
    } else if (text === "fail") {
      throw new Error("The model is overloaded.");
    } else if (text === "fail with details") {
      throw new RequestError(-32603, "Internal error", { details: "The setting is no longer supported." });
    } else if (text === "wait") {
      await say("waiting");
      await new Promise<void>((resolve) => waiting.set(params.sessionId, resolve));
      return { stopReason: "cancelled" };
    } else if (text === "pid") {
      await say(`pid ${process.pid}.`);
    } else if (text === "crash") {
      console.error("Something went badly wrong.");
      process.exit(3);
    } else if (text === "tools") {
      const update = (value: object) =>
        client.notify(methods.client.session.update, { sessionId: params.sessionId, update: value as never });
      await update({ sessionUpdate: "plan", entries: [{ content: "Build it", priority: "high", status: "pending" }] });
      await update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "build", status: "in_progress" });
      await update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
      await update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "secret thoughts" } });
    } else if (text === "patina") {
      const server = offered.servers?.[0];
      if (!server) throw new Error("No MCP server was offered.");
      const mcp = new Client({ name: "test-agent", version: "0" });
      await mcp.connect(new StdioClientTransport({ command: server.command, args: server.args }));
      const { tools } = await mcp.listTools();
      const docs = await mcp.callTool({ name: "read_docs", arguments: { query: "offset" } });
      await mcp.close();
      const first = (docs.content as { type: string; text?: string }[])[0]?.text ?? "";
      await say(`${tools.map((it) => it.name).join(" ")}\n${first.slice(0, 200)}`);
    } else await say(`echo: ${text}`);
    return { stopReason: "end_turn" };
  });

const output = new WritableStream<Uint8Array>({
  write(chunk) {
    process.stdout.write(chunk);
  },
});
await app.connect(ndJsonStream(output, Bun.stdin.stream())).closed;
