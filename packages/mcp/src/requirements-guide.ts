// What read_docs tells an agent about requirements.yaml (#144). The checks and units come from the code that reads the
// file, so they can't fall behind it.
import { checks, FLAT_STRIP_DEFAULTS, isNeverDecided, isSimulated, unitsFor } from "@patina/requirements";

/** The checks that the worker runs. A test compares this with RequirementChecks.cs. */
export const BUILT_CHECKS = [
  "mass",
  "size",
  "single_body",
  "min_wall",
  "min_gap",
  "through_holes",
  "distance",
  "overhang_angle",
  "trapped_powder",
  "separate_fluids",
  "min_fluid_wall",
  "safety_factor",
  "max_stress",
  "deflection",
  "stiffness",
  "buckling_factor",
  "fatigue_factor",
  "min_frequency",
  "max_temperature",
  "pressure_drop",
  "heat_transfer",
];

/** Also in packages/core/src/claude-skill.md. Tests read both with the real parser. */
export const REQUIREMENTS_EXAMPLE = `material: alsi10mg-lpbf-as-built
loads:
  - name: shelf
    region: load_face
    force: [0, 0, -30]
    unit: N
    source: 3 kg shelf, from the user
supports:
  - region: bolt_holes
    fixed: all
regions:
  - { region: load_face, min_area_mm2: 1000, within_mm: [[0, 0, 40], [30, 40, 40]] }
requirements:
  - { check: mass, max: 60, unit: g }
  - { check: size, max: [60, 40, 40], unit: mm }
  - { check: single_body }
  - { check: min_wall, min: 2, unit: mm }
  - { check: through_holes, count: 2, min: 4.4, max: 4.7, unit: mm }
  - { check: overhang_angle, min: 45, unit: deg }
  - { check: trapped_powder }
  - { check: safety_factor, min: 2, load: shelf }
not_covered:
  - The two screw holes are 24 mm apart
`;

function describeCheck(name: string): string {
  const check = checks[name];
  if (!check) throw new Error(`There is no check called ${name}.`);
  const takes: string[] = [];
  if (check.counted) takes.push("count");
  if (check.limits.length) {
    const limits = check.counted
      ? check.limits.join(" and ")
      : check.limits.length > 1
        ? `${check.limits.join(", ")} or both`
        : check.limits.join();
    takes.push(check.shape === "vector" ? `${limits} as [x, y, z]` : limits);
    const units = check.dimension ? unitsFor(check.dimension) : [];
    takes.push(units.length ? `unit (${units.join(", ")})` : "no unit");
  } else takes.push("no limit");
  if (check.flatStrips) takes.push("strip_mm (optional)", "bridge_mm (optional)");
  if (check.load === "required") takes.push("load");
  if (check.repeated) takes.push("repeats (released or reversed)", "a fatigue entry in the file (see below)");
  if (check.supports) takes.push("a supports list, and carries (see below)");
  if (check.heat) takes.push("a heat list (see below)");
  if (check.flow === "one") takes.push("fluid, by its name in the fluids list (see below)");
  if (check.flow === "both") takes.push("exactly two in the fluids list (see below)");
  if (check.fluids) takes.push(`at least ${check.fluids === 1 ? "one" : "two"} in the fluids list (see below)`);
  if (check.between) takes.push("region and from, the two regions", "along (x, y or z)");
  else if (check.region) takes.push("region (optional)");
  // A wall that a region leaves out isn't checked at all, so an agent has to know what it covers.
  const reach =
    check.region && !check.between && !isSimulated(name)
      ? ` With a region, only the ${name === "min_gap" ? "gaps directly in front of" : "walls directly behind"} its surface count.`
      : "";
  return `- ${name}: ${check.description}. Takes ${takes.join(", ")}.${reach}`;
}

export function requirementsGuide(materials: string[]): string {
  return [
    "How to write requirements.yaml. Give the whole file to propose_requirements. Only the user can approve it.",
    "",
    "An example. Its sizes and limits belong to another part, not to this project:",
    "",
    REQUIREMENTS_EXAMPLE,
    "Checks that Patina runs:",
    ...BUILT_CHECKS.filter((name) => !isSimulated(name) && !isNeverDecided({ check: name })).map(describeCheck),
    "",
    'Checks that Patina simulates. They pass or fail only with 10% to spare, and are "Inconclusive" where the',
    "simulation can't be trusted, such as a stress beside a sharp inside corner or at the edge of a support:",
    ...BUILT_CHECKS.filter((name) => isSimulated(name) && !isNeverDecided({ check: name })).map(describeCheck),
    "",
    "Patina simulates these too, but none can pass for now. buckling_factor can fail, and the others are always",
    '"Inconclusive". Include them if the user needs them:',
    ...BUILT_CHECKS.filter((name) => isSimulated(name) && isNeverDecided({ check: name })).map(describeCheck),
    "",
    'Checks of what flows through the part. They are always "Inconclusive" for now. Their number comes from',
    "formulas and the channels measured on the part, and nobody has tested it on a print. Include them if the user needs them:",
    ...BUILT_CHECKS.filter((name) => !isSimulated(name) && isNeverDecided({ check: name })).map(describeCheck),
    "",
    `- material is one of: ${materials.join(", ")}.`,
    "- size is along the model's own x, y and z, so model the part the same way round.",
    "- Leave out loads unless a requirement names one. Loads always need a support, and so does min_frequency.",
    "- regions holds a place where it is: its least area, up to the edges of its faces, and the lowest and highest corner",
    "  of the box it has to stay in, along the model's x, y and z. Give a tenth less than the real area. If a region",
    "  breaks its limits, no result that depends on it can pass or fail. Give one for each region with a load, a support",
    "  or heat if the user said where it is. Otherwise leave it out: after a simulation, check gives the lines to propose.",
    "- min_frequency is for a part that a motor, an engine or a vehicle shakes: propose it when the user names one, with a limit",
    "  from the user. 3000 rpm is 50 Hz, and the lowest frequency should be well above what shakes the part. It needs supports, and a",
    "  top-level carries that says what sits on the part: carries: [{ region: motor_face, mass: 1.2, unit: kg, offset: [0, 0, 25] }],",
    "  or carries: none. offset is in mm, from the middle of the region to the middle of the mass, so for a motor about half its",
    '  length out from the face. Ask the user for both and never make them up: without carries, the result stays "Inconclusive".',
    "  The thinnest wall needs at least 6 voxels, which is 1.5 mm with 0.25 mm voxels.",
    "- buckling_factor is for thin or slender parts that a load presses. It needs a load, like safety_factor.",
    "- fatigue_factor is for a load that comes and goes many times. repeats is released if the load goes from nothing to all of it",
    "  and back, or reversed if it goes as far the other way too. It needs a top-level entry such as fatigue: { strength: 200,",
    "  unit: MPa, cycles: 10000000, source: the data sheet }: the stress that the material takes when it goes as far one way as",
    "  the other, for this way of printing and this surface. Ask the user for it and where it comes from. Never make it up.",
    "- max_temperature needs a top-level heat list, with one entry per region and exactly one of: temperature (kept at",
    "  it), heat_flow (heat going in, negative takes it out) or convection with fluid and fluid_unit (air or a liquid",
    "  flowing past), such as { region: heater, heat_flow: 15, unit: W }, { region: base, temperature: 25, unit: degC }",
    "  and { region: fins, convection: 25, unit: W/(m^2*K), fluid: 20, fluid_unit: degC }. At least one region needs a",
    "  temperature or convection. Surfaces left out let no heat through. Leave heat out unless the user needs it.",
    "- A load can also count what that heat does, because a part that can't grow freely gets stress. Give it the temperature",
    "  at which the part has no stress: { name: warm, stress_free: 20, stress_free_unit: degC } without a region for heat",
    "  alone, or the same two keys on a load with a force or a pressure. It needs the heat list, and works for",
    '  safety_factor, max_stress and deflection. Those results are always "Inconclusive" for now, so keep a load without it for',
    "  what should pass. The temperature has to come from the user: often the one the part is mounted at. Never make it up.",
    "- fluids names what flows through the part, such as the two sides of a heat exchanger, with the opening where each",
    "  enters and leaves: fluids: [{ name: hot, inlet: hot_in, outlet: hot_out, source: from the user }]. The model has to",
    "  mark each one and both openings, or the check stops. Every opening is used once. Leave fluids out of any other part.",
    "- With fluids, always propose separate_fluids too, and min_fluid_wall with a limit from the user. They pass only if the",
    "  voxels are small enough: walls between fluids need at least 3 voxels, and a little more than the limit. Tell the",
    "  user that a pass is about the file: a printed wall can still leak, so the printed part needs a leak test.",
    "- A fluid can also say what flows, as pressure_drop and heat_transfer need: fluid: water, or its own properties as",
    "  fluid: { density_kg_m3: 870, heat_capacity_j_kg_k: 2000, viscosity_pa_s: 0.03, conductivity_w_m_k: 0.13, source: the",
    `  data sheet }. Then flow, in total, with flow_unit (${unitsFor("volumeFlow").join(", ")}, ${unitsFor("massFlow").join(", ")})`,
    "  and inlet_temperature with inlet_temperature_unit, such as { name: hot, inlet: hot_in, outlet: hot_out, fluid: water,",
    "  flow: 2, flow_unit: l/min, inlet_temperature: 60, inlet_temperature_unit: degC }. A volume flow is taken at the inlet's",
    "  temperature. Water goes from 0 to 100 degC. Take all of these from the user, and never make up a property.",
    "- Give a through_holes line for every size of round hole the user needs, such as screw holes. Leave room round the",
    "  size, such as 4.4 to 4.7 for 4.5 mm. The sizes of two lines can't overlap. It doesn't check where the holes",
    "  are, or blind holes, threads and slots, so list those under not_covered. A hole needs a straight wall of at",
    "  least 8 voxels, so 2 mm at 0.25 mm voxels.",
    "- Give a distance line for every distance that the user names, such as how far out a motor sits or how far apart two mounts",
    "  are: { check: distance, region: motor_face, from: frame_holes, along: x, min: 75, unit: mm }. Without it, a part that is too",
    "  short can pass everything. It measures from the middle of one region to the middle of the other, so work out what that",
    "  is: holes through a 5 mm plate have their middle 2.5 mm into it. Leave a few mm of room, or at least 1 mm on each side",
    "  if both limits matter, and never less than the user needs. Mark only the place itself, not the whole arm that leads to it.",
    "- overhang_angle is for parts printed without supports, and trapped_powder for parts printed in a bed of powder.",
    "  The build plate is under the model's lowest z, so model the part the way up it is printed. If it has to be printed another way",
    "  up, propose a top-level build_direction: [1, 0, 0], the model's direction that is up then, here x. Propose it only if the user",
    "  says how the part is printed or agrees to turn it, never to make a part pass. Blocks with a pointed top, such as BoltHole,",
    "  still point along z unless you turn them. 0 deg is a level ceiling and 90 an upright wall. A round",
    "  hole on its side has a level ceiling, so make it a teardrop. For a limit of 45 deg, give it sides of at least 50.",
    `- strip_mm and bridge_mm are how wide a flat strip may still be, in mm: ${FLAT_STRIP_DEFAULTS.stripMm} if something holds it up, and ${FLAT_STRIP_DEFAULTS.bridgeMm}`,
    "  if it is held up on two opposite sides. Leave them out unless the user asks for other widths. Wider is looser.",
    "- not_covered lists what the user needs that no check above looks at, one short line each: where the holes are,",
    "  mounting faces, clearances, looks. A part can pass every check without them. Write [] if there is nothing.",
    "  check repeats the list every time, so that nobody forgets it.",
  ].join("\n");
}
