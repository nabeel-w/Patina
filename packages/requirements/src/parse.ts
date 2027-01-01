// Reads and validates requirements.yaml. Every mistake becomes an error with a line, the problem and a suggested fix.
import { isAlias, isMap, isScalar, isSeq, LineCounter, type Node, parseDocument, type YAMLMap } from "yaml";
import { type CheckDefinition, checks, FLAT_STRIP_DEFAULTS } from "./checks.ts";
import { didYouMean } from "./suggest.ts";
import { ABSOLUTE_ZERO_C, type Dimension, dimensionNames, lookupUnit, unitsFor, workingUnits } from "./units.ts";

export interface RequirementsError {
  /** Line in the file, counting from 1. */
  line: number;
  /** Column in the file, counting from 1. */
  column: number;
  /** Where in the file's structure, for example `requirements[2].max`. */
  path: string;
  problem: string;
  fix: string;
}

/** A number as written, and the same value in Patina's working unit (see units.ts). */
export interface Quantity {
  value: number;
  /** As written. Empty for a plain number such as a safety factor. */
  unit: string;
  working: number;
}

export interface VectorQuantity {
  value: Vector;
  unit: string;
  working: Vector;
}

export type Vector = [number, number, number];
export type Axis = "x" | "y" | "z";

interface Sourced {
  /** Where a value came from, such as a standard or a hand calculation. Free text. */
  source?: string;
  /** Line in the file where the entry starts. */
  line: number;
}

interface NamedLoad extends Sourced {
  name: string;
  /**
   * The temperature at which the part has no stress, in °C once converted. When given, the load also counts how much the
   * part wants to grow or shrink because of the `heat` list.
   */
  stressFree?: Quantity;
}

export interface ForceLoad extends NamedLoad {
  region: string;
  kind: "force";
  /** Total force on the region, in N once converted. */
  force: VectorQuantity;
}

export interface PressureLoad extends NamedLoad {
  region: string;
  kind: "pressure";
  /** Pressure into the surface, in MPa once converted. A negative pressure pulls the surface outwards, like suction. */
  pressure: Quantity;
}

/** Nothing but the part's own temperatures. It acts on the whole part. */
export interface HeatLoad extends NamedLoad {
  region?: undefined;
  kind: "heat";
  stressFree: Quantity;
}

export type Load = ForceLoad | PressureLoad | HeatLoad;

export interface Support extends Sourced {
  region: string;
  /** Directions in which the region can't move. */
  fixed: Axis[];
}

/** Something heavy on the part, such as a motor on a face. It counts for how the part shakes, and never as a load. */
export interface CarriedMass extends Sourced {
  region: string;
  /** In kg once converted. */
  mass: Quantity;
  /** From the middle of the region to the middle of the mass, in mm. A mass that sticks out shakes the part more slowly. */
  offsetMm: Vector;
}

/** Whether a load that repeats goes from nothing to all of it and back, or from all of it one way to all of it the other way. */
export type Repeats = "released" | "reversed";

/** The stress that the material takes again and again, going as far one way as the other. */
export interface FatigueStrength {
  /** In MPa once converted. */
  strength: Quantity;
  /** How many times it takes that. */
  cycles: number;
  /** Always there, because Patina has no such values of its own. */
  source: string;
  line: number;
}

/** The region is kept at one temperature, in °C once converted. */
export interface FixedTemperature extends Sourced {
  region: string;
  kind: "temperature";
  temperature: Quantity;
}

/** Heat goes into the part, spread evenly over the region, in W once converted. A negative one takes heat out. */
export interface HeatFlow extends Sourced {
  region: string;
  kind: "heat_flow";
  heatFlow: Quantity;
}

/** A gas or a liquid flows past the region. */
export interface Convection extends Sourced {
  region: string;
  kind: "convection";
  /** The heat transfer coefficient, in W/(m² K) once converted. */
  coefficient: Quantity;
  /** The fluid's temperature away from the surface, in °C once converted. */
  fluid: Quantity;
}

/** What happens to the heat at one region. Surfaces that aren't named let no heat through. */
export type Heat = FixedTemperature | HeatFlow | Convection;

/** A fluid's own properties, the same at every temperature. */
export interface FluidProperties {
  densityKgPerM3: number;
  heatCapacityJPerKgK: number;
  /** Dynamic viscosity. */
  viscosityPaS: number;
  /** Thermal conductivity. */
  conductivityWPerMK: number;
  /** Always there, because nothing else says where they came from. */
  source: string;
}

/** A fluid that flows through the part. The model marks its space and both openings, under these names. */
export interface Fluid extends Sourced {
  name: string;
  /** The opening where it enters. */
  inlet: string;
  /** The opening where it leaves. */
  outlet: string;
  /** What flows. Water's properties are in the worker (LiquidWater.cs). */
  fluid?: "water" | FluidProperties;
  /** How much of it, through all of its channels together: in kg/s, or in m³/s at the temperature of the inlet. */
  flow?: Quantity & { kind: "mass" | "volume" };
  /** How warm it enters, in °C once converted. */
  inletTemperature?: Quantity;
}

export interface Requirement extends Sourced {
  check: string;
  /** The fewest there may be. Only for a check that counts. */
  count?: number;
  min?: Quantity | VectorQuantity;
  max?: Quantity | VectorQuantity;
  /** Flat strips up to this wide pass, in mm. Always set for a check that allows them, from the file or the default. */
  stripMm?: number;
  /** The same for strips held up on two opposite sides. 0 if `stripMm` is, because the check then allows none. */
  bridgeMm?: number;
  load?: string;
  /** Whether that load counts what the `heat` list does. Never written in the file itself. */
  heated?: true;
  /** How that load comes and goes. Only for a check of that. */
  repeats?: Repeats;
  region?: string;
  /** The region that a distance is measured from. */
  from?: string;
  /** The direction of that distance. */
  along?: Axis;
  /** The fluid that it is about, by its name in the file. */
  fluid?: string;
}

/**
 * What a region has to keep to while the design changes, so that a load can't be made easier to carry by moving or
 * shrinking the place it acts on (#89).
 */
export interface RegionLock extends Sourced {
  region: string;
  /** The least surface it may have. */
  minAreaMm2: number;
  /** The box that its surface has to stay in, from its lowest corner to its highest. A flat face can have no thickness. */
  withinMm: { min: Vector; max: Vector };
}

export interface Requirements {
  /** Id of the material the limits were set for, from the material list. Its properties live there, never here. */
  material?: string;
  loads: Load[];
  supports: Support[];
  /** What the part carries. Undefined when the file doesn't say, which is different from "none", an empty list. */
  carries?: CarriedMass[];
  /** What the material takes again and again. Undefined when the file doesn't say. */
  fatigue?: FatigueStrength;
  /**
   * Which way is up when the part is printed, along the model's x, y and z, as written. Undefined when the file doesn't say, and
   * then it is z. Only its direction matters, not its length.
   */
  buildDirection?: Vector;
  /** Where heat goes in and out, all at once, for the temperature checks. Empty when the file doesn't say. */
  heat: Heat[];
  /** The fluids that flow through the part. Empty when the file names none. */
  fluids: Fluid[];
  /** The regions that can't shrink or move without the user's approval. */
  regions: RegionLock[];
  requirements: Requirement[];
  /**
   * What the part needs that no check looks at, such as where the holes are. It never affects a result. Undefined when the file
   * doesn't say, which is different from an empty list.
   */
  notCovered?: string[];
}

export interface ParseOptions {
  /** Region names the model defines. When given, any other region is an error. */
  regions?: Iterable<string>;
  /** Material ids from the material list (worker/src/Patina.Checks/Materials). When given, any other material is an error. */
  materials?: Iterable<string>;
}

export type ParseResult = { ok: true; value: Requirements } | { ok: false; errors: RequirementsError[] };

const topLevelKeys = [
  "material",
  "loads",
  "supports",
  "carries",
  "fatigue",
  "build_direction",
  "heat",
  "fluids",
  "regions",
  "requirements",
  "not_covered",
];
const loadKeys = ["name", "region", "force", "pressure", "unit", "stress_free", "stress_free_unit", "source"];
const supportKeys = ["region", "fixed", "source"];
const carriedKeys = ["region", "mass", "unit", "offset", "source"];
const fatigueKeys = ["strength", "unit", "cycles", "source"];
const heatKeys = ["region", "temperature", "heat_flow", "convection", "unit", "fluid", "fluid_unit", "source"];
const fluidKeys = [
  "name",
  "inlet",
  "outlet",
  "fluid",
  "flow",
  "flow_unit",
  "inlet_temperature",
  "inlet_temperature_unit",
  "source",
];
const propertyKeys = [
  "density_kg_m3",
  "heat_capacity_j_kg_k",
  "viscosity_pa_s",
  "conductivity_w_m_k",
  "source",
] as const;
const regionKeys = ["region", "min_area_mm2", "within_mm", "source"];
const requirementKeys = [
  "check",
  "count",
  "min",
  "max",
  "unit",
  "strip_mm",
  "bridge_mm",
  "load",
  "repeats",
  "region",
  "from",
  "along",
  "fluid",
  "source",
];
const axes: Axis[] = ["x", "y", "z"];
// The same as in Patina.Sdk and Patina.Geometry, so that a model can mark every region, fluid and opening a file names.
const regionPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

// More than anything that a printed part could carry, so that a slip of the unit is noticed.
const HEAVIEST_KG = 10_000;
/** Well inside what the worker's 32-bit numbers can hold. */
const [SHORTEST_DIRECTION, LONGEST_DIRECTION] = [1e-3, 1e6];
const FURTHEST_MM = 10_000;
const MOST_CYCLES = 1e12;
// More than a part could sensibly need, so that a slip of the keyboard is noticed.
const MOST_COUNTED = 1000;
const WIDEST_STRIP_MM = 100;
/** Where water is normally liquid, in °C. As in LiquidWater.cs, which a test compares. */
export const WATER_CELSIUS = { lowest: 0, highest: 100 };
/** The most that a model can mark, as in Patina.Sdk. A test compares them. */
export const MOST_FLUIDS = 8;

const example = [
  "requirements:",
  "  - { check: mass, max: 120, unit: g }",
  "  - { check: min_wall, min: 1.5, unit: mm }",
].join("\n");

const EXAMPLES = { region: "bolt_holes", fluid: "hot", opening: "hot_in" };

const capitalised = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

class Reader {
  readonly errors: RequirementsError[] = [];
  readonly lines = new LineCounter();

  error(node: Node | null | undefined, fallback: Node | null | undefined, path: string, problem: string, fix: string) {
    const offset = node?.range?.[0] ?? fallback?.range?.[0] ?? 0;
    const { line, col } = this.lines.linePos(offset);
    this.errors.push({ line, column: col, path, problem, fix });
  }

  /** The entries of a mapping, with unknown keys reported. */
  entries(node: Node, path: string, known: string[], what: string): Map<string, Node | null> | undefined {
    if (isAlias(node)) {
      this.error(
        node,
        undefined,
        path,
        "Anchors and aliases (& and *) aren't supported.",
        "Write the value out in full.",
      );
      return undefined;
    }
    if (!isMap(node)) {
      this.error(
        node,
        undefined,
        path,
        `Each ${what} must be a set of "key: value" pairs.`,
        `Write it like this: ${hint(what)}`,
      );
      return undefined;
    }
    const result = new Map<string, Node | null>();
    for (const pair of (node as YAMLMap<Node, Node | null>).items) {
      const key = pair.key;
      if (!isScalar(key) || typeof key.value !== "string") {
        this.error(key, node, path, "A key must be a plain word.", `Use one of: ${known.join(", ")}.`);
        continue;
      }
      if (!known.includes(key.value)) {
        const suggestion = didYouMean(key.value, known);
        this.error(
          key,
          node,
          `${path}.${key.value}`,
          `"${key.value}" isn't something ${articled(what)} can have.`,
          suggestion || `Use one of: ${known.join(", ")}.`,
        );
        continue;
      }
      result.set(key.value, pair.value ?? null);
    }
    return result;
  }

  list(node: Node | null | undefined, parent: Node, path: string, what: string): Node[] | undefined {
    if (node == null || (isScalar(node) && node.value === null)) return [];
    if (!isSeq(node)) {
      this.error(
        node,
        parent,
        path,
        `"${path}" must be a list of ${what.endsWith("y") ? `${what.slice(0, -1)}ies` : what.endsWith("s") ? `${what}es` : `${what}s`}.`,
        `Start each ${what} on a new line with "- ".`,
      );
      return undefined;
    }
    return node.items as Node[];
  }

  text(node: Node | null | undefined, parent: Node, path: string, what: string): string | undefined {
    if (node == null || (isScalar(node) && node.value === null)) {
      this.error(node, parent, path, `The ${what} is missing.`, `Add "${path.split(".").pop()}: …".`);
      return undefined;
    }
    if (!isScalar(node) || typeof node.value !== "string" || node.value.trim() === "") {
      this.error(node, parent, path, `The ${what} must be text.`, `Write the ${what} after the colon.`);
      return undefined;
    }
    if (node.value !== node.value.trim() || node.value.includes("\n")) {
      this.error(
        node,
        parent,
        path,
        `The ${what} has extra spaces or line breaks.`,
        "Write it on one line, without spaces at either end.",
      );
      return undefined;
    }
    return node.value;
  }

  name(
    node: Node | null | undefined,
    parent: Node,
    path: string,
    what: "region" | "material" | "fluid" | "opening",
    known: Set<string> | undefined,
  ): string | undefined {
    if (isMap(node) || isSeq(node)) {
      const fix =
        what === "material"
          ? "Refer to the material by its id in the material list, such as alsi10mg-lpbf-as-built. Its properties belong there, with their sources."
          : `Refer to the ${what} by the name the model gives it, such as ${EXAMPLES[what]}.`;
      this.error(node, parent, path, `The ${what} must be a name, not a list of values.`, fix);
      return undefined;
    }
    const value = this.text(node, parent, path, `${what} name`);
    if (value === undefined) return undefined;
    if (what !== "material" && !regionPattern.test(value)) {
      const underscored = value.replace(/\s+/g, "_");
      this.error(
        node,
        parent,
        path,
        `"${value}" isn't a valid ${what} name.`,
        regionPattern.test(underscored)
          ? `Use "${underscored}". ${capitalised(what)} names have no spaces.`
          : `${capitalised(what)} names start with a letter and use only letters, digits, _ and -, such as ${EXAMPLES[what]}. At most 64 characters.`,
      );
      return undefined;
    }
    if (known && !known.has(value)) {
      const suggestion = didYouMean(value, known);
      const listed = [...known].join(", ") || "none";
      this.error(
        node,
        parent,
        path,
        `There is no ${what} called "${value}".`,
        suggestion ||
          `Use one of the ${what === "region" ? "names the model defines" : "ids in the material list"}: ${listed}.`,
      );
      return undefined;
    }
    return value;
  }

  number(node: Node | null | undefined, parent: Node, path: string): number | undefined {
    if (isScalar(node) && typeof node.value === "number") {
      if (Number.isFinite(node.value)) return node.value;
      this.error(node, parent, path, `${String(node.value)} isn't a usable number.`, "Use a finite number.");
      return undefined;
    }
    if (isScalar(node) && typeof node.value === "string") {
      // A number followed by a unit that contains at least one letter or symbol, such as "1.5 mm" or "2kN".
      const match = /^\s*(-?\d+(?:\.\d+)?(?:e-?\d+)?)\s*([^\s\d.][^\s]*)\s*$/i.exec(node.value);
      const fix = match
        ? `Write the number and the unit separately, as in "${path.split(".").pop()}: ${match[1]}, unit: ${match[2]}".`
        : "Write a number, such as 1.5.";
      this.error(node, parent, path, `"${node.value}" isn't a number.`, fix);
      return undefined;
    }
    this.error(node, parent, path, "A number is missing.", "Write a number, such as 1.5.");
    return undefined;
  }

  vector(node: Node | null | undefined, parent: Node, path: string): Vector | undefined {
    if (!isSeq(node) || node.items.length !== 3) {
      this.error(
        node,
        parent,
        path,
        "This needs three numbers, one each for x, y and z.",
        'Write it as "[x, y, z]", such as [0, 0, -500].',
      );
      return undefined;
    }
    const values = (node.items as Node[]).map((item, index) => this.number(item, node, `${path}[${index}]`));
    if (values.some((value) => value === undefined)) return undefined;
    return values as Vector;
  }
}

function hint(what: string): string {
  switch (what) {
    case "load":
      return "{ name: shelf load, region: load_face, force: [0, 0, -500], unit: N }";
    case "support":
      return "{ region: bolt_holes, fixed: all }";
    case "carried mass":
      return "{ region: motor_face, mass: 1.2, unit: kg, offset: [0, 0, 25] }";
    case "fatigue entry":
      return "{ strength: 200, unit: MPa, cycles: 10000000, source: the data sheet }";
    case "heat entry":
      return "{ region: heater, heat_flow: 15, unit: W }";
    case "fluid":
      return "{ name: hot, inlet: hot_in, outlet: hot_out }";
    case "set of fluid properties":
      return "{ density_kg_m3: 870, heat_capacity_j_kg_k: 2000, viscosity_pa_s: 0.03, conductivity_w_m_k: 0.13, source: the data sheet }";
    case "region entry":
      return "{ region: shelf_face, min_area_mm2: 2100, within_mm: [[0, 0, 50], [60, 40, 50]] }";
    case "requirement":
      return "{ check: mass, max: 120, unit: g }";
    default:
      return example;
  }
}

function articled(what: string): string {
  return what === "file" ? "the file" : `a ${what}`;
}

function setOf(values: Iterable<string> | undefined): Set<string> | undefined {
  return values === undefined ? undefined : new Set(values);
}

/** Reads requirements.yaml. On success every value is checked and converted; on failure every problem found is listed. */
export function parseRequirements(text: string, options: ParseOptions = {}): ParseResult {
  const reader = new Reader();
  const document = parseDocument(text, { lineCounter: reader.lines, prettyErrors: false, uniqueKeys: true });
  for (const error of [...document.errors, ...document.warnings]) {
    const { line, col } = reader.lines.linePos(error.pos[0]);
    const duplicate = error.code === "DUPLICATE_KEY";
    reader.errors.push({
      line,
      column: col,
      path: "",
      problem: duplicate
        ? "The same key appears twice in one place."
        : `The file isn't valid YAML: ${firstLine(error.message)}`,
      fix: duplicate
        ? "Keep one of them."
        : "Check the indentation and punctuation on this line and the one before it.",
    });
  }
  if (reader.errors.length > 0) return { ok: false, errors: sorted(reader.errors) };

  const root = document.contents as Node | null;
  if (root == null || (isScalar(root) && root.value === null)) {
    reader.errors.push({
      line: 1,
      column: 1,
      path: "",
      problem: "The file is empty.",
      fix: `Add at least one requirement, for example:\n${example}`,
    });
    return { ok: false, errors: reader.errors };
  }

  const top = reader.entries(root, "", topLevelKeys, "file");
  if (!top) return { ok: false, errors: sorted(reader.errors) };

  const regions = setOf(options.regions);
  const result: Requirements = { loads: [], supports: [], heat: [], fluids: [], regions: [], requirements: [] };

  if (top.has("material")) {
    const material = reader.name(top.get("material"), root, "material", "material", setOf(options.materials));
    if (material !== undefined) result.material = material;
  }

  // Names of every load written, including any with errors, so requirements naming them aren't reported twice.
  const declaredLoads = new Set<string>();
  const heatNode = top.get("heat");
  const heatWritten = isSeq(heatNode) && heatNode.items.length > 0;
  result.loads = readLoads(reader, top.get("loads"), root, regions, declaredLoads, heatWritten);
  const supportsNode = top.get("supports");
  result.supports = readSupports(reader, supportsNode, root, regions);
  const supportsWritten = isSeq(supportsNode) && supportsNode.items.length > 0;
  if (declaredLoads.size > 0 && !supportsWritten) {
    reader.error(
      top.get("loads"),
      root,
      "loads",
      "There are loads but no supports, so nothing holds the part still.",
      'Add a "supports" list naming the regions that are held, such as { region: bolt_holes, fixed: all }.',
    );
  }

  if (top.has("carries")) result.carries = readCarries(reader, top.get("carries"), root, regions);
  if (top.has("fatigue")) {
    const fatigue = readFatigue(reader, top.get("fatigue"), root);
    if (fatigue) result.fatigue = fatigue;
  }

  if (top.has("build_direction")) {
    const direction = readBuildDirection(reader, top.get("build_direction"), root);
    if (direction) result.buildDirection = direction;
  }

  result.heat = readHeat(reader, heatNode, root, regions);

  const errorsBeforeFluids = reader.errors.length;
  result.fluids = readFluids(reader, top.get("fluids"), root);
  // Then a requirement that needs one may only seem to be wrong.
  const fluids = reader.errors.length > errorsBeforeFluids ? undefined : result.fluids;

  if (!top.has("requirements")) {
    reader.error(
      root,
      undefined,
      "requirements",
      "There is no requirements list.",
      `Add one, for example:\n${example}`,
    );
  } else {
    result.requirements = readRequirements(
      reader,
      top.get("requirements"),
      root,
      result.loads,
      declaredLoads,
      { heat: heatWritten, supports: supportsWritten, fatigue: top.has("fatigue") },
      fluids,
      regions,
    );
  }

  result.regions = readRegions(reader, top.get("regions"), root, regions, result, reader.errors.length > 0);

  if (top.has("not_covered")) {
    result.notCovered = readNotCovered(reader, top.get("not_covered"), root);
  }

  return reader.errors.length > 0 ? { ok: false, errors: sorted(reader.errors) } : { ok: true, value: result };
}

/** What the part carries. "none" says that it is nothing, so that a blank key can't pass for an answer. */
function readCarries(
  reader: Reader,
  node: Node | null | undefined,
  root: Node,
  regions: Set<string> | undefined,
): CarriedMass[] {
  if (isScalar(node) && node.value === "none") return [];
  if (node == null || isScalar(node) || (isSeq(node) && node.items.length === 0)) {
    const fix = `Write "carries: none" if the part carries nothing, or a list with entries such as ${hint("carried mass")}.`;
    reader.error(node, root, "carries", '"carries" doesn\'t say what the part carries.', fix);
    return [];
  }
  const carried: CarriedMass[] = [];
  reader.list(node, root, "carries", "carried mass")?.forEach((item, index) => {
    const path = `carries[${index}]`;
    const before = reader.errors.length;
    const fields = reader.entries(item, path, carriedKeys, "carried mass");
    // After an unknown key, the rest of this entry would only give confusing follow-on errors.
    if (!fields || reader.errors.length > before) return;
    const region = reader.name(fields.get("region"), item, `${path}.region`, "region", regions);
    const source = optionalText(reader, fields, item, path);
    if (region !== undefined && carried.some((it) => it.region === region)) {
      const problem = `The region "${region}" carries two things.`;
      const fix = "Give their mass together, and the middle of both.";
      reader.error(fields.get("region"), item, `${path}.region`, problem, fix);
      return;
    }
    const value = reader.number(fields.get("mass"), item, `${path}.mass`);
    const unit = readUnit(reader, fields, item, path, "mass", "The value");
    const working = (value ?? 0) * (unit?.factor ?? 1);
    if (value !== undefined && unit !== undefined && !(working > 0 && working <= HEAVIEST_KG)) {
      const problem = `The part can't carry ${value} ${unit.unit}.`;
      reader.error(fields.get("mass"), item, `${path}.mass`, problem, 'Correct it, or write "carries: none".');
    }
    let offsetMm: Vector | undefined;
    if (!fields.has("offset")) {
      const fix =
        'Add "offset: [x, y, z]" in mm, from the middle of the region to the middle of the mass. For a motor that is about half its length out from the face.';
      const problem =
        "This doesn't say where the middle of the mass is, and one that sticks out shakes the part more slowly.";
      reader.error(item, undefined, path, problem, fix);
    } else {
      offsetMm = reader.vector(fields.get("offset"), item, `${path}.offset`);
      if (offsetMm?.some((it) => Math.abs(it) > FURTHEST_MM)) {
        const fix = "Give it in mm, from the middle of the region.";
        reader.error(fields.get("offset"), item, `${path}.offset`, "The middle of the mass is too far away.", fix);
      }
    }
    if (reader.errors.length > before || region === undefined || value === undefined || !unit || !offsetMm) return;
    const line = reader.lines.linePos(item.range?.[0] ?? 0).line;
    carried.push({ region, mass: { value, unit: unit.unit, working }, offsetMm, ...withSource(source), line });
  });
  return carried;
}

function readFatigue(reader: Reader, node: Node | null | undefined, root: Node): FatigueStrength | undefined {
  const path = "fatigue";
  const before = reader.errors.length;
  const fields = node == null ? undefined : reader.entries(node, path, fatigueKeys, "fatigue entry");
  if (node == null) {
    const fix = `Write it like this: fatigue: ${hint("fatigue entry")}`;
    reader.error(node, root, path, '"fatigue" is blank.', fix);
  }
  if (node == null || !fields || reader.errors.length > before) return undefined;
  const strength = reader.number(fields.get("strength"), node, `${path}.strength`);
  const unit = readUnit(reader, fields, node, path, "stress", "The value");
  const working = (strength ?? 0) * (unit?.factor ?? 1);
  if (strength !== undefined && unit !== undefined && !(working > 0 && Number.isFinite(working))) {
    const fix = "Give the stress that the material takes when it goes as far one way as the other, over zero.";
    reader.error(fields.get("strength"), node, `${path}.strength`, `The strength can't be ${strength}.`, fix);
  }
  const cycles = reader.number(fields.get("cycles"), node, `${path}.cycles`);
  if (cycles !== undefined && !(Number.isInteger(cycles) && cycles >= 1 && cycles <= MOST_CYCLES)) {
    const fix = "Give a whole number, such as 10000000, for how many times the material takes that stress.";
    reader.error(fields.get("cycles"), node, `${path}.cycles`, `The number of times can't be ${cycles}.`, fix);
  }
  const source = optionalText(reader, fields, node, path);
  if (!fields.has("source")) {
    const fix =
      'Add "source", with the surface and the heat treatment it was measured for. Patina has no fatigue values of its own.';
    reader.error(node, undefined, `${path}.source`, "The fatigue strength needs a source.", fix);
  }
  if (reader.errors.length > before || strength === undefined || !unit || cycles === undefined || !source)
    return undefined;
  const line = reader.lines.linePos(node.range?.[0] ?? 0).line;
  return { strength: { value: strength, unit: unit.unit, working }, cycles, source, line };
}

function readBuildDirection(reader: Reader, node: Node | null | undefined, root: Node): Vector | undefined {
  const path = "build_direction";
  if (!isSeq(node) || node.items.length !== 3) {
    const problem = '"build_direction" needs three numbers, one each for x, y and z.';
    const fix = "Write which way is up when the part is printed, such as [1, 0, 0] for x. Without the line, it is z.";
    reader.error(node, root, path, problem, fix);
    return undefined;
  }
  const direction = reader.vector(node, root, path);
  if (!direction) return undefined;
  const length = Math.hypot(...direction);
  if (length >= SHORTEST_DIRECTION && length <= LONGEST_DIRECTION) return direction;
  const problem =
    length === 0 ? "[0, 0, 0] points nowhere." : `[${direction.join(", ")}] can't be used as a direction.`;
  const fix = "Use numbers near 1, such as [1, 0, 0] for x or [0, 0, -1] for upside down. Only the direction matters.";
  reader.error(node, root, path, problem, fix);
  return undefined;
}

/** The direction to print in, with length 1. It is z when the file doesn't say. */
export function upOf({ buildDirection }: Pick<Requirements, "buildDirection">): Vector {
  if (!buildDirection) return [0, 0, 1];
  const length = Math.hypot(...buildDirection);
  // Adding 0 turns -0 into 0.
  return buildDirection.map((it) => it / length + 0) as Vector;
}

/** In words: "x" or "-z" along an axis, and "[1, 0, 1]" for any other. */
export function describeDirection(direction: Vector): string {
  const along = direction.flatMap((it, axis) => (it === 0 ? [] : [`${it < 0 ? "-" : ""}${"xyz"[axis]}`]));
  return along.length === 1 ? (along[0] as string) : `[${direction.join(", ")}]`;
}

/** Each need once, in order. Says "[]" outright when there are none, so that a blank key can't pass for an answer. */
function readNotCovered(reader: Reader, node: Node | null | undefined, root: Node): string[] {
  const path = "not_covered";
  if (node == null || (isScalar(node) && node.value === null)) {
    const fix =
      'List what no check covers, one per line starting with "- ", or write "not_covered: []" if there is nothing.';
    reader.error(node, root, path, '"not_covered" is blank.', fix);
    return [];
  }
  const needs = new Set<string>();
  reader.list(node, root, path, "need")?.forEach((item, index) => {
    const at = `${path}[${index}]`;
    if (isScalar(item) && typeof item.value === "string" && item.value.trim() !== "") {
      const need = reader.text(item, root, at, "need");
      if (need !== undefined) needs.add(need);
    } else if (item == null || (isScalar(item) && (item.value === null || item.value === ""))) {
      reader.error(item, node, at, "This need is blank.", 'Write it after the "- ", or remove the line.');
    } else {
      const fix = 'Put it in quotes, such as - "Screw holes: two, 4.5 mm". Text with a colon needs them.';
      reader.error(item, node, at, "Each need must be one line of text.", fix);
    }
  });
  return [...needs];
}

function readLoads(
  reader: Reader,
  node: Node | null | undefined,
  root: Node,
  regions: Set<string> | undefined,
  names: Set<string>,
  heatWritten: boolean,
): Load[] {
  const items = reader.list(node, root, "loads", "load");
  if (!items) return [];
  const loads: Load[] = [];
  items.forEach((item, index) => {
    const path = `loads[${index}]`;
    const before = reader.errors.length;
    const fields = reader.entries(item, path, loadKeys, "load");
    // After an unknown key, the rest of this entry would only give confusing follow-on errors.
    if (!fields || reader.errors.length > before) return;
    const name = reader.text(fields.get("name"), item, `${path}.name`, "load name");
    const hasForce = fields.has("force");
    const hasPressure = fields.has("pressure");
    const isHeatAlone = fields.has("stress_free") && !hasForce && !hasPressure;
    const region = isHeatAlone
      ? undefined
      : reader.name(fields.get("region"), item, `${path}.region`, "region", regions);
    const source = optionalText(reader, fields, item, path);
    if (name !== undefined && names.has(name)) {
      reader.error(
        fields.get("name"),
        item,
        `${path}.name`,
        `Two loads are called "${name}".`,
        "Give each load its own name.",
      );
    }
    if (name !== undefined) names.add(name);

    const stressFree = readStressFree(reader, fields, item, path, heatWritten);
    const line = reader.lines.linePos(item.range?.[0] ?? 0).line;
    if (isHeatAlone) {
      const extra = ["region", "unit"].find((key) => fields.has(key));
      if (extra) {
        const problem = `"${extra}" is only for a load with a force or a pressure. The part's temperatures act on all of it.`;
        reader.error(fields.get(extra), item, `${path}.${extra}`, problem, `Remove "${extra}", or add the force.`);
        return;
      }
      if (name === undefined || !stressFree) return;
      loads.push({ name, kind: "heat", stressFree, ...withSource(source), line });
      return;
    }
    if (stressFree === null) return;
    const warmth = stressFree ? { stressFree } : {};
    if (hasForce === hasPressure) {
      reader.error(
        item,
        undefined,
        path,
        hasForce ? "A load can't have both a force and a pressure." : "The load has no force or pressure.",
        hasForce
          ? "Split it into two loads with different names."
          : 'Add "force: [x, y, z]" with "unit: N", or "pressure: …" with "unit: MPa". For stress from temperature alone, add "stress_free: 20" with "stress_free_unit: degC".',
      );
      return;
    }
    const dimension: Dimension = hasForce ? "force" : "stress";
    const unit = readUnit(reader, fields, item, path, dimension, "The load");

    if (hasForce) {
      const value = reader.vector(fields.get("force"), item, `${path}.force`);
      if (value?.every((component) => component === 0)) {
        reader.error(
          fields.get("force"),
          item,
          `${path}.force`,
          "The force is zero.",
          "Give the force's size and direction, or remove the load.",
        );
        return;
      }
      if (name === undefined || region === undefined || unit === undefined || value === undefined) return;
      const factor = unit.factor;
      const working = value.map((component) => component * factor) as Vector;
      loads.push({
        name,
        region,
        kind: "force",
        force: { value, unit: unit.unit, working },
        ...warmth,
        ...withSource(source),
        line,
      });
      return;
    }
    const value = reader.number(fields.get("pressure"), item, `${path}.pressure`);
    if (value === 0) {
      reader.error(
        fields.get("pressure"),
        item,
        `${path}.pressure`,
        "The pressure is zero.",
        "Give the pressure, or remove the load.",
      );
      return;
    }
    if (name === undefined || region === undefined || unit === undefined || value === undefined) return;
    loads.push({
      name,
      region,
      kind: "pressure",
      pressure: { value, unit: unit.unit, working: value * unit.factor },
      ...warmth,
      ...withSource(source),
      line,
    });
  });
  return loads;
}

/** The temperature at which the part has no stress. Undefined if the load doesn't give one, and null if it has an error. */
function readStressFree(
  reader: Reader,
  fields: Map<string, Node | null>,
  item: Node,
  path: string,
  heatWritten: boolean,
): Quantity | null | undefined {
  const [key, unitKey] = ["stress_free", "stress_free_unit"] as const;
  if (!fields.has(key)) {
    if (!fields.has(unitKey)) return undefined;
    const problem = `"${unitKey}" is there, but no temperature.`;
    reader.error(fields.get(unitKey), item, `${path}.${unitKey}`, problem, `Add "${key}", or remove "${unitKey}".`);
    return null;
  }
  const value = reader.number(fields.get(key), item, `${path}.${key}`);
  const unit = readUnit(reader, fields, item, path, "temperature", "The value", unitKey);
  if (value === undefined || unit === undefined) return null;
  const quantity: Quantity = { value, unit: unit.unit, working: value * unit.factor + unit.offset };
  if (!aboveAbsoluteZero(reader, quantity, fields.get(key), item, `${path}.${key}`)) return null;
  if (!heatWritten) {
    reader.error(
      fields.get(key),
      item,
      `${path}.${key}`,
      "The load counts the part's temperatures, but nothing says where heat goes in and out.",
      'Add a "heat" list, such as { region: hot_side, temperature: 90, unit: degC } and { region: cold_side, temperature: 20, unit: degC }.',
    );
    return null;
  }
  return quantity;
}

function readSupports(
  reader: Reader,
  node: Node | null | undefined,
  root: Node,
  regions: Set<string> | undefined,
): Support[] {
  const items = reader.list(node, root, "supports", "support");
  if (!items) return [];
  const supports: Support[] = [];
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const path = `supports[${index}]`;
    const before = reader.errors.length;
    const fields = reader.entries(item, path, supportKeys, "support");
    // After an unknown key, the rest of this entry would only give confusing follow-on errors.
    if (!fields || reader.errors.length > before) return;
    const region = reader.name(fields.get("region"), item, `${path}.region`, "region", regions);
    const source = optionalText(reader, fields, item, path);
    if (region !== undefined && seen.has(region)) {
      reader.error(
        fields.get("region"),
        item,
        `${path}.region`,
        `The region "${region}" is supported twice.`,
        "Combine them into one support.",
      );
      return;
    }
    if (region !== undefined) seen.add(region);
    const fixed = readFixed(reader, fields.get("fixed"), item, `${path}.fixed`);
    if (region === undefined || fixed === undefined) return;
    supports.push({ region, fixed, ...withSource(source), line: reader.lines.linePos(item.range?.[0] ?? 0).line });
  });
  return supports;
}

const heatKinds = ["temperature", "heat_flow", "convection"] as const;

function readHeat(reader: Reader, node: Node | null | undefined, root: Node, regions: Set<string> | undefined): Heat[] {
  const items = reader.list(node, root, "heat", "heat entry");
  if (!items) return [];
  const heat: Heat[] = [];
  const seen = new Set<string>();
  const errorsBefore = reader.errors.length;
  let anyWritten = false;
  let setsTemperature = false;
  items.forEach((item, index) => {
    const path = `heat[${index}]`;
    const before = reader.errors.length;
    const fields = reader.entries(item, path, heatKeys, "heat entry");
    // After an unknown key, the rest of this entry would only give confusing follow-on errors.
    if (!fields || reader.errors.length > before) return;
    anyWritten = true;
    const region = reader.name(fields.get("region"), item, `${path}.region`, "region", regions);
    const source = optionalText(reader, fields, item, path);
    if (region !== undefined && seen.has(region)) {
      reader.error(
        fields.get("region"),
        item,
        `${path}.region`,
        `The region "${region}" is in the heat list twice.`,
        "Give each region one entry: a temperature, a heat flow or convection.",
      );
      return;
    }
    if (region !== undefined) seen.add(region);

    const kinds = heatKinds.filter((kind) => fields.has(kind));
    if (kinds.length !== 1) {
      reader.error(
        item,
        undefined,
        path,
        kinds.length === 0
          ? "This heat entry doesn't say what happens to the heat."
          : `A region can't have both ${kinds.map((it) => `"${it}"`).join(" and ")}.`,
        'Give exactly one of "temperature" (kept at it), "heat_flow" (heat going in) and "convection" (air or a liquid flowing past).',
      );
      return;
    }
    const kind = kinds[0] as (typeof heatKinds)[number];
    if (kind !== "heat_flow") setsTemperature = true;
    if (kind !== "convection") {
      for (const key of ["fluid", "fluid_unit"].filter((it) => fields.has(it))) {
        reader.error(fields.get(key), item, `${path}.${key}`, `"${key}" is only for convection.`, `Remove "${key}".`);
        return;
      }
    }
    const line = reader.lines.linePos(item.range?.[0] ?? 0).line;
    const dimension: Dimension =
      kind === "temperature" ? "temperature" : kind === "heat_flow" ? "power" : "heatTransfer";
    const value = reader.number(fields.get(kind), item, `${path}.${kind}`);
    const unit = readUnit(reader, fields, item, path, dimension, "The value");
    if (value === undefined || unit === undefined) return;
    const quantity: Quantity = { value, unit: unit.unit, working: value * unit.factor + unit.offset };
    if (!Number.isFinite(quantity.working)) {
      reader.error(
        fields.get(kind),
        item,
        `${path}.${kind}`,
        `${value} ${unit.unit} is too large to use.`,
        "Correct the value, or check that the unit is right.",
      );
      return;
    }

    if (kind === "temperature") {
      if (!aboveAbsoluteZero(reader, quantity, fields.get(kind), item, `${path}.${kind}`) || region === undefined)
        return;
      heat.push({ region, kind, temperature: quantity, ...withSource(source), line });
      return;
    }
    if (kind === "heat_flow") {
      if (value === 0) {
        reader.error(
          fields.get(kind),
          item,
          `${path}.${kind}`,
          "The heat flow is zero.",
          "Give the heat going in, or a negative one for heat taken out, or remove the entry.",
        );
        return;
      }
      if (region === undefined) return;
      heat.push({ region, kind, heatFlow: quantity, ...withSource(source), line });
      return;
    }
    if (!(quantity.working > 0)) {
      reader.error(
        fields.get(kind),
        item,
        `${path}.${kind}`,
        `A heat transfer coefficient can't be ${value}.`,
        "Give one over zero, such as 10 W/(m^2*K) for still air or 1000 for flowing water.",
      );
      return;
    }
    if (!fields.has("fluid")) {
      reader.error(
        item,
        undefined,
        path,
        "The convection doesn't say how warm the air or liquid is.",
        'Add "fluid: 20" with "fluid_unit: degC".',
      );
      return;
    }
    const fluidValue = reader.number(fields.get("fluid"), item, `${path}.fluid`);
    const fluidUnit = readUnit(reader, fields, item, path, "temperature", "The value", "fluid_unit");
    if (fluidValue === undefined || fluidUnit === undefined) return;
    const fluid: Quantity = {
      value: fluidValue,
      unit: fluidUnit.unit,
      working: fluidValue * fluidUnit.factor + fluidUnit.offset,
    };
    if (!aboveAbsoluteZero(reader, fluid, fields.get("fluid"), item, `${path}.fluid`) || region === undefined) return;
    heat.push({ region, kind, coefficient: quantity, fluid, ...withSource(source), line });
  });
  if (anyWritten && !setsTemperature && reader.errors.length === errorsBefore) {
    reader.error(
      node,
      root,
      "heat",
      "Nothing in the heat list sets the part's temperature, so it could be at any temperature.",
      'Add a region kept at a "temperature", or one cooled by "convection".',
    );
  }
  return heat;
}

function readFluids(reader: Reader, node: Node | null | undefined, root: Node): Fluid[] {
  const items = reader.list(node, root, "fluids", "fluid");
  if (!items) return [];
  if (items.length > MOST_FLUIDS) {
    const problem = `There are ${items.length} fluids, and a part can have at most ${MOST_FLUIDS}.`;
    reader.error(node, root, "fluids", problem, "Give channels that carry the same fluid one entry.");
    return [];
  }
  const fluids: Fluid[] = [];
  const names = new Set<string>();
  /** Which fluid uses each opening, and how. */
  const used = new Map<string, { index: number; key: "inlet" | "outlet"; fluid: string | undefined }>();
  items.forEach((item, index) => {
    const path = `fluids[${index}]`;
    const before = reader.errors.length;
    const fields = reader.entries(item, path, fluidKeys, "fluid");
    // After an unknown key, the rest of this entry would only give confusing follow-on errors.
    if (!fields || reader.errors.length > before) return;
    const name = reader.name(fields.get("name"), item, `${path}.name`, "fluid", undefined);
    const source = optionalText(reader, fields, item, path);
    if (name !== undefined && names.has(name)) {
      const fix =
        "Give each fluid its own name. One that enters or leaves in several places needs only one opening for them.";
      reader.error(fields.get("name"), item, `${path}.name`, `Two fluids are called "${name}".`, fix);
      return;
    }
    if (name !== undefined) names.add(name);
    const [inlet, outlet] = (["inlet", "outlet"] as const).map((key) => {
      const opening = reader.name(fields.get(key), item, `${path}.${key}`, "opening", undefined);
      if (opening === undefined) return undefined;
      const other = used.get(opening);
      if (!other) {
        used.set(opening, { index, key, fluid: name });
        return opening;
      }
      reader.error(
        fields.get(key),
        item,
        `${path}.${key}`,
        other.index === index
          ? `The opening "${opening}" is both the inlet and the outlet.`
          : `The opening "${opening}" is already the ${other.key} of ${other.fluid === undefined ? "another fluid" : `"${other.fluid}"`}.`,
        "Give every inlet and every outlet an opening of its own.",
      );
      return undefined;
    });
    if (name === undefined || inlet === undefined || outlet === undefined) return;
    const line = reader.lines.linePos(item.range?.[0] ?? 0).line;
    const what = readWhatFlows(reader, fields, item, path);
    if (reader.errors.length > before) return;
    fluids.push({ name, inlet, outlet, ...what, ...withSource(source), line });
  });
  return fluids;
}

/** What the fluid is, how much of it flows and how warm it enters. Each is optional, until a requirement needs it. */
function readWhatFlows(
  reader: Reader,
  fields: Map<string, Node | null>,
  item: Node,
  path: string,
): Pick<Fluid, "fluid" | "flow" | "inletTemperature"> {
  const result: Pick<Fluid, "fluid" | "flow" | "inletTemperature"> = {};
  for (const key of ["flow", "inlet_temperature"]) {
    if (!fields.has(`${key}_unit`) || fields.has(key)) continue;
    const fix = `Add "${key}", or remove "${key}_unit".`;
    reader.error(fields.get(`${key}_unit`), item, `${path}.${key}_unit`, `There is a unit but no "${key}".`, fix);
  }

  if (fields.has("fluid")) {
    const node = fields.get("fluid");
    if (isScalar(node) && node.value === "water") result.fluid = "water";
    else if (isMap(node)) {
      const own = readProperties(reader, node, `${path}.fluid`);
      if (own) result.fluid = own;
    } else {
      const given = isScalar(node) && typeof node.value === "string" ? `Patina doesn't know "${node.value}".` : "";
      reader.error(
        node,
        item,
        `${path}.fluid`,
        given || "This doesn't say what flows.",
        `Use "fluid: water", or give its own properties with their source: fluid: ${hint("set of fluid properties")}`,
      );
    }
  }

  if (fields.has("flow")) {
    const value = reader.number(fields.get("flow"), item, `${path}.flow`);
    const unitNode = fields.get("flow_unit");
    const unit = isScalar(unitNode) ? unitNode.value : undefined;
    const kind = (["mass", "volume"] as const).find(
      (it) => typeof unit === "string" && lookupUnit(unit, `${it}Flow`).ok,
    );
    if (!kind)
      reader.error(
        unitNode,
        item,
        `${path}.flow_unit`,
        typeof unit === "string"
          ? `"${unit}" isn't a unit of flow that Patina knows.`
          : "The flow's unit is missing. It is a volume or a mass over time.",
        `Add "flow_unit", as one of: ${[...unitsFor("volumeFlow"), ...unitsFor("massFlow")].join(", ")}.`,
      );
    if (value !== undefined && kind) {
      const quantity = { value, unit: unit as string, working: value * factorOf(unit as string, `${kind}Flow`) };
      if (quantity.working > 0 && Number.isFinite(quantity.working)) result.flow = { ...quantity, kind };
      else
        reader.error(
          fields.get("flow"),
          item,
          `${path}.flow`,
          `A flow can't be ${value}.`,
          'Give how much flows through in total, over zero, such as 2 with "flow_unit: l/min".',
        );
    }
  }

  if (fields.has("inlet_temperature")) {
    const node = fields.get("inlet_temperature");
    const at = `${path}.inlet_temperature`;
    const value = reader.number(node, item, at);
    const unit = readUnit(reader, fields, item, path, "temperature", "The value", "inlet_temperature_unit");
    if (value !== undefined && unit !== undefined) {
      const quantity: Quantity = { value, unit: unit.unit, working: value * unit.factor + unit.offset };
      if (!aboveAbsoluteZero(reader, quantity, node, item, at)) return result;
      const { lowest, highest } = WATER_CELSIUS;
      if (result.fluid === "water" && !(quantity.working >= lowest && quantity.working <= highest))
        reader.error(
          node,
          item,
          at,
          `Patina knows water from ${lowest} to ${highest} degC, where it is normally liquid, and this is ${value} ${unit.unit}.`,
          "Correct the value, check that the unit is right, or give the fluid's own properties.",
        );
      else result.inletTemperature = quantity;
    }
  }
  return result;
}

const factorOf = (unit: string, dimension: Dimension): number => {
  const found = lookupUnit(unit, dimension);
  return found.ok ? found.factor : Number.NaN;
};

function readProperties(reader: Reader, node: Node, path: string): FluidProperties | undefined {
  const before = reader.errors.length;
  const fields = reader.entries(node, path, [...propertyKeys], "set of fluid properties");
  if (!fields || reader.errors.length > before) return undefined;
  const size = (key: (typeof propertyKeys)[number]): number => {
    const value = fields.has(key) ? reader.number(fields.get(key), node, `${path}.${key}`) : undefined;
    if (!fields.has(key))
      reader.error(
        node,
        undefined,
        `${path}.${key}`,
        `The fluid's own properties need "${key}".`,
        `Give all four, with their source: ${hint("set of fluid properties")}`,
      );
    else if (value !== undefined && !(value > 0)) {
      const fix = "Give a number over zero, in the unit that the name says.";
      reader.error(fields.get(key), node, `${path}.${key}`, `"${key}" can't be ${value}.`, fix);
    }
    return value ?? Number.NaN;
  };
  const properties = {
    densityKgPerM3: size("density_kg_m3"),
    heatCapacityJPerKgK: size("heat_capacity_j_kg_k"),
    viscosityPaS: size("viscosity_pa_s"),
    conductivityWPerMK: size("conductivity_w_m_k"),
  };
  const source = optionalText(reader, fields, node, path);
  if (!fields.has("source"))
    reader.error(
      node,
      undefined,
      `${path}.source`,
      "The fluid's own properties need a source.",
      'Add "source", such as a data sheet and the temperature that its values are for.',
    );
  return source === undefined || reader.errors.length > before ? undefined : { ...properties, source };
}

/** @param broken Whether something else in the file has a mistake, so that a region may only seem to be unused. */
function readRegions(
  reader: Reader,
  node: Node | null | undefined,
  root: Node,
  regions: Set<string> | undefined,
  used: Requirements,
  broken: boolean,
): RegionLock[] {
  const items = reader.list(node, root, "regions", "region entry");
  if (!items) return [];
  const names = new Set([
    ...[...used.loads, ...used.supports, ...(used.carries ?? []), ...used.heat, ...used.requirements].flatMap(
      (it) => it.region ?? [],
    ),
    ...used.requirements.flatMap((it) => it.from ?? []),
  ]);
  const locks: RegionLock[] = [];
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const path = `regions[${index}]`;
    const before = reader.errors.length;
    const fields = reader.entries(item, path, regionKeys, "region entry");
    // After an unknown key, the rest of this entry would only give confusing follow-on errors.
    if (!fields || reader.errors.length > before) return;
    const region = reader.name(fields.get("region"), item, `${path}.region`, "region", regions);
    const source = optionalText(reader, fields, item, path);
    if (region !== undefined && seen.has(region)) {
      reader.error(
        fields.get("region"),
        item,
        `${path}.region`,
        `The region "${region}" is in the regions list twice.`,
        "Keep one of them.",
      );
      return;
    }
    if (region !== undefined) seen.add(region);
    if (region !== undefined && !names.has(region) && !broken) {
      reader.error(
        fields.get("region"),
        item,
        `${path}.region`,
        `No load, support, carried mass, heat entry or requirement is on "${region}", so limiting it would do nothing.`,
        didYouMean(region, names) || "Correct the name, or remove the entry.",
      );
      return;
    }
    const areaNode = fields.get("min_area_mm2");
    const minAreaMm2 = reader.number(areaNode, item, `${path}.min_area_mm2`);
    if (minAreaMm2 !== undefined && !(minAreaMm2 > 0))
      reader.error(
        areaNode,
        item,
        `${path}.min_area_mm2`,
        `The smallest area can't be ${minAreaMm2}.`,
        "Give the least surface that the region may have, in mm², such as 2100.",
      );
    const withinMm = readBox(reader, fields.get("within_mm"), item, `${path}.within_mm`);
    if (region === undefined || minAreaMm2 === undefined || withinMm === undefined) return;
    if (reader.errors.length > before) return;
    const line = reader.lines.linePos(item.range?.[0] ?? 0).line;
    locks.push({ region, minAreaMm2, withinMm, ...withSource(source), line });
  });
  return locks;
}

function readBox(
  reader: Reader,
  node: Node | null | undefined,
  parent: Node,
  path: string,
): RegionLock["withinMm"] | undefined {
  if (!isSeq(node) || node.items.length !== 2) {
    const fix = 'Write its lowest and its highest corner, in mm, as in "within_mm: [[0, 0, 50], [60, 40, 50]]".';
    reader.error(node, parent, path, "The box that the region has to stay in needs two corners.", fix);
    return undefined;
  }
  const [min, max] = (node.items as Node[]).map((item, index) => reader.vector(item, node, `${path}[${index}]`));
  if (!min || !max) return undefined;
  const wrong = axes.filter((_, axis) => (min[axis] as number) > (max[axis] as number));
  if (wrong.length) {
    reader.error(
      node,
      parent,
      path,
      `The first corner is above the second in ${wrong.join(" and ")}, so nothing could be in the box.`,
      "Give the lowest corner first, with the smallest x, y and z.",
    );
    return undefined;
  }
  return { min, max };
}

function aboveAbsoluteZero(
  reader: Reader,
  quantity: Quantity,
  node: Node | null | undefined,
  item: Node,
  path: string,
): boolean {
  if (quantity.working > ABSOLUTE_ZERO_C && Number.isFinite(quantity.working)) return true;
  reader.error(
    node,
    item,
    path,
    `${quantity.value} ${quantity.unit} is colder than absolute zero.`,
    "Correct the value, or check that the unit is right.",
  );
  return false;
}

function readFixed(reader: Reader, node: Node | null | undefined, parent: Node, path: string): Axis[] | undefined {
  const fix = 'Use "fixed: all", or list the directions that can\'t move, such as "fixed: [x, z]".';
  if (isScalar(node) && node.value === "all") return [...axes];
  if (!isSeq(node) || node.items.length === 0) {
    reader.error(node, parent, path, "The support doesn't say which directions are held.", fix);
    return undefined;
  }
  const fixed: Axis[] = [];
  for (const item of node.items as Node[]) {
    const value = isScalar(item) ? item.value : undefined;
    if (typeof value !== "string" || !axes.includes(value as Axis)) {
      reader.error(item, node, path, `"${String(value ?? "")}" isn't a direction.`, "Use x, y or z.");
      return undefined;
    }
    if (fixed.includes(value as Axis)) {
      reader.error(item, node, path, `The direction "${value}" is listed twice.`, "List each direction once.");
      return undefined;
    }
    fixed.push(value as Axis);
  }
  return axes.filter((axis) => fixed.includes(axis));
}

function readRequirements(
  reader: Reader,
  node: Node | null | undefined,
  root: Node,
  loads: Load[],
  declaredLoads: Set<string>,
  written: Written,
  fluids: Fluid[] | undefined,
  regions: Set<string> | undefined,
): Requirement[] {
  const items = reader.list(node, root, "requirements", "requirement");
  if (!items) return [];
  if (items.length === 0) {
    reader.error(
      node,
      root,
      "requirements",
      "The requirements list is empty.",
      `Add at least one, for example:\n${example}`,
    );
    return [];
  }
  const loadNames = loads.map((load) => load.name);
  const heatedLoads = new Set(loads.filter((load) => load.stressFree).map((load) => load.name));
  const result: Requirement[] = [];
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const path = `requirements[${index}]`;
    const before = reader.errors.length;
    const fields = reader.entries(item, path, requirementKeys, "requirement");
    // After an unknown key, the rest of this entry would only give confusing follow-on errors.
    if (!fields || reader.errors.length > before) return;
    const checkNode = fields.get("check");
    const check = reader.text(checkNode, item, `${path}.check`, "check name");
    if (check === undefined) return;
    // Not checks[check], which would also find what every object has, such as "constructor".
    const definition = Object.hasOwn(checks, check) ? checks[check] : undefined;
    if (!definition) {
      const suggestion = didYouMean(check, Object.keys(checks));
      reader.error(
        checkNode,
        item,
        `${path}.check`,
        `There is no check called "${check}".`,
        suggestion || `Use one of: ${Object.keys(checks).join(", ")}.`,
      );
      return;
    }
    const requirement = readRequirement(
      reader,
      fields,
      item,
      path,
      check,
      definition,
      loadNames,
      heatedLoads,
      declaredLoads,
      written,
      fluids,
      regions,
    );
    if (!requirement) return;
    if (definition.counted) {
      const other = result.find((it) => couldCountTheSame(it, requirement));
      if (other) {
        reader.error(
          item,
          undefined,
          path,
          `This "${check}" overlaps the one on line ${other.line}, so one could be counted twice.`,
          "Give them sizes that don't overlap, or keep one and raise its count.",
        );
        return;
      }
      result.push(requirement);
      return;
    }
    const key = requirementKey(requirement);
    if (seen.has(key)) {
      reader.error(
        item,
        undefined,
        path,
        `The "${check}" check is listed twice${requirement.load ? ` for "${requirement.load}"` : ""}${requirement.region ? ` on "${requirement.region}"` : ""}${requirement.from ? ` from "${requirement.from}" along ${requirement.along}` : ""}${requirement.fluid ? ` for "${requirement.fluid}"` : ""}.`,
        definition.flow === "one"
          ? "Keep one, or give each a different fluid."
          : definition.between
            ? "Keep one, with both limits if it has two, or give each other regions or another direction."
            : "Keep one, or give each a different load or region.",
      );
      return;
    }
    seen.add(key);
    result.push(requirement);
  });
  return result;
}

/** Which other lists the file has, with or without mistakes of their own. */
interface Written {
  heat: boolean;
  supports: boolean;
  fatigue: boolean;
}

function readRequirement(
  reader: Reader,
  fields: Map<string, Node | null>,
  item: Node,
  path: string,
  check: string,
  definition: CheckDefinition,
  loadNames: string[],
  heatedLoads: Set<string>,
  declaredLoads: Set<string>,
  written: Written,
  fluids: Fluid[] | undefined,
  regions: Set<string> | undefined,
): Requirement | undefined {
  let valid = true;
  const line = reader.lines.linePos(item.range?.[0] ?? 0).line;
  const requirement: Requirement = { check, line };
  const source = optionalText(reader, fields, item, path);
  if (source !== undefined) requirement.source = source;

  // Load case.
  if (definition.load === "required") {
    if (!fields.has("load")) {
      reader.error(
        item,
        undefined,
        path,
        `The "${check}" check needs a load case.`,
        loadNames.length > 0
          ? `Add "load: ${loadNames[0]}"${loadNames.length > 1 ? `, or another of: ${loadNames.join(", ")}` : ""}.`
          : 'Add a "loads" list, then name one here with "load: …".',
      );
      valid = false;
    } else {
      const load = reader.text(fields.get("load"), item, `${path}.load`, "load name");
      if (load !== undefined && !loadNames.includes(load) && declaredLoads.has(load)) {
        valid = false; // The load itself has errors, which are already reported.
      } else if (load !== undefined && !loadNames.includes(load)) {
        const suggestion = didYouMean(load, declaredLoads);
        reader.error(
          fields.get("load"),
          item,
          `${path}.load`,
          `There is no load called "${load}".`,
          suggestion || (loadNames.length > 0 ? `Use one of: ${loadNames.join(", ")}.` : 'Add it to the "loads" list.'),
        );
        valid = false;
      } else if (load === undefined) {
        valid = false;
      } else {
        requirement.load = load;
        if (heatedLoads.has(load)) {
          requirement.heated = true;
          if (check === "stiffness") {
            reader.error(
              fields.get("load"),
              item,
              `${path}.load`,
              `The load "${load}" counts the part's temperatures, which also move it without a force, so it has no stiffness.`,
              'Use "deflection", or a load without "stress_free".',
            );
            valid = false;
          } else if (definition.neverPasses) {
            reader.error(
              fields.get("load"),
              item,
              `${path}.load`,
              `The load "${load}" counts the part's temperatures, and the "${check}" check can't take those into account yet.`,
              'Use a load without "stress_free".',
            );
            valid = false;
          }
        }
      }
    }
  } else if (fields.has("load")) {
    reader.error(
      fields.get("load"),
      item,
      `${path}.load`,
      `The "${check}" check doesn't use a load case.`,
      'Remove "load".',
    );
    valid = false;
  }

  // How the load comes and goes.
  if (definition.repeated) {
    const repeats = fields.has("repeats") ? reader.text(fields.get("repeats"), item, `${path}.repeats`, "word") : "";
    if (repeats === "released" || repeats === "reversed") requirement.repeats = repeats;
    else {
      if (repeats !== undefined) {
        const problem = repeats
          ? `"${repeats}" isn't a way for a load to repeat.`
          : `The "${check}" check doesn't say how the load comes and goes.`;
        const fix =
          'Add "repeats: released" if it goes from nothing to all of it and back, or "repeats: reversed" if it also goes as far the other way.';
        reader.error(fields.get("repeats"), item, repeats ? `${path}.repeats` : path, problem, fix);
      }
      valid = false;
    }
    if (!written.fatigue) {
      const problem = `The "${check}" check needs the stress that the material takes again and again.`;
      const fix = `Add it to the file, with its source: fatigue: ${hint("fatigue entry")}. Patina has no such values of its own.`;
      reader.error(item, undefined, path, problem, fix);
      valid = false;
    }
  } else if (fields.has("repeats")) {
    const problem = `The "${check}" check takes a load as if it came once.`;
    reader.error(fields.get("repeats"), item, `${path}.repeats`, problem, 'Remove "repeats".');
    valid = false;
  }

  // What holds the part, for a check without a load.
  if (definition.supports && !written.supports) {
    const problem = `The "${check}" check needs to know what holds the part.`;
    const fix = 'Add a "supports" list naming the regions that are held, such as { region: bolt_holes, fixed: all }.';
    reader.error(item, undefined, path, problem, fix);
    valid = false;
  }

  // Heat.
  if (definition.heat && !written.heat) {
    reader.error(
      item,
      undefined,
      path,
      `The "${check}" check needs to know where heat goes in and out.`,
      'Add a "heat" list, such as { region: heater, heat_flow: 15, unit: W } and { region: base, temperature: 25, unit: degC }.',
    );
    valid = false;
  }

  // Fluids.
  if (definition.flow === "one") {
    const fluid = readFluidName(reader, fields, item, path, check, fluids);
    if (fluid === undefined) valid = false;
    else requirement.fluid = fluid;
  } else if (fields.has("fluid")) {
    const problem = `The "${check}" check isn't about one fluid.`;
    reader.error(fields.get("fluid"), item, `${path}.fluid`, problem, 'Remove "fluid".');
    valid = false;
  }
  if (definition.flow === "both" && fluids && !exchangesHeat(reader, item, path, check, fluids)) valid = false;
  if (definition.fluids && fluids && fluids.length < definition.fluids) {
    reader.error(
      item,
      undefined,
      path,
      definition.fluids === 1
        ? `The "${check}" check needs to know which fluids flow through the part.`
        : `The "${check}" check is for the walls between two fluids, and the file has ${fluids.length === 0 ? "none" : "only one"}.`,
      'Add a "fluids" list, such as { name: hot, inlet: hot_in, outlet: hot_out } and { name: cold, inlet: cold_in, outlet: cold_out }.',
    );
    valid = false;
  }

  // Region.
  if (fields.has("region")) {
    if (!definition.region) {
      reader.error(
        fields.get("region"),
        item,
        `${path}.region`,
        `The "${check}" check applies to the whole part.`,
        'Remove "region".',
      );
      valid = false;
    } else {
      const region = reader.name(fields.get("region"), item, `${path}.region`, "region", regions);
      if (region === undefined) valid = false;
      else requirement.region = region;
    }
  }
  if (definition.between) {
    if (!readFrom(reader, fields, item, path, check, requirement, regions)) valid = false;
  } else {
    for (const key of ["from", "along"].filter((name) => fields.has(name))) {
      const problem = `The "${check}" check doesn't measure from one region to another.`;
      reader.error(fields.get(key), item, `${path}.${key}`, problem, `Remove "${key}".`);
      valid = false;
    }
  }

  // Count.
  if (definition.counted) {
    const count = fields.has("count") ? reader.number(fields.get("count"), item, `${path}.count`) : undefined;
    if (!fields.has("count")) {
      reader.error(
        item,
        undefined,
        path,
        `The "${check}" check doesn't say how many.`,
        'Add "count", such as "count: 4". More than that also passes.',
      );
      valid = false;
    } else if (count === undefined) {
      valid = false;
    } else if (!Number.isInteger(count) || count < 1 || count > MOST_COUNTED) {
      reader.error(
        fields.get("count"),
        item,
        `${path}.count`,
        `The count can't be ${count}.`,
        `Use a whole number from 1 to ${MOST_COUNTED}.`,
      );
      valid = false;
    } else requirement.count = count;
  } else if (fields.has("count")) {
    reader.error(
      fields.get("count"),
      item,
      `${path}.count`,
      `The "${check}" check doesn't count anything.`,
      'Remove "count".',
    );
    valid = false;
  }

  // Flat strips.
  if (definition.flatStrips) {
    const strip = readWidth(reader, fields, item, path, "strip_mm");
    const bridge = readWidth(reader, fields, item, path, "bridge_mm");
    if (strip === undefined || bridge === undefined) valid = false;
    else {
      requirement.stripMm = strip ?? FLAT_STRIP_DEFAULTS.stripMm;
      // A bridge is a flat strip too, so one as wide as an allowed strip passes anyway.
      requirement.bridgeMm =
        bridge ?? (requirement.stripMm === 0 ? 0 : Math.max(FLAT_STRIP_DEFAULTS.bridgeMm, requirement.stripMm));
      if (requirement.stripMm === 0 && requirement.bridgeMm > 0) {
        reader.error(
          fields.get("bridge_mm"),
          item,
          `${path}.bridge_mm`,
          'With "strip_mm: 0" no flat strips are allowed, so no bridges are either.',
          'Remove "bridge_mm", or give a "strip_mm" over 0.',
        );
        valid = false;
      } else if (requirement.bridgeMm < requirement.stripMm) {
        reader.error(
          fields.get("bridge_mm"),
          item,
          `${path}.bridge_mm`,
          `Bridges are flat strips too, and those pass up to ${requirement.stripMm} mm${strip === null ? " by default" : ""}, so bridges can't be limited to ${requirement.bridgeMm} mm.`,
          `Use at least "bridge_mm: ${requirement.stripMm}", or a smaller "strip_mm". "strip_mm: 0" allows neither.`,
        );
        valid = false;
      }
    }
  } else {
    for (const key of ["strip_mm", "bridge_mm"].filter((name) => fields.has(name))) {
      reader.error(
        fields.get(key),
        item,
        `${path}.${key}`,
        `The "${check}" check has nothing to do with flat strips.`,
        `Remove "${key}".`,
      );
      valid = false;
    }
  }

  // Limits.
  const given = (["min", "max"] as const).filter((limit) => fields.has(limit));
  if (definition.limits.length === 0) {
    for (const key of [...given, ...(fields.has("unit") ? ["unit" as const] : [])]) {
      reader.error(
        fields.get(key),
        item,
        `${path}.${key}`,
        `The "${check}" check passes or fails on its own and takes no limit.`,
        `Remove "${key}".`,
      );
      valid = false;
    }
    return valid ? requirement : undefined;
  }
  for (const limit of given) {
    if (!definition.limits.includes(limit)) {
      const other = limit === "min" ? "max" : "min";
      reader.error(
        fields.get(limit),
        item,
        `${path}.${limit}`,
        `The "${check}" check takes only a ${other === "min" ? "minimum" : "maximum"}.`,
        `Use "${other}:" instead of "${limit}:".`,
      );
      valid = false;
    }
  }
  if (given.length === 0) {
    const names = definition.limits.map((limit) => `"${limit}"`).join(" or ");
    reader.error(item, undefined, path, `The "${check}" check has no limit.`, `Add ${names}.`);
    return undefined;
  }

  if (definition.counted && given.length === 1) {
    const missing = given[0] === "min" ? "max" : "min";
    reader.error(
      item,
      undefined,
      path,
      `The "${check}" check needs the smallest and the largest size, and "${missing}" is missing.`,
      `Add "${missing}". Leave some room between them, such as "min: 3.9, max: 4.3" for 4 mm.`,
    );
    return undefined;
  }

  // Read the numbers before the unit, so "min: 1.5 mm" gets the more useful error.
  let numbersValid = true;
  const values: Partial<Record<"min" | "max", number | Vector>> = {};
  for (const limit of given.filter((name) => definition.limits.includes(name))) {
    const value =
      definition.shape === "vector"
        ? reader.vector(fields.get(limit), item, `${path}.${limit}`)
        : reader.number(fields.get(limit), item, `${path}.${limit}`);
    if (value === undefined) numbersValid = false;
    else values[limit] = value;
  }
  if (!numbersValid) return undefined;

  const dimension = definition.dimension ?? "ratio";
  const unit = readUnit(reader, fields, item, path, dimension, "The limit");
  if (unit === undefined) return undefined;

  const quantities: Partial<Record<"min" | "max", Quantity | VectorQuantity>> = {};
  for (const [limit, value] of Object.entries(values) as ["min" | "max", number | Vector][]) {
    const working = Array.isArray(value)
      ? (value.map((component) => component * unit.factor + unit.offset) as Vector)
      : value * unit.factor + unit.offset;
    const components = Array.isArray(working) ? working : [working];
    if (!components.every((component) => withinBound(component, definition))) {
      const tooLow = components.every(
        (component) => component <= (definition.bound?.lowest ?? Number.NEGATIVE_INFINITY),
      );
      boundError(reader, fields.get(limit), item, `${path}.${limit}`, check, definition, unit.unit, tooLow);
      valid = false;
      continue;
    }
    quantities[limit] = Array.isArray(value)
      ? { value, unit: unit.unit, working: working as Vector }
      : { value, unit: unit.unit, working: working as number };
  }
  const { min, max } = quantities;
  if (min && max && !Array.isArray(min.working) && !Array.isArray(max.working) && min.working > max.working) {
    reader.error(
      fields.get("min"),
      item,
      `${path}.min`,
      `The minimum (${min.value}) is larger than the maximum (${max.value}), so no design can pass.`,
      "Swap them, or correct whichever is wrong.",
    );
    valid = false;
  }
  if ((definition.counted || definition.between) && min && max && min.working === max.working) {
    reader.error(
      fields.get("max"),
      item,
      `${path}.max`,
      `The smallest and largest ${definition.between ? "distance" : "size"} are the same, and nothing can be measured that exactly.`,
      definition.between
        ? 'Leave some room between them, such as "min: 99, max: 101" for 100 mm.'
        : 'Leave some room between them, such as "min: 3.9, max: 4.3" for 4 mm.',
    );
    valid = false;
  }
  if (min) requirement.min = min;
  if (max) requirement.max = max;
  return valid ? requirement : undefined;
}

/** Reads which two regions a distance is between, and along which axis. False if something is wrong, which is then reported. */
function readFrom(
  reader: Reader,
  fields: Map<string, Node | null>,
  item: Node,
  path: string,
  check: string,
  requirement: Requirement,
  regions: Set<string> | undefined,
): boolean {
  const before = reader.errors.length;
  const missing = ["region", "from", "along"].filter((key) => !fields.has(key));
  if (missing.length > 0) {
    reader.error(
      item,
      undefined,
      path,
      `The "${check}" check needs two regions and a direction, and ${missing.map((key) => `"${key}"`).join(" and ")} ${missing.length === 1 ? "is" : "are"} missing.`,
      "Write it as { check: distance, region: motor_face, from: frame_holes, along: x, min: 75, unit: mm }.",
    );
  }
  if (fields.has("from")) {
    const from = reader.name(fields.get("from"), item, `${path}.from`, "region", regions);
    if (from !== undefined && from === requirement.region) {
      const problem = `"${from}" can't be measured from itself.`;
      reader.error(fields.get("from"), item, `${path}.from`, problem, "Name another region to measure from.");
    }
    if (from !== undefined) requirement.from = from;
  }
  if (fields.has("along")) {
    const along = reader.text(fields.get("along"), item, `${path}.along`, "direction");
    const axis = axes.find((it) => it === along);
    if (axis) requirement.along = axis;
    else if (along !== undefined) {
      const fix = "Use x, y or z, the model's own directions. z is up.";
      reader.error(fields.get("along"), item, `${path}.along`, `"${along}" isn't a direction.`, fix);
    }
  }
  return reader.errors.length === before;
}

/** What a fluid in the file doesn't say yet, although a check needs it. */
const missingOf = (it: Fluid): string[] =>
  [
    it.fluid === undefined ? '"fluid", such as "fluid: water"' : "",
    it.flow ? "" : '"flow" with "flow_unit"',
    it.inletTemperature ? "" : '"inlet_temperature" with "inlet_temperature_unit"',
  ].filter(Boolean);

/** Whether the file says enough about what flows, for a check that needs it. */
function isComplete(reader: Reader, item: Node, path: string, check: string, fluid: Fluid): boolean {
  const missing = missingOf(fluid);
  if (missing.length === 0) return true;
  const problem = `The "${check}" check needs to know more about the fluid "${fluid.name}".`;
  reader.error(item, undefined, path, problem, `Add to it on line ${fluid.line}: ${missing.join(", ")}.`);
  return false;
}

/** The fluid that a requirement names. `fluids` is undefined when the list itself has errors, which are already reported. */
function readFluidName(
  reader: Reader,
  fields: Map<string, Node | null>,
  item: Node,
  path: string,
  check: string,
  fluids: Fluid[] | undefined,
): string | undefined {
  const names = (fluids ?? []).map((it) => it.name);
  const listed = names.length ? `Use one of: ${names.join(", ")}.` : 'Add it to a "fluids" list in the file.';
  if (!fields.has("fluid")) {
    const fix = names.length
      ? `Add "fluid: ${names[0]}". ${listed}`
      : 'Add a "fluids" list, then name one here with "fluid: …".';
    reader.error(item, undefined, path, `The "${check}" check needs to know which fluid it is about.`, fix);
    return undefined;
  }
  const name = reader.name(fields.get("fluid"), item, `${path}.fluid`, "fluid", undefined);
  if (name === undefined || !fluids) return undefined;
  const fluid = fluids.find((it) => it.name === name);
  if (!fluid) {
    const problem = `There is no fluid called "${name}".`;
    reader.error(fields.get("fluid"), item, `${path}.fluid`, problem, didYouMean(name, names) || listed);
    return undefined;
  }
  return isComplete(reader, item, path, check, fluid) ? name : undefined;
}

/** Whether the file has the two fluids that heat goes between. */
function exchangesHeat(reader: Reader, item: Node, path: string, check: string, fluids: Fluid[]): boolean {
  const [first, second] = fluids;
  if (!first || !second || fluids.length > 2) {
    reader.error(
      item,
      undefined,
      path,
      `The "${check}" check is for the heat between two fluids, and the file has ${fluids.length === 0 ? "none" : fluids.length}.`,
      'Name exactly two in the "fluids" list, each with "fluid", "flow" and "inlet_temperature".',
    );
    return false;
  }
  if (!fluids.map((it) => isComplete(reader, item, path, check, it)).every(Boolean)) return false;
  // 60 degC and 140 degF differ by a rounding.
  if (Math.abs((first.inletTemperature?.working ?? 0) - (second.inletTemperature?.working ?? 0)) > 1e-9) return true;
  reader.error(
    item,
    undefined,
    path,
    `"${first.name}" and "${second.name}" enter at the same temperature, so no heat goes between them.`,
    "Correct one of the inlet temperatures, or remove this requirement.",
  );
  return false;
}

/** A width in mm that the file may leave out. `null` if it does, and undefined if it is wrong. */
function readWidth(
  reader: Reader,
  fields: Map<string, Node | null>,
  item: Node,
  path: string,
  key: "strip_mm" | "bridge_mm",
): number | null | undefined {
  if (!fields.has(key)) return null;
  const node = fields.get(key);
  // The usual advice would be to give the unit separately, but that one is for the angle.
  if (isScalar(node) && typeof node.value === "string") {
    reader.error(
      node,
      item,
      `${path}.${key}`,
      `"${node.value}" isn't a plain number.`,
      `Write only the number, such as "${key}: 0.5". It is always in mm.`,
    );
    return undefined;
  }
  const width = reader.number(node, item, `${path}.${key}`);
  if (width === undefined) return undefined;
  if (width >= 0 && width <= WIDEST_STRIP_MM) return width === 0 ? 0 : width; // Never -0, which JSON would change.
  reader.error(
    node,
    item,
    `${path}.${key}`,
    `A flat strip can't be ${width} mm wide.`,
    `Use a number from 0, which allows none, to ${WIDEST_STRIP_MM}.`,
  );
  return undefined;
}

const unitNames = {
  unit: "unit",
  fluid_unit: "fluid's unit",
  inlet_temperature_unit: "inlet temperature's unit",
  stress_free_unit: "unit of the temperature without stress",
};

function readUnit(
  reader: Reader,
  fields: Map<string, Node | null>,
  item: Node,
  path: string,
  dimension: Dimension,
  subject: "The load" | "The limit" | "The value",
  key: keyof typeof unitNames = "unit",
): { unit: string; factor: number; offset: number } | undefined {
  const node = fields.get(key);
  if (dimension === "ratio") {
    if (fields.has(key)) {
      reader.error(node, item, `${path}.${key}`, "This value is a plain number and has no unit.", `Remove "${key}".`);
      return undefined;
    }
    return { unit: "", factor: 1, offset: 0 };
  }
  if (!fields.has(key)) {
    const units = unitsFor(dimension);
    reader.error(
      item,
      undefined,
      path,
      `The ${unitNames[key]} is missing. ${subject} is ${dimensionNames[dimension]}.`,
      `Add "${key}: ${workingUnits[dimension]}", or another of: ${units.join(", ")}.`,
    );
    return undefined;
  }
  if (!isScalar(node) || typeof node.value !== "string") {
    reader.error(
      node,
      item,
      `${path}.${key}`,
      "The unit must be written as text, such as mm.",
      `Use one of: ${unitsFor(dimension).join(", ")}.`,
    );
    return undefined;
  }
  const found = lookupUnit(node.value, dimension);
  if (!found.ok) {
    reader.error(node, item, `${path}.${key}`, found.problem, found.fix);
    return undefined;
  }
  return { unit: node.value, factor: found.factor, offset: found.offset };
}

function withinBound(value: number, definition: CheckDefinition): boolean {
  if (!Number.isFinite(value)) return false; // Too large once converted. It would compare as within any bound.
  const bound = definition.bound;
  if (!bound) return true;
  if (bound.lowest !== undefined && (value < bound.lowest || (value === bound.lowest && !bound.lowestAllowed)))
    return false;
  if (bound.highest !== undefined && value > bound.highest) return false;
  return true;
}

function boundError(
  reader: Reader,
  node: Node | null | undefined,
  item: Node,
  path: string,
  check: string,
  definition: CheckDefinition,
  unit: string,
  tooLow: boolean,
) {
  const reason = definition.bound?.reason ?? "it is out of range";
  const useless = tooLow && definition.bound?.uselessBelow;
  reader.error(
    node,
    item,
    path,
    useless
      ? `This limit checks nothing: for "${check}", ${useless}.`
      : `This limit can't be met: for "${check}", ${reason}.`,
    unit ? `Correct the value (in ${unit}), or check that the unit is right.` : "Correct the value.",
  );
}

function optionalText(reader: Reader, fields: Map<string, Node | null>, item: Node, path: string): string | undefined {
  if (!fields.has("source")) return undefined;
  const node = fields.get("source");
  if (!isScalar(node) || typeof node.value !== "string" || node.value.trim() === "") {
    reader.error(
      node,
      item,
      `${path}.source`,
      "The source must be text.",
      "Say where the value came from, or remove the line.",
    );
    return undefined;
  }
  return node.value.trim();
}

function withSource(source: string | undefined): { source?: string } {
  return source === undefined ? {} : { source };
}

/** Whether two requirements that count could both count the same one. Sizes that only touch are fine. */
export function couldCountTheSame(a: Requirement, b: Requirement): boolean {
  const [aMin, aMax, bMin, bMax] = [a.min, a.max, b.min, b.max].map((it) => it?.working);
  if (a.count === undefined || a.check !== b.check || typeof aMin !== "number" || typeof aMax !== "number")
    return false;
  return typeof bMin === "number" && typeof bMax === "number" && aMin < bMax && bMin < aMax;
}

/** Identifies a requirement: one check per load case, region, pair of regions and fluid. Not enough for a check that counts. */
export function requirementKey(
  it: Pick<Requirement, "check" | "load" | "region" | "from" | "along" | "fluid" | "repeats">,
): string {
  const places = [it.region ?? "", it.from ?? ""];
  // The distance from a to b is the one from b to a.
  if (it.from) places.sort();
  return [it.check, it.load ?? "", ...places, it.along ?? "", it.fluid ?? "", it.repeats ?? ""].join("\u0000");
}

function firstLine(message: string): string {
  const line = message.split("\n")[0]?.replace(/ at line \d+, column \d+:?$/, "") ?? message;
  return /[.?!]$/.test(line) ? line : `${line}.`;
}

function sorted(errors: RequirementsError[]): RequirementsError[] {
  return [...errors].sort((a, b) => a.line - b.line || a.column - b.column);
}

/** Formats errors for a terminal or log, one per line, as file:line:column: problem Fix. */
export function formatErrors(errors: RequirementsError[], file = "requirements.yaml"): string {
  return errors.map((error) => `${file}:${error.line}:${error.column}: ${error.problem} ${error.fix}`).join("\n");
}
