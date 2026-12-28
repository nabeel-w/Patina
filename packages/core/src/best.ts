// The best design so far, so that an agent can go back to it after a change that didn't help (#89). It is a file in the
// project, so it is never evidence that anything passed: going back only writes the model and its parameters.
import { join } from "node:path";
import { improves, passesFinely, scoreOf } from "@patina/agent";
import { RequirementResult } from "@patina/protocol";
import { z } from "zod";

export const BEST = join(".patina", "best.json");
/** Where the design that was there goes when an agent goes back, so that a change by the user is never lost. */
export const REPLACED = join(".patina", "replaced");

export const BestDesign = z.object({
  format: z.literal(1),
  checkedAt: z.iso.datetime(),
  /** Another list of requirements starts again. */
  requirementsSha256: z.string(),
  /** Only a plain file name, because going back writes to it. */
  modelFile: z.string().regex(/^[^/\\:]+\.cs$/i),
  model: z.string(),
  parameters: z.array(z.object({ name: z.string(), value: z.number(), default: z.number() })),
  voxelSizeMm: z.number().positive(),
  checks: z.array(RequirementResult),
});
export type BestDesign = z.infer<typeof BestDesign>;

const values = (it: BestDesign) => it.parameters.map(({ name, value }) => [name, value]);
export const isSameDesign = (a: BestDesign, b: BestDesign) =>
  a.model === b.model && a.modelFile === b.modelFile && Bun.deepEquals(values(a), values(b));

/** Whether `a` came closer to the requirements than `b`. Only a check with small enough voxels can pass a version. */
export function isBetter(a: BestDesign, b: BestDesign): boolean {
  const [fine, other] = [a, b].map((it) => passesFinely(it.checks, it.voxelSizeMm));
  return fine === other ? improves(scoreOf(a.checks), scoreOf(b.checks)) : fine === true;
}

/** Which of the two to keep, when `next` was checked after `best`. */
export function pickBest(next: BestDesign, best: BestDesign | undefined): BestDesign {
  if (!best || best.requirementsSha256 !== next.requirementsSha256) return next;
  // Smaller voxels say more about the same design, also when they say that it is worse.
  if (isSameDesign(next, best)) return next.voxelSizeMm <= best.voxelSizeMm ? next : best;
  return isBetter(next, best) ? next : best;
}
