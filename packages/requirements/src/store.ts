// Keeps proposals apart from the approved requirements file, on disk in a project folder.
//
//   requirements.yaml               approved by the user. Only approve() writes it.
//   requirements-history.jsonl      one line per approval or rejection, never rewritten
//   .patina/proposals/<id>.json     waiting for the user's decision
import { appendFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type ApprovalRecord,
  type ApproveResult,
  approveProposal,
  type Proposal,
  type ProposeResult,
  proposeChange,
  readProposal,
  rejectProposal,
} from "./changes.ts";
import type { ParseOptions } from "./parse.ts";

export const approvedFile = "requirements.yaml";
export const historyFile = "requirements-history.jsonl";
export const proposalsFolder = join(".patina", "proposals");

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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
    let names: string[];
    try {
      names = await readdir(join(this.folder, proposalsFolder));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const ids = names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
    const proposals = await Promise.all(
      ids.filter((id) => idPattern.test(id)).map((id) => this.proposal(id).catch(() => undefined)),
    );
    return proposals
      .filter((p): p is Proposal => p !== undefined)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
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
    const link = await this.linkProblem(id);
    if (link) return link;
    const found = await this.load(id);
    if (!found) return missing(id);
    if (!found.ok) return found;
    const proposal = found.proposal;
    const result = approveProposal({ approvedText: await this.readApproved(), proposal, ...by, options: this.options });
    if (!result.ok) return result;
    const path = join(this.folder, approvedFile);
    const temporary = `${path}.${proposal.id}.tmp`;
    await writeFile(temporary, result.text);
    await rename(temporary, path);
    await this.record(result.record);
    await rm(this.proposalPath(id));
    return result;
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
    return text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as ApprovalRecord);
  }

  private async record(record: ApprovalRecord) {
    await appendFile(join(this.folder, historyFile), `${JSON.stringify(record)}\n`);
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
