// Keeps proposals apart from the approved requirements file, on disk in a project folder.
//
//   requirements.yaml               approved by the user. Only approve() writes it.
//   requirements-history.jsonl      one line per approval or rejection, never rewritten
//   .patina/proposals/<id>.json     waiting for the user's decision
import { appendFile, lstat, mkdir, readdir, readFile, rename, rm, stat, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type ApprovalRecord,
  type ApproveResult,
  approveProposal,
  hashText,
  type Proposal,
  type ProposeResult,
  proposeChange,
  readProposal,
  rejectProposal,
} from "./changes.ts";
import type { ParseOptions } from "./parse.ts";

export const approvedFile = "requirements.yaml";
/** The id that a change made outside Patina is recorded with, in place of a proposal's. */
export const CHANGED_OUTSIDE = "changed-outside-patina";

/**
 * An approval worked out but not written. `text` is what requirements.yaml becomes, and `proposalId` the proposal to
 * remove, when it is a proposal.
 */
export type ApprovalPlanResult =
  | { ok: true; record: ApprovalRecord; text: string; currentHash: string; proposalId?: string }
  | { ok: false; problem: string; fix: string };
export const historyFile = "requirements-history.jsonl";
export const proposalsFolder = join(".patina", "proposals");

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A file among the proposals that can't be shown. A link has to be deleted by hand; anything else can be rejected. */
export interface UnreadableProposal {
  id: string;
  problem: string;
  isLink: boolean;
}

/**
 * Whether requirements.yaml is the file that the user last approved in Patina. It is when its hash is the result of
 * the latest approval in the history. A file that was never approved, or was changed by anything else since, isn't.
 */
export type ApprovalState =
  | { state: "approved"; hash: string }
  /** No file, or a blank one, and nothing was ever approved. */
  | { state: "none" }
  | { state: "unapproved"; hash: string; text: string; lastApprovedHash: string | undefined };

/** The coarsest voxel size, in mm, at which a check can pass a version. Coarser sizes are for quick looks only (#31). */
export const FINE_VOXEL_MM = 0.25;

/**
 * The options with which "patina save" does again what a check did. A check that went on to smaller voxels has to do the same
 * from where it started: if it began with the smaller ones, its simulation would use them too, and could run out of time (row 69).
 */
export const voxelOptions = (askedMm: number, endedMm: number) =>
  askedMm > endedMm ? `--voxel ${askedMm} --finer` : `--voxel ${endedMm}`;

const SHA256 = /^[0-9a-f]{64}$/;

/** Enough of a record to be used: a decision and the hashes it names. */
function isRecord(value: unknown): value is ApprovalRecord {
  if (typeof value !== "object" || value === null) return false;
  const it = value as Partial<ApprovalRecord>;
  return (
    (it.decision === "approved" || it.decision === "rejected") &&
    typeof it.afterHash === "string" &&
    SHA256.test(it.afterHash) &&
    typeof it.beforeHash === "string" &&
    Array.isArray(it.changes)
  );
}

export class RequirementsStore {
  constructor(
    readonly folder: string,
    readonly options: ParseOptions = {},
  ) {}

  /** The approved file, or an empty string if there isn't one yet. */
  async readApproved(): Promise<string> {
    try {
      return await readFile(join(this.folder, approvedFile), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  /**
   * A project may come from someone else, so a link could lead anywhere. The store never reads or writes through one,
   * and says which path is a link.
   */
  async linkProblem(id?: string): Promise<{ ok: false; problem: string; fix: string } | undefined> {
    const paths = [approvedFile, historyFile, ".patina", proposalsFolder].map((name) => join(this.folder, name));
    if (id !== undefined && idPattern.test(id)) paths.push(this.proposalPath(id));
    for (const path of paths) {
      try {
        if ((await lstat(path)).isSymbolicLink())
          return {
            ok: false,
            problem: `${path} is a link, so Patina won't read or write through it.`,
            fix: "Ask the user to replace it with an ordinary file or folder.",
          };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return undefined;
  }

  /** Whether requirements.yaml is what the user last approved. Throws if the history can't be read. */
  async approvalState(): Promise<ApprovalState> {
    const text = await this.readApproved();
    const hash = hashText(text);
    // Only an approval counts. A rejection records the file as it was, which may not have been approved itself.
    const lastApprovedHash = (await this.history()).findLast((it) => it.decision === "approved")?.afterHash;
    if (hash === lastApprovedHash) return { state: "approved", hash };
    if (text.trim() === "" && lastApprovedHash === undefined) return { state: "none" };
    return { state: "unapproved", hash, text, lastApprovedHash };
  }

  /**
   * Approves requirements.yaml as it is now, after it was changed outside Patina. This is the user's step, like
   * `approve`. `shownTextHash` is the hash of the text the user was shown, so a file that changed since is refused.
   */
  async approveAsIs(by: { approvedBy: string; shownTextHash: string; now?: Date }): Promise<ApproveResult> {
    const plan = await this.planApproveAsIs(by);
    if (!plan.ok) return plan;
    await this.record(plan.record);
    return { ok: true, text: plan.text, record: plan.record };
  }

  /**
   * What approving requirements.yaml as it is would write, without writing it, so that the desktop window can write it
   * itself (decision 36). `currentHash` is the file's hash now, which the writer checks again just before.
   */
  async planApproveAsIs(by: { approvedBy: string; shownTextHash: string; now?: Date }): Promise<ApprovalPlanResult> {
    const link = await this.linkProblem();
    if (link) return link;
    const state = await this.approvalState();
    if (state.state !== "unapproved")
      return {
        ok: false,
        problem: "requirements.yaml hasn't changed since it was approved.",
        fix: "There is nothing to approve.",
      };
    if (state.hash !== by.shownTextHash)
      return {
        ok: false,
        problem: "requirements.yaml changed after it was shown, so it wasn't approved.",
        fix: "Run the review again to see it as it is now.",
      };
    const at = (by.now ?? new Date()).toISOString();
    const record: ApprovalRecord = {
      decision: "approved",
      proposalId: CHANGED_OUTSIDE,
      proposedBy: "a change outside Patina",
      reason: "",
      proposedAt: at,
      decidedBy: by.approvedBy,
      decidedAt: at,
      beforeHash: state.lastApprovedHash ?? hashText(""),
      afterHash: state.hash,
      changes: [],
    };
    return { ok: true, record, text: state.text, currentHash: state.hash };
  }

  /** Saves a proposal for the user to decide on. The approved file is never written. */
  async propose(proposedText: string, by: { proposedBy: string; reason: string }): Promise<ProposeResult> {
    const link = await this.linkProblem();
    if (link) return link;
    const result = proposeChange({
      approvedText: await this.readApproved(),
      proposedText,
      ...by,
      options: this.options,
    });
    if (!result.ok) return result;
    await mkdir(join(this.folder, proposalsFolder), { recursive: true });
    await writeFile(this.proposalPath(result.proposal.id), `${JSON.stringify(result.proposal, null, 2)}\n`, {
      flag: "wx",
    });
    return result;
  }

  /** Proposals waiting for a decision, oldest first. */
  async proposals(): Promise<Proposal[]> {
    return (await this.waiting()).proposals;
  }

  /** As `proposals`, with the files that can't be read, so that nobody is told that nothing is waiting. */
  async waiting(): Promise<{ proposals: Proposal[]; unreadable: UnreadableProposal[] }> {
    let names: string[];
    try {
      names = await readdir(join(this.folder, proposalsFolder));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { proposals: [], unreadable: [] };
      throw error;
    }
    const ids = names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
    const proposals: Proposal[] = [];
    const unreadable: UnreadableProposal[] = [];
    for (const id of ids.filter((id) => idPattern.test(id)).sort()) {
      const link = await this.linkProblem(id);
      const found = link ?? (await this.load(id).catch((error) => ({ ok: false as const, problem: `${error}` })));
      if (!found) continue; // Decided on in the meantime.
      if (found.ok) proposals.push(found.proposal);
      else unreadable.push({ id, problem: found.problem, isLink: link !== undefined });
    }
    proposals.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { proposals, unreadable };
  }

  /** A waiting proposal, or undefined if there is none with this id. Throws if its file is damaged. */
  async proposal(id: string): Promise<Proposal | undefined> {
    const found = await this.load(id);
    if (found === undefined) return undefined;
    if (!found.ok) throw new Error(`${found.problem} ${found.fix}`);
    return found.proposal;
  }

  private async load(id: string): Promise<ReturnType<typeof readProposal> | undefined> {
    if (!idPattern.test(id)) return undefined;
    let text: string;
    try {
      text = await readFile(this.proposalPath(id), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    try {
      return readProposal(JSON.parse(text), id);
    } catch {
      return readProposal(undefined, id);
    }
  }

  /**
   * Applies a proposal, records it and removes it from the waiting list. This is the user's step: nothing an agent
   * can call should lead here. `shownTextHash` is the proposal's `textHash` as the user saw it.
   */
  async approve(id: string, by: { approvedBy: string; shownTextHash: string; now?: Date }): Promise<ApproveResult> {
    const plan = await this.planApprove(id, by);
    if (!plan.ok) return plan;
    const path = join(this.folder, approvedFile);
    const temporary = `${path}.${id}.tmp`;
    try {
      // A file or link already at that name is removed, and the new one must be new, so nothing planted there is used.
      await rm(temporary, { force: true });
      await writeFile(temporary, plan.text, { flag: "wx" });
      // Recorded first, so that the requirements never change without a record. If they then can't change, it is undone.
      const undo = await this.record(plan.record);
      await rename(temporary, path).catch(async (error) => {
        await undo();
        throw error;
      });
    } finally {
      await rm(temporary, { force: true });
    }
    await rm(this.proposalPath(id));
    return { ok: true, text: plan.text, record: plan.record };
  }

  /**
   * What approving a proposal would write, without writing it, for the desktop window (decision 36): the new
   * requirements.yaml, the record, and the proposal to remove.
   */
  async planApprove(
    id: string,
    by: { approvedBy: string; shownTextHash: string; now?: Date },
  ): Promise<ApprovalPlanResult> {
    const link = await this.linkProblem(id);
    if (link) return link;
    const found = await this.load(id);
    if (!found) return missing(id);
    if (!found.ok) return found;
    const proposal = found.proposal;
    // Otherwise approving a small proposal would also approve a change that nobody was shown.
    const state = await this.approvalState();
    if (state.state === "unapproved")
      return {
        ok: false,
        problem: "requirements.yaml was changed outside Patina after it was last approved.",
        fix: "Approve or undo that change first, then decide on this proposal.",
      };
    const approvedText = await this.readApproved();
    const result = approveProposal({ approvedText, proposal, ...by, options: this.options });
    if (!result.ok) return result;
    return { ok: true, record: result.record, text: result.text, currentHash: hashText(approvedText), proposalId: id };
  }

  /** Turns a proposal down, records it and removes it from the waiting list. */
  async reject(
    id: string,
    by: { rejectedBy: string; now?: Date },
  ): Promise<{ ok: true; record: ApprovalRecord } | { ok: false; problem: string; fix: string }> {
    const link = await this.linkProblem(id);
    if (link) return link;
    const found = await this.load(id);
    if (!found) return missing(id);
    // A damaged proposal can still be rejected: the record then has no changes.
    const proposal: Proposal = found.ok
      ? found.proposal
      : { id, createdAt: "", proposedBy: "", reason: "", baseHash: "", text: "", textHash: "", changes: [] };
    const record = rejectProposal({ approvedText: await this.readApproved(), proposal, ...by, options: this.options });
    await this.record(record);
    await rm(this.proposalPath(id));
    return { ok: true, record };
  }

  /** Every approval and rejection, oldest first. */
  async history(): Promise<ApprovalRecord[]> {
    let text: string;
    try {
      text = await readFile(join(this.folder, historyFile), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return text.split("\n").flatMap((line, index) => {
      if (line.trim() === "") return [];
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        record = undefined;
      }
      if (!isRecord(record))
        throw new Error(`${historyFile} is damaged at line ${index + 1}. Restore it from Git or a backup.`);
      return [record];
    });
  }

  /** Returns a way to take the record back. */
  private async record(record: ApprovalRecord): Promise<() => Promise<void>> {
    const path = join(this.folder, historyFile);
    const size = await stat(path).then(
      (it) => it.size,
      () => 0,
    );
    await appendFile(path, `${JSON.stringify(record)}\n`);
    return () => truncate(path, size);
  }

  private proposalPath(id: string): string {
    return join(this.folder, proposalsFolder, `${id}.json`);
  }
}

function missing(id: string) {
  return {
    ok: false as const,
    problem: `There is no proposal "${id}" waiting for a decision.`,
    fix: "List the proposals to find its id. It may already have been approved or rejected.",
  };
}
