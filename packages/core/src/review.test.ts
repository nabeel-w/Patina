import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashText, RequirementsStore } from "@patina/requirements";
import { UsageError } from "./build.ts";
import {
  APPROVE_IN_WINDOW,
  CHANGED_OUTSIDE,
  parseReview,
  planApproval,
  review,
  runApprovalPlan,
  WINDOW_USER,
} from "./review.ts";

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

test("shows the file and its changes, and approving it is left to the desktop app", async () => {
  await approvedAlready(file(50));
  await propose(file(60));

  // Typed at a real terminal too, or by a program that pretends to be one (#205), approving isn't an answer here.
  expect(await answer("a", "approve", "s")).toBe(0);

  expect(printed).toContain("  | requirements:\n  |   - { check: mass, max: 60, unit: g }");
  expect(printed).toContain("▼ looser    mass: maximum changed from 50 g to 60 g");
  expect(printed).toContain(APPROVE_IN_WINDOW);
  expect(printed).toContain("Reject, skip? ");
  expect(printed).toContain("Approving isn't done here.");
  expect(readFileSync(at("requirements.yaml"), "utf8")).toBe(file(50));
  expect(await decisions()).toEqual([]);
  expect(waiting()).toBe(1);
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

  expect(printed).toContain("Type reject or skip.");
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

test("a proposal for a file that has changed since says so, and only that can be rejected", async () => {
  const first = await propose(file(60));
  await propose(file(70));
  // Approved in the desktop window, as the window would write it.
  const approved = await store.approve(first.id, {
    approvedBy: "the user, in the window",
    shownTextHash: hashText(first.text),
  });
  if (!approved.ok) throw new Error(approved.problem);

  expect(await answer("r")).toBe(0);

  expect(printed).toContain("requirements.yaml has changed since this was proposed");
  expect(printed).not.toContain(APPROVE_IN_WINDOW);
  expect(readFileSync(at("requirements.yaml"), "utf8")).toBe(file(60));
  expect(waiting()).toBe(0);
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

  expect(await answer("s", "reject")).toBe(0);

  expect(printed).toContain("Proposal 2 of 2\nThe proposal file for");
  expect(printed).toContain("damaged: one of its changes can't be read");
  expect(existsSync(at("requirements.yaml"))).toBe(false);
  expect(readdirSync(at(".patina/proposals"))).toEqual([`${two.id}.json`]);
});

test("stopping halfway says that the rest is still waiting", async () => {
  await propose(file(60));
  await propose(file(70));

  expect(await answer("s")).toBe(1);

  expect(printed).toContain("still waiting");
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

test("a change made outside Patina comes first, and can only be skipped here", async () => {
  await approvedAlready(file(50));
  await writeFile(at("requirements.yaml"), file(80));
  await propose(file(90));

  expect(await answer("a", "s", "s")).toBe(0);

  expect(printed).toStartWith(
    "Change 1 of 2\nrequirements.yaml was changed outside Patina after it was last approved here.",
  );
  expect(printed).toContain("  |   - { check: mass, max: 80, unit: g }");
  expect(printed).toContain(`${APPROVE_IN_WINDOW}\n\nSkip? `);
  expect(readFileSync(at("requirements.yaml"), "utf8")).toBe(file(80));
  expect(await decisions()).toEqual([]);
});

test("the window's plan is refused for a proposal while a change outside Patina waits", async () => {
  await writeFile(at("requirements.yaml"), file(80));
  const proposal = await propose(file(90));
  // Proposed on top of the file as it is, so only the unapproved change stands in the way.
  expect(proposal.baseHash).toBe(hashText(file(80)));

  const plan = await planApproval(folder, proposal.id, hashText(proposal.text), "the user, in the window");
  expect(plan).toMatchObject({ ok: false, problem: expect.stringContaining("changed outside Patina") });

  // The change itself can be planned: the record of it, with the file left as it is.
  const asIs = await planApproval(folder, CHANGED_OUTSIDE, hashText(file(80)), "the user, in the window");
  expect(asIs).toMatchObject({ ok: true, currentHash: hashText(file(80)) });
  expect("requirements" in asIs).toBe(false);
  expect(await planApproval(folder, CHANGED_OUTSIDE, hashText(file(70)), "the user")).toMatchObject({
    ok: false,
    problem: expect.stringContaining("changed after it was shown"),
  });
  expect(await store.approvalState()).toMatchObject({ state: "unapproved" });
});

test("without a terminal, a change outside Patina is shown and not approved", async () => {
  await writeFile(at("requirements.yaml"), file(80));
  expect(await review(folder, undefined, (text) => (printed += `${text}\n`))).toBe(1);
  expect(printed).toContain("requirements.yaml has never been approved in Patina.");
  expect(await store.approvalState()).toMatchObject({ state: "unapproved" });
});

test("the plan's record is what the window's shell checks before it writes anything", async () => {
  // approval.rs refuses a plan whose record doesn't approve exactly what was shown, so the two must agree.
  const rust = readFileSync(join(import.meta.dir, "../../../apps/desktop/src-tauri/src/approval.rs"), "utf8");
  expect(rust).toContain(`pub const WINDOW_USER: &str = "${WINDOW_USER}";`);
  expect(rust).toContain(`pub const CHANGED_OUTSIDE: &str = "${CHANGED_OUTSIDE}";`);

  await approvedAlready(file(50));
  const proposal = await propose(file(60));
  const plan = await planApproval(folder, proposal.id, hashText(proposal.text), WINDOW_USER);
  if (!plan.ok) throw new Error(plan.problem);
  expect(JSON.parse(plan.history)).toMatchObject({
    decision: "approved",
    decidedBy: WINDOW_USER,
    proposalId: proposal.id,
    beforeHash: hashText(file(50)),
    afterHash: hashText(file(60)),
  });
  expect(plan).toMatchObject({ currentHash: hashText(file(50)), requirements: file(60), proposal: proposal.id });

  await writeFile(at("requirements.yaml"), file(80));
  const asIs = await planApproval(folder, CHANGED_OUTSIDE, hashText(file(80)), WINDOW_USER);
  if (!asIs.ok) throw new Error(asIs.problem);
  expect(JSON.parse(asIs.history)).toMatchObject({
    decision: "approved",
    decidedBy: WINDOW_USER,
    proposalId: CHANGED_OUTSIDE,
    afterHash: hashText(file(80)),
  });
});

test("the plan's command writes nothing, and needs every part", async () => {
  const proposal = await propose(file(60));
  const printed: string[] = [];
  const args = ["--project", folder, "--target", proposal.id, "--shown", hashText(proposal.text)];
  expect(await runApprovalPlan(args, (line) => printed.push(line))).toBe(0);
  expect(JSON.parse(printed[0] as string)).toMatchObject({ ok: true, proposal: proposal.id });
  expect(existsSync(at("requirements.yaml"))).toBe(false);
  expect(existsSync(at("requirements-history.jsonl"))).toBe(false);
  expect(waiting()).toBe(1);
  expect(await runApprovalPlan([...args.slice(0, 4), "--shown", "0".repeat(64)], () => undefined)).toBe(1);
  await expect(runApprovalPlan(args.slice(0, 4))).rejects.toThrow(UsageError);
});
