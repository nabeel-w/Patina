import { expect, test } from "bun:test";
import type { RequirementResult, Requirements, SimulationRun } from "@patina/protocol";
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

test("says why a number can't be trusted, also when there is no number", () => {
  const corner =
    "Highest stress: The stress can't be trusted: at (5, 20, 0) mm it is beside an inside corner that is sharp.";
  expect(describeSimulations([{ ...solved, doubts: [corner] }])[0]).toEndWith(`, at region shelf top. ${corner}`);
  const { stressMpa, movementMm, ...unread } = solved;
  const unreadable = "Highest stress: The stress can't be read on 5% of the surface.";
  expect(describeSimulations([{ ...unread, doubts: [unreadable] }])).toEqual([`shelf: ${unreadable}`]);
});

const asked: Requirements = {
  material: "pla-fdm",
  list: [],
  loads: [
    { name: "shelf", region: "top", forceN: [0, 0, -500] },
    { name: "other", region: "side", forceN: [0, 10, 0] },
  ],
  supports: [{ region: "back", fixed: ["x", "y", "z"] }],
};
const measured = (value: number, changes: object = {}) => ({
  voxelSizeMm: 0.5,
  picogkVersion: "2.4.1",
  workerVersion: "0.1.0",
  volumeMm3: 1000,
  checks: [result("safety_factor", value)],
  requirements: asked,
  simulations: [solved],
  ...changes,
});
const before = { number: 4, ...measured(1.3) };

test("shows how each number changed since the last version", () => {
  expect(describeProgress(before, measured(1.6, { volumeMm3: 1041 }))).toEqual([
    'safety_factor under "shelf": 1.3 → 1.6',
    "volume: +4.1%",
  ]);
  expect(describeProgress(before, measured(1.3))[0]).toBe('safety_factor under "shelf": 1.3, same');
  expect(describeProgress(undefined, measured(1.6))).toEqual([]);
});

test("compares only the same requirement, and only numbers", () => {
  // Another limit is another requirement, so an easier one can't look like progress.
  const easier = result("safety_factor", 1.6, { requirement: { check: "safety_factor", min: [1], load: "shelf" } });
  expect(describeProgress(before, measured(0, { checks: [easier] }))).toEqual([]);
  expect(describeProgress(before, measured(0, { checks: [result("safety_factor", 0, { values: [] })] }))).toEqual([]);
});

test("an easier load, another support or another material can't look like progress", () => {
  const [shelf, other] = asked.loads ?? [];
  if (!shelf || !other) throw new Error("The loads are missing.");
  const changed: (Requirements | undefined)[] = [
    { ...asked, loads: [{ ...shelf, forceN: [0, 0, -250] }, other] },
    { ...asked, supports: [{ region: "bottom", fixed: ["x", "y", "z"] }] },
    { ...asked, material: "ti-6al-4v-lpbf-as-built" },
    undefined, // It can't be read.
  ];
  for (const requirements of changed) {
    const [line] = describeProgress({ ...before, requirements }, measured(2.6));
    expect(line).toBe(
      'safety_factor under "shelf": not compared, because its load, the supports or the material changed',
    );
  }
  // Heat matters only to a load that counts it.
  const colder = { ...asked, heat: [{ region: "top", celsius: 5 }] };
  expect(describeProgress({ ...before, requirements: colder }, measured(2.6))[0]).toContain("1.3 → 2.6");
  const heated = result("safety_factor", 1.3, {
    requirement: { check: "safety_factor", min: [2], load: "shelf", heated: true },
  });
  expect(
    describeProgress({ ...before, checks: [heated], requirements: colder }, measured(0, { checks: [heated] }))[0],
  ).toBe('safety_factor under "shelf": not compared, because its load, the supports, the heat or the material changed');
  // A load that this requirement doesn't use makes no difference.
  const elsewhere = { ...asked, loads: [shelf, { ...other, forceN: [0, 99, 0] }] };
  expect(describeProgress({ ...before, requirements: elsewhere }, measured(2.6))[0]).toContain("1.3 → 2.6");
});

test("the weight isn't compared between materials, but doesn't depend on a load", () => {
  const mass = (value: number) => ({ checks: [result("mass", value, { requirement: { check: "mass", max: [1] } })] });
  const lines = (requirements: Requirements) =>
    describeProgress({ ...before, ...mass(100) }, measured(0, { ...mass(90), requirements }));
  expect(lines({ ...asked, material: "pa12" })[0]).toBe("mass: not compared, because the material changed");
  expect(lines({ ...asked, loads: [] })[0]).toBe("mass: 100 → 90");
});

test("says when something else than the part can have changed the numbers", () => {
  const last = (changes: object) => describeProgress(before, measured(1.6, changes)).at(-1);
  expect(last({})).toStartWith("volume: ");
  expect(last({ voxelSizeMm: 0.25 })).toBe(
    "Version 4 was measured with 0.5 mm voxels, and this part with 0.25 mm voxels, so part of the change can come from that.",
  );
  // Both were built with 0.5 mm, but only one was built again for another check, and so simulated on larger voxels.
  const larger = measured(1.6).checks.map((it) => ({ ...it, voxelSizeMm: 1 }));
  expect(last({ checks: larger })).toBe(
    "Version 4 was measured with 0.5 mm voxels in the simulation, and this part with 1 mm voxels in the simulation, so part of the change can come from that.",
  );
  expect(last({ picogkVersion: "2.5.0" })).toContain("with PicoGK 2.4.1, and this part with PicoGK 2.5.0,");
  expect(last({ workerVersion: "0.2.0" })).toContain(
    "Patina's worker 0.1.0, and this part with Patina's worker 0.2.0,",
  );
  const solver = "Patina voxel solver 3";
  expect(last({ simulations: [{ ...solved, solver }] })).toContain(
    `Patina voxel solver 2, and this part with ${solver},`,
  );
});

test("the heat is one more line, and one without an answer says nothing about the design", () => {
  const heat = {
    solver: "Patina voxel heat solver 1",
    voxelSizeMm: 0.5,
    comparedWithMm: 1,
    hottestCelsius: { value: 68.43, atMm: { x: 60, y: 5, z: 5 }, region: "tip", regionMm: 0.1 },
  };
  expect(describeSimulations([], heat)).toEqual([
    "heat: highest temperature 68.4 degC at (60.0, 5.0, 5.0) mm, at region tip.",
  ]);
  expect(
    describeSimulations([solved], { ...heat, doubts: ["Highest temperature: it depends on the voxels."] })[1],
  ).toBe(
    "heat: highest temperature 68.4 degC at (60.0, 5.0, 5.0) mm, at region tip. Highest temperature: it depends on the voxels.",
  );
  const { hottestCelsius, ...unread } = heat;
  expect(describeSimulations([], unread)).toEqual([
    "heat: solved, but there was no time left to read where it is hottest.",
  ]);
  const [line] = describeSimulations([], { ...unread, error: "Nothing sets the temperature." });
  expect(line).toBe(
    "heat: error, no answer. Nothing sets the temperature. This says nothing about whether the design stays cool enough.",
  );
});

test("less on the part, or a stronger material on paper, can't look like progress", () => {
  const shaking = (hz: number) => ({
    checks: [result("min_frequency", hz, { requirement: { check: "min_frequency", min: [60] } })],
  });
  const heavy = { ...asked, carries: [{ region: "top", kg: 2, offsetMm: { x: 0, y: 0, z: 20 } }] };
  const lines = (then: Requirements, now: Requirements) =>
    describeProgress(
      { ...before, ...shaking(60), requirements: then },
      measured(0, { ...shaking(110), requirements: now }),
    )[0];
  expect(lines(heavy, heavy)).toBe("min_frequency: 60 → 110");
  for (const now of [asked, { ...asked, carries: [] }, { ...heavy, supports: [] }, { ...heavy, material: "pa12" }])
    expect(lines(heavy, now)).toBe(
      "min_frequency: not compared, because the supports, what the part carries or the material changed",
    );

  const repeated = (factor: number) => ({
    checks: [
      result("fatigue_factor", factor, {
        requirement: { check: "fatigue_factor", min: [2], load: "shelf", repeats: "released" },
      }),
    ],
  });
  const strong = (strengthMpa: number) => ({ ...asked, fatigue: { strengthMpa, cycles: 1e6, source: "our example" } });
  expect(
    describeProgress(
      { ...before, ...repeated(1), requirements: strong(100) },
      measured(0, { ...repeated(2), requirements: strong(200) }),
    )[0],
  ).toBe(
    'fatigue_factor under "shelf", released each time: not compared, because its load, the supports, the fatigue strength or the material changed',
  );
});

test("an overhang isn't compared between two ways of printing", () => {
  const overhang = (value: number) => ({
    checks: [result("overhang_angle", value, { requirement: { check: "overhang_angle", min: [45] } })],
  });
  const lines = (requirements: Requirements) =>
    describeProgress({ ...before, ...overhang(30) }, measured(0, { ...overhang(40), requirements }));
  expect(lines({ ...asked, buildDirection: { x: 1, y: 0, z: 0 } })[0]).toBe(
    "overhang_angle: not compared, because the build direction changed",
  );
  expect(lines(asked)[0]).toBe("overhang_angle: 30 → 40");
});
