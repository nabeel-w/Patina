import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashText, RequirementsStore } from "@patina/requirements";
import { UsageError } from "./build.ts";
import { parseReview, review } from "./review.ts";

const file = (grams: number) => `requirements:\n  - { check: mass, max: ${grams}, unit: g }\n`;
let folder: string;
let store: RequirementsStore;
let printed: string;
const at = (...names: string[]) => join(folder, ...names);
const waiting = () => readdirSync(at(".patina/proposals")).length;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-review-"));
  store = new RequirementsStore(folder);
  printed = "";
});
afterEach(() => rm(folder, { recursive: true, force: true }));

/** A requirements file that the user has already approved. */
async function approvedAlready(text: string) {
  await writeFile(at("requirements.yaml"), text);
  const result = await store.approveAsIs({ approvedBy: "user", shownTextHash: hashText(text) });
  if (!result.ok) throw new Error(result.problem);
}

/** The decisions after the starting file's approval. */
const decisions = async () => (await store.history()).slice(1);

async function propose(text: string, reason = "The user asked for it") {
  await Bun.sleep(2); // Proposals are shown oldest first, to the millisecond.
  const result = await store.propose(text, { proposedBy: "agent over MCP", reason });
  if (!result.ok) throw new Error(result.problem);
  return result.proposal;
}

/** Answers in turn, then closes the terminal. */
const answer = (...answers: string[]) =>
  review(
    folder,
    async (question) => {
      printed += question;
      return answers.shift();
    },
    (text) => {
      printed += `${text}\n`;
    },
  );

test("approving shows the file and its changes, then writes exactly that", async () => {
  await approvedAlready(file(50));
  await propose(file(60));

  expect(await answer("a")).toBe(0);

  expect(printed).toContain("  | requirements:\n  |   - { check: mass, max: 60, unit: g }");
  expect(printed).toContain("▼ looser    mass: maximum changed from 50 g to 60 g");
  expect(printed).toContain("Approve, reject, skip? ");
  expect(readFileSync(at("requirements.yaml"), "utf8")).toBe(file(60));
  expect(await decisions()).toMatchObject([{ decision: "approved", decidedBy: "the user, with patina review" }]);
  expect(waiting()).toBe(0);
});

test("rejecting and skipping leave the requirements alone", async () => {
  await approvedAlready(file(50));
  await propose(file(60));
  await propose(file(70));

  expect(await answer("Reject", " s ")).toBe(0);

  expect(readFileSync(at("requirements.yaml"), "utf8")).toBe(file(50));
  expect(await decisions()).toMatchObject([{ decision: "rejected" }]);
  expect(waiting()).toBe(1);
});

test("only a clear answer decides, and closing the terminal decides nothing", async () => {
  await propose(file(60));

  expect(await answer("", "yes", "ok")).toBe(1);

  expect(printed).toContain("Type approve or reject or skip.");
  expect(printed).toContain("still waiting");
  expect(existsSync(at("requirements.yaml"))).toBe(false);
  expect(waiting()).toBe(1);
});

test("without a terminal it shows the proposals and decides nothing", async () => {
  await propose(file(60));

  const code = await review(folder, undefined, (text) => {
    printed += text;
  });

  expect(code).toBe(1);
  expect(printed).toContain("max: 60");
  expect(printed).toContain("isn't an interactive terminal");
  expect(waiting()).toBe(1);
});

test("the command itself can't approve from a shell without a terminal", async () => {
  await propose(file(60));

  const running = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), "review", "--project", folder], {
    stdin: new Blob(["approve\n"]),
    stdout: "pipe",
  });

  expect(await new Response(running.stdout).text()).toContain("Nothing was decided");
  expect(await running.exited).toBe(1);
  expect(existsSync(at("requirements.yaml"))).toBe(false);
}, 30_000);

test("a second proposal for the old file can't be approved after the first", async () => {
  await propose(file(60));
  await propose(file(70));

  expect(await answer("a", "a", "r")).toBe(0);

  expect(printed).toContain("requirements.yaml has changed since this was proposed");
  expect(printed).toContain("Reject, skip? Type reject or skip.");
  expect(readFileSync(at("requirements.yaml"), "utf8")).toBe(file(60));
});

test("a proposal that changes while the user reads it is refused", async () => {
  const { id } = await propose(file(60));
  const path = at(".patina/proposals", `${id}.json`);

  const code = await review(
    folder,
    async () => {
      await writeFile(path, (await readFile(path, "utf8")).replaceAll("max: 60", "max: 9000"));
      return "approve";
    },
    (text) => {
      printed += text;
    },
  );

  expect(code).toBe(1);
  expect(printed).toContain("Nothing was changed. The proposal has changed since it was shown");
  expect(existsSync(at("requirements.yaml"))).toBe(false);
});

test("text from the agent can't hide lines or pass for Patina's own", async () => {
  // Padded so that a terminal of 80 columns would wrap it to look like Patina's own summary.
  const fake = `# ${" ".repeat(74)}What changes:${" ".repeat(67)}  Only comments or layout`;
  await propose(
    `${file(60)}# \u001b[2J\u202e\n${fake}\n# ${"漢".repeat(90)}\n`,
    `Better${" ".repeat(200)}\nWhat changes:`,
  );

  await answer("s");

  for (const hidden of ["\u001b", "\u202e"]) expect(printed).not.toContain(hidden);
  expect(printed.match(/^What changes:/gm)).toHaveLength(1);
  for (const row of printed.split("\n")) expect(Bun.stringWidth(row)).toBeLessThan(80);
});

test("a damaged proposal is shown and can be rejected, and doesn't hide the others", async () => {
  const [one, two] = [await propose(file(60)), await propose(file(70))];
  await writeFile(
    at(".patina/proposals", `${one.id}.json`),
    JSON.stringify({ ...one, changes: [{ description: "Fine", direction: "easier" }] }),
  );

  expect(await answer("approve", "approve", "reject")).toBe(0);

  expect(printed).toContain("Proposal 2 of 2\nThe proposal file for");
  expect(printed).toContain("damaged: one of its changes can't be read");
  expect(readFileSync(at("requirements.yaml"), "utf8")).toBe(two.text);
  expect(waiting()).toBe(0);
});

test("reminds the user to check again, also when they stop halfway", async () => {
  await propose(file(60));
  await propose(file(70));

  expect(await answer("a")).toBe(1);

  expect(printed).toContain("still waiting");
  expect(printed).toContain('Run "patina check"');
});

test("marks another material as unclear, because it can be easier to pass", async () => {
  await writeFile(at("requirements.yaml"), `material: pla-fdm\n${file(60)}`);
  await propose(`material: ti-6al-4v-lpbf-as-built\n${file(60)}`);

  await answer("s");

  expect(printed).toContain("? unclear   Material changed from pla-fdm to ti-6al-4v-lpbf-as-built");
});

// Making a link to a file needs special rights on Windows.
test.skipIf(process.platform === "win32")("doesn't show a proposal that is a link", async () => {
  const { id } = await propose(file(60));
  await rename(at(".patina/proposals", `${id}.json`), at("outside.json"));
  await symlink(at("outside.json"), at(".patina/proposals", `${id}.json`));

  expect(await answer("a")).toBe(1);

  expect(printed).toContain("is a link");
  expect(printed).toContain("Delete the link yourself");
  expect(printed).not.toContain("max: 60");
});

test("never goes through a link", async () => {
  await mkdir(at("elsewhere"));
  await symlink(at("elsewhere"), at(".patina"), "junction"); // Windows needs no special rights for this kind.

  expect(await answer("a")).toBe(1);
  expect(printed).toContain("is a link");
});

test("says when nothing is waiting, and refuses a wrong command", async () => {
  expect(await answer()).toBe(0);
  expect(printed).toContain("No proposals are waiting");
  expect(() => parseReview(["1"])).toThrow(UsageError);
  expect(() => parseReview(["--project", "/no/such/folder"])).toThrow("There is no folder");
});

test("a change made outside Patina comes first, and approving it lets proposals be approved", async () => {
  await approvedAlready(file(50));
  await writeFile(at("requirements.yaml"), file(80));
  await propose(file(90));

  expect(await answer("a", "a")).toBe(0);

  expect(printed).toStartWith(
    "Change 1 of 2\nrequirements.yaml was changed outside Patina after it was last approved here.",
  );
  expect(printed).toContain("  |   - { check: mass, max: 80, unit: g }");
  expect(printed).toContain("Approve, skip? ");
  expect(printed).toContain("✓ Approved. requirements.yaml is now the approved file.");
  expect(readFileSync(at("requirements.yaml"), "utf8")).toBe(file(90));
  expect((await decisions()).map((it) => it.proposedBy)).toEqual(["a change outside Patina", "agent over MCP"]);
});

test("a change outside Patina that is skipped stops any proposal from being approved", async () => {
  await writeFile(at("requirements.yaml"), file(80));
  const proposal = await propose(file(90));
  // Proposed on top of the file as it is, so only the unapproved change stands in the way.
  expect(proposal.baseHash).toBe(hashText(file(80)));

  expect(await answer("s", "a")).toBe(1);

  expect(printed).toContain("requirements.yaml has never been approved in Patina.");
  expect(printed).toContain("Nothing was changed. requirements.yaml was changed outside Patina");
  expect(readFileSync(at("requirements.yaml"), "utf8")).toBe(file(80));
  expect(await store.approvalState()).toMatchObject({ state: "unapproved" });
});

test("without a terminal, a change outside Patina is shown and not approved", async () => {
  await writeFile(at("requirements.yaml"), file(80));
  expect(await review(folder, undefined, (text) => (printed += `${text}\n`))).toBe(1);
  expect(printed).toContain("requirements.yaml has never been approved in Patina.");
  expect(await store.approvalState()).toMatchObject({ state: "unapproved" });
});
