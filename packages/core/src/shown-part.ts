// Which part the apps show when nobody chose another (#235): the last one built, or the newest version if that was saved
// after it. Every save counts, whoever made it, so the part on screen never stays behind the results beside it.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ShownPart } from "@patina/app-protocol";
import { LAST_BUILD, type LastBuild, readLastBuild, sha256 } from "./last-build.ts";
import { type LastCheck, type Parameters, ProjectVersions, valuesDiffer } from "./versions.ts";

export type PartToShow = {
  /** Set when it is a saved version's. */
  version?: number;
  from: "build" | "check" | "save";
  voxelSizeMm: number;
  at?: string;
  parameters: LastBuild["parameters"];
  modelSha256: string;
};

export async function partToShow(project: string): Promise<PartToShow | undefined> {
  const record = existsSync(join(project, LAST_BUILD)) ? await readLastBuild(project) : undefined;
  const newest = await new ProjectVersions(project).latest();
  // Times in this form sort as text. A record without one is older than any that has one.
  if (
    newest &&
    existsSync(join(newest.folder, "part.stl")) &&
    !(record && (record.builtAt ?? "") > newest.results.createdAt)
  ) {
    const { results, model, number } = newest;
    return {
      version: number,
      from: "save",
      voxelSizeMm: results.voxelSizeMm,
      at: results.createdAt,
      parameters: results.parameters,
      modelSha256: sha256(model),
    };
  }
  if (!record) return undefined;
  const { from, voxelSizeMm, parameters, modelSha256, builtAt } = record;
  return { from, voxelSizeMm, parameters, modelSha256, ...(builtAt ? { at: builtAt } : {}) };
}

/** Whether two builds were of the same design: the same model with the same values. */
const sameDesign = (part: PartToShow, other: Pick<LastCheck, "modelSha256" | "parameters">) =>
  part.modelSha256 === other.modelSha256 &&
  part.parameters.length === other.parameters.length &&
  part.parameters.every((it) => other.parameters.find((one) => one.name === it.name)?.value === it.value);

const LABELS = { build: "Latest build, not checked", check: "Latest check, not saved" } as const;

/** What the window says about the part it shows. `check` is the latest one, whether or not it still counts. */
export function describeShown(
  part: PartToShow,
  now: { modelSha256: string | undefined; parameters: Parameters | undefined },
  check: Pick<LastCheck, "modelSha256" | "parameters"> | undefined,
): ShownPart {
  const doubt =
    check && !sameDesign(part, check)
      ? "The results are about another build of this part, with other values or another model."
      : now.modelSha256 !== part.modelSha256
        ? "The model has changed since this part was built. Check the part to see it as it is now."
        : !now.parameters || valuesDiffer(part.parameters, now.parameters)
          ? "This part has other sizes than the ones that are saved."
          : undefined;
  return {
    key: [part.version ?? part.from, part.at ?? "", part.voxelSizeMm, part.modelSha256.slice(0, 12)].join("|"),
    ...(part.version === undefined ? {} : { version: part.version }),
    label: part.from === "save" ? `Version ${part.version}` : LABELS[part.from],
    voxelSizeMm: part.voxelSizeMm,
    ...(part.at ? { at: part.at } : {}),
    ...(doubt ? { doubt } : {}),
  };
}
