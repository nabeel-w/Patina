// "patina review" (#137): the user reads each proposed change to the requirements, and can reject it. Approving is done
// only in the desktop window, for now (decision 36): the window writes the approval itself, from a plan made here.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import type { ReviewLook } from "@patina/app-protocol";
import { materialIds } from "@patina/mcp";
import {
  CHANGED_OUTSIDE,
  type Change,
  hashText,
  type Proposal,
  proposeChange,
  RequirementsStore,
  type UnreadableProposal,
  withPlainName,
} from "@patina/requirements";
import type { Choice, Decided, ReviewStep } from "@patina/tui";
import { printable, UsageError } from "./build.ts";
import { ProjectVersions } from "./versions.ts";

export const REVIEW_USAGE = `       patina review [--project <folder>]
                                       Read each change to the requirements that an agent proposed, and reject what
                                       you don't want. Approve them in Patina's desktop app`;

/** Said wherever a change could be approved, outside the desktop window. */
export const APPROVE_IN_WINDOW = "To approve it, open this project in Patina's desktop app and approve it there.";

/** What the window needs to approve a step: which change, and the hash of the text that it showed. */
export type ApprovalTarget = { target: string; textHash: string };
/** The same look in parts, for the desktop window (#235). The text and the hash behind Approve don't depend on it. */
export type ReviewParts = NonNullable<ReviewLook["parts"]>;
/** A step's look, with what approving it would need when it can be approved. */
export type ReviewLookWithApproval = Awaited<ReturnType<ReviewStep["look"]>> & {
  approval?: ApprovalTarget;
  parts?: ReviewParts;
};
export type WindowReviewStep = Omit<ReviewStep, "look"> & { look(): Promise<ReviewLookWithApproval> };
/** The target of a change made outside Patina, rather than a proposal's id. */
export { CHANGED_OUTSIDE };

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
  r: "reject",
  reject: "reject",
  s: "skip",
  skip: "skip",
};

async function decide(ask: Ask, question: string, allowed: Choice[], print: (text: string) => void) {
  for (;;) {
    const answer = await ask(question);
    if (answer === undefined) return "stop";
    const typed = answer.trim().toLowerCase();
    const choice = ANSWERS[typed];
    if (choice && allowed.includes(choice)) return choice;
    if (typed === "a" || typed === "approve") print(`Approving isn't done here. ${APPROVE_IN_WINDOW}`);
    print(`Type ${allowed.join(" or ")}.`);
  }
}

type Print = (text: string) => void;

/**
 * One thing for the person to decide on. "patina review", the terminal app and the desktop window all go through
 * these, so that each change means the same in each. Only the window approves, from `planApproval`, and only the text
 * that `look` last returned.
 */
async function reviewSteps(project: string, by: string): Promise<{ steps: WindowReviewStep[] } | { problem: string }> {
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
    ...(state.state === "unapproved" ? [editStep(state)] : []),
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

const changesOf = (changes: Change[]): ReviewParts["changes"] =>
  changes.slice(0, 1_000).map(({ direction, description }) => ({
    ...(direction ? { direction } : {}),
    description: withPlainName(oneLine(description)),
  }));

/** What a file that was never approved asks for, as a list. Undefined if it can't be read. */
function askedBy(text: string): ReviewParts["changes"] {
  const first = proposeChange({
    approvedText: "",
    proposedText: text,
    proposedBy: "",
    reason: "To list what it asks for.",
    options: { materials: materialIds() },
  });
  // Nothing was there before, so nothing is looser or stricter than it was.
  return first.ok ? changesOf(first.proposal.changes.map(({ direction: _, ...it }) => it)) : undefined;
}

/** A change made outside Patina. There is nothing to reject: undoing it means editing the file back. */
function editStep(state: { text: string; lastApprovedHash: string | undefined }) {
  return {
    title: "Change",
    look: async (): Promise<ReviewLookWithApproval> => ({
      text: (columns: number) => `${describeEdit(state, columns)}\n`,
      choices: ["skip"] as Choice[],
      approval: { target: CHANGED_OUTSIDE, textHash: hashText(state.text) },
      parts: {
        about: aboutEdit(state),
        file: tidy(state.text),
        ...(state.lastApprovedHash ? {} : { changes: askedBy(state.text) }),
      },
    }),
    decide: async (): Promise<Decided> => skipped("Skipped. It still isn't approved."),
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
    async look(): Promise<ReviewLookWithApproval> {
      // Looked at now, because approving the one before may have changed the file.
      const outdated = proposal.baseHash !== hashText(await store.readApproved());
      const note = outdated
        ? "\nrequirements.yaml has changed since this was proposed, so it can't be approved. Ask for a new one."
        : "";
      return {
        text: (columns: number) => `${describeProposal(proposal, columns)}\n${note}`,
        choices: ["reject", "skip"] as Choice[],
        parts: {
          // How it came in means nothing to the person who reads it.
          by: oneLine(proposal.proposedBy).replace(/^agent over MCP$/, "an agent"),
          reason: oneLine(proposal.reason),
          at: proposal.createdAt,
          about: note ? [note.trim()] : [],
          changes: changesOf(proposal.changes),
          file: tidy(proposal.text),
        },
        // Of the text that was shown, so that a file changed in the meantime isn't approved unseen.
        ...(outdated ? {} : { approval: { target: proposal.id, textHash: hashText(proposal.text) } }),
      };
    },
    async decide(choice: Choice): Promise<Decided> {
      if (choice === "reject") return reject(store, proposal.id, by);
      return skipped("Skipped. It is still waiting.");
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

/** A step for a terminal, which can't approve: a change that could be approved says where to approve it. */
function forTerminal(step: WindowReviewStep): ReviewStep {
  return {
    title: step.title,
    decide: (choice) => step.decide(choice),
    async look() {
      const { text, choices, approval } = await step.look();
      return { text: (columns) => (approval ? `${text(columns)}\n${APPROVE_IN_WINDOW}\n` : text(columns)), choices };
    },
  };
}

/**
 * The same review for the terminal app, where the person types each answer and can reject or skip, and for the desktop
 * window, whose steps also say what approving would need. `by` is who a rejection is recorded as coming from, which
 * the desktop app names more carefully, because anything with a shell can reach its core.
 */
export async function reviewInApp(project: string, by = "the user, in Patina's terminal app") {
  const found = await reviewSteps(project, by);
  if ("problem" in found) return { problem: printable(found.problem) };
  return { steps: found.steps.map(forTerminal), afterApproval: `${CHECK_AGAIN} The part has to be checked again.` };
}

/** The review for the desktop window: each step can also say what approving it would need. */
export async function reviewInWindow(project: string, by: string) {
  const found = await reviewSteps(project, by);
  if ("problem" in found) return { problem: printable(found.problem) };
  // Only for the words after an approval, so a problem with the model must never keep the review shut.
  const model = await new ProjectVersions(project).hasModel().catch(() => true);
  return {
    steps: found.steps,
    afterApproval: model ? `${CHECK_AGAIN} The part has to be checked again.` : "Now ask the agent to make the part.",
  };
}

/**
 * What approving one change would write, worked out but not written (decision 36). Only the desktop window asks for
 * it, and writes it itself after the person presses Approve. `textHash` is the hash of the text that the window
 * showed, so that a change made since is refused.
 */
export async function planApproval(project: string, target: string, textHash: string, by: string) {
  const store = new RequirementsStore(project, { materials: materialIds() });
  const plan =
    target === CHANGED_OUTSIDE
      ? await store.planApproveAsIs({ approvedBy: by, shownTextHash: textHash })
      : await store.planApprove(target, { approvedBy: by, shownTextHash: textHash });
  if (!plan.ok) return { ok: false as const, problem: `${oneLine(plan.problem)} ${plan.fix}` };
  return {
    ok: true as const,
    history: JSON.stringify(plan.record),
    currentHash: plan.currentHash,
    // A change made outside Patina is approved as the file is, which stays as it is.
    ...(plan.proposalId === undefined ? {} : { requirements: plan.text, proposal: plan.proposalId }),
  };
}

/** Goes through the waiting proposals. Without `ask`, it only shows them. Returns the exit code. */
export async function review(project: string, ask: Ask | undefined, print: Print, columns = 80): Promise<number> {
  const found = await reviewSteps(project, USER);
  if ("problem" in found) {
    print(found.problem);
    return 1;
  }
  const steps = found.steps.map(forTerminal);
  if (!steps.length) {
    print(`No proposals are waiting in ${project}.`);
    return 0;
  }
  let [failed, finished] = [false, true];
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
  }

  if (!ask) {
    print("\nNothing was decided, because this isn't an interactive terminal. Run it in your own terminal to answer.");
    return 1;
  }
  if (!finished) print("\nStopped. The proposals that you didn't decide on are still waiting.");
  return finished && !failed ? 0 : 1;
}

const aboutEdit = (state: { lastApprovedHash: string | undefined }) => [
  state.lastApprovedHash
    ? "requirements.yaml was changed outside Patina after it was last approved here."
    : "requirements.yaml has never been approved in Patina.",
  "Until you approve it, no check against it can pass a version, and agents can't check against it.",
  "If you didn't make this change, undo it in requirements.yaml instead.",
];

/** A requirements file that changed outside Patina, as the user sees it. */
export function describeEdit(state: { text: string; lastApprovedHash: string | undefined }, columns: number): string {
  return [
    ...aboutEdit(state),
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

export const APPROVAL_PLAN_USAGE = `       patina approval-plan --project <folder> --target <id> --shown <hash>
                                       For the desktop window only: what approving one change would write, as JSON`;

/**
 * Prints the plan for the desktop window, which writes it itself (decision 36). Nothing is written here, so running it
 * approves nothing. Returns the exit code.
 */
export async function runApprovalPlan(args: string[], print = (line: string) => console.log(line)): Promise<number> {
  let values: { project?: string; target?: string; shown?: string };
  try {
    ({ values } = parseArgs({
      args,
      options: { project: { type: "string" }, target: { type: "string" }, shown: { type: "string" } },
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { project, target, shown } = values;
  if (!project || !target || !shown) throw new UsageError("Give --project, --target and --shown.");
  const { project: folder } = parseReview(["--project", project]);
  const plan = await planApproval(folder, target, shown, WINDOW_USER);
  print(JSON.stringify(plan));
  return plan.ok ? 0 : 1;
}

/** Who an approval is recorded as coming from. */
export const WINDOW_USER = "the user, in Patina's desktop window";
