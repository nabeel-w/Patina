// "patina review" (#137): the user reads each proposed change to the requirements, and approves or rejects it.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { materialIds } from "@patina/mcp";
import { type Change, hashText, type Proposal, RequirementsStore, type UnreadableProposal } from "@patina/requirements";
import type { Choice, Decided, ReviewStep } from "@patina/tui";
import { printable, UsageError } from "./build.ts";

export const REVIEW_USAGE = `       patina review [--project <folder>]
                                       Read, then approve or reject, each change to the requirements that an agent proposed`;

const USER = "the user, with patina review";
// Never by colour alone, and "unclear" stands out as much as "looser".
const MARKS = { looser: "▼ looser", stricter: "▲ stricter", unclear: "? unclear" } as const;

/** Asks the person at the terminal one question. Undefined when they closed it instead of answering. */
export type Ask = (question: string) => Promise<string | undefined>;

export function parseReview(args: string[]): { project: string } {
  let project: string;
  try {
    project = resolve(parseArgs({ args, options: { project: { type: "string", default: "." } } }).values.project);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  if (!statSync(project, { throwIfNoEntry: false })?.isDirectory())
    throw new UsageError(`There is no folder at ${project}.`);
  return { project };
}

const tidy = (text: string) => printable(text.replaceAll("\r\n", "\n")).trimEnd();
const oneLine = (text: string) => tidy(text).replace(/\s+/g, " ");

/**
 * Starts every row with a mark, also where the terminal would wrap a long line. Otherwise text from an agent could be
 * made to look like something that Patina says.
 */
function marked(text: string, first: string, next: string, columns: number): string[] {
  const room = Math.max(20, columns - Bun.stringWidth(first) - 1);
  const rows: string[] = [];
  for (const line of text.replaceAll("\t", "  ").split("\n")) {
    let row = "";
    let width = 0;
    for (const character of line) {
      const wide = Bun.stringWidth(character);
      if (width + wide > room) {
        rows.push(row);
        [row, width] = ["", 0];
      }
      row += character;
      width += wide;
    }
    rows.push(row);
  }
  return rows.map((row, index) => `${index ? next : first}${row}`);
}

function describeChange({ description, direction }: Change, columns: number): string[] {
  const first = `  ${(direction ? MARKS[direction] : "").padEnd(11)} `;
  return marked(oneLine(description), first, " ".repeat(first.length), columns);
}

/** The proposal as the user sees it. The changes come last, so that a long file can't push them off the screen. */
export function describeProposal(proposal: Proposal, columns: number): string {
  const quote = (text: string) => marked(text, "  | ", "  | ", columns);
  return [
    "Proposed by:",
    ...quote(`${oneLine(proposal.proposedBy)}, ${oneLine(proposal.createdAt.slice(0, 16).replace("T", " "))} UTC`),
    "Reason:",
    ...quote(oneLine(proposal.reason)),
    "The whole file would be:",
    ...quote(tidy(proposal.text)),
    "",
    "What changes:",
    ...(proposal.changes.length
      ? proposal.changes.flatMap((change) => describeChange(change, columns))
      : ["  Only comments or layout"]),
  ].join("\n");
}

const ANSWERS: Record<string, Choice> = {
  a: "approve",
  approve: "approve",
  r: "reject",
  reject: "reject",
  s: "skip",
  skip: "skip",
};

async function decide(ask: Ask, question: string, allowed: Choice[], print: (text: string) => void) {
  for (;;) {
    const answer = await ask(question);
    if (answer === undefined) return "stop";
    const choice = ANSWERS[answer.trim().toLowerCase()];
    if (choice && allowed.includes(choice)) return choice;
    print(`Type ${allowed.join(" or ")}.`);
  }
}

type Print = (text: string) => void;

/**
 * One thing for the person to decide on. "patina review" and the terminal app both go through these, so that approving
 * means the same in each. `decide` approves only the text that `look` last returned.
 */
async function reviewSteps(project: string, by: string): Promise<{ steps: ReviewStep[] } | { problem: string }> {
  const store = new RequirementsStore(project, { materials: materialIds() });
  const link = await store.linkProblem();
  if (link) return { problem: `${link.problem} ${link.fix}` };
  let state: Awaited<ReturnType<RequirementsStore["approvalState"]>>;
  try {
    state = await store.approvalState();
  } catch (error) {
    return { problem: `${error instanceof Error ? error.message : error}` };
  }
  const { proposals, unreadable } = await store.waiting();
  const steps = [
    ...(state.state === "unapproved" ? [editStep(store, state, by)] : []),
    ...proposals.map((it) => proposalStep(store, it, by)),
    ...unreadable.map((it) => unreadableStep(store, it, by)),
  ];
  return { steps: steps.map((it, index) => ({ ...it, title: `${it.title} ${index + 1} of ${steps.length}` })) };
}

const refused = (what: string, { problem, fix }: { problem: string; fix: string }): Decided => ({
  message: `${what} ${oneLine(problem)} ${fix}`,
  failed: true,
  approved: false,
});
const skipped = (message: string): Decided => ({ message, failed: false, approved: false });

/** A change made outside Patina. There is nothing to reject: undoing it means editing the file back. */
function editStep(store: RequirementsStore, state: { text: string; lastApprovedHash: string | undefined }, by: string) {
  return {
    title: "Change",
    look: async () => ({
      text: (columns: number) => `${describeEdit(state, columns)}\n`,
      choices: ["approve", "skip"] as Choice[],
    }),
    async decide(choice: Choice): Promise<Decided> {
      if (choice !== "approve") return skipped("Skipped. It still isn't approved.");
      const result = await store.approveAsIs({ approvedBy: by, shownTextHash: hashText(state.text) });
      if (!result.ok) return refused("Nothing was approved.", result);
      return { message: "✓ Approved. requirements.yaml is now the approved file.", failed: false, approved: true };
    },
  };
}

async function reject(store: RequirementsStore, id: string, by: string): Promise<Decided> {
  const result = await store.reject(id, { rejectedBy: by });
  if (!result.ok) return refused("Nothing was changed.", result);
  return { message: "✕ Rejected. requirements.yaml was not changed.", failed: false, approved: false };
}

function proposalStep(store: RequirementsStore, proposal: Proposal, by: string) {
  return {
    title: "Proposal",
    async look() {
      // Looked at now, because approving the one before may have changed the file.
      const outdated = proposal.baseHash !== hashText(await store.readApproved());
      const note = outdated
        ? "\nrequirements.yaml has changed since this was proposed, so it can't be approved. Ask for a new one."
        : "";
      return {
        text: (columns: number) => `${describeProposal(proposal, columns)}\n${note}`,
        choices: (outdated ? ["reject", "skip"] : ["approve", "reject", "skip"]) as Choice[],
      };
    },
    async decide(choice: Choice): Promise<Decided> {
      if (choice === "skip") return skipped("Skipped. It is still waiting.");
      if (choice === "reject") return reject(store, proposal.id, by);
      // Of the text that was shown, so that a file changed in the meantime isn't approved unseen.
      const result = await store.approve(proposal.id, { approvedBy: by, shownTextHash: hashText(proposal.text) });
      if (!result.ok) return refused("Nothing was changed.", result);
      return { message: "✓ Approved. requirements.yaml was updated.", failed: false, approved: true };
    },
  };
}

/** A proposal whose file can't be read, so it can't be approved. */
function unreadableStep(store: RequirementsStore, { id, problem, isLink }: UnreadableProposal, by: string) {
  return {
    title: "Proposal",
    look: async () => ({
      text: () => oneLine(problem) + (isLink ? `\nDelete the link yourself: ${id}.json in .patina/proposals.` : ""),
      // Rejecting would delete it, and Patina never touches what a link leads to.
      choices: (isLink ? [] : ["reject", "skip"]) as Choice[],
    }),
    decide: async (choice: Choice): Promise<Decided> =>
      choice === "reject" && !isLink ? reject(store, id, by) : skipped("Skipped. It is still waiting."),
  };
}

const CHECK_AGAIN = "Earlier results may no longer apply.";

/**
 * The same review for the terminal app, where the person types each answer. `by` is who a decision is recorded as
 * coming from, which the desktop app names more carefully, because anything with a shell can reach its core.
 */
export async function reviewInApp(project: string, by = "the user, in Patina's terminal app") {
  const found = await reviewSteps(project, by);
  if ("problem" in found) return { problem: printable(found.problem) };
  return { steps: found.steps, afterApproval: `${CHECK_AGAIN} The part has to be checked again.` };
}

/** Goes through the waiting proposals. Without `ask`, it only shows them. Returns the exit code. */
export async function review(project: string, ask: Ask | undefined, print: Print, columns = 80): Promise<number> {
  const found = await reviewSteps(project, USER);
  if ("problem" in found) {
    print(found.problem);
    return 1;
  }
  const { steps } = found;
  if (!steps.length) {
    print(`No proposals are waiting in ${project}.`);
    return 0;
  }
  let [failed, approved, finished] = [false, false, true];
  for (const [index, step] of steps.entries()) {
    print(`${index ? "\n" : ""}${step.title}`);
    const { text, choices } = await step.look();
    print(text(columns));
    if (!choices.length) failed = true;
    if (!ask || !choices.length) continue;
    const question = `${choices.join(", ").replace(/^./, (it) => it.toUpperCase())}? `;
    const choice = await decide(ask, question, choices, print);
    if (choice === "stop") {
      finished = false;
      break;
    }
    const decided = await step.decide(choice);
    print(decided.message);
    failed ||= decided.failed;
    approved ||= decided.approved;
  }

  if (!ask) {
    print("\nNothing was decided, because this isn't an interactive terminal. Run it in your own terminal to answer.");
    return 1;
  }
  if (!finished) print("\nStopped. The proposals that you didn't decide on are still waiting.");
  if (approved) print(`\n${CHECK_AGAIN} Run "patina check" to check the part against the new requirements.`);
  return finished && !failed ? 0 : 1;
}

/** A requirements file that changed outside Patina, as the user sees it. */
export function describeEdit(state: { text: string; lastApprovedHash: string | undefined }, columns: number): string {
  const what = state.lastApprovedHash
    ? "requirements.yaml was changed outside Patina after it was last approved here."
    : "requirements.yaml has never been approved in Patina.";
  return [
    what,
    "Until you approve it, no check against it can pass a version, and agents can't check against it.",
    "If you didn't make this change, undo it in requirements.yaml instead.",
    state.text.trim() ? "The whole file is now:" : "The file is now empty, or missing.",
    ...(state.text.trim() ? marked(tidy(state.text), "  | ", "  | ", columns) : []),
  ].join("\n");
}

/** Returns the exit code. */
export async function runReview(args: string[]): Promise<number> {
  const { project } = parseReview(args);
  // An agent's shell has no terminal. This stops an accident, not an agent set on cheating, which could edit the file.
  if (!process.stdin.isTTY || !process.stdout.isTTY) return review(project, undefined, console.log);

  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  let open = true;
  const closed = new Promise<undefined>((done) =>
    terminal.once("close", () => {
      open = false;
      setImmediate(done, undefined); // After an answer that was typed just before.
    }),
  );
  // It can also close while a decision is being saved, and asking then would be an error.
  const ask: Ask = async (question) =>
    open ? Promise.race([closed, terminal.question(question).catch(() => undefined)]) : undefined;
  try {
    return await review(project, ask, console.log, process.stdout.columns || 80);
  } finally {
    terminal.close();
  }
}
