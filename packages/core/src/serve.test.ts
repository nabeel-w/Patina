import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { APP_PROTOCOL_VERSION, ERRORS } from "@patina/app-protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import { UsageError } from "./build.ts";
import { linesOf, parseServe, runServe } from "./serve.ts";

const FILE = `material: pla-fdm
requirements:
  - { check: mass, max: 30, unit: g }
not_covered: []
`;

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-serve-"));
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const request = (id: number, method: string, params: unknown = {}) =>
  `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
const HELLO = request(0, "hello", { version: APP_PROTOCOL_VERSION });

/** Starts the core as the app would, sends these lines, and returns what came back once its input ended. */
async function serve(...lines: string[]) {
  const written: string[] = [];
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(new TextEncoder().encode(line));
      controller.close();
    },
  });
  const code = await runServe(["--project", folder], { input, write: (line) => void written.push(line) });
  return { code, answers: written.map((it) => JSON.parse(it)) };
}

async function approve(text: string) {
  await writeFile(join(folder, "requirements.yaml"), text);
  const result = await new RequirementsStore(folder).approveAsIs({ approvedBy: "user", shownTextHash: hashText(text) });
  if (!result.ok) throw new Error(result.problem);
}

test("says hello with the project it opened, then shows it", async () => {
  const { code, answers } = await serve(HELLO, request(1, "project.view"));
  expect(code).toBe(0);
  expect(answers[0].result).toEqual({ version: APP_PROTOCOL_VERSION, project: folder, name: basename(folder) });
  expect(answers[1].result.notes[0].text).toContain("There are no requirements yet.");
});

test("answers in the order it was asked, and stops when its input ends", async () => {
  const { code, answers } = await serve(HELLO, request(1, "project.view"), request(2, "requirements.read"));
  expect(code).toBe(0);
  expect(answers.map((it) => it.id)).toEqual([0, 1, 2]);
});

test("answers bad input with an error and goes on", async () => {
  const { answers } = await serve("not json\n", HELLO, request(1, "approve.everything"), request(2, "project.view"));
  expect(answers[0].error.code).toBe(ERRORS.parse);
  expect(answers[2].error.code).toBe(ERRORS.methodNotFound);
  expect(answers[3].result).toBeDefined();
});

test("a request split across chunks, or ending without a newline, still arrives", async () => {
  const whole = request(1, "project.view");
  const { answers } = await serve(HELLO, whole.slice(0, 10), whole.slice(10), request(2, "project.view").trimEnd());
  expect(answers.map((it) => it.id)).toEqual([0, 1, 2]);
});

test("reads the requirements and says whether they are approved", async () => {
  const { answers: none } = await serve(HELLO, request(1, "requirements.read"));
  expect(none[1].result).toEqual({ text: "", exists: false, approved: false });
  await approve(FILE);
  const { answers } = await serve(HELLO, request(1, "requirements.read"));
  expect(answers[1].result).toEqual({ text: FILE, exists: true, approved: true });
  await writeFile(join(folder, "requirements.yaml"), FILE.replace("30", "20"));
  const { answers: edited } = await serve(HELLO, request(1, "requirements.read"));
  expect(edited[1].result.approved).toBe(false);
});

test("an edit from the panel waits as a proposal, and the requirements stay as they were", async () => {
  await approve(FILE);
  const edit = FILE.replace("30", "25");
  const { answers } = await serve(
    HELLO,
    request(1, "requirements.propose", { text: edit, reason: "  " }),
    request(2, "project.view"),
  );
  expect(answers[1].result).toEqual({ ok: true });
  expect(answers[2].result.waiting).toBe(1);
  expect(await readFile(join(folder, "requirements.yaml"), "utf8")).toBe(FILE);
  const [name] = await readdir(join(folder, ".patina", "proposals"));
  const proposal = JSON.parse(await readFile(join(folder, ".patina", "proposals", name as string), "utf8"));
  expect(proposal.proposedBy).toBe("Patina's desktop app");
  expect(proposal.reason).toBe("Edited in the requirements panel.");
});

test("an edit with a mistake is refused, with what to do", async () => {
  const { answers } = await serve(
    HELLO,
    request(1, "requirements.propose", { text: "requirements:\n  - { check: nothing }\n", reason: "" }),
  );
  expect(answers[1].result.ok).toBe(false);
  expect(answers[1].result.problem.length).toBeGreaterThan(10);
  expect(await readdir(folder)).not.toContain(".patina");
});

test("the review can't approve from the app, but can reject", async () => {
  await approve(FILE);
  await new RequirementsStore(folder).propose(FILE.replace("30", "25"), { proposedBy: "agent", reason: "Lighter." });
  const { answers } = await serve(
    HELLO,
    request(1, "review.list"),
    request(2, "review.look", { id: 0, columns: 80 }),
    request(3, "review.decide", { id: 0, choice: "approve" }),
    request(4, "requirements.read"),
    request(5, "review.decide", { id: 0, choice: "reject" }),
    request(6, "project.view"),
  );
  expect(answers[1].result.steps).toEqual([{ id: 0, title: expect.any(String) }]);
  expect(answers[2].result.text).toContain("Lighter.");
  expect(answers[2].result.choices).toEqual(["reject", "skip"]);
  expect(answers[3].error.code).toBe(ERRORS.invalidParams);
  expect(answers[4].result.text).toBe(FILE);
  expect(answers[5].result.failed).toBe(false);
  expect(answers[5].result.approved).toBe(false);
  expect(answers[6].result.waiting).toBe(0);
});

test("a review step that isn't in the review is refused", async () => {
  const { answers } = await serve(
    HELLO,
    request(1, "review.look", { id: 0, columns: 80 }),
    request(2, "review.list"),
    request(3, "review.decide", { id: 3, choice: "reject" }),
  );
  expect(answers[1].error.message).toContain("Start the review again");
  expect(answers[2].result).toEqual({ steps: [], afterApproval: expect.any(String) });
  expect(answers[3].error.code).toBe(ERRORS.failed);
});

test("a version that doesn't exist is refused with a message", async () => {
  const { answers } = await serve(HELLO, request(1, "version.detail", { number: 3 }));
  expect(answers[1].error.code).toBe(ERRORS.failed);
  expect(answers[1].error.message.length).toBeGreaterThan(10);
});

test("watching sends the project at once, and unwatching stops it", async () => {
  const written: string[] = [];
  let push: (line: string) => void = () => {};
  let end: () => void = () => {};
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (line) => controller.enqueue(new TextEncoder().encode(line));
      end = () => controller.close();
    },
  });
  const done = runServe(["--project", folder], { input, write: (line) => void written.push(line) });
  push(HELLO);
  push(request(1, "project.watch"));
  const changed = () => written.map((it) => JSON.parse(it)).filter((it) => it.method === "project.changed");
  for (let tries = 0; !changed().length && tries < 100; tries++) await Bun.sleep(20);
  expect(changed()[0].params.notes[0].text).toContain("There are no requirements yet.");
  push(request(2, "project.unwatch"));
  end();
  expect(await done).toBe(0);
});

test("standard output carries only messages while it runs", async () => {
  const printed: unknown[] = [];
  const { error } = console;
  console.error = (...args: unknown[]) => void printed.push(args);
  try {
    const written: string[] = [];
    const input = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(HELLO));
        controller.close();
      },
    });
    await runServe(["--project", folder], {
      input: input.pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            console.log("something the core printed");
            controller.enqueue(chunk);
          },
        }),
      ),
      write: (line) => void written.push(line),
    });
    expect(written).toHaveLength(1);
    expect(printed).toEqual([["something the core printed"]]);
  } finally {
    console.error = error;
  }
});

test("a line too long to be a message is dropped", async () => {
  const chunks = ["x".repeat(3 * 1024 * 1024), "x".repeat(3 * 1024 * 1024), "\nok\n"];
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  const lines = [];
  for await (const line of linesOf(input)) lines.push(line.length > 100 ? "long" : line);
  expect(lines).not.toContain("long");
  expect(lines.at(-1)).toBe("ok");
});

test("its options are checked", () => {
  expect(parseServe(["--project", folder])).toEqual({ project: folder });
  expect(() => parseServe(["--port", "80"])).toThrow(UsageError);
});
