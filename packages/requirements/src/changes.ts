// Proposals and approvals. An agent can only propose a new requirements file. Applying it is a
// separate step, which checks the proposal against the file it was based on and records what changed.
import { createHash, randomUUID } from "node:crypto";
import {
  type CarriedMass,
  couldCountTheSame,
  describeDirection,
  type FatigueStrength,
  type Fluid,
  type FluidProperties,
  type Heat,
  type Load,
  type ParseOptions,
  parseRequirements,
  type Quantity,
  type RegionLock,
  type Requirement,
  type Requirements,
  type RequirementsError,
  requirementKey,
  type Support,
  upOf,
  type Vector,
  type VectorQuantity,
} from "./parse.ts";

export interface Change {
  kind: "added" | "removed" | "changed";
  section:
    | "material"
    | "loads"
    | "supports"
    | "carries"
    | "fatigue"
    | "build_direction"
    | "heat"
    | "fluids"
    | "regions"
    | "requirements"
    | "not_covered";
  /** The load, support or requirement affected, in words. */
  item: string;
  /** One line a person can read before approving. */
  description: string;
  /**
   * Whether a design would find the new requirements easier or harder to pass. "unclear" marks a change whose effect
   * can't be judged without a simulation, such as a load moved to another region, so a person should look closely.
   */
  direction?: "looser" | "stricter" | "unclear";
}

export interface Proposal {
  id: string;
  /** ISO 8601 time the proposal was made. */
  createdAt: string;
  proposedBy: string;
  reason: string;
  /** SHA-256 of the approved file the proposal was based on. */
  baseHash: string;
  /** The complete proposed file. */
  text: string;
  /** SHA-256 of `text`. Approval must name it, so what is applied is what the user was shown. */
  textHash: string;
  changes: Change[];
}

export interface ApprovalRecord {
  decision: "approved" | "rejected";
  proposalId: string;
  proposedBy: string;
  reason: string;
  proposedAt: string;
  decidedBy: string;
  decidedAt: string;
  /** SHA-256 of the approved file before and after. They match for a rejection. */
  beforeHash: string;
  afterHash: string;
  changes: Change[];
}

export type ProposeResult =
  { ok: true; proposal: Proposal } | { ok: false; problem: string; fix: string; errors?: RequirementsError[] };

export type ApproveResult =
  { ok: true; text: string; record: ApprovalRecord } | { ok: false; problem: string; fix: string };

const empty: Requirements = { loads: [], supports: [], heat: [], fluids: [], regions: [], requirements: [] };

export function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Reads the approved file. A missing or blank file counts as no requirements yet, so the first list can be proposed. */
function readBase(text: string, options: ParseOptions): { ok: true; value: Requirements } | { ok: false } {
  if (text.trim() === "") return { ok: true, value: empty };
  const parsed = parseRequirements(text, options);
  return parsed.ok ? parsed : { ok: false };
}

/**
 * Prepares a proposal. Nothing is applied: the approved text is only read, to describe the changes
 * and to detect later whether it changed before approval.
 */
export function proposeChange(input: {
  approvedText: string;
  proposedText: string;
  proposedBy: string;
  reason: string;
  now?: Date;
  options?: ParseOptions;
}): ProposeResult {
  const options = input.options ?? {};
  if (input.proposedText === input.approvedText) {
    return {
      ok: false,
      problem: "The proposed file is the same as the approved one.",
      fix: "Change something before proposing it.",
    };
  }
  if (input.reason.trim() === "") {
    return {
      ok: false,
      problem: "The proposal has no reason.",
      fix: "Say why the change is needed, so the user can decide.",
    };
  }
  const base = readBase(input.approvedText, options);
  if (!base.ok) {
    return {
      ok: false,
      problem: "The approved requirements file has errors, so changes to it can't be described.",
      fix: "Ask the user to fix requirements.yaml first.",
    };
  }
  const proposed = parseRequirements(input.proposedText, options);
  if (!proposed.ok) {
    return {
      ok: false,
      problem: "The proposed requirements file has errors.",
      fix: "Fix the errors listed, then propose it again.",
      errors: proposed.errors,
    };
  }
  return {
    ok: true,
    proposal: {
      id: randomUUID(),
      createdAt: (input.now ?? new Date()).toISOString(),
      proposedBy: input.proposedBy,
      reason: input.reason.trim(),
      baseHash: hashText(input.approvedText),
      text: input.proposedText,
      textHash: hashText(input.proposedText),
      changes: diffRequirements(base.value, proposed.value),
    },
  };
}

/**
 * Applies a proposal. Only the user's own approval should reach this, and it must name the hash of the proposed text
 * the user was shown, so a proposal edited after it was shown can't be applied. It also refuses a proposal whose base
 * no longer matches the approved file, or whose stored changes don't match the text.
 */
export function approveProposal(input: {
  approvedText: string;
  proposal: Proposal;
  /** The `textHash` of the proposal as it was shown to the user. */
  shownTextHash: string;
  approvedBy: string;
  now?: Date;
  options?: ParseOptions;
}): ApproveResult {
  const options = input.options ?? {};
  const actualTextHash = hashText(input.proposal.text);
  if (actualTextHash !== input.shownTextHash || actualTextHash !== input.proposal.textHash) {
    return {
      ok: false,
      problem: "The proposal has changed since it was shown, so this approval doesn't cover it.",
      fix: "Show the proposal again and approve what it says now, or reject it.",
    };
  }
  const beforeHash = hashText(input.approvedText);
  if (beforeHash !== input.proposal.baseHash) {
    return {
      ok: false,
      problem: "The requirements file changed after this proposal was made, so approving it would undo those changes.",
      fix: "Reject this proposal and ask for a new one based on the current file.",
    };
  }
  const base = readBase(input.approvedText, options);
  const proposed = parseRequirements(input.proposal.text, options);
  if (!base.ok || !proposed.ok) {
    return {
      ok: false,
      problem: "The proposed requirements file has errors.",
      fix: "Reject this proposal and ask for a corrected one.",
    };
  }
  const changes = diffRequirements(base.value, proposed.value);
  if (JSON.stringify(changes) !== JSON.stringify(input.proposal.changes)) {
    return {
      ok: false,
      problem:
        "The changes listed with this proposal don't match its text, so the user may have been shown the wrong ones.",
      fix: "Reject this proposal and ask for a new one.",
    };
  }
  return {
    ok: true,
    text: input.proposal.text,
    record: {
      decision: "approved",
      proposalId: input.proposal.id,
      proposedBy: input.proposal.proposedBy,
      reason: input.proposal.reason,
      proposedAt: input.proposal.createdAt,
      decidedBy: input.approvedBy,
      decidedAt: (input.now ?? new Date()).toISOString(),
      beforeHash,
      afterHash: actualTextHash,
      changes,
    },
  };
}

/**
 * Records that a proposal was turned down. The approved file is unchanged. The changes are worked out again from the
 * text, so the record doesn't repeat ones that were edited; they are empty if either file no longer validates.
 */
export function rejectProposal(input: {
  approvedText: string;
  proposal: Proposal;
  rejectedBy: string;
  now?: Date;
  options?: ParseOptions;
}): ApprovalRecord {
  const hash = hashText(input.approvedText);
  const base = readBase(input.approvedText, input.options ?? {});
  const proposed =
    typeof input.proposal.text === "string" ? parseRequirements(input.proposal.text, input.options ?? {}) : undefined;
  return {
    decision: "rejected",
    proposalId: input.proposal.id,
    proposedBy: input.proposal.proposedBy,
    reason: input.proposal.reason,
    proposedAt: input.proposal.createdAt,
    decidedBy: input.rejectedBy,
    decidedAt: (input.now ?? new Date()).toISOString(),
    beforeHash: hash,
    afterHash: hash,
    changes: base.ok && proposed?.ok ? diffRequirements(base.value, proposed.value) : [],
  };
}

/** Checks that something read from disk has the shape of a proposal, so a damaged file gives a clear error. */
export function readProposal(
  value: unknown,
  expectedId: string,
): { ok: true; proposal: Proposal } | { ok: false; problem: string; fix: string } {
  const fail = (what: string) => ({
    ok: false as const,
    problem: `The proposal file for "${expectedId}" is damaged: ${what}.`,
    fix: "Reject it and ask for a new proposal.",
  });
  if (typeof value !== "object" || value === null) return fail("it isn't a JSON object");
  const record = value as Record<string, unknown>;
  for (const key of ["id", "createdAt", "proposedBy", "reason", "baseHash", "text", "textHash"]) {
    if (typeof record[key] !== "string") return fail(`"${key}" is missing or isn't text`);
  }
  if (!Array.isArray(record.changes)) return fail('"changes" is missing or isn\'t a list');
  const directions = [undefined, "looser", "stricter", "unclear"];
  for (const change of record.changes) {
    if (typeof change?.description !== "string" || !directions.includes(change.direction))
      return fail("one of its changes can't be read");
  }
  if (record.id !== expectedId) return fail("the id inside it doesn't match its file name");
  return { ok: true, proposal: record as unknown as Proposal };
}

/** Lists every difference in meaning between two sets of requirements. Comments and formatting are ignored. */
export function diffRequirements(before: Requirements, after: Requirements): Change[] {
  const changes: Change[] = [];

  if (before.material !== after.material) {
    const kind = before.material === undefined ? "added" : after.material === undefined ? "removed" : "changed";
    changes.push({
      kind,
      section: "material",
      item: "material",
      description:
        kind === "changed"
          ? `Material changed from ${before.material} to ${after.material}`
          : kind === "added"
            ? `Material set to ${after.material}`
            : `Material ${before.material} removed`,
      // Another material can be stronger or lighter, so a person should look closely. With none before, nothing passed.
      ...(kind === "added" ? {} : { direction: "unclear" as const }),
    });
  }

  compareLists(
    before.loads,
    after.loads,
    (load) => load.name,
    "load",
    "loads",
    describeLoad,
    loadDifferences,
    { added: "stricter", removed: "looser" },
    changes,
  );
  const causesStress = [...before.loads, ...after.loads].some((load) => load.stressFree);
  // A part that is held in fewer places can grow more freely, so it can have less stress as well as more.
  compareLists(
    before.supports,
    after.supports,
    (support) => support.region,
    "support on",
    "supports",
    describeSupport,
    (a, b) => (causesStress ? unclear(supportDifferences(a, b)) : supportDifferences(a, b)),
    causesStress ? { added: "unclear", removed: "unclear" } : { added: "looser", removed: "stricter" },
    changes,
  );
  compareCarried(before.carries, after.carries, changes);
  compareFatigue(before.fatigue, after.fatigue, changes);
  compareDirection(before, after, changes);
  // Heat added or taken away anywhere can warm one place and cool another, so only a simulation could tell.
  compareLists(
    before.heat,
    after.heat,
    (heat) => heat.region,
    "heat on",
    "heat",
    describeHeat,
    // A colder place can mean more stress, if the rest stays warm.
    (a, b) => (causesStress ? unclear(heatDifferences(a, b)) : heatDifferences(a, b)),
    { added: "unclear", removed: "unclear" },
    changes,
  );

  // Another opening is another flow, so nobody can tell which way it goes.
  compareLists(
    before.fluids,
    after.fluids,
    (fluid) => fluid.name,
    "fluid",
    "fluids",
    describeFluid,
    fluidDifferences,
    { added: "unclear", removed: "unclear" },
    changes,
  );

  compareLists(
    before.regions,
    after.regions,
    (lock) => lock.region,
    "limits on the region",
    "regions",
    describeLock,
    lockDifferences,
    { added: "stricter", removed: "looser" },
    changes,
  );

  const label = (requirement: Requirement) =>
    `${requirement.check}${describeSizes(requirement)}${requirement.load ? ` for "${requirement.load}"` : ""}${requirement.repeats ? `, ${requirement.repeats} each time` : ""}${requirement.region ? ` on ${requirement.region}` : ""}${requirement.from ? ` from ${requirement.from} along ${requirement.along}` : ""}${requirement.fluid ? ` of ${requirement.fluid}` : ""}`;
  // A check that counts can be listed for several sizes, so one that overlaps an old one is that one, changed.
  const sizeKey = (r: Requirement) =>
    r.count === undefined ? requirementKey(r) : `${requirementKey(r)}\u0000${r.min?.working} ${r.max?.working}`;
  const beforeRequirements = new Map(before.requirements.map((r) => [sizeKey(r), r]));
  const afterRequirements = new Map<string, Requirement>();
  for (const r of after.requirements) {
    const same = before.requirements.find((old) => couldCountTheSame(old, r) && !afterRequirements.has(sizeKey(old)));
    afterRequirements.set(sizeKey(same ?? r), r);
  }
  for (const [key, old] of beforeRequirements) {
    const current = afterRequirements.get(key);
    if (!current) {
      changes.push({
        kind: "removed",
        section: "requirements",
        item: label(old),
        description: `Requirement removed: ${label(old)}${describeLimits(old)}`,
        direction: "looser",
      });
      continue;
    }
    if (old.count !== undefined && current.count !== undefined && old.count !== current.count) {
      changes.push({
        kind: "changed",
        section: "requirements",
        item: label(old),
        description: `${label(old)}: count changed from ${old.count} to ${current.count}`,
        direction: current.count < old.count ? "looser" : "stricter",
      });
    }
    for (const [key, name] of [
      ["stripMm", "allowed flat strips"],
      ["bridgeMm", "allowed bridges"],
    ] as const) {
      const [a, b] = [old[key], current[key]];
      if (a === undefined || b === undefined || a === b) continue;
      changes.push({
        kind: "changed",
        section: "requirements",
        item: label(old),
        description: `${label(old)}: ${name} changed from ${upTo(a)} to ${upTo(b)}`,
        direction: b > a ? "looser" : "stricter",
      });
    }
    for (const limit of ["min", "max"] as const) {
      const a = old[limit];
      const b = current[limit];
      if (!a && !b) continue;
      const name = limit === "min" ? "minimum" : "maximum";
      if (a && b && sameQuantity(a, b)) continue;
      let direction: Change["direction"];
      if (!a) direction = "stricter";
      else if (!b) direction = "looser";
      else direction = limitDirection(limit, a, b);
      const description = !a
        ? `${label(old)}: ${name} ${formatQuantity(b as Quantity | VectorQuantity)} added`
        : !b
          ? `${label(old)}: ${name} ${formatQuantity(a)} removed`
          : `${label(old)}: ${name} changed from ${formatQuantity(a)} to ${formatQuantity(b)}${direction ? "" : " (the same limit in another unit)"}`;
      changes.push({
        kind: "changed",
        section: "requirements",
        item: label(old),
        description,
        ...(direction ? { direction } : {}),
      });
    }
    if (old.source !== current.source) {
      changes.push({
        kind: "changed",
        section: "requirements",
        item: label(old),
        description: `${label(old)}: source changed from ${quoted(old.source)} to ${quoted(current.source)}`,
      });
    }
  }
  for (const [key, current] of afterRequirements) {
    if (beforeRequirements.has(key)) continue;
    changes.push({
      kind: "added",
      section: "requirements",
      item: label(current),
      description: `Requirement added: ${label(current)}${describeLimits(current)}`,
      direction: "stricter",
    });
  }

  const listed = new Set(before.notCovered);
  const listedNow = new Set(after.notCovered);
  for (const need of listed) {
    if (listedNow.has(need)) continue;
    // A check may cover it now, or it may just have been forgotten.
    const description = `No longer listed as a need that no check covers: ${need}`;
    changes.push({ kind: "removed", section: "not_covered", item: need, description, direction: "unclear" });
  }
  for (const need of listedNow) {
    if (listed.has(need)) continue;
    const description = `Listed as a need that no check covers: ${need}`;
    changes.push({ kind: "added", section: "not_covered", item: need, description });
  }
  // An empty list is a claim that the user should see. A file without the list claims nothing.
  const claimsNothing = (it: Requirements) => it.notCovered?.length === 0;
  if (claimsNothing(after) && !claimsNothing(before)) {
    const description = "Says that the checks cover everything the part needs";
    changes.push({ kind: "added", section: "not_covered", item: "nothing", description, direction: "unclear" });
  } else if (claimsNothing(before) && after.notCovered === undefined) {
    const description = "No longer says whether the checks cover everything the part needs";
    changes.push({ kind: "removed", section: "not_covered", item: "nothing", description, direction: "unclear" });
  }
  return changes;
}

/** More mass makes the part shake more slowly, so it is stricter. A mass that moves could do either. */
function compareCarried(before: CarriedMass[] | undefined, after: CarriedMass[] | undefined, changes: Change[]) {
  const claim = (kind: Change["kind"], description: string) =>
    changes.push({ kind, section: "carries", item: "nothing", description, direction: "unclear" });
  // Without either, nothing can pass that depends on it. So a file that starts to say it can only make a pass possible.
  if (after?.length === 0 && before?.length !== 0) claim("added", "Says that the part carries nothing");
  else if (after === undefined && before !== undefined) claim("removed", "No longer says what the part carries");
  const described = ({ mass, offsetMm }: CarriedMass) =>
    `${formatQuantity(mass)}, with its middle at (${offsetMm.join(", ")}) mm from the middle of the region`;
  compareLists(
    before ?? [],
    after ?? [],
    (it) => it.region,
    "mass on",
    "carries",
    described,
    (a, b) => {
      const result: Difference[] = [];
      if (!sameQuantity(a.mass, b.mass)) {
        const text = `changed from ${formatQuantity(a.mass)} to ${formatQuantity(b.mass)}`;
        const direction = b.mass.working < a.mass.working ? "looser" : "stricter";
        result.push({ text, ...(nearlyEqual(a.mass.working, b.mass.working) ? {} : { direction }) });
      }
      if (a.offsetMm.join() !== b.offsetMm.join())
        result.push({
          text: `its middle moved from (${a.offsetMm.join(", ")}) to (${b.offsetMm.join(", ")}) mm from the middle of the region`,
          direction: "unclear",
        });
      if (a.source !== b.source)
        result.push({ text: `source changed from ${quoted(a.source)} to ${quoted(b.source)}` });
      return result;
    },
    // A mass that nobody had mentioned makes a pass possible, although it makes the number lower. It must not look harmless.
    before && after ? { added: "stricter", removed: "looser" } : { added: "unclear", removed: "unclear" },
    changes,
  );
}

function compareFatigue(a: FatigueStrength | undefined, b: FatigueStrength | undefined, changes: Change[]) {
  const describe = (it: FatigueStrength) =>
    `${formatQuantity(it.strength)} for ${it.cycles.toLocaleString("en-GB")} times, from "${it.source}"`;
  if (!a && !b) return;
  const change = (kind: Change["kind"], description: string, direction?: Change["direction"]) =>
    changes.push({
      kind,
      section: "fatigue",
      item: "fatigue strength",
      description,
      ...(direction ? { direction } : {}),
    });
  if (!a || !b) {
    if (b) change("added", `Fatigue strength set to ${describe(b)}`);
    else if (a) change("removed", `Fatigue strength removed: ${describe(a)}`, "looser");
    return;
  }
  if (sameQuantity(a.strength, b.strength) && a.cycles === b.cycles && a.source === b.source) return;
  const [more, less] = [b.strength.working > a.strength.working, b.strength.working < a.strength.working];
  const same = nearlyEqual(a.strength.working, b.strength.working);
  // The same strength for another number of times is another material, as far as anyone can tell from here.
  const direction =
    a.cycles !== b.cycles ? "unclear" : same ? undefined : more ? "looser" : less ? "stricter" : undefined;
  change("changed", `Fatigue strength changed from ${describe(a)} to ${describe(b)}`, direction);
}

/** A part that is turned has other undersides, so nobody can tell which way it goes without checking it. */
function compareDirection(before: Requirements, after: Requirements, changes: Change[]) {
  const [a, b] = [before.buildDirection, after.buildDirection];
  if (a?.join() === b?.join()) return;
  const [was, is] = [upOf(before), upOf(after)];
  const isTurned = was.some((it, axis) => !nearlyEqual(it, is[axis] as number));
  const named = (it: Vector | undefined) => (it ? describeDirection(it) : "z");
  changes.push({
    kind: !a ? "added" : !b ? "removed" : "changed",
    section: "build_direction",
    item: "build direction",
    description: isTurned
      ? `The part is printed with ${named(b)} up instead of ${named(a)}`
      : `Build direction written as ${b ? `[${b.join(", ")}]` : "nothing, which is z"}, the same direction as before`,
    ...(isTurned ? { direction: "unclear" } : {}),
  });
}

type Difference = { text: string; direction?: Change["direction"] };

function compareLists<T>(
  before: T[],
  after: T[],
  key: (item: T) => string,
  noun: string,
  section: Change["section"],
  describe: (item: T) => string,
  differences: (a: T, b: T) => Difference[],
  directions: { added: Change["direction"]; removed: Change["direction"] },
  changes: Change[],
) {
  const old = new Map(before.map((item) => [key(item), item]));
  const current = new Map(after.map((item) => [key(item), item]));
  for (const [name, item] of old) {
    const now = current.get(name);
    const label = `${noun} "${name}"`;
    if (!now) {
      changes.push({
        kind: "removed",
        section,
        item: label,
        description: `Removed ${label}: ${describe(item)}`,
        direction: directions.removed,
      });
      continue;
    }
    for (const { text, direction } of differences(item, now)) {
      changes.push({
        kind: "changed",
        section,
        item: label,
        description: `${capitalise(label)}: ${text}`,
        ...(direction ? { direction } : {}),
      });
    }
  }
  for (const [name, item] of current) {
    if (old.has(name)) continue;
    const label = `${noun} "${name}"`;
    changes.push({
      kind: "added",
      section,
      item: label,
      description: `Added ${label}: ${describe(item)}`,
      direction: directions.added,
    });
  }
}

function describeLoad(load: Load): string {
  const heat =
    load.stressFree && `what the heat list does to a part without stress at ${formatQuantity(load.stressFree)}`;
  if (load.kind === "heat") return heat as string;
  const push =
    load.kind === "force"
      ? `force ${formatQuantity(load.force)} on ${load.region}`
      : `pressure ${formatQuantity(load.pressure)} on ${load.region}`;
  return heat ? `${push}, with ${heat}` : push;
}

/** For changes that nobody can judge without a simulation. One that changes nothing but words stays as it is. */
const unclear = (differences: Difference[]): Difference[] =>
  differences.map((it) => (it.direction ? { ...it, direction: "unclear" } : it));

/**
 * A smaller load in the same direction is looser and a larger one stricter. A load that moves, turns or changes kind
 * is unclear: it may make the part easier to pass, which is how a design could pass by changing the problem. So is any
 * change to a load that counts the temperatures, because a force can work against what they do.
 */
function loadDifferences(a: Load, b: Load): Difference[] {
  const result: Difference[] = [];
  if (a.kind === b.kind && a.region !== b.region) {
    result.push({ text: `region changed from ${a.region} to ${b.region}`, direction: "unclear" });
  }
  if (a.kind !== b.kind) {
    result.push({ text: `changed from ${describeLoad(a)} to ${describeLoad(b)}`, direction: "unclear" });
  } else if (a.kind === "force" && b.kind === "force" && !sameQuantity(a.force, b.force)) {
    result.push({
      text: `force changed from ${formatQuantity(a.force)} to ${formatQuantity(b.force)}`,
      direction: forceDirection(a.force.working, b.force.working),
    });
  } else if (a.kind === "pressure" && b.kind === "pressure" && !sameQuantity(a.pressure, b.pressure)) {
    const [p, q] = [a.pressure.working, b.pressure.working];
    const direction: Change["direction"] =
      Math.sign(p) !== Math.sign(q)
        ? "unclear"
        : nearlyEqual(p, q)
          ? undefined
          : Math.abs(q) < Math.abs(p)
            ? "looser"
            : "stricter";
    result.push({
      text: `pressure changed from ${formatQuantity(a.pressure)} to ${formatQuantity(b.pressure)}`,
      ...(direction ? { direction } : {}),
    });
  }
  const [from, to] = [a.stressFree, b.stressFree];
  if (a.kind === b.kind && !(from && to ? sameQuantity(from, to) : from === to)) {
    const text = !from
      ? `now counts the heat list, without stress at ${formatQuantity(to as Quantity)}`
      : !to
        ? "no longer counts what the heat list does"
        : `temperature without stress changed from ${formatQuantity(from)} to ${formatQuantity(to)}`;
    // The same temperature in another unit changes nothing.
    const isSame = from !== undefined && to !== undefined && nearlyEqual(from.working, to.working);
    result.push({ text, ...(isSame ? {} : { direction: "unclear" as const }) });
  }
  if (a.source !== b.source) result.push({ text: `source changed from ${quoted(a.source)} to ${quoted(b.source)}` });
  return from || to ? unclear(result) : result;
}

function forceDirection(a: Vector, b: Vector): Change["direction"] {
  const length = (v: Vector) => Math.hypot(...v);
  const [la, lb] = [length(a), length(b)];
  const cosine = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb);
  if (cosine < 1 - 1e-9) return "unclear";
  if (nearlyEqual(la, lb)) return undefined; // The same force in another unit.
  return lb < la ? "looser" : "stricter";
}

function describeSupport(support: Support): string {
  return support.fixed.length === 3 ? "fixed in all directions" : `fixed in ${support.fixed.join(", ")}`;
}

/** Holding a region in more directions makes a part easier to pass, so it is looser, unless a load counts the stress from temperature. */
function supportDifferences(a: Support, b: Support): Difference[] {
  const result: Difference[] = [];
  if (a.fixed.join() !== b.fixed.join()) {
    const more = a.fixed.every((axis) => b.fixed.includes(axis));
    const fewer = b.fixed.every((axis) => a.fixed.includes(axis));
    result.push({
      text: `changed from ${describeSupport(a)} to ${describeSupport(b)}`,
      direction: more ? "looser" : fewer ? "stricter" : "unclear",
    });
  }
  if (a.source !== b.source) result.push({ text: `source changed from ${quoted(a.source)} to ${quoted(b.source)}` });
  return result;
}

const corners = ({ min, max }: RegionLock["withinMm"]) => `from (${min.join(", ")}) to (${max.join(", ")}) mm`;

function describeLock({ minAreaMm2, withinMm }: RegionLock): string {
  return `at least ${minAreaMm2} mm², and inside the box ${corners(withinMm)}`;
}

/** A smaller area or a larger box leaves a design more room. A box that moves could make it easier or harder. */
function lockDifferences(a: RegionLock, b: RegionLock): Difference[] {
  const result: Difference[] = [];
  if (a.minAreaMm2 !== b.minAreaMm2)
    result.push({
      text: `smallest area changed from ${a.minAreaMm2} to ${b.minAreaMm2} mm²`,
      direction: b.minAreaMm2 < a.minAreaMm2 ? "looser" : "stricter",
    });
  const holds = (outer: RegionLock["withinMm"], inner: RegionLock["withinMm"]) =>
    inner.min.every((at, axis) => at >= (outer.min[axis] as number)) &&
    inner.max.every((at, axis) => at <= (outer.max[axis] as number));
  const [wider, narrower] = [holds(b.withinMm, a.withinMm), holds(a.withinMm, b.withinMm)];
  if (!(wider && narrower))
    result.push({
      text: `the box it has to stay in changed, ${corners(a.withinMm)} before and ${corners(b.withinMm)} now`,
      direction: wider ? "looser" : narrower ? "stricter" : "unclear",
    });
  if (a.source !== b.source) result.push({ text: `source changed from ${quoted(a.source)} to ${quoted(b.source)}` });
  return result;
}

function describeHeat(heat: Heat): string {
  switch (heat.kind) {
    case "temperature":
      return `kept at ${formatQuantity(heat.temperature)}`;
    case "heat_flow":
      return heat.heatFlow.working > 0
        ? `${formatQuantity(heat.heatFlow)} of heat going in`
        : `${formatQuantity({ ...heat.heatFlow, value: -heat.heatFlow.value })} of heat taken out`;
    case "convection":
      return `cooled by a fluid at ${formatQuantity(heat.fluid)}, ${formatQuantity(heat.coefficient)}`;
  }
}

/**
 * The temperature checks only have a maximum, so less heat in, a colder fixed temperature or a colder fluid is looser,
 * and the opposite stricter. A heat transfer coefficient is unclear: it cools the part with a cold fluid but heats it
 * with a hot one. So is anything else, such as a change of kind.
 */
function heatDifferences(a: Heat, b: Heat): Difference[] {
  const result: Difference[] = [];
  const colder = (x: Quantity, y: Quantity): Change["direction"] =>
    nearlyEqual(x.working, y.working) ? undefined : y.working < x.working ? "looser" : "stricter";
  const change = (name: string, x: Quantity, y: Quantity, direction: Change["direction"]) => {
    if (!sameQuantity(x, y))
      result.push({
        text: `${name} changed from ${formatQuantity(x)} to ${formatQuantity(y)}`,
        ...(direction ? { direction } : {}),
      });
  };
  if (a.kind === "temperature" && b.kind === "temperature")
    change("temperature", a.temperature, b.temperature, colder(a.temperature, b.temperature));
  else if (a.kind === "heat_flow" && b.kind === "heat_flow")
    change("heat flow", a.heatFlow, b.heatFlow, colder(a.heatFlow, b.heatFlow));
  else if (a.kind === "convection" && b.kind === "convection") {
    change("fluid temperature", a.fluid, b.fluid, colder(a.fluid, b.fluid));
    change("heat transfer coefficient", a.coefficient, b.coefficient, "unclear");
  } else result.push({ text: `changed from ${describeHeat(a)} to ${describeHeat(b)}`, direction: "unclear" });
  if (a.source !== b.source) result.push({ text: `source changed from ${quoted(a.source)} to ${quoted(b.source)}` });
  return result;
}

const describeProperties = (it: FluidProperties) =>
  `its own properties: ${it.densityKgPerM3} kg/m³, ${it.heatCapacityJPerKgK} J/(kg K), ${it.viscosityPaS} Pa s and ${it.conductivityWPerMK} W/(m K), from "${it.source}"`;

const describeWhat = (it: Fluid["fluid"]) =>
  it === undefined ? "not stated" : it === "water" ? it : describeProperties(it);

/** What the file says about the flow, in words. Empty if it says nothing. */
const describeFlow = ({ fluid, flow, inletTemperature }: Fluid): string =>
  [
    fluid === undefined ? "" : fluid === "water" ? "water" : `a fluid with ${describeProperties(fluid)}`,
    flow ? formatQuantity(flow) : "",
    inletTemperature ? `entering at ${formatQuantity(inletTemperature)}` : "",
  ]
    .filter(Boolean)
    .join(", ");

const describeFluid = (fluid: Fluid) =>
  [`flows from ${fluid.inlet} to ${fluid.outlet}`, describeFlow(fluid)].filter(Boolean).join(": ");

/**
 * More flow transfers more heat but loses more pressure, and a warmer fluid is thinner and leaves more or less room for heat to
 * go, so no change here is looser or stricter: it is another question.
 */
function fluidDifferences(a: Fluid, b: Fluid): Difference[] {
  const result: Difference[] = [];
  for (const key of ["inlet", "outlet"] as const)
    if (a[key] !== b[key]) result.push({ text: `${key} changed from ${a[key]} to ${b[key]}`, direction: "unclear" });
  if (JSON.stringify(a.fluid) !== JSON.stringify(b.fluid))
    result.push({
      text: `what flows changed from ${describeWhat(a.fluid)} to ${describeWhat(b.fluid)}`,
      direction: "unclear",
    });
  for (const [name, x, y, sameKind] of [
    ["flow", a.flow, b.flow, a.flow?.kind === b.flow?.kind],
    ["inlet temperature", a.inletTemperature, b.inletTemperature, true],
  ] as const) {
    if ((!x && !y) || (x && y && sameQuantity(x, y))) continue;
    const same = x && y && sameKind && nearlyEqual(x.working, y.working);
    result.push({
      text: `${name} changed from ${x ? formatQuantity(x) : "not stated"} to ${y ? formatQuantity(y) : "not stated"}`,
      ...(same ? {} : { direction: "unclear" as const }),
    });
  }
  if (a.source !== b.source) result.push({ text: `source changed from ${quoted(a.source)} to ${quoted(b.source)}` });
  return result;
}

/** The sizes that tell one counted requirement from another. Empty for any other check. */
function describeSizes({ count, min, max }: Requirement): string {
  return count !== undefined && min && max ? ` from ${formatQuantity(min)} to ${formatQuantity(max)}` : "";
}

function describeLimits(requirement: Requirement): string {
  if (requirement.count !== undefined) return `, at least ${requirement.count}`;
  const parts = [
    requirement.min ? `minimum ${formatQuantity(requirement.min)}` : "",
    requirement.max ? `maximum ${formatQuantity(requirement.max)}` : "",
    requirement.stripMm === undefined ? "" : `flat strips ${upTo(requirement.stripMm)}`,
    requirement.bridgeMm === undefined ? "" : `bridges ${upTo(requirement.bridgeMm)}`,
  ].filter(Boolean);
  return parts.length > 0 ? `, ${parts.join(", ")}` : "";
}

const upTo = (widthMm: number) => (widthMm > 0 ? `up to ${widthMm} mm wide` : "not allowed");

/** Written the same way. A limit rewritten in another unit still counts as a change, so the user sees it. */
function sameQuantity(a: Quantity | VectorQuantity, b: Quantity | VectorQuantity): boolean {
  return a.unit === b.unit && JSON.stringify(a.value) === JSON.stringify(b.value);
}

function nearlyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
}

/** Undefined when only the unit changed. A vector limit is looser if any direction is looser. */
function limitDirection(
  limit: "min" | "max",
  a: Quantity | VectorQuantity,
  b: Quantity | VectorQuantity,
): Change["direction"] {
  const x = Array.isArray(a.working) ? a.working : [a.working];
  const y = Array.isArray(b.working) ? b.working : [b.working];
  let looser = false;
  let stricter = false;
  x.forEach((value, index) => {
    const next = y[index] ?? value;
    if (nearlyEqual(value, next)) return;
    const raised = next > value;
    if ((limit === "max") === raised) looser = true;
    else stricter = true;
  });
  if (looser) return "looser";
  if (stricter) return "stricter";
  return undefined;
}

function formatQuantity(quantity: Quantity | VectorQuantity): string {
  // Three lengths are a size, written as people write one. Three forces are a direction too, so they keep their brackets.
  const value = Array.isArray(quantity.value)
    ? quantity.unit === "mm"
      ? quantity.value.join(" × ")
      : `[${quantity.value.join(", ")}]`
    : String(quantity.value);
  return quantity.unit ? `${value} ${quantity.unit}` : value;
}

function quoted(text: string | undefined): string {
  return text === undefined ? "none" : `"${text}"`;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
