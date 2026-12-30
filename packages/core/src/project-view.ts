// What the terminal app shows beside the conversation (#39): the requirements with the latest results, the versions,
// and whether a change waits for the user. It only reads, so it can show the work of any agent.
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Result as AppResult, GuideStep, ProjectView, Row, VersionComparison } from "@patina/app-protocol";
import { materialIds } from "@patina/mcp";
import type { Outcome, Requirement, RequirementResult, ResultPlace } from "@patina/protocol";
import { FINE_VOXEL_MM, isSimulated, PLAIN_CHECKS, plainName, RequirementsStore } from "@patina/requirements";
import type { Mark, VersionDetail } from "@patina/tui";
import { agentWork } from "./agent-work.ts";
import { printable } from "./build.ts";
import { LAST_BUILD_INFO, sha256 } from "./last-build.ts";
import { diffLines } from "./line-diff.ts";
import {
  answersAll,
  describeLimit,
  describeMeasured,
  describeResults,
  LABELS,
  notCoveredBy,
  openRegionsIn,
  passesByStrips,
  requirementsFrom,
  shortValue,
  sourcesOf,
  summarise,
} from "./requirements.ts";
import { describeShown, partToShow } from "./shown-part.ts";
import { describeComparison } from "./version-commands.ts";
import {
  type Comparison,
  compareVersions,
  LAST_CHECK,
  type LastCheck,
  type Parameters,
  ProjectVersions,
  type SavedVersion,
  type UnreadableVersion,
  valuesDiffer,
} from "./versions.ts";

const MARKS: Record<Outcome, Mark> = { pass: "pass", fail: "fail", inconclusive: "doubt", not_checked: "none" };
/** Older versions are in "patina versions". */
const SHOWN_VERSIONS = 50;

const oneLine = (text: string) => printable(text).replace(/\s+/g, " ").trim();
const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const placeOf = ({ atMm, radiusMm }: ResultPlace) => ({
  atMm: [atMm.x, atMm.y, atMm.z] as [number, number, number],
  radiusMm,
});

/** A requirement in parts, for the window: its plain name, its limit, and what was found if there is a result. */
function shortOf(requirement: Requirement, result?: RequirementResult): Row["short"] {
  const words = Object.hasOwn(PLAIN_CHECKS, requirement.check) ? PLAIN_CHECKS[requirement.check] : undefined;
  const value = result && shortValue(result);
  const limit = describeLimit(requirement);
  return {
    name: plainName(requirement.check),
    ...(value ? { value: oneLine(value) } : result && passesByStrips(result) ? { value: "Only allowed strips" } : {}),
    ...(limit ? { limit: oneLine(limit.replaceAll(" deg", "°")) } : {}),
    ...(words ? { asks: words.asks, misses: words.misses } : {}),
  };
}

/** `source` is where the requirement's limit came from, as requirements.yaml says. */
function resultRow(result: RequirementResult, source?: string): Row {
  const { requirement, outcome, explanation, method, voxelSizeMm } = result;
  const parts = describeMeasured(result);
  return {
    mark: MARKS[outcome],
    label: LABELS[outcome],
    text: oneLine([requirement.check, parts].filter(Boolean).join(": ")),
    // A simulated pass says what it doesn't cover, such as buckling.
    ...((outcome !== "pass" || isSimulated(requirement.check)) && explanation ? { detail: oneLine(explanation) } : {}),
    ...(method
      ? { facts: { method: oneLine(method), voxelSizeMm, ...(source ? { source: oneLine(source) } : {}) } }
      : {}),
    ...(result.places?.length ? { places: result.places.slice(0, 5).map(placeOf) } : {}),
    short: shortOf(requirement, result),
  };
}

/** A version passes only when Patina decided, as it saved it, that every requirement passed (decision 23). */
function versionRow(it: SavedVersion | UnreadableVersion): Row {
  if ("problem" in it) return { mark: "doubt", label: "? Not readable", text: `v${it.number}  ${oneLine(it.problem)}` };
  const passed = it.results.verdict?.passed === true;
  return {
    mark: passed ? "pass" : "none",
    label: passed ? "✓ Passed" : "– Not passed",
    text: [`v${it.number}`, when(it.results.createdAt), oneLine(it.results.note)].filter(Boolean).join("  "),
    version: it.number,
    at: it.results.createdAt,
    ...(it.results.note ? { note: oneLine(it.results.note) } : {}),
  };
}

async function versionRows(folder: string): Promise<Row[]> {
  const all = (await new ProjectVersions(folder).list()).reverse();
  const rows = all.slice(0, SHOWN_VERSIONS).map(versionRow);
  const older = all.length - rows.length;
  return older
    ? [...rows, { mark: "none", label: "", text: `and ${older} older. "patina versions" lists them.` }]
    : rows;
}

/** The project as it is now. A part that can't be read is said so, and never hides the rest or counts as a pass. */
export const readProject = async (folder: string): Promise<ProjectView> => (await read(folder)).view;

/** `trouble` when something couldn't be read. It may be only for a moment, as when a virus scanner has a file open. */
async function read(folder: string): Promise<{ view: ProjectView; trouble: boolean }> {
  let trouble = false;
  const notes: ProjectView["notes"] = [];
  const doubt = (text: string) => void notes.push({ mark: "doubt", text: oneLine(text) });
  const view: ProjectView = { waiting: 0, notes, requirements: [], versions: [], guide: [] };
  /** What the guide is worked out from, as far as it could be read. */
  const facts: Facts = {
    asked: false,
    approved: false,
    model: true,
    checked: undefined,
    doubt: undefined,
    saved: false,
  };
  const agent = await agentWork(folder);
  if (agent) view.agent = agent;
  const done = () => ({ view: { ...view, guide: guideFor(view, facts) }, trouble });
  try {
    view.versions = await versionRows(folder);
    trouble = view.versions.some((it) => it.mark === "doubt");
  } catch (error) {
    trouble = true;
    doubt(`? The versions can't be read. ${messageOf(error)}`);
  }
  facts.model = await new ProjectVersions(folder).hasModel().catch(() => true);
  if (!facts.model) view.noModel = true;
  try {
    const store = new RequirementsStore(folder, { materials: materialIds() });
    const link = await store.linkProblem();
    if (link) {
      doubt(`? ${link.problem} ${link.fix}`);
      return done();
    }
    const { proposals, unreadable } = await store.waiting();
    const proposed = proposals.length + unreadable.length;
    view.waiting = proposed;
    // Before the file is read as requirements, because a mistake in it must not hide that nobody approved it.
    const { state } = await store.approvalState();
    if (state === "unapproved") {
      view.waiting++;
      doubt("? requirements.yaml isn't approved. No version can pass until you approve it.");
    }
    const text = await store.readApproved();
    const asked = requirementsFrom(text, join(folder, "requirements.yaml"));
    facts.asked = Boolean(asked);
    facts.approved = state === "approved";
    if (facts.approved) view.approved = true;
    if (state === "approved" && asked) notes.push({ mark: "none", text: "You approved these requirements." });
    if (!asked) {
      notes.push({
        mark: "none",
        text: proposed
          ? `No requirements are approved yet. ${proposed === 1 ? "A proposal waits" : `${proposed} proposals wait`} for you to read.`
          : "There are no requirements yet. An agent can propose them.",
      });
      await showPart(folder, view, undefined);
      return done();
    }

    const last = await new ProjectVersions(folder).lastCheck().catch((error) => {
      trouble = true;
      doubt(`? The latest check can't be read. ${messageOf(error)}`);
      return null;
    });
    await showPart(folder, view, last ?? undefined, last?.trying);
    const usable = last && !last.changed.length && answersAll(asked, last.checks) ? last : undefined;
    const sources = sourcesOf(text);
    if (usable) {
      view.standing = standingOf(usable);
      facts.checked = usable.checks.every((it) => it.outcome === "pass");
      facts.doubt = doubtOf(usable);
      const trying = Object.entries(usable.trying);
      // The newest version may be what params.json says, but these results are about something else.
      facts.saved = !trying.length && (await isSaved(folder, text));
      if (trying.length)
        notes.push({
          mark: "none",
          text: oneLine(
            `These results are for values that aren't saved: ${trying.map(([name, value]) => `${name} ${value}`).join(", ")}.`,
          ),
        });
      const coarse = usable.voxelSizeMm > FINE_VOXEL_MM ? ` A version needs ${FINE_VOXEL_MM} mm or finer to pass.` : "";
      notes.push({
        mark: "none",
        text: `Latest check, not a saved version: ${usable.voxelSizeMm} mm voxels, ${when(usable.checkedAt)}.${coarse}`,
        standing: true,
      });
    } else if (last?.changed.length)
      doubt(`? Out of date. Changed since the latest check: ${last.changed.join(", ")}.`);
    else if (last === undefined) notes.push({ mark: "none", text: "The part hasn't been checked yet." });

    view.requirements = usable
      ? usable.checks.map((it, index) => resultRow(it, sources[index]))
      : asked.list.map((it) => ({
          mark: "none",
          label: LABELS.not_checked,
          text: oneLine([it.check, describeLimit(it)].filter(Boolean).join(": ")),
          short: shortOf(it),
        }));
    const open = openRegionsIn(text);
    if (open.length)
      doubt(
        `? The requirements don't hold ${open.join(", ")} in place, so a model could make a result better by shrinking or moving it.`,
      );
    const uncovered = notCoveredBy(text);
    if (!uncovered)
      doubt("? The file doesn't say what no check covers, such as screw holes. Look at the part yourself.");
    for (const need of uncovered ?? [])
      view.requirements.push({
        mark: "none",
        label: "– No check",
        text: oneLine(`${need} (look at it yourself)`),
        short: { name: oneLine(need), limit: "Look at it yourself" },
      });
  } catch (error) {
    trouble = true;
    doubt(`? ${messageOf(error)}`);
  }
  return done();
}

type Facts = {
  asked: boolean;
  approved: boolean;
  /** Whether there is a model to build. */
  model: boolean;
  /** Whether everything passed in a check that still counts. Undefined without one. */
  checked: boolean | undefined;
  /** What keeps that check from being enough for a version, when it found no failure. */
  doubt: Doubt;
  /** Whether the newest version is the design as it is now. */
  saved: boolean;
};

/**
 * "coarse" when only the size of the voxels is in the way, so that a finer save can pass. Otherwise how many results
 * are open that `FINE_VOXEL_MM` isn't known to settle: a simulated one says what it needs only in words, and what it needs can
 * change with the voxels, so this never promises that they are enough.
 */
type Doubt = "coarse" | number | undefined;

function doubtOf({ checks, voxelSizeMm }: Pick<LastCheck, "checks" | "voxelSizeMm">): Doubt {
  if (!checks.every((it) => it.outcome === "pass" || it.outcome === "inconclusive")) return undefined;
  const open = checks.filter((it) => it.outcome === "inconclusive");
  const coarse = voxelSizeMm > FINE_VOXEL_MM;
  const settled = open.filter((it) => coarse && (it.finerVoxelSizeMm ?? 0) >= FINE_VOXEL_MM);
  return open.length - settled.length || (coarse ? "coarse" : undefined);
}

/** "3 of 4 passed", marked by its worst result, so that one failure is never hidden behind the rest. */
function standingOf({ checks, checkedAt, voxelSizeMm }: LastCheck): NonNullable<ProjectView["standing"]> {
  const outcomes = checks.map((it) => it.outcome);
  const worst = (["fail", "inconclusive", "not_checked"] as const).find((it) => outcomes.includes(it)) ?? "pass";
  const passed = outcomes.filter((it) => it === "pass").length;
  return { mark: MARKS[worst], text: `${passed} of ${checks.length} passed`, at: checkedAt, voxelSizeMm };
}

/** Whether the newest version was made from the model, the values and the requirements as they are now. */
async function isSaved(folder: string, requirements: string): Promise<boolean> {
  const versions = new ProjectVersions(folder);
  const newest = await versions.latest();
  if (!newest) return false;
  const model = await versions.currentModel().catch(() => undefined);
  const values = await versions.currentParameters().catch(() => undefined);
  return Boolean(
    model?.text.equals(newest.model) &&
      values &&
      !valuesDiffer(newest.results.parameters, values) &&
      newest.requirements?.toString("utf8") === requirements,
  );
}

/** Which part the window shows, with why it may not be the one that the results are about. Only for showing. */
async function showPart(
  folder: string,
  view: ProjectView,
  check: LastCheck | undefined,
  trying: Parameters | undefined = undefined,
) {
  const part = await partToShow(folder).catch(() => undefined);
  if (!part) return;
  const versions = new ProjectVersions(folder);
  const model = await versions.currentModel().catch(() => undefined);
  const saved = await versions.currentParameters().catch(() => undefined);
  const parameters = saved && { ...saved, ...trying };
  view.part = describeShown(part, { modelSha256: model && sha256(model.text), parameters }, check);
}

/** Whether the newest version passed, in words that the guide can end with. */
const howSaved = ({ versions: [newest] }: ProjectView) =>
  newest?.mark === "pass" ? "This design is saved, and it passed." : "This design is saved, but it didn't pass.";

/** What was done and what comes next. It only points the way: nothing here decides a result or allows a step. */
function guideFor(view: ProjectView, { asked, approved, model, checked, doubt, saved }: Facts): GuideStep[] {
  const described = asked || view.waiting > 0;
  const agreed = asked && approved && view.waiting === 0;
  const done = [described, agreed, agreed && checked !== undefined, agreed && saved];
  const now = done.indexOf(false);
  const failing = checked === false;
  const texts: [GuideStep["step"], string, string][] = [
    ["describe", "Say what the part has to do, in the chat.", "The part has requirements."],
    [
      "approve",
      asked && approved
        ? "A change to your requirements was suggested. Read it, then approve or reject it."
        : "Read the requirements and approve them.",
      "You approved the requirements.",
    ],
    [
      "check",
      model
        ? "Build the part and check it against the requirements."
        : "Ask the agent to make the part. It has no model yet.",
      failing ? "Checked, and not everything passed." : "Everything passed in the latest check.",
    ],
    [
      "save",
      doubt === "coarse"
        ? `${failing ? "Nothing failed." : "Everything passed."} Save it with ${FINE_VOXEL_MM} mm voxels, which a version needs to pass.`
        : doubt
          ? `Nothing failed, but ${doubt === 1 ? "1 result is" : `${doubt} results are`} inconclusive. Open ${doubt === 1 ? "it" : "them"} to see what would settle ${doubt === 1 ? "it" : "them"}. You can also save the design as it is.`
          : failing
            ? "Change the part and check it again. You can also save it as it is."
            : "Save it as a version, to keep it.",
      howSaved(view),
    ],
  ];
  return texts.map(([step, todo, finished], index) => ({
    step,
    state: done[index] ? "done" : index === now ? "now" : "later",
    text: done[index] ? finished : todo,
  }));
}

/**
 * One version: its results, with what was found under each, and what changed from the version before it. As text, it is
 * what "patina compare" says, for the terminal app (#177). As data, it is for the window (#235). It only reads. Nothing
 * here can restore or approve anything.
 */
export async function versionDetail(
  folder: string,
  number: number,
): Promise<VersionDetail & AppResult<"version.detail">> {
  const versions = new ProjectVersions(folder);
  const it = await versions.read(number);
  const { results } = it;
  const lines = [
    `Saved ${when(results.createdAt)}${results.note ? `: ${oneLine(results.note)}` : "."}`,
    `${results.volumeMm3.toFixed(1)} mm³, built with ${results.voxelSizeMm} mm voxels.`,
    results.verdict
      ? `${results.verdict.passed ? "✓ Passed." : "– Not passed."} ${oneLine(results.verdict.reason)}`
      : "– Not passed. Patina didn't decide whether it passed.",
    "",
    results.checks.length ? `Results: ${summarise(results.checks)}` : "There were no requirements to check.",
    ...(results.checks.length ? [printable(describeResults(results.checks))] : []),
    "",
  ];
  // The version before it is the newest one with a smaller number, which may not be number - 1.
  const earlier = (await versions.list()).filter((other) => other.number < number).at(-1);
  if (!earlier) lines.push("It is the first version, so there is nothing to compare it with.");
  else if ("problem" in earlier)
    lines.push(`Version ${earlier.number}, the one before it, can't be read: ${oneLine(earlier.problem)}`);
  else lines.push(`What changed from version ${earlier.number}:`, describeComparison(compareVersions(earlier, it)));
  const before = earlier && !("problem" in earlier) ? earlier : undefined;
  return {
    title: `Version ${number}`,
    text: lines.join("\n"),
    version: versionRow(it),
    reason: results.verdict ? oneLine(results.verdict.reason) : "Patina didn't decide whether it passed.",
    voxelSizeMm: results.voxelSizeMm,
    results: results.checks.map((result) => resultRow(result)),
    sizes: Object.entries(it.parameters).map(([name, value]) => {
      const was = before?.parameters[name];
      return { name: oneLine(name), value, ...(was === undefined || was === value ? {} : { was }) };
    }),
    ...(before ? { before: before.number } : {}),
    since: before
      ? `Since version ${before.number}: ${changedSince(compareVersions(before, it)).join(" ")}`
      : earlier
        ? `Version ${earlier.number}, the one before it, can't be read.`
        : "This is the first version.",
  };
}

/** What changed besides the sizes, in plain words. */
function changedSince({ modelChanged, requirementsChanged, volumeMm3, notComparable }: Comparison): string[] {
  const share = volumeMm3.from > 0 ? (volumeMm3.to / volumeMm3.from - 1) * 100 : 0;
  return [
    modelChanged ? "The model changed." : "The model is the same.",
    ...(requirementsChanged ? ["The requirements changed, so their results answer different questions."] : []),
    Math.abs(share) < 0.05
      ? "It takes as much material."
      : `It takes ${Math.abs(share).toFixed(1)}% ${share > 0 ? "more" : "less"} material.`,
    ...(notComparable.length
      ? ["They weren't built with the same settings, so don't read much into small differences."]
      : []),
  ];
}

/** Most lines of a model's changes that the window is sent. Beyond that, it is only said to have changed. */
const MOST_DIFF_LINES = 5_000;
/** About as many bytes of them, so that the comparison fits in one message, under 4 MB. */
const MOST_DIFF_BYTES = 1_500_000;

/** Two saved versions side by side, for the desktop app (#56). */
export async function compareInApp(folder: string, from: number, to: number): Promise<VersionComparison> {
  const versions = new ProjectVersions(folder);
  let pair: [SavedVersion, SavedVersion];
  try {
    pair = [await versions.read(from), await versions.read(to)];
  } catch (error) {
    return { problem: messageOf(error) };
  }
  const [a, b] = pair;
  const comparison = compareVersions(a, b);
  const label = (result: RequirementResult) =>
    oneLine([result.requirement.check, describeLimit(result.requirement)].filter(Boolean).join(": "));
  // Paired by the whole requirement, so that a limit that changed shows as two requirements, not one result that moved.
  const paired = new Map<string, { requirement: string; from?: Row; to?: Row }>();
  for (const [side, version] of [
    ["from", a],
    ["to", b],
  ] as const)
    for (const result of version.results.checks) {
      const key = JSON.stringify(result.requirement);
      const entry = paired.get(key) ?? { requirement: label(result) };
      entry[side] = resultRow(result);
      paired.set(key, entry);
    }
  const names = [...new Set([...Object.keys(a.parameters), ...Object.keys(b.parameters)])];
  const changed = !comparison.modelChanged ? undefined : diffLines(a.model.toString("utf8"), b.model.toString("utf8"));
  // The model's text is shown as text, with control characters made visible, and kept to what one message can hold.
  let bytes = 0;
  const lines = changed
    ?.map((line) => (line.kind === "skipped" ? line : { ...line, text: printable(line.text.slice(0, 2_000)) }))
    .filter((line) => {
      bytes += line.kind === "skipped" ? 20 : line.text.length * 3 + 30;
      return bytes <= MOST_DIFF_BYTES;
    });
  const cut = Boolean(changed && lines && lines.length < Math.min(changed.length, MOST_DIFF_LINES));
  const onlyEndings = Boolean(lines?.every((line) => line.kind === "same" || line.kind === "skipped"));
  const [sizeFrom, sizeTo] = [comparison.sizeMm.from, comparison.sizeMm.to].map((it) =>
    it.map((mm) => mm.toFixed(1)).join(" × "),
  );
  const notes = [
    `Volume ${comparison.volumeMm3.from.toFixed(1)} mm³ in v${from}, ${comparison.volumeMm3.to.toFixed(1)} mm³ in v${to}.`,
    sizeFrom === sizeTo ? `Size ${sizeFrom} mm in both.` : `Size ${sizeFrom} mm in v${from}, ${sizeTo} mm in v${to}.`,
    ...(comparison.requirementsChanged
      ? ["requirements.yaml is different in each, so their results answer different questions."]
      : []),
    ...(comparison.modelChanged && !lines
      ? [
          'The model changed, but it is too large to compare line by line here. "patina compare" says what else changed.',
        ]
      : comparison.modelChanged && onlyEndings
        ? ["Only the model's line endings, or its last line break, changed."]
        : comparison.modelChanged && lines && (cut || lines.length > MOST_DIFF_LINES)
          ? ["The model changed in more lines than are shown here. Only the first are."]
          : []),
    ...comparison.notComparable.map((it) => `Not comparable: ${oneLine(it)}`),
  ];
  return {
    versions: [versionRow(a), versionRow(b)],
    results: [...paired.values()],
    parameters: names.map((name) => ({
      name: oneLine(name),
      ...(a.parameters[name] === undefined ? {} : { from: a.parameters[name] }),
      ...(b.parameters[name] === undefined ? {} : { to: b.parameters[name] }),
    })),
    code: { changed: comparison.modelChanged, ...(lines ? { lines: lines.slice(0, MOST_DIFF_LINES) } : {}) },
    notes,
  };
}

/** Changes whenever a file that the view depends on does. Watching for events works differently on each system. */
async function fingerprint(folder: string): Promise<string> {
  const under = async (name: string) =>
    (await readdir(join(folder, name), { recursive: true }).catch(() => [])).map((it) => join(name, it));
  const names = [
    ...["requirements.yaml", "requirements-history.jsonl", "params.json", ".patina", LAST_CHECK, LAST_BUILD_INFO],
    ...(await Promise.all(["model", "versions", join(".patina", "proposals")].map(under))).flat(),
  ];
  const states = await Promise.all(
    names.map((name) =>
      lstat(join(folder, name)).then(
        (it) => `${name} ${it.isFile() ? `${it.mtimeMs} ${it.size}` : it.isSymbolicLink()}`,
        () => name,
      ),
    ),
  );
  // Not when that file changes, which an agent at work does every few seconds, but when its words do, or they lapse.
  return [...states, await agentWork(folder)].join("\n");
}

/** Shows the project now, and again after each change to it, until `stop`. `look` does it at once, and waits for it. */
export function watcherOf(folder: string, show: (view: ProjectView) => void, everyMs = 1000) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: string | undefined;
  let shown: ProjectView | undefined;
  let troubled = false;
  let looking = Promise.resolve();
  const once = async () => {
    if (stopped) return;
    try {
      // Taken first, so that a change while reading is noticed the next time.
      let now = await fingerprint(folder);
      if (now !== last) {
        let { view, trouble } = await read(folder);
        // Something else may have a new file open for a moment. Only trouble that stays is shown, because the window
        // takes what is missing from a view for a change, and lets go of what it said about the last work (#240).
        for (let again = 0; again < 5 && trouble && !troubled && !stopped; again++) {
          await Bun.sleep(100);
          now = await fingerprint(folder);
          ({ view, trouble } = await read(folder));
        }
        troubled = trouble;
        // After trouble it looks again the next time, even if no file changes.
        last = trouble ? undefined : now;
        if (!stopped && !Bun.deepEquals(view, shown)) show(view);
        shown = view;
      }
    } catch {
      // Such as a file that is being replaced. The next look tries again.
    }
  };
  // One at a time, so that an older view never comes after a newer one.
  const look = () => {
    looking = looking.then(once);
    return looking;
  };
  const again = async () => {
    await look();
    if (!stopped) timer = setTimeout(again, everyMs);
  };
  void again();
  return {
    look,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/** The same, for whoever only watches. The function returned stops it. */
export const watchProject = (folder: string, show: (view: ProjectView) => void, everyMs?: number) =>
  watcherOf(folder, show, everyMs).stop;
