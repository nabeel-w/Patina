import { describe, expect, test } from "bun:test";
import { APP_PROTOCOL_VERSION, ERRORS, MAX_LINE, type ProjectView, type Result } from "./messages.ts";
import { CoreClient, type Handlers, notificationLine, RequestFailed, server } from "./rpc.ts";

const VIEW: ProjectView = { waiting: 0, notes: [], requirements: [], versions: [], guide: [] };

const VERSION: Result<"version.detail"> = {
  title: "",
  text: "",
  version: { mark: "none", label: "", text: "" },
  reason: "",
  voxelSizeMm: 0.5,
  results: [],
  sizes: [],
  since: "",
};

const handlers = (changes: Partial<Handlers> = {}): Handlers => ({
  hello: async () => ({ version: APP_PROTOCOL_VERSION, project: "/p", name: "p" }),
  "project.view": async () => VIEW,
  "project.watch": async () => ({}),
  "project.unwatch": async () => ({}),
  "requirements.read": async () => ({ text: "", exists: false, approved: false }),
  "requirements.propose": async () => ({ ok: true }),
  "review.list": async () => ({ steps: [], afterApproval: "" }),
  "review.look": async () => ({ text: "", choices: [] }),
  "review.decide": async () => ({ message: "", failed: false, approved: false }),
  "version.detail": async () => VERSION,
  "part.mesh": async () => ({ problem: "No part has been built yet. Build it first." }),
  "part.chunk": async () => ({ data: "" }),
  "parameters.read": async () => ({ problem: "" }),
  "work.start": async () => ({ id: 1 }),
  "work.stop": async () => ({}),
  "shapes.read": async () => ({ shapes: [], about: "" }),
  "shapes.remove": async () => ({}),
  "version.compare": async () => ({ problem: "" }),
  "settings.read": async () => {
    throw new Error("not used");
  },
  "settings.defaults": async () => ({ ok: true as const }),
  "limits.read": async () => ({ problem: "" }),
  "limits.propose": async () => ({ ok: true as const }),
  "version.pictures": async () => ({}),
  "chat.models": async () => ({ models: [] }),
  "chat.open": async () => ({ problem: "" }),
  "chat.send": async () => ({ ok: true as const }),
  "chat.concerns": async () => ({ ok: true as const }),
  "chat.stop": async () => ({}),
  "chat.sessions": async () => ({ sessions: [] }),
  "agents.suggest": async () => ({ problem: "" }),
  "agents.start": async () => ({ ok: true as const }),
  "agents.stop": async () => ({}),
  "print.estimate": async () => ({ lines: [], notes: [], sources: [] }),
  ...changes,
});

const request = (id: number | string, method: string, params?: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
const hello = request(0, "hello", { version: APP_PROTOCOL_VERSION });

async function answers(lines: string[], use = handlers()) {
  const answer = server(use);
  const out = [];
  for (const line of lines) {
    const reply = await answer(line);
    out.push(reply === undefined ? undefined : JSON.parse(reply));
  }
  return out;
}

describe("the core's side", () => {
  test("answers a request after hello", async () => {
    const [, view] = await answers([hello, request(1, "project.view")]);
    expect(view).toEqual({ jsonrpc: "2.0", id: 1, result: VIEW });
  });

  test("refuses everything before hello", async () => {
    const [view] = await answers([request(1, "project.view")]);
    expect(view.error.code).toBe(ERRORS.invalidRequest);
    expect(view.error.message).toContain('"hello"');
  });

  test("refuses another version, and still refuses requests after it", async () => {
    const [refused, view] = await answers([
      request(0, "hello", { version: APP_PROTOCOL_VERSION + 1 }),
      request(1, "project.view"),
    ]);
    expect(refused.error.code).toBe(ERRORS.version);
    expect(refused.error.message).toContain("Install them together");
    expect(view.error.code).toBe(ERRORS.invalidRequest);
  });

  test.each([
    ["not JSON", "{", ERRORS.parse],
    ["not a request", JSON.stringify({ hello: 1 }), ERRORS.invalidRequest],
    ["an old JSON-RPC", JSON.stringify({ jsonrpc: "1.0", id: 1, method: "hello" }), ERRORS.invalidRequest],
    [
      "a notification, which needs no answer",
      JSON.stringify({ jsonrpc: "2.0", method: "hello" }),
      ERRORS.invalidRequest,
    ],
    ["an object as its id", JSON.stringify({ jsonrpc: "2.0", id: {}, method: "hello" }), ERRORS.invalidRequest],
    ["too long", "x".repeat(MAX_LINE + 1), ERRORS.invalidRequest],
  ])("answers a line that is %s with an error", async (_, line, code) => {
    const [reply] = await answers([line]);
    expect(reply.error.code).toBe(code);
    expect(reply.id).toBeNull();
  });

  test("ignores an empty line", async () => {
    expect(await answers(["", "  "])).toEqual([undefined, undefined]);
  });

  test.each(["nothing", "toString", "__proto__", "constructor"])("has no request called %s", async (name) => {
    const [, reply] = await answers([hello, request(1, name)]);
    expect(reply.error.code).toBe(ERRORS.methodNotFound);
  });

  test.each([
    ["a missing number", "version.detail", {}],
    ["a number that isn't whole", "version.detail", { number: 1.5 }],
    ["a version zero", "version.detail", { number: 0 }],
    ["an answer that isn't allowed", "review.decide", { id: 0, choice: "approve all" }],
    ["a width too small to show", "review.look", { id: 0, columns: 2 }],
    ["an edit too long to be requirements", "requirements.propose", { text: "x".repeat(200_001), reason: "" }],
    ["parameters that aren't an object", "project.view", [1]],
  ])("refuses %s", async (_, method, params) => {
    const [, reply] = await answers([hello, request(1, method, params)]);
    expect(reply.error.code).toBe(ERRORS.invalidParams);
  });

  test("says why a request couldn't be done", async () => {
    const use = handlers({
      "version.detail": async () => {
        throw new RequestFailed("There is no version 9.");
      },
    });
    const [, reply] = await answers([hello, request("a", "version.detail", { number: 9 })], use);
    expect(reply).toEqual({
      jsonrpc: "2.0",
      id: "a",
      error: { code: ERRORS.failed, message: "There is no version 9." },
    });
  });

  test("an answer too long for the app to read is an error instead", async () => {
    const use = handlers({ "version.detail": async () => ({ ...VERSION, text: "x".repeat(MAX_LINE) }) });
    const [, reply] = await answers([hello, request(1, "version.detail", { number: 1 })], use);
    expect(reply.error).toEqual({ code: ERRORS.failed, message: "The answer to version.detail is too long to send." });
  });

  test("never sends an answer that doesn't match its definition", async () => {
    const use = handlers({ "project.view": async () => ({ waiting: -1 }) as unknown as ProjectView });
    const [, reply] = await answers([hello, request(1, "project.view")], use);
    expect(reply.error.code).toBe(ERRORS.internal);
  });
});

describe("the app's side", () => {
  /** A client wired straight to a server, as the desktop app is to the core through the sidecar. */
  function pair(use = handlers()) {
    const answer = server(use);
    const sent: string[] = [];
    const client: CoreClient = new CoreClient((line) => {
      sent.push(line);
      void answer(line).then((reply) => reply && client.receive(reply));
    });
    return { client, sent };
  }

  test("says hello, then asks", async () => {
    const { client } = pair();
    expect(await client.hello()).toEqual({ version: APP_PROTOCOL_VERSION, project: "/p", name: "p" });
    expect(await client.request("project.view", {})).toEqual(VIEW);
    expect(client.waiting).toBe(0);
  });

  test("a core that speaks another version is refused", async () => {
    const mismatched = new CoreClient((line) => {
      const { id } = JSON.parse(line);
      mismatched.receive(JSON.stringify({ jsonrpc: "2.0", id, result: { version: 99, project: "/p", name: "p" } }));
    });
    await expect(mismatched.hello()).rejects.toThrow("version 99");
  });

  test("an error from the core rejects the request with its message and code", async () => {
    const { client } = pair(
      handlers({
        "version.detail": async () => {
          throw new RequestFailed("There is no version 9.");
        },
      }),
    );
    await client.hello();
    const error = await client.request("version.detail", { number: 9 }).catch((it) => it);
    expect(error).toBeInstanceOf(RequestFailed);
    expect(error.message).toBe("There is no version 9.");
    expect(error.code).toBe(ERRORS.failed);
  });

  test("an answer that doesn't match its definition is refused", async () => {
    const client: CoreClient = new CoreClient((line) => {
      const { id } = JSON.parse(line);
      client.receive(JSON.stringify({ jsonrpc: "2.0", id, result: { waiting: "lots" } }));
    });
    await expect(client.request("project.view", {})).rejects.toThrow("isn't what the app expects");
  });

  test("passes on a notification only when it matches its definition", async () => {
    const client = new CoreClient(() => {});
    const seen: ProjectView[] = [];
    const stop = client.on("project.changed", (view) => seen.push(view));
    client.receive(notificationLine("project.changed", VIEW));
    client.receive(JSON.stringify({ jsonrpc: "2.0", method: "project.changed", params: { waiting: "x" } }));
    client.receive(JSON.stringify({ jsonrpc: "2.0", method: "toString", params: {} }));
    expect(seen).toEqual([VIEW]);
    stop();
    client.receive(notificationLine("project.changed", VIEW));
    expect(seen).toHaveLength(1);
  });

  test.each([
    ["not JSON", "{"],
    ["an answer to nothing it asked", JSON.stringify({ jsonrpc: "2.0", id: 42, result: {} })],
    ["an answer with a string id", JSON.stringify({ jsonrpc: "2.0", id: "1", result: {} })],
    ["too long", "x".repeat(MAX_LINE + 1)],
  ])("ignores a line that is %s", async (_, line) => {
    const client = new CoreClient(() => {});
    const waiting = client.request("project.view", {});
    client.receive(line);
    expect(client.waiting).toBe(1);
    client.stopped("The core stopped.");
    await expect(waiting).rejects.toThrow("The core stopped.");
  });

  test("every request still waiting fails when the core stops", async () => {
    const client = new CoreClient(() => {});
    const both = [client.request("project.view", {}), client.request("review.list", {})];
    client.stopped("The core stopped. Patina is starting it again.");
    for (const it of both) await expect(it).rejects.toThrow("starting it again");
    expect(client.waiting).toBe(0);
  });

  test("a request that isn't answered in time fails, and a late answer is ignored", async () => {
    const sent: string[] = [];
    const client = new CoreClient((line) => void sent.push(line), 20);
    await expect(client.request("project.view", {})).rejects.toThrow("didn't answer project.view within 0.02 s");
    // The system may be asking the person for a key, so opening a model waits longer.
    await expect(client.request("chat.open", { model: "local:x" })).rejects.toThrow("chat.open within 0.2 s");
    expect(client.waiting).toBe(0);
    client.receive(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(sent[0] as string).id, result: VIEW }));
    expect(client.waiting).toBe(0);
  });

  test("two clients never use the same id, so one can't take the other's answer", async () => {
    const ids: number[] = [];
    const first = new CoreClient((line) => void ids.push(JSON.parse(line).id));
    const second = new CoreClient((line) => void ids.push(JSON.parse(line).id));
    const asked = [first.request("project.view", {}), second.request("project.view", {})];
    second.receive(JSON.stringify({ jsonrpc: "2.0", id: ids[0], result: VIEW }));
    expect(second.waiting).toBe(1);
    expect(new Set(ids).size).toBe(2);
    first.stopped("done");
    second.stopped("done");
    for (const it of asked) await expect(it).rejects.toThrow("done");
  });

  test("a request whose sending fails later fails with the reason", async () => {
    const client = new CoreClient(async () => {
      throw "Open a project first.";
    });
    await expect(client.request("project.view", {})).rejects.toThrow("Open a project first.");
    expect(client.waiting).toBe(0);
  });

  test("a request that can't be sent fails at once", async () => {
    const client = new CoreClient(() => {
      throw new Error("The core isn't running.");
    });
    await expect(client.request("project.view", {})).rejects.toThrow("isn't running");
    expect(client.waiting).toBe(0);
  });
});
