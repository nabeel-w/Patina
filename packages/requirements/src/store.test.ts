import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvedFile, historyFile, proposalsFolder, RequirementsStore } from "./store.ts";
import { canLinkFiles } from "./test-links.ts";

const approved = "requirements:\n  - { check: mass, max: 120, unit: g }\n";
const proposed = "requirements:\n  - { check: mass, max: 150, unit: g }\n";
const proposed2 = "requirements:\n  - { check: mass, max: 160, unit: g }\n";

let folder: string;
let store: RequirementsStore;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-requirements-"));
  await writeFile(join(folder, approvedFile), approved);
  store = new RequirementsStore(folder);
  // The starting file counts as approved, as it would after a review.
  const state = await store.approvalState();
  if (state.state !== "unapproved") throw new Error("Expected the starting file to be unapproved.");
  const first = await store.approveAsIs({ approvedBy: "user", shownTextHash: state.hash });
  if (!first.ok) throw new Error(first.problem);
});

/** The decisions after the starting file's approval. */
const decisions = async () => (await store.history()).slice(1);

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function proposeOne(text = proposed) {
  const result = await store.propose(text, { proposedBy: "agent", reason: "Needs a thicker plate" });
  if (!result.ok) throw new Error(result.problem);
  return result.proposal;
}

describe("the requirements store", () => {
  test("a proposal is kept apart and never touches the approved file", async () => {
    const proposal = await proposeOne();
    expect(await readFile(join(folder, approvedFile), "utf8")).toBe(approved);
    expect(await readdir(join(folder, proposalsFolder))).toEqual([`${proposal.id}.json`]);
    expect(await store.proposals()).toEqual([proposal]);
    expect(await decisions()).toEqual([]);
  });

  test("approval applies it, records it and removes it from the waiting list", async () => {
    const proposal = await proposeOne();
    const result = await store.approve(proposal.id, { approvedBy: "user", shownTextHash: proposal.textHash });
    expect(result.ok).toBe(true);
    expect(await readFile(join(folder, approvedFile), "utf8")).toBe(proposed);
    expect(await store.proposals()).toEqual([]);
    const history = await decisions();
    expect(history).toHaveLength(1);
    expect(history[0]?.decision).toBe("approved");
    expect(history[0]?.changes[0]).toMatchObject({
      description: "mass: maximum changed from 120 g to 150 g",
      direction: "looser",
    });
    expect(await readdir(folder)).not.toContain(`${approvedFile}.${proposal.id}.tmp`);
  });

  test("rejection records it and leaves the file alone", async () => {
    const proposal = await proposeOne();
    expect((await store.reject(proposal.id, { rejectedBy: "user" })).ok).toBe(true);
    expect(await readFile(join(folder, approvedFile), "utf8")).toBe(approved);
    expect(await store.proposals()).toEqual([]);
    expect((await decisions()).map((record) => record.decision)).toEqual(["rejected"]);
  });

  test("history keeps every decision in order", async () => {
    const first = await proposeOne();
    await store.approve(first.id, { approvedBy: "user", shownTextHash: first.textHash });
    const second = await proposeOne(approved);
    await store.reject(second.id, { rejectedBy: "user" });
    const lines = (await readFile(join(folder, historyFile), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(3);
    expect((await decisions()).map((record) => record.proposalId)).toEqual([first.id, second.id]);
  });

  test("a second proposal based on the old file can't be approved after the first", async () => {
    const first = await proposeOne();
    const second = await proposeOne("requirements:\n  - { check: mass, max: 90, unit: g }\n");
    expect((await store.approve(first.id, { approvedBy: "user", shownTextHash: first.textHash })).ok).toBe(true);
    const result = await store.approve(second.id, { approvedBy: "user", shownTextHash: second.textHash });
    expect(result.ok).toBe(false);
    expect(await readFile(join(folder, approvedFile), "utf8")).toBe(proposed);
  });

  test("a hand edit to the approved file blocks an older proposal", async () => {
    const proposal = await proposeOne();
    await writeFile(join(folder, approvedFile), "requirements:\n  - { check: mass, max: 110, unit: g }\n");
    expect((await store.approve(proposal.id, { approvedBy: "user", shownTextHash: proposal.textHash })).ok).toBe(false);
  });

  test("unknown or malformed ids are refused without touching the disk", async () => {
    expect((await store.approve("not-an-id", { approvedBy: "user", shownTextHash: "" })).ok).toBe(false);
    expect((await store.approve("../../requirements", { approvedBy: "user", shownTextHash: "" })).ok).toBe(false);
    expect((await store.reject("00000000-0000-0000-0000-000000000000", { rejectedBy: "user" })).ok).toBe(false);
    expect(await readFile(join(folder, approvedFile), "utf8")).toBe(approved);
  });

  test("a proposal edited on disk after it was shown isn't applied", async () => {
    const proposal = await proposeOne();
    const path = join(folder, proposalsFolder, `${proposal.id}.json`);
    const edited = { ...proposal, text: "requirements:\n  - { check: mass, max: 9000, unit: g }\n" };
    await writeFile(path, JSON.stringify(edited));
    const result = await store.approve(proposal.id, { approvedBy: "user", shownTextHash: proposal.textHash });
    expect(result.ok).toBe(false);
    expect(await readFile(join(folder, approvedFile), "utf8")).toBe(approved);
  });

  test("a damaged proposal file gives a clear error, and can still be rejected", async () => {
    const proposal = await proposeOne();
    const path = join(folder, proposalsFolder, `${proposal.id}.json`);
    await writeFile(path, JSON.stringify({ ...proposal, text: undefined }));
    const result = await store.approve(proposal.id, { approvedBy: "user", shownTextHash: proposal.textHash });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem).toContain('"text" is missing');
    expect(await store.proposals()).toEqual([]);
    expect((await store.reject(proposal.id, { rejectedBy: "user" })).ok).toBe(true);
    expect((await decisions())[0]?.changes).toEqual([]);
  });

  test("the requirements don't change when the decision can't be recorded", async () => {
    const proposal = await proposeOne();
    // So that nothing can be added to it. The history can't be read either, so approval stops before it writes.
    await rm(join(folder, historyFile));
    await mkdir(join(folder, historyFile));

    const approving = store.approve(proposal.id, { approvedBy: "user", shownTextHash: proposal.textHash });

    await expect(approving).rejects.toThrow();
    expect(await readFile(join(folder, approvedFile), "utf8")).toBe(approved);
    expect((await readdir(folder)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(await store.proposals()).toEqual([proposal]);
  });

  test("the requirements don't change when the history can be read but not added to", async () => {
    const proposal = await proposeOne();
    Object.assign(store, {
      record: async () => {
        throw new Error("The disk is full.");
      },
    });
    const approving = store.approve(proposal.id, { approvedBy: "user", shownTextHash: proposal.textHash });
    await expect(approving).rejects.toThrow("The disk is full.");
    expect(await readFile(join(folder, approvedFile), "utf8")).toBe(approved);
    expect(await store.proposals()).toEqual([proposal]);
  });

  test("a proposal whose id doesn't match its file name is refused", async () => {
    const proposal = await proposeOne();
    const path = join(folder, proposalsFolder, `${proposal.id}.json`);
    await writeFile(path, JSON.stringify({ ...proposal, id: "11111111-1111-1111-1111-111111111111" }));
    const result = await store.approve(proposal.id, { approvedBy: "user", shownTextHash: proposal.textHash });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem).toContain("doesn't match its file name");
  });

  test("an invalid proposal isn't saved", async () => {
    const result = await store.propose("requirements: []\n", { proposedBy: "agent", reason: "x" });
    expect(result.ok).toBe(false);
    expect(await store.proposals()).toEqual([]);
  });

  test("a project with no requirements file yet", async () => {
    await rm(join(folder, approvedFile));
    await rm(join(folder, historyFile));
    expect(await store.approvalState()).toEqual({ state: "none" });
    expect(await store.readApproved()).toBe("");
    const proposal = await proposeOne();
    expect((await store.approve(proposal.id, { approvedBy: "user", shownTextHash: proposal.textHash })).ok).toBe(true);
    expect(await readFile(join(folder, approvedFile), "utf8")).toBe(proposed);
  });

  test("regions known to the store are checked", async () => {
    const strict = new RequirementsStore(folder, { regions: ["bolt_holes"] });
    const result = await strict.propose("requirements:\n  - { check: min_wall, min: 1, unit: mm, region: ribs }\n", {
      proposedBy: "agent",
      reason: "x",
    });
    expect(result.ok).toBe(false);
  });

  test("never reads or writes through a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      await symlink(outside, join(folder, ".patina"), "junction");
      const proposed = await store.propose(proposed2, { proposedBy: "agent", reason: "x" });
      expect(proposed).toMatchObject({ ok: false, problem: expect.stringContaining("is a link") });
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test.skipIf(!canLinkFiles)("never reads or writes a file that is a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "patina-outside-"));
    try {
      const proposal = await proposeOne();
      await writeFile(join(outside, "secret.yaml"), approved);
      await rm(join(folder, approvedFile));
      await symlink(join(outside, "secret.yaml"), join(folder, approvedFile));
      expect(await store.propose(proposed2, { proposedBy: "agent", reason: "x" })).toMatchObject({ ok: false });
      expect(await store.approve(proposal.id, { approvedBy: "user", shownTextHash: proposal.textHash })).toMatchObject({
        ok: false,
      });
      expect(await store.reject(proposal.id, { rejectedBy: "user" })).toMatchObject({ ok: false });
      expect(await readFile(join(outside, "secret.yaml"), "utf8")).toBe(approved);

      await rm(join(folder, approvedFile));
      await writeFile(join(folder, approvedFile), approved);
      await mkdir(join(outside, "p"));
      const file = join(folder, proposalsFolder, `${proposal.id}.json`);
      await writeFile(join(outside, "p", "x.json"), await readFile(file));
      await rm(file);
      await symlink(join(outside, "p", "x.json"), file);
      expect(await store.reject(proposal.id, { rejectedBy: "user" })).toMatchObject({ ok: false });
      expect(await readdir(join(outside, "p"))).toEqual(["x.json"]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("whether requirements.yaml is approved", () => {
  test("it is after an approval, and stops being when anything else changes the file", async () => {
    expect(await store.approvalState()).toMatchObject({ state: "approved" });
    await writeFile(join(folder, approvedFile), proposed);
    const state = await store.approvalState();
    expect(state).toMatchObject({ state: "unapproved", text: proposed });
    // Putting the approved text back makes it approved again, because it is the same file.
    await writeFile(join(folder, approvedFile), approved);
    expect(await store.approvalState()).toMatchObject({ state: "approved" });
  });

  test("a rejection doesn't approve a file that was changed by hand", async () => {
    await writeFile(join(folder, approvedFile), proposed);
    const proposal = await proposeOne(proposed2);
    await store.reject(proposal.id, { rejectedBy: "user" });
    expect(await store.approvalState()).toMatchObject({ state: "unapproved" });
  });

  test("a proposal can't be approved on top of a change nobody approved", async () => {
    const proposal = await proposeOne(proposed2);
    await writeFile(join(folder, approvedFile), proposed);
    const fresh = await proposeOne(proposed2);
    const result = await store.approve(fresh.id, { approvedBy: "user", shownTextHash: fresh.textHash });
    expect(result).toMatchObject({ ok: false, problem: expect.stringContaining("changed outside Patina") });
    expect(await readFile(join(folder, approvedFile), "utf8")).toBe(proposed);
    expect(await store.proposals()).toHaveLength(2);
    expect(proposal.id).not.toBe(fresh.id);
  });

  test("a change made outside Patina can be approved as it is, only as it was shown", async () => {
    await writeFile(join(folder, approvedFile), proposed);
    const state = await store.approvalState();
    if (state.state !== "unapproved") throw new Error("Expected an unapproved file.");
    await writeFile(join(folder, approvedFile), proposed2);
    expect(await store.approveAsIs({ approvedBy: "user", shownTextHash: state.hash })).toMatchObject({
      ok: false,
      problem: expect.stringContaining("changed after it was shown"),
    });
    const now = await store.approvalState();
    if (now.state !== "unapproved") throw new Error("Expected an unapproved file.");
    const result = await store.approveAsIs({ approvedBy: "user", shownTextHash: now.hash });
    expect(result).toMatchObject({ ok: true, record: { decision: "approved", proposedBy: "a change outside Patina" } });
    expect(await store.approvalState()).toMatchObject({ state: "approved" });
    expect(await store.approveAsIs({ approvedBy: "user", shownTextHash: now.hash })).toMatchObject({ ok: false });
  });

  test("a deleted file isn't approved, once something was", async () => {
    await rm(join(folder, approvedFile));
    expect(await store.approvalState()).toMatchObject({ state: "unapproved", text: "" });
  });

  test("a damaged history says where", async () => {
    await writeFile(join(folder, historyFile), "{ not json\n", { flag: "a" });
    await expect(store.approvalState()).rejects.toThrow(`${historyFile} is damaged at line 2`);
  });

  test("a history line that is valid JSON but not a record is damaged too", async () => {
    for (const line of [
      "null",
      "[]",
      '{"decision":"approved"}',
      '{"decision":"approved","afterHash":"x","beforeHash":"","changes":[]}',
    ]) {
      await rm(join(folder, historyFile));
      await writeFile(join(folder, historyFile), `${line}\n`);
      await expect(store.approvalState()).rejects.toThrow(`${historyFile} is damaged at line 1`);
    }
  });
});
