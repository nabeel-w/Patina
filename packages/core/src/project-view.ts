// What the terminal app shows beside the conversation (#39): the requirements with the latest results, the versions,
// and whether a change waits for the user. It only reads, so it can show the work of any agent.
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { VersionComparison } from "@patina/app-protocol";
import { materialIds } from "@patina/mcp";
import type { Outcome, RequirementResult, ResultPlace } from "@patina/protocol";
import { FINE_VOXEL_MM, isSimulated, RequirementsStore } from "@patina/requirements";
import type { Mark, ProjectView, Row, VersionDetail } from "@patina/tui";
import { printable } from "./build.ts";
import { diffLines } from "./line-diff.ts";
import {
  answersAll,
  describeLimit,
  describeResults,
  describeValues,
  LABELS,
  notCoveredBy,
  openRegionsIn,
  requirementsFrom,
  sourcesOf,
  summarise,
} from "./requirements.ts";
import { describeComparison } from "./version-commands.ts";
import { compareVersions, LAST_CHECK, ProjectVersions, type SavedVersion, type UnreadableVersion } from "./versions.ts";

/** What the last build wrote beside its part. A copy of LAST_BUILD_INFO in mcp.ts, which would be a cycle to import. */
const LAST_BUILD_INFO = join(".patina", "last-build.json");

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

/** `source` is where the requirement's limit came from, as requirements.yaml says. */
function resultRow(result: RequirementResult, source?: string): Row {
  const { requirement, outcome, explanation, method, voxelSizeMm } = result;
  const parts = [describeValues(result), describeLimit(requirement)].filter(Boolean).join(", ");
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
  const view: ProjectView = { waiting: 0, notes, requirements: [], versions: [] };
  try {
    view.versions = await versionRows(folder);
    trouble = view.versions.some((it) => it.mark === "doubt");
  } catch (error) {
    trouble = true;
    doubt(`? The versions can't be read. ${messageOf(error)}`);
  }
  try {
    const store = new RequirementsStore(folder, { materials: materialIds() });
    const link = await store.linkProblem();
    if (link) {
      doubt(`? ${link.problem} ${link.fix}`);
      return { view, trouble };
    }
    const { proposals, unreadable } = await store.waiting();
    view.waiting = proposals.length + unreadable.length;
    // Before the file is read as requirements, because a mistake in it must not hide that nobody approved it.
    const { state } = await store.approvalState();
    if (state === "unapproved") {
      view.waiting++;
      doubt("? requirements.yaml isn't approved. No version can pass until you approve it.");
    }
    const text = await store.readApproved();
    const asked = requirementsFrom(text, join(folder, "requirements.yaml"));
    if (state === "approved" && asked) notes.push({ mark: "none", text: "You approved these requirements." });
    if (!asked) {
      notes.push({ mark: "none", text: "There are no requirements yet. An agent can propose them." });
      return { view, trouble };
    }

    const last = await new ProjectVersions(folder).lastCheck().catch((error) => {
      trouble = true;
      doubt(`? The latest check can't be read. ${messageOf(error)}`);
      return null;
    });
    const usable = last && !last.changed.length && answersAll(asked, last.checks) ? last : undefined;
    const sources = sourcesOf(text);
    if (usable) {
      const coarse = usable.voxelSizeMm > FINE_VOXEL_MM ? ` A version needs ${FINE_VOXEL_MM} mm or finer to pass.` : "";
      notes.push({
        mark: "none",
        text: `Latest check, not a saved version: ${usable.voxelSizeMm} mm voxels, ${when(usable.checkedAt)}.${coarse}`,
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
      view.requirements.push({ mark: "none", label: "– No check", text: oneLine(`${need} (look at it yourself)`) });
  } catch (error) {
    trouble = true;
    doubt(`? ${messageOf(error)}`);
  }
  return { view, trouble };
}

/**
 * One version for the terminal app (#177): its results, with what was found under each, and what changed from the
 * version before it, as "patina compare" says. It only reads. Nothing here can restore or approve anything.
 */
export async function versionDetail(folder: string, number: number): Promise<VersionDetail> {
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
  return { title: `Version ${number}`, text: lines.join("\n") };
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
  return states.join("\n");
}

/** Shows the project now, and again after each change to it, until the returned function is called. */
export function watchProject(folder: string, show: (view: ProjectView) => void, everyMs = 1000): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: string | undefined;
  let shown: ProjectView | undefined;
  const look = async () => {
    try {
      // Taken first, so that a change while reading is noticed the next time.
      const now = await fingerprint(folder);
      if (now !== last) {
        const { view, trouble } = await read(folder);
        // After trouble it looks again the next time, even if no file changes.
        last = trouble ? undefined : now;
        if (!stopped && !Bun.deepEquals(view, shown)) show(view);
        shown = view;
      }
    } catch {
      // Such as a file that is being replaced. The next look tries again.
    }
    if (!stopped) timer = setTimeout(look, everyMs);
  };
  void look();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
