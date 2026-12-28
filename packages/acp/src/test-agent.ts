#!/usr/bin/env bun
/**
 * A stand-in for an ACP agent, for tests only. What it does depends on the message it gets:
 * "servers" sends back what Patina offered it, "ask" asks for permission, "wait" runs until it is cancelled,
 * "fail" fails that turn, "crash" exits, "tools" reports a tool call and a plan, and "patina" calls Patina's tools over MCP.
 * Anything else is echoed. "--auth" makes it ask for a sign-in, and "--protocol N" sets its ACP version.
 */
import { agent, methods, ndJsonStream, RequestError } from "@agentclientprotocol/sdk";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const flags = process.argv.slice(2);
const protocol = flags.includes("--protocol") ? Number(flags[flags.indexOf("--protocol") + 1]) : undefined;

type Server = { name: string; command: string; args: string[] };
let offered: { capabilities?: unknown; servers?: Server[] } = {};
const waiting = new Map<string, () => void>();

const app = agent({ name: "test-agent" })
  .onRequest(methods.agent.initialize, ({ params }) => {
    offered.capabilities = params.clientCapabilities;
    return { protocolVersion: protocol ?? params.protocolVersion, agentCapabilities: {} };
  })
  .onRequest(methods.agent.session.new, ({ params }) => {
    if (flags.includes("--auth")) throw RequestError.authRequired();
    offered = { ...offered, servers: params.mcpServers as Server[] };
    return { sessionId: "session-1" };
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => waiting.get(params.sessionId)?.())
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const text = params.prompt.map((it) => (it.type === "text" ? it.text : "")).join("");
    const say = (words: string) =>
      client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: words } },
      });
    if (text === "servers") await say(JSON.stringify(offered));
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
    } else if (text === "fail") {
      throw new Error("The model is overloaded.");
    } else if (text === "wait") {
      await say("waiting");
      await new Promise<void>((resolve) => waiting.set(params.sessionId, resolve));
      return { stopReason: "cancelled" };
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
