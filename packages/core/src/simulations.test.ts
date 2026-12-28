import { expect, test } from "bun:test";
import type { RequirementResult, SimulationRun } from "@patina/protocol";
import { describeProgress, describeSimulations } from "./simulations.ts";

const solved: SimulationRun = {
  load: "shelf",
  solver: "Patina voxel solver 2",
  voxelSizeMm: 0.5,
  comparedWithMm: 1,
  elements: 1000,
  steps: 15,
  unbalanced: 1e-9,
  stressMpa: { value: 143.21, atMm: { x: 5, y: 20, z: -0.01 }, region: "plate back", regionMm: 5.04 },
  movementMm: { value: 0.21234, atMm: { x: 60, y: 20, z: 6 }, region: "shelf top", regionMm: 0.4 },
};

const result = (check: string, value: number, changes: Partial<RequirementResult> = {}): RequirementResult => ({
  requirement: { check, min: [2], load: "shelf" },
  outcome: "inconclusive",
  values: [value],
  unit: "",
  explanation: "",
  method: "",
  voxelSizeMm: 0.5,
  ...changes,
});

test("a load is one line, with the nearest region in words", () => {
  expect(describeSimulations([solved])).toEqual([
    "shelf: highest stress 143 MPa at (5.0, 20.0, 0.0) mm, 5.04 mm from region plate back; largest movement 0.212 mm at (60.0, 20.0, 6.0) mm, at region shelf top.",
  ]);
});

test("a load without an answer is an error, and says nothing about the design", () => {
  const { solver, voxelSizeMm } = solved;
  const [line] = describeSimulations([{ load: "shelf", solver, voxelSizeMm, error: "It needs 9 GB of memory." }]);
  expect(line).toBe(
    "shelf: error, no answer. It needs 9 GB of memory. This says nothing about whether the design is strong enough.",
  );
  // A design isn't judged by it.
  expect(line).not.toMatch(/pass|fail/i);
});

test("a load that was solved but not read says so, and a model without regions has only coordinates", () => {
  const { stressMpa, movementMm, ...unread } = solved;
  expect(describeSimulations([unread])[0]).toContain("no time left to read");
  expect(describeSimulations([{ ...unread, movementMm: { value: 1, atMm: { x: 1, y: 2, z: 3 } } }])).toEqual([
    "shelf: largest movement 1 mm at (1.0, 2.0, 3.0) mm.",
  ]);
});

test("shows how each number changed since the last version", () => {
  const before = { number: 4, voxelSizeMm: 0.5, volumeMm3: 1000, checks: [result("safety_factor", 1.3)] };
  const now = { voxelSizeMm: 0.5, volumeMm3: 1041, checks: [result("safety_factor", 1.6)] };
  expect(describeProgress(before, now)).toEqual(['safety_factor under "shelf": 1.3 → 1.6', "volume: +4.1%"]);
  expect(describeProgress(before, { ...now, checks: before.checks })[0]).toBe('safety_factor under "shelf": 1.3, same');
  expect(describeProgress(before, { ...now, voxelSizeMm: 0.25 }).at(-1)).toContain("part of the change can come from");
});

test("compares only the same requirement, and only numbers", () => {
  const before = { number: 4, voxelSizeMm: 0.5, volumeMm3: 1000, checks: [result("safety_factor", 1.3)] };
  const now = (check: RequirementResult) => ({ voxelSizeMm: 0.5, volumeMm3: 1000, checks: [check] });
  expect(describeProgress(undefined, now(result("safety_factor", 1.6)))).toEqual([]);
  // Another limit is another requirement, so an easier one can't look like progress.
  const easier = result("safety_factor", 1.6, { requirement: { check: "safety_factor", min: [1], load: "shelf" } });
  expect(describeProgress(before, now(easier))).toEqual([]);
  expect(describeProgress(before, now(result("safety_factor", 1.6, { values: [] })))).toEqual([]);
});
