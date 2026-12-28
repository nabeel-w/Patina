// The local model adapter, against a stand-in server that speaks OpenAI's chat API as Ollama does.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { localModel, toModelMessages } from "./local.ts";
import type { Message } from "./model.ts";

let server: ReturnType<typeof Bun.serve>;
type Sent = { model: string; messages: { role: string; content?: unknown; tool_calls?: unknown }[]; tools?: unknown[] };
let received: Sent[];
let answers: object[];
let countsTokens: boolean;

beforeEach(() => {
  received = [];
  answers = [];
  countsTokens = true;
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/v1/chat/completions") return new Response("no", { status: 404 });
      received.push((await request.json()) as Sent);
      const { finish = "stop", ...message } = (answers.shift() ?? { role: "assistant", content: "Done." }) as {
        finish?: string;
      };
      const { content, tool_calls = [] } = message as { content?: string; tool_calls?: object[] };
      const chunk = (delta: object, rest: object = {}) => ({
        id: "1",
        object: "chat.completion.chunk",
        created: 0,
        model: "test",
        choices: [{ index: 0, delta, finish_reason: null, ...rest }],
      });
      // As Ollama streams it: the words in pieces, each call whole, then the reason it ended and the tokens.
      const chunks = [
        ...(content?.match(/.{1,8}/gs) ?? []).map((piece) => chunk({ role: "assistant", content: piece })),
        ...(tool_calls.length
          ? [chunk({ role: "assistant", tool_calls: tool_calls.map((it, index) => ({ index, ...it })) })]
          : []),
        chunk({}, { finish_reason: finish }),
        ...(countsTokens
          ? [{ ...chunk({}), choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } }]
          : []),
      ];
      const body = [...chunks.map((it) => JSON.stringify(it)), "[DONE]"].map((it) => `data: ${it}\n\n`).join("");
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
});
afterEach(() => server.stop(true));

const tools = [
  {
    name: "build",
    description: "Builds the model.",
    inputSchema: { type: "object", properties: { voxelSizeMm: { type: "number" } } },
  },
];
const live = () => new AbortController().signal;
const model = () => localModel({ model: "qwen3", baseURL: `${server.url.origin}/v1` });

test("asks the server with the system prompt, the messages and the tools, and returns its tool calls", async () => {
  answers.push({
    role: "assistant",
    content: "Building first.",
    tool_calls: [{ id: "call_1", type: "function", function: { name: "build", arguments: '{"voxelSizeMm":0.5}' } }],
  });
  const reply = await model().generate({
    system: "You design parts.",
    messages: [{ role: "user", text: "A bracket, please." }],
    tools,
    signal: live(),
  });
  expect(reply).toEqual({
    text: "Building first.",
    toolCalls: [{ id: "call_1", name: "build", input: { voxelSizeMm: 0.5 } }],
    usage: { inputTokens: 12, outputTokens: 3 },
  });
  const [sent] = received;
  expect(sent?.model).toBe("qwen3");
  expect(sent?.messages[0]).toMatchObject({ role: "system", content: "You design parts." });
  expect(sent?.messages[1]).toMatchObject({ role: "user", content: "A bracket, please." });
  expect(JSON.stringify(sent?.tools)).toContain('"name":"build"');
});

test("asks the model to think less only when told to", async () => {
  const request = { system: "", messages: [{ role: "user" as const, text: "Hello" }], tools: [], signal: live() };
  await model().generate(request);
  await localModel({ model: "qwen3", baseURL: `${server.url.origin}/v1`, thinking: "none" }).generate(request);
  expect(received.map((it) => "reasoning_effort" in it)).toEqual([false, true]);
  expect(received[1]).toMatchObject({ reasoning_effort: "none" });
});

test("sends tool results back with the call they answer, and says that images weren't sent", async () => {
  const history: Message[] = [
    { role: "user", text: "Go" },
    { role: "assistant", text: "", toolCalls: [{ id: "call_1", name: "build", input: {} }] },
    {
      role: "tool",
      callId: "call_1",
      name: "build",
      text: "Built Bracket.cs.",
      isError: false,
      images: [{ mediaType: "image/png", base64: "AAAA" }],
    },
  ];
  await model().generate({ system: "s", messages: history, tools, signal: live() });
  const messages = received[0]?.messages ?? [];
  expect(messages[2]).toMatchObject({ role: "assistant" });
  expect(JSON.stringify(messages[2]?.tool_calls)).toContain("call_1");
  expect(messages[3]).toMatchObject({ role: "tool", tool_call_id: "call_1" });
  expect(String(messages[3]?.content)).toContain("1 image was made, but not sent to this model.");
  expect(JSON.stringify(messages)).not.toContain("AAAA");
});

test("an error says which server and model, and how to get the model", async () => {
  server.stop(true);
  const broken = localModel({ model: "qwen3", baseURL: "http://127.0.0.1:9/v1" });
  await expect(
    broken.generate({ system: "s", messages: [{ role: "user", text: "Hi" }], tools, signal: live() }),
  ).rejects.toThrow('Patina couldn\'t reach the model "qwen3" at http://127.0.0.1:9/v1');
});

test("a server that answers with an error isn't called unreachable", async () => {
  const refusing = Bun.serve({
    port: 0,
    fetch: () => Response.json({ error: { message: "false schema is not supported" } }, { status: 400 }),
  });
  try {
    const refused = localModel({ model: "qwen3", baseURL: `${refusing.url.origin}/v1` }).generate({
      system: "s",
      messages: [{ role: "user", text: "Hi" }],
      tools,
      signal: live(),
    });
    await expect(refused).rejects.toThrow(/refused the request .* status 400\. It said: false schema is not supported/);
  } finally {
    refusing.stop(true);
  }
});

test("a tool error is sent as an error", () => {
  const [converted] = toModelMessages([
    { role: "tool", callId: "c", name: "check", text: "Not approved.", isError: true, images: [] },
  ]);
  expect(converted).toMatchObject({
    role: "tool",
    content: [{ type: "tool-result", toolCallId: "c", output: { type: "error-text", value: "Not approved." } }],
  });
});

test("names the model for the session record, and never a key", () => {
  expect(model().name).toBe("local/qwen3");
});

test("doesn't run a call whose arguments can't be read, and says why", async () => {
  answers.push({
    role: "assistant",
    content: "",
    tool_calls: [
      { id: "bad", type: "function", function: { name: "build", arguments: "{not json" } },
      { id: "list", type: "function", function: { name: "build", arguments: "[1, 2]" } },
    ],
  });
  const reply = await model().generate({ system: "", messages: [{ role: "user", text: "Go" }], tools, signal: live() });
  expect(reply.toolCalls.map((it) => [it.id, it.input, Boolean(it.invalid)])).toEqual([
    ["bad", {}, true],
    ["list", {}, true],
  ]);
  expect(reply.toolCalls[0]?.invalid).toContain("Nothing was run.");
});

test("says when a reply was cut off at the length limit", async () => {
  answers.push({ role: "assistant", content: "The bracket needs", finish: "length" });
  const reply = await model().generate({ system: "", messages: [{ role: "user", text: "Go" }], tools, signal: live() });
  expect(reply.cutOff).toBe(true);
});

test("passes on the words as they arrive, and returns the same reply whole", async () => {
  answers.push({ role: "assistant", content: "A 4 mm plate would be lighter." });
  const words: string[] = [];
  const reply = await model().generate({
    system: "",
    messages: [{ role: "user", text: "Go" }],
    tools,
    signal: live(),
    onText: (it) => words.push(it),
  });
  expect(words.length).toBeGreaterThan(1);
  expect(words.join("")).toBe("A 4 mm plate would be lighter.");
  expect(reply.text).toBe("A 4 mm plate would be lighter.");
});

test("stops at once when asked to in the middle of a reply", async () => {
  server.stop(true);
  server = Bun.serve({
    port: 0,
    fetch: () => {
      const first = { id: "1", object: "chat.completion.chunk", created: 0, model: "test" };
      const data = { ...first, choices: [{ index: 0, delta: { role: "assistant", content: "Thinking" } }] };
      return new Response(
        new ReadableStream({
          // Never ends by itself, like a model that is still writing.
          start: (stream) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`)),
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const stop = new AbortController();
  const asking = model().generate({
    system: "",
    messages: [{ role: "user", text: "Go" }],
    tools,
    signal: stop.signal,
    onText: () => stop.abort(),
  });
  await expect(asking).rejects.toThrow();
});

test("counts tokens roughly when the server doesn't, so that the token limit still works", async () => {
  countsTokens = false;
  answers.push({ role: "assistant", content: "x".repeat(400) });
  const reply = await model().generate({
    system: "y".repeat(4000),
    messages: [{ role: "user", text: "Go" }],
    tools,
    signal: live(),
  });
  expect(reply.usage.inputTokens).toBeGreaterThan(1000);
  expect(reply.usage.outputTokens).toBeGreaterThan(100);
});
