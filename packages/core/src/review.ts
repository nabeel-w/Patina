// "patina review" (#137): the user reads each proposed change to the requirements, and approves or rejects it.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { materialIds } from "@patina/mcp";
import { type Change, hashText, type Proposal, RequirementsStore } from "@patina/requirements";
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

const ANSWERS: Record<string, "approve" | "reject" | "skip"> = {
  a: "approve",
  approve: "approve",
  r: "reject",
  reject: "reject",
  s: "skip",
  skip: "skip",
};

async function decide(ask: Ask, question: string, allowed: string[], print: (text: string) => void) {
  for (;;) {
    const answer = await ask(question);
    if (answer === undefined) return "stop";
    const choice = ANSWERS[answer.trim().toLowerCase()];
    if (choice && allowed.includes(choice)) return choice;
    print(`Type ${allowed.join(" or ")}.`);
  }
}

type Print = (text: string) => void;

/** Goes through the waiting proposals. Without `ask`, it only shows them. Returns the exit code. */
export async function review(project: string, ask: Ask | undefined, print: Print, columns = 80): Promise<number> {
  const store = new RequirementsStore(project, { materials: materialIds() });
  const link = await store.linkProblem();
  if (link) {
    print(`${link.problem} ${link.fix}`);
    return 1;
  }
  let state: Awaited<ReturnType<RequirementsStore["approvalState"]>>;
  try {
    state = await store.approvalState();
  } catch (error) {
    print(`${error instanceof Error ? error.message : error}`);
    return 1;
  }
  const { proposals, unreadable } = await store.waiting();
  const edited = state.state === "unapproved" ? 1 : 0;
  const total = edited + proposals.length + unreadable.length;
  if (!total) {
    print(`No proposals are waiting in ${project}.`);
    return 0;
  }

  const outcome = { failed: false, approved: false };
  const finished = await (async () => {
    let shown = 0;
    const heading = (what = "Proposal") => print(`${shown ? "\n" : ""}${what} ${++shown} of ${total}`);
    if (state.state === "unapproved") {
      heading("Change");
      print(`${describeEdit(state, columns)}\n`);
      if (ask && !(await settleEdit(store, ask, print, state.text, outcome))) return false;
    }
    for (const proposal of proposals) {
      heading();
      print(`${describeProposal(proposal, columns)}\n`);
      const outdated = proposal.baseHash !== hashText(await store.readApproved());
      if (outdated)
        print("requirements.yaml has changed since this was proposed, so it can't be approved. Ask for a new one.");
      if (ask && !(await settle(store, ask, print, proposal.id, outdated ? undefined : proposal.text, outcome)))
        return false;
    }
    for (const { id, problem, isLink } of unreadable) {
      heading();
      print(oneLine(problem));
      if (isLink) {
        outcome.failed = true;
        print(`Delete the link yourself: ${id}.json in .patina/proposals.`);
      } else if (ask && !(await settle(store, ask, print, id, undefined, outcome))) return false;
    }
    return true;
  })();

  if (!ask) {
    print("\nNothing was decided, because this isn't an interactive terminal. Run it in your own terminal to answer.");
    return 1;
  }
  if (!finished) print("\nStopped. The proposals that you didn't decide on are still waiting.");
  if (outcome.approved)
    print('\nEarlier results may no longer apply. Run "patina check" to check the part against the new requirements.');
  return finished && !outcome.failed ? 0 : 1;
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

/** Asks about a change made outside Patina. There is nothing to reject: undoing it means editing the file back. */
async function settleEdit(
  store: RequirementsStore,
  ask: Ask,
  print: Print,
  text: string,
  outcome: { failed: boolean; approved: boolean },
): Promise<boolean> {
  const choice = await decide(ask, "Approve, skip? ", ["approve", "skip"], print);
  if (choice === "stop") return false;
  if (choice === "skip") {
    print("Skipped. It still isn't approved.");
    return true;
  }
  const result = await store.approveAsIs({ approvedBy: USER, shownTextHash: hashText(text) });
  if (!result.ok) {
    outcome.failed = true;
    print(`Nothing was approved. ${oneLine(result.problem)} ${result.fix}`);
    return true;
  }
  outcome.approved = true;
  print("✓ Approved. requirements.yaml is now the approved file.");
  return true;
}

/** Asks about one proposal and does it. `text` is what the user was shown, or undefined if it can't be approved. */
async function settle(
  store: RequirementsStore,
  ask: Ask,
  print: Print,
  id: string,
  text: string | undefined,
  outcome: { failed: boolean; approved: boolean },
): Promise<boolean> {
  const allowed = text === undefined ? ["reject", "skip"] : ["approve", "reject", "skip"];
  const choice = await decide(ask, `${allowed.join(", ").replace(/^./, (it) => it.toUpperCase())}? `, allowed, print);
  if (choice === "stop") return false;
  if (choice === "skip") {
    print("Skipped. It is still waiting.");
    return true;
  }
  const result =
    choice === "approve" && text !== undefined
      ? // Of the text that was shown, so that a file changed in the meantime isn't approved unseen.
        await store.approve(id, { approvedBy: USER, shownTextHash: hashText(text) })
      : await store.reject(id, { rejectedBy: USER });
  if (!result.ok) {
    outcome.failed = true;
    print(`Nothing was changed. ${oneLine(result.problem)} ${result.fix}`);
  } else if (choice === "approve") {
    outcome.approved = true;
    print("✓ Approved. requirements.yaml was updated.");
  } else print("✕ Rejected. requirements.yaml was not changed.");
  return true;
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
