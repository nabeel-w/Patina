import { expect, test } from "bun:test";
import type { JSONRPCMessage, Transport } from "@modelcontextprotocol/server";
import { watchClose } from "./stdio.ts";

/** A transport that records what passes through it. */
function fake(start: () => Promise<void> = async () => {}) {
  const sent: JSONRPCMessage[] = [];
  const inner: Transport & { sent: JSONRPCMessage[]; versions: string[] } = {
    sent,
    versions: [],
    sessionId: "s1",
    start,
    send: async (message) => {
      sent.push(message);
    },
    close: async () => inner.onclose?.(),
    setProtocolVersion: (version) => inner.versions.push(version),
  };
  return inner;
}

const ping: JSONRPCMessage = { jsonrpc: "2.0", id: 1, method: "ping" };

test("passes messages both ways and settles when the connection closes", async () => {
  const inner = fake();
  const { transport, closed } = watchClose(inner);
  const received: JSONRPCMessage[] = [];
  let outerClosed = false;
  transport.onmessage = (message) => received.push(message);
  transport.onclose = () => {
    outerClosed = true;
  };
  await transport.start();
  inner.onmessage?.(ping);
  await transport.send(ping);
  transport.setProtocolVersion?.("2025-11-25");
  expect(received).toEqual([ping]);
  expect(inner.sent).toEqual([ping]);
  expect(inner.versions).toEqual(["2025-11-25"]);
  expect(transport.sessionId).toBe("s1");
  await transport.close();
  await closed;
  expect(outerClosed).toBe(true);
});

test("settles when the connection can't start, so the command doesn't hang", async () => {
  const { transport, closed } = watchClose(fake(() => Promise.reject(new Error("no stdin"))));
  await expect(transport.start()).rejects.toThrow("no stdin");
  await closed;
});

test("passes errors on", () => {
  const inner = fake();
  const { transport } = watchClose(inner);
  const errors: Error[] = [];
  transport.onerror = (error) => errors.push(error);
  inner.onerror?.(new Error("broken pipe"));
  expect(errors.map((it) => it.message)).toEqual(["broken pipe"]);
});
