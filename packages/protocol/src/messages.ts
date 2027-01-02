// Every message between the core and the geometry worker, as JSON-RPC 2.0 with one message per line.
//
// This file is the only definition. The C# types in worker/src/Patina.Protocol/Messages.g.cs are generated from it.
// After changing it, run "bun run generate" and commit the result. If an older worker or core could misread the
// change, raise PROTOCOL_VERSION as well.
import { z } from "zod";

/** Both sides must use the same version. `initialize` checks it. */
export const PROTOCOL_VERSION = 18;

/** Checks have no method of their own. They run as part of a build, on the same part that it saves. */
export const METHODS = {
  initialize: "initialize",
  build: "build",
  progress: "progress",
  cancel: "cancel",
  estimate: "estimate",
  render: "render",
  annotate: "annotate",
  printEstimate: "printEstimate",
  compareScan: "compareScan",
} as const;

/** The first five are set by JSON-RPC. `failed` covers everything Patina reports, with the reason in `data.kind`. */
export const ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  failed: -32000,
} as const;

/** Collects the types to generate for C#, in the order they are written. */
export const registry = z.registry<{ id: string; description?: string }>();

const define = <T extends z.ZodType>(id: string, description: string, schema: T): T => {
  registry.add(schema, { id, description });
  return schema;
};

export const Request = define(
  "Request",
  "A call, or a notification when it has no id.",
  z.object({
    jsonrpc: z.literal("2.0"),
    id: z.int32().optional(),
    method: z.string(),
    params: z.unknown().optional(),
  }),
);
export type Request = z.infer<typeof Request>;

/** Used when a project doesn't set its own. */
export const DEFAULT_LIMITS = { timeSeconds: 120, memoryMb: 4096 } as const;

export const InitializeParams = define(
  "InitializeParams",
  "The first message. Nothing else is accepted until it succeeds.",
  z.object({ protocolVersion: z.int32(), clientVersion: z.string() }),
);
export type InitializeParams = z.infer<typeof InitializeParams>;

export const InitializeResult = define(
  "InitializeResult",
  "The versions that affect results.",
  z.object({
    protocolVersion: z.int32(),
    workerVersion: z.string(),
    dotnetVersion: z.string(),
    picogkVersion: z.string(),
  }),
);
export type InitializeResult = z.infer<typeof InitializeResult>;

export const Limits = define(
  "Limits",
  "When to stop a build. Time covers the whole build. Memory covers each process it starts, in MiB.",
  z.object({ timeSeconds: z.number(), memoryMb: z.number() }),
);
export type Limits = z.infer<typeof Limits>;

const limit = "One number, or one for each of x, y and z.";

export const Axis = define("Axis", "An axis of the part. Z is up.", z.enum(["x", "y", "z"]));
export type Axis = z.infer<typeof Axis>;

export const Repeats = define(
  "Repeats",
  "Whether a load that repeats goes from nothing to all of it and back, or as far one way as the other.",
  z.enum(["released", "reversed"]),
);
export type Repeats = z.infer<typeof Repeats>;

export const Requirement = define(
  "Requirement",
  "One line of requirements.yaml, in mm, kg, N, MPa, degrees, °C, W and Hz. A pressure drop is in Pa.",
  z.object({
    check: z.string(),
    count: z.int32().optional().describe("The fewest there may be, for a check that counts."),
    min: z.array(z.number()).optional().describe(limit),
    max: z.array(z.number()).optional().describe(limit),
    stripMm: z
      .number()
      .optional()
      .describe(
        "Flat strips up to this wide pass, if something holds them up. Only for overhang_angle, which needs it.",
      ),
    bridgeMm: z
      .number()
      .optional()
      .describe("Strips held up on two opposite sides pass up to this wide. Only for overhang_angle, which needs it."),
    load: z.string().optional(),
    heated: z
      .boolean()
      .optional()
      .describe(
        "True if the load counts what the heat list does, which can't pass or fail yet. Only for showing: the worker reads the load.",
      ),
    repeats: Repeats.optional().describe("How that load comes and goes. Only for fatigue_factor, which needs it."),
    region: z.string().optional(),
    from: z.string().optional().describe("The region to measure from. Only for distance, which needs it."),
    along: Axis.optional().describe("The direction to measure in. Only for distance, which needs it."),
    fluid: z.string().optional().describe("The fluid that it is about. Only for pressure_drop, which needs it."),
  }),
);
export type Requirement = z.infer<typeof Requirement>;

export const Load = define(
  "Load",
  "One load. It has a region with either a force or a pressure, a temperature without stress, or both.",
  z.object({
    name: z.string(),
    region: z.string().optional(),
    forceN: z.array(z.number()).optional().describe("The total in x, y and z, shared over the region by area."),
    pressureMpa: z.number().optional().describe("Into the surface. A negative one pulls."),
    stressFreeCelsius: z
      .number()
      .optional()
      .describe("The temperature at which the part has no stress. With it, the load counts what the heat list does."),
  }),
);
export type Load = z.infer<typeof Load>;

export const Support = define(
  "Support",
  "A region that is held still.",
  z.object({ region: z.string(), fixed: z.array(Axis).describe("The directions in which it can't move.") }),
);
export type Support = z.infer<typeof Support>;

export const Fatigue = define(
  "Fatigue",
  "What the material takes again and again, as the file says. Patina has no such values of its own.",
  z.object({
    strengthMpa: z.number().describe("The stress that it takes when it goes as far one way as the other."),
    cycles: z.number().describe("How many times it takes that."),
    source: z.string(),
  }),
);
export type Fatigue = z.infer<typeof Fatigue>;

export const Convection = define(
  "Convection",
  "A gas or a liquid flowing past a region.",
  z.object({
    wattsPerM2K: z.number().describe("The heat transfer coefficient, in W/(m² K)."),
    fluidCelsius: z.number().describe("The fluid's temperature away from the surface."),
  }),
);
export type Convection = z.infer<typeof Convection>;

export const HeatEntry = define(
  "HeatEntry",
  "What happens to the heat at one region. It has exactly one of a temperature, a heat flow and convection.",
  z.object({
    region: z.string(),
    celsius: z.number().optional().describe("The region is kept at this temperature."),
    watts: z.number().optional().describe("Heat going in, spread over the region. A negative one takes heat out."),
    convection: Convection.optional(),
  }),
);
export type HeatEntry = z.infer<typeof HeatEntry>;

export const Point = define("Point", "A position in mm.", z.object({ x: z.number(), y: z.number(), z: z.number() }));
export type Point = z.infer<typeof Point>;

export const CarriedMass = define(
  "CarriedMass",
  "Something heavy on the part, such as a motor on a face. It counts for how the part shakes, and never as a load.",
  z.object({
    region: z.string(),
    kg: z.number(),
    offsetMm: Point.describe("From the middle of the region to the middle of the mass."),
  }),
);
export type CarriedMass = z.infer<typeof CarriedMass>;

export const RegionLock = define(
  "RegionLock",
  "What a region has to keep to. If it doesn't, no result that depends on the region can pass or fail.",
  z.object({
    region: z.string(),
    minAreaMm2: z.number().describe("The least surface it may have, up to the edges of the faces it is on."),
    minMm: Point.describe("The lowest corner of the box that its surface has to stay in."),
    maxMm: Point.describe("The highest corner."),
  }),
);
export type RegionLock = z.infer<typeof RegionLock>;

export const FluidProperties = define(
  "FluidProperties",
  "A fluid's own properties, the same at every temperature.",
  z.object({
    densityKgPerM3: z.number(),
    heatCapacityJPerKgK: z.number(),
    viscosityPaS: z.number().describe("Dynamic viscosity."),
    conductivityWPerMK: z.number().describe("Thermal conductivity."),
    source: z.string().describe("Where they come from."),
  }),
);
export type FluidProperties = z.infer<typeof FluidProperties>;

export const KnownFluid = define("KnownFluid", "A fluid whose properties Patina knows.", z.enum(["water"]));
export type KnownFluid = z.infer<typeof KnownFluid>;

export const Fluid = define(
  "Fluid",
  "A fluid that flows through the part, from one opening to another. The model marks its space and both openings.",
  z.object({
    name: z.string(),
    inlet: z.string(),
    outlet: z.string(),
    known: KnownFluid.optional().describe("What it is. Never together with properties."),
    properties: FluidProperties.optional(),
    massFlowKgPerS: z.number().optional().describe("Never together with a volume flow."),
    volumeFlowM3PerS: z
      .number()
      .optional()
      .describe("The worker turns it into a mass flow, with the fluid's density at the inlet."),
    inletCelsius: z.number().optional(),
  }),
);
export type Fluid = z.infer<typeof Fluid>;

export const Requirements = define(
  "Requirements",
  "What the part has to meet. Read from the approved file, never supplied by a model or an agent.",
  z.object({
    material: z.string().optional().describe("Its id in the material list."),
    list: z.array(Requirement),
    loads: z
      .array(Load)
      .optional()
      .describe("A requirement names the one it is for. Each acts alone, together with every support."),
    supports: z.array(Support).optional(),
    carries: z
      .array(CarriedMass)
      .optional()
      .describe(
        "Empty if the file says that the part carries nothing. Missing if it doesn't say, and then min_frequency can't pass or fail.",
      ),
    fatigue: Fatigue.optional().describe("Only for fatigue_factor, which needs it."),
    buildDirection: Point.optional().describe(
      "Which way is up when the part is printed, along the model's axes, of any length over zero. Missing for z. An older worker ignores it.",
    ),
    heat: z
      .array(HeatEntry)
      .optional()
      .describe("All at once, for the temperature checks. Surfaces that aren't named let no heat through."),
    fluids: z
      .array(Fluid)
      .optional()
      .describe(
        "The build fails if the model doesn't mark one of them with its openings. An older worker ignores them.",
      ),
    regions: z
      .array(z.string())
      .optional()
      .describe("Every region that the file refers to. The build fails if the model doesn't mark one of them."),
    locks: z
      .array(RegionLock)
      .optional()
      .describe("The regions that can't shrink or move. An older worker would ignore them."),
  }),
);
export type Requirements = z.infer<typeof Requirements>;

export const Outcome = define(
  "Outcome",
  "Only `pass` means that a requirement is met. `not_checked` means that Patina has no check for it yet.",
  z.enum(["pass", "fail", "inconclusive", "not_checked"]),
);
export type Outcome = z.infer<typeof Outcome>;

export const ResultPlace = define(
  "ResultPlace",
  "A place on the part that a result is about, for an interface to show. Nothing decides a result by it.",
  z.object({ atMm: Point, radiusMm: z.number() }),
);
export type ResultPlace = z.infer<typeof ResultPlace>;

export const OpenBecause = define(
  "OpenBecause",
  "Why a result with a number that can be trusted is open: it is too close to its limit, the part may bend for good or moves too far, or Patina found nothing wrong with the number but can't pass or fail this check for any part yet.",
  z.enum(["close", "bends", "undecided"]),
);
export type OpenBecause = z.infer<typeof OpenBecause>;

export const RequirementResult = define(
  "RequirementResult",
  "What the worker found for one requirement. It applies only to the part from this build.",
  z.object({
    requirement: Requirement,
    outcome: Outcome,
    values: z.array(z.number()).describe("What was measured. Empty if there is no answer."),
    unit: z.string().describe("Empty for a count, or if there is no answer."),
    explanation: z.string().describe("What was found, and what to do about it unless it passed."),
    method: z.string().describe("How the values were obtained. Empty if nothing was checked."),
    voxelSizeMm: z.number(),
    finerVoxelSizeMm: z
      .number()
      .optional()
      .describe("The size to try next, if it is inconclusive only because the voxels are too large."),
    because: OpenBecause.optional().describe(
      "Only for an inconclusive result whose number can be trusted. Missing if there is a doubt about it. It never changes the outcome.",
    ),
    dependsOnVoxels: z
      .boolean()
      .optional()
      .describe(
        "True if the only doubt about a simulated number is that it depends too much on the voxels. It never changes the outcome.",
      ),
    ranOut: z
      .boolean()
      .optional()
      .describe("True if there is no number only because time or memory ran out. It never changes the outcome."),
    widen: z
      .array(z.string())
      .optional()
      .describe(
        "What to make wider, because an estimate of the pressure lost there takes a fluid over its limit. It never changes the outcome.",
      ),
    places: z
      .array(ResultPlace)
      .optional()
      .describe(
        "Where the problem or the doubt is, the worst first, at most five. Missing for a pass or a check without one place.",
      ),
  }),
);
export type RequirementResult = z.infer<typeof RequirementResult>;

export const BuildParams = define(
  "BuildParams",
  "Compiles a model, builds it, measures the result and checks it against any requirements.",
  z.object({
    modelPath: z.string().describe("Absolute path of the C# file."),
    outputFolder: z.string().describe("Absolute path of the version folder. Results are written here."),
    voxelSizeMm: z.number(),
    parameters: z.record(z.string(), z.number()).describe("Values by field name. Anything left out keeps its default."),
    limits: Limits,
    requirements: Requirements.optional(),
    keepFields: z
      .boolean()
      .optional()
      .describe("Whether to write each simulated load's stress and movement to a VDB file. It takes time and memory."),
    alwaysSimulate: z
      .boolean()
      .optional()
      .describe(
        "Simulates even if another check needs smaller voxels first, for a caller that won't build again. It takes time.",
      ),
    largestSimulationVoxelMm: z
      .number()
      .positive()
      .optional()
      .describe(
        "For a part that is built again with smaller voxels because a check needed them. Loads and heat are then simulated on voxels of up to this size, made from the same part. Without it they use the size of the build.",
      ),
  }),
);
export type BuildParams = z.infer<typeof BuildParams>;

export const Bounds = define("Bounds", "The box around a part, in mm.", z.object({ min: Point, max: Point }));
export type Bounds = z.infer<typeof Bounds>;

export const Parameter = define(
  "Parameter",
  "A field marked [Param], with the value used in this build.",
  z.object({
    name: z.string(),
    label: z.string(),
    unit: z.string().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    default: z.number(),
    value: z.number(),
    whole: z.boolean().optional().describe("True if it takes only whole numbers."),
  }),
);
export type Parameter = z.infer<typeof Parameter>;

export const Timings = define(
  "Timings",
  "How long each stage took, in seconds.",
  z.object({ compileSeconds: z.number(), buildSeconds: z.number(), measureSeconds: z.number() }),
);
export type Timings = z.infer<typeof Timings>;

export const Region = define(
  "Region",
  "The part's surface inside a shape that the model marked. The model gives the name and the shape, and the worker measures it.",
  z.object({
    name: z.string(),
    areaMm2: z.number().describe("Off by up to a voxel or so along each edge, so smaller voxels measure it better."),
    wholeAreaMm2: z
      .number()
      .optional()
      .describe(
        "Up to the edges of the faces it is on. Only for a region with a load, a support or heat that was simulated.",
      ),
    bounds: Bounds,
  }),
);
export type Region = z.infer<typeof Region>;

export const FluidOpening = define(
  "FluidOpening",
  "Where a fluid enters or leaves the part. The model gives the name and the shape, and the worker measures it.",
  z.object({
    name: z.string(),
    bounds: Bounds.describe("The box around where the shape and the fluid's space meet, to about a voxel."),
  }),
);
export type FluidOpening = z.infer<typeof FluidOpening>;

export const FluidSpace = define(
  "FluidSpace",
  "Where one fluid flows. The model gives the name and the shape, and the worker measures what the part leaves empty of it.",
  z.object({
    name: z.string(),
    volumeMm3: z.number().describe("Of the space that isn't solid."),
    bounds: Bounds,
    openings: z.array(FluidOpening).describe("Empty if the model marks none."),
  }),
);
export type FluidSpace = z.infer<typeof FluidSpace>;

export const StressFieldFile = define(
  "StressFieldFile",
  "The stress on every triangle of part.stl under one load, for an interface to colour. Never a result.",
  z.object({
    load: z.string(),
    path: z
      .string()
      .describe(
        "Absolute path. For each triangle a little-endian 32-bit float in MPa, NaN where unread, then a byte, 1 where unsure.",
      ),
    triangles: z.int32(),
    highestMpa: z.number().describe("The highest that could be read, or 0."),
  }),
);
export type StressFieldFile = z.infer<typeof StressFieldFile>;

export const MaterialProperty = define(
  "MaterialProperty",
  "One value from the material list, as its source gives it.",
  z.object({
    name: z.string().describe("As in the list, such as `youngs_modulus`."),
    value: z.number(),
    unit: z.string(),
    condition: z.string().describe("What was tested, and how."),
    source: z.string(),
    url: z.string().optional(),
  }),
);
export type MaterialProperty = z.infer<typeof MaterialProperty>;

export const MaterialUsed = define(
  "MaterialUsed",
  "The material that the checks used, as the list had it then. The list may change later, so a report needs this.",
  z.object({ id: z.string(), name: z.string(), properties: z.array(MaterialProperty) }),
);
export type MaterialUsed = z.infer<typeof MaterialUsed>;

export const TemperatureFieldFile = define(
  "TemperatureFieldFile",
  "The temperature on every triangle of part.stl, from the heat in requirements.yaml, for an interface to colour. Never a result.",
  z.object({
    path: z
      .string()
      .describe(
        "Absolute path. For each triangle a little-endian 32-bit float in °C, NaN where unread, then a byte, 1 where unsure.",
      ),
    triangles: z.int32(),
    lowestCelsius: z.number().describe("The lowest that could be read, or 0."),
    highestCelsius: z.number().describe("The highest that could be read, or 0."),
  }),
);
export type TemperatureFieldFile = z.infer<typeof TemperatureFieldFile>;

export const SimulatedPlace = define(
  "SimulatedPlace",
  "A number at a place on the part, with the nearest region that the model marks.",
  z.object({
    value: z.number(),
    atMm: Point,
    region: z.string().optional().describe("Missing if the model marks none."),
    regionMm: z.number().optional().describe("How far that region is from there."),
  }),
);
export type SimulatedPlace = z.infer<typeof SimulatedPlace>;

export const SimulationRun = define(
  "SimulationRun",
  "How one load was simulated and what it did to the whole part. Never a result: only the checks say what passes.",
  z.object({
    load: z.string(),
    error: z
      .string()
      .optional()
      .describe("Why it has no answer, such as not enough memory. It says nothing about the design."),
    solver: z.string().describe("Its name and version."),
    voxelSizeMm: z.number(),
    comparedWithMm: z
      .number()
      .optional()
      .describe("The larger voxels it was solved on as well. Missing if that failed."),
    elements: z.int32().optional(),
    steps: z.int32().optional(),
    unbalanced: z.number().optional().describe("The forces left unbalanced, as a share of the load."),
    stressMpa: SimulatedPlace.optional().describe("The highest von Mises stress on the surface."),
    movementMm: SimulatedPlace.optional().describe("The largest movement."),
    doubts: z.array(z.string()).optional().describe("Why a number here can't be trusted, or is missing."),
    vdbPath: z
      .string()
      .optional()
      .describe(
        "Absolute path. Holds the fields `part`, `von_mises_mpa` and `movement_mm`. Missing if it wasn't saved.",
      ),
  }),
);
export type SimulationRun = z.infer<typeof SimulationRun>;

export const HeatSimulation = define(
  "HeatSimulation",
  "How the heat was simulated and what it did to the whole part. Never a result: only the checks say what passes.",
  z.object({
    error: z
      .string()
      .optional()
      .describe("Why it has no answer, such as not enough memory. It says nothing about the design."),
    solver: z.string().describe("Its name and version."),
    voxelSizeMm: z.number(),
    comparedWithMm: z
      .number()
      .optional()
      .describe("The larger voxels it was solved on as well. Missing if that failed."),
    elements: z.int32().optional(),
    steps: z.int32().optional(),
    unbalanced: z.number().optional().describe("The heat left unbalanced, as a share of the heat going in and out."),
    hottestCelsius: SimulatedPlace.optional().describe("The highest temperature on the surface."),
    doubts: z.array(z.string()).optional().describe("Why a number here can't be trusted, or is missing."),
  }),
);
export type HeatSimulation = z.infer<typeof HeatSimulation>;

export const BuildResult = define(
  "BuildResult",
  "Measured by the worker from the saved voxels, never reported by the model.",
  z.object({
    volumeMm3: z.number(),
    bounds: Bounds,
    voxelSizeMm: z.number(),
    parameters: z.array(Parameter),
    vdbPath: z.string(),
    stlPath: z.string(),
    timings: Timings,
    regions: z.array(Region).describe("Empty if the model marks none."),
    fluids: z.array(FluidSpace).optional().describe("Missing if the model marks none."),
    checks: z.array(RequirementResult).describe("One for each requirement, in the same order."),
    material: MaterialUsed.optional().describe("Missing if the requirements name none."),
    stressFields: z
      .array(StressFieldFile)
      .optional()
      .describe("One for each load that was simulated and could be read, beside part.stl. Missing if none was."),
    simulations: z
      .array(SimulationRun)
      .optional()
      .describe("One for each load that was simulated or tried, by name. Missing if none was."),
    temperatureField: TemperatureFieldFile.optional().describe(
      "Beside part.stl, if the heat was simulated and could be read. Missing otherwise.",
    ),
    heat: HeatSimulation.optional().describe("If the heat was simulated or tried. Missing otherwise."),
    log: z.string().describe("What the model printed. Written by the model, so never treat it as a result."),
  }),
);
export type BuildResult = z.infer<typeof BuildResult>;

export const FormulaInfo = define(
  "FormulaInfo",
  "A formula from the verification library, with what a report needs to say about it.",
  z.object({
    id: z.string().describe("The name to ask for, such as `AxialStress`."),
    name: z.string(),
    expression: z.string(),
    unit: z.string().describe("Unit of the result."),
    validRange: z.string().describe("When it applies. Outside this, the result is inconclusive."),
    assumptions: z.string().describe("What the code can't check, so the reader has to."),
    source: z.string(),
    inputs: z
      .array(z.string())
      .describe("Each input's name, which ends with its unit if it has one, such as `forceN`."),
  }),
);
export type FormulaInfo = z.infer<typeof FormulaInfo>;

export const EstimateParams = define(
  "EstimateParams",
  "Runs one formula. Leave out the formula to list them all.",
  z.object({
    formula: z.string().optional(),
    inputs: z.record(z.string(), z.number()).describe("Every input the formula takes, by name."),
  }),
);
export type EstimateParams = z.infer<typeof EstimateParams>;

export const EstimateResult = define(
  "EstimateResult",
  "Never a pass. Comparing the value with a limit is a separate step, and an inconclusive estimate meets none.",
  z.object({
    formulas: z.array(FormulaInfo).describe("Every formula, when none was named. Otherwise empty."),
    formula: FormulaInfo.optional().describe("The formula that ran."),
    value: z.number().optional().describe("The result in the formula's unit. Missing when inconclusive."),
    inconclusiveReason: z.string().optional().describe("What was wrong and what to do about it."),
    outsideRange: z
      .number()
      .optional()
      .describe(
        "What the formula gives although it doesn't apply. Only to show beside the reason, never to hold against a limit.",
      ),
  }),
);
export type EstimateResult = z.infer<typeof EstimateResult>;

export const RenderView = define(
  "RenderView",
  "Where to look from. Azimuth 0 looks from the front (-y), 90 from the right (+x). Elevation 90 looks down.",
  z.object({ azimuthDeg: z.number(), elevationDeg: z.number() }),
);
export type RenderView = z.infer<typeof RenderView>;

export const RenderSection = define(
  "RenderSection",
  "A flat cut across an axis, at a position in mm. The side nearer the viewer is removed.",
  z.object({ axis: Axis, positionMm: z.number() }),
);
export type RenderSection = z.infer<typeof RenderSection>;

export const RenderParams = define(
  "RenderParams",
  "Draws images of a part from its STL file. Runs no model code.",
  z.object({
    stlPath: z.string().describe("Absolute path of an STL file that the worker wrote."),
    outputFolder: z.string().describe("Absolute path of a folder for the images."),
    views: z.array(RenderView).describe("One image for each, from 1 to 6."),
    section: RenderSection.optional(),
    widthPx: z.int32(),
    heightPx: z.int32(),
  }),
);
export type RenderParams = z.infer<typeof RenderParams>;

export const RenderImage = define(
  "RenderImage",
  "One PNG image. There is no perspective, so one pixel is the same size everywhere on it.",
  z.object({ path: z.string(), view: RenderView, mmPerPixel: z.number() }),
);
export type RenderImage = z.infer<typeof RenderImage>;

export const RenderResult = define(
  "RenderResult",
  "The images, in the order of the views.",
  z.object({ images: z.array(RenderImage) }),
);
export type RenderResult = z.infer<typeof RenderResult>;

export const AnnotateParams = define(
  "AnnotateParams",
  "Copies a part's voxels to a new file with text stored beside them, such as which version it is. Runs no model code.",
  z.object({
    vdbPath: z.string().describe("Absolute path of a voxel file that a build saved."),
    outputFolder: z.string().describe("Absolute path of a folder for the new file."),
    voxelSizeMm: z.number().describe("The size that the file was saved with."),
    notes: z.record(z.string(), z.string()).describe("Text by name, such as `patina_version`."),
    limits: Limits,
  }),
);
export type AnnotateParams = z.infer<typeof AnnotateParams>;

export const AnnotateResult = define("AnnotateResult", "The new voxel file.", z.object({ vdbPath: z.string() }));
export type AnnotateResult = z.infer<typeof AnnotateResult>;

export const PrinterSpeed = define(
  "PrinterSpeed",
  "How fast the user's metal powder bed printer is. Every number comes from the user.",
  z.object({
    layerMm: z.number(),
    secondsPerLayer: z.number().describe("Between layers, when nothing is melted."),
    scanRateMm3PerS: z.number().describe("What all its lasers together melt."),
    fixedSeconds: z.number().describe("For each job, whatever is in it."),
  }),
);
export type PrinterSpeed = z.infer<typeof PrinterSpeed>;

export const PrintPrices = define(
  "PrintPrices",
  "What printing costs, in the user's own currency.",
  z.object({
    perHour: z.number(),
    powderPerKg: z.number(),
    powderLost: z.number().describe("Powder thrown away for each kg that is melted, as a share from 0."),
    fixed: z.number().describe("For each job."),
  }),
);
export type PrintPrices = z.infer<typeof PrintPrices>;

export const PrintEstimateParams = define(
  "PrintEstimateParams",
  "Measures the supports and the height of a saved part, and estimates the time and cost of printing it. Runs no model code, and never decides a result.",
  z.object({
    vdbPath: z.string().describe("Absolute path of a voxel file that a build saved."),
    outputFolder: z.string().describe("Absolute path of a folder for temporary files."),
    voxelSizeMm: z.number().describe("The size that the file was saved with."),
    buildDirection: Point.optional().describe("Which way is up. Without it, z."),
    overhangDegrees: z.number().describe("Undersides flatter than this need supports."),
    stripMm: z.number().describe("Flat strips up to this wide need none."),
    bridgeMm: z.number().describe("Nor do bridges up to this long."),
    copies: z.int32().describe("Equal parts in the job, side by side."),
    material: z.string().optional().describe("Its id in the material list, for the mass of powder."),
    supportDensity: z.number().optional().describe("How much of the supports' space is solid, from 0 to 1."),
    speed: PrinterSpeed.optional(),
    prices: PrintPrices.optional(),
    limits: Limits,
  }),
);
export type PrintEstimateParams = z.infer<typeof PrintEstimateParams>;

export const SupportSpace = define(
  "SupportSpace",
  "What supports would fill, for one part.",
  z.object({
    volumeMm3: z
      .number()
      .describe("The whole space below the undersides that need them, down to the part or the plate."),
    areaMm2: z.number().describe("Of those undersides, seen from below."),
    places: z.int32(),
  }),
);
export type SupportSpace = z.infer<typeof SupportSpace>;

export const PrintTime = define(
  "PrintTime",
  "How long a job takes, by what takes the time.",
  z.object({
    layers: z.int32(),
    fixedSeconds: z.number(),
    betweenLayersSeconds: z.number(),
    partsSeconds: z.number(),
    supportsSeconds: z.number(),
    totalSeconds: z.number(),
  }),
);
export type PrintTime = z.infer<typeof PrintTime>;

export const PrintCost = define(
  "PrintCost",
  "What a job costs, in the user's own currency.",
  z.object({ machine: z.number(), powder: z.number(), fixed: z.number(), total: z.number() }),
);
export type PrintCost = z.infer<typeof PrintCost>;

export const PrintEstimateResult = define(
  "PrintEstimateResult",
  "An estimate, never a result. What can't be worked out without a guess is left out.",
  z.object({
    volumeMm3: z.number().describe("Of one part."),
    heightMm: z.number().describe("Of one part, along the build direction."),
    supports: SupportSpace,
    densityKgPerMm3: z.number().optional().describe("Of the material, from the material list."),
    time: PrintTime.optional().describe("Of the whole job."),
    meltedKg: z.number().optional().describe("Of all parts in the job, with their supports."),
    cost: PrintCost.optional().describe("Of the whole job."),
  }),
);
export type PrintEstimateResult = z.infer<typeof PrintEstimateResult>;

export const CompareScanParams = define(
  "CompareScanParams",
  "Lays a scan of a printed part over the part, and finds where they differ. Never decides a result.",
  z.object({
    stlPath: z.string().describe("Absolute path of the STL that a build wrote."),
    scanPath: z.string().describe("Absolute path of the scan, an STL in mm."),
    outputFolder: z.string().describe("Absolute path of a folder for the differences on each triangle."),
    limits: Limits,
  }),
);
export type CompareScanParams = z.infer<typeof CompareScanParams>;

export const ScanDifference = define(
  "ScanDifference",
  "A place where a scan differs from the part. Positive where the scan has more material.",
  z.object({ at: Point, differenceMm: z.number() }),
);
export type ScanDifference = z.infer<typeof ScanDifference>;

export const ScanShare = define(
  "ScanShare",
  "How much of a scan is this close to the part.",
  z.object({ limitMm: z.number(), share: z.number().describe("From 0 to 1, by area.") }),
);
export type ScanShare = z.infer<typeof ScanShare>;

export const CompareScanResult = define(
  "CompareScanResult",
  "Where a scan differs from the part. Data, never a result.",
  z.object({
    scanTriangles: z.int32(),
    within: z.array(ScanShare),
    meanMm: z.number().describe("Positive if the scan is larger on the whole."),
    covered: z.number().describe("The share of the part's surface that the scan has something for, from 0 to 1."),
    outwards: z.array(ScanDifference).describe("The largest differences where the scan has more, the largest first."),
    inwards: z.array(ScanDifference).describe("The same where it has less."),
    doubts: z.array(z.string()).describe("Why this may not say what it seems to."),
    fieldPath: z
      .string()
      .describe(
        "The difference on each triangle of the part: a 32-bit float in mm each, in the STL's order, then a byte each, 1 where the scan has nothing.",
      ),
    triangles: z.int32().describe("How many the part has."),
  }),
);
export type CompareScanResult = z.infer<typeof CompareScanResult>;

export const Stage = define("Stage", "What a build is doing.", z.enum(["compile", "build", "measure"]));
export type Stage = z.infer<typeof Stage>;

export const ProgressParams = define(
  "ProgressParams",
  "Sent when a request starts a new stage.",
  z.object({ requestId: z.int32(), stage: Stage }),
);
export type ProgressParams = z.infer<typeof ProgressParams>;

export const CancelParams = define(
  "CancelParams",
  "Stops a request. The request itself then fails with the kind `cancelled`.",
  z.object({ requestId: z.int32() }),
);
export type CancelParams = z.infer<typeof CancelParams>;

export const Diagnostic = define(
  "Diagnostic",
  "One compile error. Lines and columns start at 1.",
  z.object({ line: z.int32(), column: z.int32(), code: z.string(), message: z.string() }),
);
export type Diagnostic = z.infer<typeof Diagnostic>;

export const FailureKind = define(
  "FailureKind",
  "Why a request failed.",
  z.enum([
    "version_mismatch",
    "not_initialized",
    "model_not_found",
    "compile",
    "invalid_parameter",
    "model_error",
    "crashed",
    "invalid_output",
    "missing_region",
    "invalid_fluids",
    "sandbox_unavailable",
    "too_large",
    "timed_out",
    "out_of_memory",
    "cancelled",
  ]),
);
export type FailureKind = z.infer<typeof FailureKind>;

export const Failure = define(
  "Failure",
  "Details that go with an error.",
  z.object({
    kind: FailureKind,
    diagnostics: z.array(Diagnostic).optional().describe("Set when the kind is `compile`."),
    log: z.string().optional().describe("What the model printed before it failed."),
  }),
);
export type Failure = z.infer<typeof Failure>;

export const RpcError = define(
  "RpcError",
  "The message says what happened and what to do next.",
  z.object({ code: z.int32(), message: z.string(), data: Failure.optional() }),
);
export type RpcError = z.infer<typeof RpcError>;

export const Response = define(
  "Response",
  "Has either a result or an error. The id is null when the request could not be read.",
  z.object({
    jsonrpc: z.literal("2.0"),
    id: z.int32().nullable(),
    result: z.unknown().optional(),
    error: RpcError.optional(),
  }),
);
export type Response = z.infer<typeof Response>;
