// The design as it is now, for the reviewer to read (#37). It only reads.
import type { Design } from "@patina/agent";
import { materialIds, materialValues, readModel, readParameters } from "@patina/mcp";
import { parseRequirements, RequirementsStore } from "@patina/requirements";
import { readProject } from "./project-view.ts";

/** The material that some requirements name, with its values. Empty when they can't be read. */
export function materialIn(requirements: string): string {
  const parsed = parseRequirements(requirements, { materials: materialIds() });
  return parsed.ok ? materialValues(parsed.value.material ?? "") : "";
}

export async function designNow(project: string): Promise<Design> {
  const store = new RequirementsStore(project, { materials: materialIds() });
  // What a link leads to could be anything, and the model's provider would get it.
  const link = await store.linkProblem();
  if (link) throw new Error(`${link.problem} ${link.fix}`);
  const requirements = await store.readApproved();
  // The same words as in the panels, which say when a result is out of date or nothing was checked.
  const { notes, requirements: rows } = await readProject(project);
  const results = [
    ...notes.map((it) => it.text),
    ...rows.map((it) => [it.label, it.text, it.detail].filter(Boolean).join("  ")),
  ].join("\n");
  const values = await readParameters(project);
  return {
    requirements,
    material: materialIn(requirements),
    results,
    parameters: Object.keys(values).length ? JSON.stringify(values) : "",
    model: (await readModel(project))?.text ?? "",
  };
}
