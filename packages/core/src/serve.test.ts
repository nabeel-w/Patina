import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { memorySecrets } from "@patina/agent";
import { APP_PROTOCOL_VERSION, ERRORS } from "@patina/app-protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import { UsageError } from "./build.ts";
import { PREVIEW_TRIANGLES } from "./part-mesh.ts";
import { handlersFor, IN_THE_APP, keepStdoutForMessages, linesOf, parseServe, runServe, TOO_LONG } from "./serve.ts";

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
  expect(proposal.proposedBy).toBe(IN_THE_APP);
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
  expect(answers[2].result.parts).toMatchObject({ by: "agent", reason: "Lighter.", about: [] });
  expect(answers[2].result.parts.changes[0].description).toContain("Mass");
  expect(answers[2].result.parts.file).toContain("max: 25");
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

async function linesFrom(...chunks: string[]) {
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  const lines = [];
  for await (const line of linesOf(input)) lines.push(line.length > 100 ? "long" : line);
  return lines;
}

test("a line too long to be a message is dropped, all of it", async () => {
  const junk = "x".repeat(3 * 1024 * 1024);
  expect(await linesFrom(junk, junk, "\nok\n")).toEqual([TOO_LONG, "ok"]);
  // Its end must not pass for a message of its own.
  const tail = request(1, "project.view");
  expect(await linesFrom(junk, junk, tail, "ok\n")).toEqual([TOO_LONG, "ok"]);
  expect(await linesFrom(junk, junk, "no line break at the end")).toEqual([TOO_LONG]);
});

test("an edit that names a material Patina doesn't have is refused", async () => {
  const { answers } = await serve(
    HELLO,
    request(1, "requirements.propose", { text: FILE.replace("pla-fdm", "unobtainium"), reason: "" }),
  );
  expect(answers[1].result.ok).toBe(false);
  expect(answers[1].result.problem).toContain("unobtainium");
});

test("a rejection is recorded as coming from the desktop app, not from the user", async () => {
  await approve(FILE);
  await new RequirementsStore(folder).propose(FILE.replace("30", "25"), { proposedBy: "agent", reason: "Lighter." });
  await serve(HELLO, request(1, "review.list"), request(2, "review.decide", { id: 0, choice: "reject" }));
  const history = await readFile(join(folder, "requirements-history.jsonl"), "utf8");
  const last = JSON.parse(history.trim().split("\n").at(-1) as string);
  expect(last.decision).toBe("rejected");
  expect(last.decidedBy).toBe(IN_THE_APP);
});

test("nothing printed by other means reaches standard output while it serves", () => {
  const written: string[] = [];
  const { write } = process.stderr;
  const { error } = console;
  process.stderr.write = ((chunk: string) => written.push(String(chunk)) > 0) as typeof process.stderr.write;
  console.error = (...args: unknown[]) => void written.push(args.map((it) => JSON.stringify(it)).join(" "));
  const keep = keepStdoutForMessages();
  try {
    console.log("log");
    console.info("info");
    console.debug("debug");
    console.table({ a: 1 });
    console.dir({ b: 2 });
    process.stdout.write("raw\n");
  } finally {
    keep.undo();
    process.stderr.write = write;
    console.error = error;
  }
  const text = written.join("");
  for (const word of ["log", "info", "debug", '"a":1', '"b":2', "raw"]) expect(text).toContain(word);
});

test("its options are checked, and the folder must exist", () => {
  expect(parseServe(["--project", folder])).toEqual({ project: folder });
  expect(() => parseServe(["--port", "80"])).toThrow(UsageError);
  expect(() => parseServe(["--project", join(folder, "nope")])).toThrow("There is no folder");
});

/** A binary STL of a sphere cut into bands and slices, with 2 × bands × slices triangles. */
function sphereStl(bands: number, slices: number) {
  const at = (band: number, slice: number) => {
    const [polar, around] = [(Math.PI * band) / bands, (2 * Math.PI * slice) / slices];
    return [10 * Math.sin(polar) * Math.cos(around), 10 * Math.sin(polar) * Math.sin(around), 10 * Math.cos(polar)];
  };
  const count = bands * slices * 2;
  const bytes = new Uint8Array(84 + count * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, count, true);
  let triangle = 0;
  for (let band = 0; band < bands; band++)
    for (let slice = 0; slice < slices; slice++) {
      const [a, b, c, d] = [at(band, slice), at(band + 1, slice), at(band + 1, slice + 1), at(band, slice + 1)];
      for (const corners of [
        [a, b, c],
        [a, c, d],
      ]) {
        corners
          .flat()
          .forEach((value, index) => void view.setFloat32(84 + triangle * 50 + 12 + index * 4, value as number, true));
        triangle++;
      }
    }
  return bytes;
}

test("sends the last part in pieces, simplified when it is large, and a version's as it is", async () => {
  await mkdir(join(folder, ".patina"), { recursive: true });
  await writeFile(join(folder, ".patina", "last-build.stl"), sphereStl(600, 600));
  await mkdir(join(folder, "versions", "0001"), { recursive: true });
  await writeFile(join(folder, "versions", "0001", "part.stl"), sphereStl(10, 10));
  const { answers } = await serve(
    HELLO,
    request(1, "part.mesh"),
    request(2, "part.mesh", { version: 1 }),
    request(3, "part.chunk", { id: "2", index: 0 }),
    request(4, "part.chunk", { id: "2", index: 1 }),
    request(5, "part.mesh", { version: 9 }),
  );
  const last = answers[1].result;
  expect(last.fullTriangles).toBe(600 * 600 * 2);
  expect(last.triangles).toBeLessThanOrEqual(PREVIEW_TRIANGLES);
  expect(last.cellMm).toBeGreaterThan(0);
  expect(last.min[0]).toBeCloseTo(-10, 0);
  const version = answers[2].result;
  expect(version).toMatchObject({ id: "2", triangles: 200, fullTriangles: 200, chunks: 1 });
  expect(version.cellMm).toBeUndefined();
  expect(Buffer.from(answers[3].result.data, "base64").length).toBe(200 * 36);
  expect(answers[4].error.message).toContain("Show the part again");
  expect(answers[5].result.problem).toContain("There is no version 9.");
});

test("only the latest meshes are kept", async () => {
  await mkdir(join(folder, ".patina"), { recursive: true });
  await writeFile(join(folder, ".patina", "last-build.stl"), sphereStl(4, 4));
  const { answers } = await serve(
    HELLO,
    ...[1, 2, 3, 4, 5].map((id) => request(id, "part.mesh")),
    request(6, "part.chunk", { id: "1", index: 0 }),
    request(7, "part.chunk", { id: "2", index: 0 }),
    request(8, "part.chunk", { id: "5", index: 0 }),
  );
  // Four are kept: the oldest of five is gone.
  expect(answers[6].error).toBeDefined();
  expect(answers[7].result.data.length).toBeGreaterThan(0);
  expect(answers[8].result.data.length).toBeGreaterThan(0);
});

test("shows no sliders before the first build, and stopping work that isn't running does nothing", async () => {
  const { answers } = await serve(HELLO, request(1, "parameters.read"), request(2, "work.stop"));
  expect(answers[1].result.problem).toContain("Check the part once");
  expect(answers[2].result).toEqual({});
});

test("the settings say what is ready, and keep defaults only for a material Patina knows", async () => {
  const secrets = memorySecrets({ "key:openai": '{"apiKey":"sk-secret"}' });
  const deps = () => ({
    secrets,
    which: () => null,
    fetch: async () => {
      throw new Error("not running");
    },
    materials: ["pla-fdm"],
  });
  const { handlers, stop } = handlersFor(folder, () => {}, undefined, deps);
  try {
    const view = await handlers["settings.read"]({});
    expect(view.keys.find((it) => it.provider === "openai")?.kept).toBe(true);
    expect(JSON.stringify(view)).not.toContain("sk-secret");
    expect(await handlers["settings.defaults"]({ defaults: { material: "x" } })).toEqual({
      ok: false,
      problem: expect.stringContaining("no material"),
    });
    expect(await handlers["settings.defaults"]({ defaults: { material: "pla-fdm" } })).toEqual({ ok: true });
    expect((await handlers["settings.read"]({})).defaults).toEqual({ material: "pla-fdm" });
  } finally {
    stop();
  }
});

test("a limit is changed in a form, keeps the file's comments, and waits for approval", async () => {
  const commented = FILE.replace("requirements:", "requirements: # what the shelf needs");
  await approve(commented);
  const { answers: read } = await serve(HELLO, request(1, "limits.read"));
  const { limits, textHash } = read[1].result;
  expect(limits).toMatchObject([
    { index: 0, name: "Mass", unit: "g", fields: [{ field: "max", label: "at most", value: 30 }] },
  ]);
  const edits = [{ index: 0, field: "max", value: 25 }];
  const { answers } = await serve(
    HELLO,
    request(1, "limits.propose", { textHash: hashText("another file"), edits, reason: "" }),
    request(2, "limits.propose", { textHash, edits: [{ index: 5, field: "max", value: 25 }], reason: "" }),
    request(3, "limits.propose", { textHash, edits, reason: "Lighter." }),
  );
  expect(answers[1].result).toMatchObject({ ok: false, problem: expect.stringContaining("changed meanwhile") });
  expect(answers[2].result.ok).toBe(false);
  expect(answers[3].result).toEqual({ ok: true });
  expect(await readFile(join(folder, "requirements.yaml"), "utf8")).toBe(commented);
  const [pending] = await new RequirementsStore(folder).proposals();
  expect(pending).toMatchObject({ text: commented.replace("30", "25"), reason: "Lighter." });
});

test("a slow request doesn't hold up the ones after it, and still comes after hello", async () => {
  const { answers } = await serve(HELLO, request(1, "chat.open", { model: "nowhere:x" }), request(2, "chat.sessions"));
  expect(answers[0].id).toBe(0);
  const byId = new Map(answers.map((it) => [it.id, it]));
  expect(byId.get(1)?.result.problem).toContain("Choose one from the list");
  expect(byId.get(2)?.result).toEqual({ sessions: [] });
});
