// A searchable PicoGK reference for agents, generated from the installed package by worker/tools/Patina.ApiReference.
import data from "../picogk.json" with { type: "json" };

export interface ParameterEntry {
  name: string;
  type: string;
  summary?: string;
}

export interface MemberEntry {
  name: string;
  kind: string;
  signature: string;
  static: boolean;
  documented: boolean;
  summary?: string;
  parameters?: ParameterEntry[];
  returns?: string;
}

export interface TypeEntry {
  name: string;
  fullName: string;
  namespace: string;
  kind: string;
  /** The base class, when it is also a PicoGK type. Its members are inherited. */
  baseType?: string;
  signature: string;
  documented: boolean;
  summary?: string;
  members: MemberEntry[];
}

export interface ExampleEntry {
  name: string;
  title: string;
  /** Members the example uses, as Type.Member. */
  uses: string[];
  code: string;
}

export interface Reference {
  package: string;
  version: string;
  generatedBy: string;
  counts: { types: number; members: number; documented: number; undocumented: number };
  types: TypeEntry[];
  examples: ExampleEntry[];
}

export const reference = data as Reference;

/** A type, or one member of a type. */
export interface Hit {
  type: TypeEntry;
  member?: MemberEntry;
  /** Type.Member, or the type's name. */
  name: string;
  score: number;
}

const typesByName = new Map(reference.types.map((type) => [type.name, type]));

/** The type with this name, such as "Voxels" or "Viewer.Camera". Also accepts the full name, such as "PicoGK.Voxels". */
export function findType(name: string): TypeEntry | undefined {
  return typesByName.get(name) ?? reference.types.find((type) => type.fullName === name);
}

/** A type followed by its base classes within PicoGK, nearest first. */
export function typeAndBases(type: TypeEntry): TypeEntry[] {
  const chain = [type];
  let current = type;
  while (current.baseType) {
    const next = findType(current.baseType);
    if (!next || chain.includes(next)) break;
    chain.push(next);
    current = next;
  }
  return chain;
}

/**
 * Every overload of a member, given as "Type.Member", such as "Voxels.BoolAdd". Inherited members are found too,
 * and are named by the type that declares them.
 */
export function findMember(name: string): Hit[] {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return [];
  const type = findType(name.slice(0, dot));
  const member = name.slice(dot + 1);
  if (!type) return [];
  for (const owner of typeAndBases(type)) {
    const hits = owner.members.filter((m) => m.name === member);
    if (hits.length > 0)
      return hits.map((m) => ({ type: owner, member: m, name: `${owner.name}.${m.name}`, score: 1 }));
  }
  return [];
}

// PicoGK starts names with a short code for what they return: voxOffset returns Voxels, fVolume is a float.
// Removing it lets "offset" find both Offset and voxOffset.
const prefixes = /^(vox|msh|lat|poly|img|vec|mat|str|clr|o|f|n|b|e|x|a|m_)(?=[A-Z_])/;

/** Lower-case words in a name or phrase: "voxBoolAdd" gives ["bool", "add"]. */
export function words(text: string): string[] {
  return text
    .replace(prefixes, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

/** A name without PicoGK's prefix, in lower case, for comparing names. */
function core(name: string): string {
  return name.replace(prefixes, "").toLowerCase();
}

/**
 * Names that people and models often expect, and the PicoGK member that does the job. Every target is checked
 * against the reference in the tests.
 */
export const synonyms: Record<string, string[]> = {
  union: ["Voxels.BoolAdd", "Voxels.voxBoolAdd", "Voxels.voxCombine"],
  add: ["Voxels.BoolAdd"],
  merge: ["Voxels.BoolAdd", "Voxels.voxCombineAll"],
  combine: ["Voxels.voxCombine", "Voxels.voxCombineAll"],
  subtract: ["Voxels.BoolSubtract", "Voxels.voxBoolSubtract"],
  difference: ["Voxels.BoolSubtract", "Voxels.voxBoolSubtract"],
  cut: ["Voxels.BoolSubtract", "Voxels.voxBoolSubtract"],
  intersect: ["Voxels.BoolIntersect", "Voxels.voxBoolIntersect", "Voxels.IntersectImplicit"],
  intersection: ["Voxels.BoolIntersect", "Voxels.voxBoolIntersect"],
  volume: ["Voxels.CalculateProperties"],
  properties: ["Voxels.CalculateProperties"],
  bounds: ["Voxels.oCalculateBoundingBox", "Voxels.CalculateProperties"],
  boundingbox: ["Voxels.oCalculateBoundingBox"],
  smooth: ["Voxels.Smoothen", "Voxels.voxSmoothen"],
  round: ["Voxels.Fillet", "Voxels.voxFillet"],
  fillet: ["Voxels.Fillet", "Voxels.voxFillet"],
  hollow: ["Voxels.voxShell"],
  shell: ["Voxels.voxShell"],
  thicken: ["Voxels.Offset", "Voxels.voxOffset"],
  grow: ["Voxels.Offset", "Voxels.voxOffset"],
  shrink: ["Voxels.Offset", "Voxels.voxOffset"],
  copy: ["Voxels.voxDuplicate"],
  clone: ["Voxels.voxDuplicate"],
  sphere: ["Voxels.voxSphere", "Lattice.AddSphere"],
  box: ["Voxels.Voxels", "BBox3.BBox3"],
  cube: ["Voxels.Voxels", "BBox3.BBox3"],
  cylinder: ["Lattice.AddBeam", "Voxels.voxLatticeBeam"],
  beam: ["Lattice.AddBeam", "Voxels.voxLatticeBeam"],
  rod: ["Lattice.AddBeam", "Voxels.voxLatticeBeam"],
  tomesh: ["Voxels.mshAsMesh"],
  mesh: ["Voxels.mshAsMesh", "Mesh.Mesh"],
  savestl: ["Mesh.SaveToStlFile"],
  exportstl: ["Mesh.SaveToStlFile"],
  loadstl: ["Mesh.mshFromStlFile"],
  contains: ["Voxels.bIsInside"],
  inside: ["Voxels.bIsInside"],
  normal: ["Voxels.vecSurfaceNormal"],
  raycast: ["Voxels.bRayCastToSurface", "Voxels.vecRayCastToSurface"],
  closestpoint: ["Voxels.vecClosestPointOnSurface", "Voxels.bClosestPointOnSurface"],
  empty: ["Voxels.bIsEmpty"],
  isempty: ["Voxels.bIsEmpty"],
  trim: ["Voxels.Trim", "Voxels.voxTrim"],
  clip: ["Voxels.Trim", "Voxels.voxTrim"],
  signeddistance: ["IImplicit.fSignedDistance"],
  sdf: ["IImplicit.fSignedDistance"],
  implicit: ["Voxels.RenderImplicit", "Voxels.IntersectImplicit"],
  render: ["Voxels.RenderImplicit", "Voxels.RenderLattice", "Voxels.RenderMesh"],
};

/** Finds types and members by name or description, best first. */
export function search(query: string, limit = 10): Hit[] {
  const terms = words(query);
  if (terms.length === 0) return [];
  const hits: Hit[] = [];
  for (const type of reference.types) {
    const typeScore = score(terms, type.name, type.summary ?? "");
    if (typeScore > 0) hits.push({ type, name: type.name, score: typeScore + 1 });
    for (const member of type.members) {
      const memberScore = score(terms, member.name, member.summary ?? "", type.name);
      if (memberScore > 0) hits.push({ type, member, name: `${type.name}.${member.name}`, score: memberScore });
    }
  }
  // Synonyms help when the query uses another library's words.
  for (const target of synonymsFor(query)) {
    for (const hit of findMember(target)) hits.push({ ...hit, score: 6 });
  }
  return uniqueByName(hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))).slice(0, limit);
}

function score(terms: string[], name: string, summary: string, typeName = ""): number {
  const nameWords = words(name);
  const typeWords = words(typeName);
  const summaryWords = new Set(words(summary));
  let total = 0;
  for (const term of terms) {
    if (nameWords.includes(term)) total += 3;
    else if (nameWords.some((word) => word.startsWith(term) && term.length >= 3)) total += 2;
    else if (typeWords.includes(term)) total += 1;
    else if (summaryWords.has(term)) total += 1;
    else return 0; // Every word must appear somewhere.
  }
  if (core(name) === terms.join("")) total += 3;
  return total;
}

/** Keeps the best hit for each name, so overloads appear once. */
function uniqueByName(hits: Hit[]): Hit[] {
  const seen = new Set<string>();
  return hits.filter((hit) => {
    if (seen.has(hit.name)) return false;
    seen.add(hit.name);
    return true;
  });
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/**
 * The closest real names for one that doesn't exist, best first, as Type.Member. Give the type when it's known, as
 * in a compiler error, so its own members come first.
 */
export function suggest(name: string, typeName?: string, limit = 3): string[] {
  const type = typeName ? findType(typeName) : undefined;
  if (typeName && !type) return []; // A type PicoGK doesn't have: guessing across every type would mislead.
  const wanted = core(name);
  const owners = type ? typeAndBases(type).map((owner) => `${owner.name}.`) : [];
  const fromSynonyms = synonymsFor(name).filter((target) => !type || owners.some((owner) => target.startsWith(owner)));
  const candidates: { name: string; distance: number }[] = [];
  const consider = (owner: TypeEntry, penalty: number) => {
    for (const memberName of new Set(owner.members.map((member) => member.name))) {
      const candidate = core(memberName);
      let distance = editDistance(wanted, candidate);
      if (candidate.includes(wanted) || wanted.includes(candidate))
        distance = Math.min(distance, Math.abs(candidate.length - wanted.length) / 2);
      if (distance <= allowedDistance(wanted)) {
        candidates.push({ name: `${owner.name}.${memberName}`, distance: distance + penalty });
      }
    }
  };
  if (type) {
    for (const [depth, owner] of typeAndBases(type).entries()) consider(owner, depth * 0.5);
  } else for (const owner of reference.types) consider(owner, 0);
  const ranked = candidates
    .sort((a, b) => a.distance - b.distance || a.name.length - b.name.length || a.name.localeCompare(b.name))
    .map((candidate) => candidate.name);
  return [...new Set([...fromSynonyms, ...ranked])].slice(0, limit);
}

/** Synonym targets for a name: the whole name first, then its words from the last, so AddCylinder finds cylinder. */
function synonymsFor(name: string): string[] {
  const parts = words(name);
  const keys = [parts.join(""), ...parts.toReversed()];
  return keys.flatMap((key) => synonyms[key] ?? []);
}

/** How many edits still count as a likely typo. Short names get less room, so "Math" doesn't suggest "Mesh". */
function allowedDistance(name: string): number {
  return name.length <= 4 ? 1 : Math.max(2, Math.floor(name.length / 3));
}

/** The closest real type names for one that doesn't exist. */
export function suggestType(name: string, limit = 3): string[] {
  const wanted = name.toLowerCase();
  return reference.types
    .map((type) => ({ name: type.name, distance: editDistance(wanted, type.name.toLowerCase()) }))
    .filter((candidate) => candidate.distance <= allowedDistance(wanted))
    .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((candidate) => candidate.name);
}

export interface CompilerHelp {
  code: string;
  /** What the agent wrote that doesn't exist, or the member it called wrongly. */
  name: string;
  type?: string;
  /** Real names to try instead, as Type.Member or a type name. */
  suggestions: string[];
  /** For a wrong call: the member's real signatures. */
  signatures: string[];
  /**
   * True when the error doesn't name a PicoGK type, so the suggestions are only a likely intention. This happens when
   * a name like Union matches a LINQ method instead of failing outright.
   */
  guess?: boolean;
}

/**
 * Explains a C# compiler error about a PicoGK name, using the reference. Returns undefined for other errors.
 *
 * Takes either a whole line from `dotnet build`, such as "Program.cs(4,3): error CS1061: …", or the code and message
 * separately, as the worker sends them in a Diagnostic. `patina build` uses it for hints under compile errors.
 */
export function explainCompilerError(message: string, code?: string): CompilerHelp | undefined {
  const prefixed = /error (CS\d{4}): (.*)$/s.exec(message);
  const id = prefixed?.[1] ?? code ?? "";
  const text = prefixed?.[2] ?? message;
  switch (id) {
    // 'Voxels' does not contain a definition for 'Union'
    case "CS1061":
    case "CS0117": {
      const [, type = "", name = ""] = /^'([\w.]+)' does not contain a definition for '(\w+)'/.exec(text) ?? [];
      const known = findType(type);
      if (!known || !name) return undefined;
      return { code: id, name, type: known.name, suggestions: suggest(name, known.name), signatures: [] };
    }
    // The type or namespace name 'Latice' could not be found
    case "CS0246": {
      const [, name = ""] = /^The type or namespace name '(\w+)' could not be found/.exec(text) ?? [];
      const suggestions = name ? suggestType(name) : [];
      return suggestions.length > 0 ? { code: id, name, suggestions, signatures: [] } : undefined;
    }
    // A real member called with the wrong arguments: show its real signatures.
    case "CS7036": {
      const [, type = "", name = ""] =
        /^There is no argument given that corresponds to the required parameter '\w+' of '([\w.]+)\.(\w+)\(/.exec(
          text,
        ) ?? [];
      return signaturesFor(id, type ? findMember(`${type}.${name}`) : []);
    }
    case "CS1501": {
      const [, name = ""] = /^No overload for method '(\w+)' takes \d+ arguments/.exec(text) ?? [];
      // The message doesn't name the type, so every PicoGK type with that method is listed, as a guess.
      const hits = name
        ? reference.types.flatMap((t) =>
            t.members.some((m) => m.name === name) ? findMember(`${t.name}.${name}`) : [],
          )
        : [];
      return signaturesFor(id, hits, true);
    }
    // The type arguments for method 'ParallelEnumerable.Union<TSource>(…)' cannot be inferred from the usage.
    // A made-up PicoGK name such as Union can land on a LINQ method of the same name, and fail like this instead.
    case "CS0411": {
      // Only LINQ's own classes: a model's own generic method with the same name is left alone.
      const [, name = ""] =
        /^The type arguments for method '(?:System\.Linq\.)?(?:Enumerable|ParallelEnumerable|Queryable)\.(\w+)</.exec(
          text,
        ) ?? [];
      const suggestions = [...new Set(synonymsFor(name))].slice(0, 3);
      return suggestions.length > 0 ? { code: id, name, suggestions, signatures: [], guess: true } : undefined;
    }
    default:
      return undefined;
  }
}

function signaturesFor(code: string, hits: Hit[], guess = false): CompilerHelp | undefined {
  const first = hits[0];
  if (!first) return undefined;
  return {
    code,
    name: first.member?.name ?? first.name,
    type: first.type.name,
    suggestions: [],
    signatures: hits.map((hit) => `${hit.type.name}: ${hit.member?.signature}`),
    ...(guess ? { guess } : {}),
  };
}

/** Examples that use a member, given as Type.Member. */
export function examplesFor(name: string): ExampleEntry[] {
  return reference.examples.filter((example) => example.uses.includes(name));
}

/** A short plain-text entry for an agent: the signature, what it does, and whether PicoGK documents it. */
export function format(hit: Hit): string {
  const entry = hit.member ?? hit.type;
  const lines = [`${hit.name}: ${hit.member ? `${hit.type.name} ${entry.kind}` : entry.kind}`, `  ${entry.signature}`];
  if (entry.summary) lines.push(`  ${entry.summary}`);
  else lines.push("  Not described in PicoGK's documentation.");
  if (hit.member?.parameters) {
    for (const parameter of hit.member.parameters) {
      if (parameter.summary) lines.push(`  ${parameter.name}: ${parameter.summary}`);
    }
  }
  if (hit.member?.returns) lines.push(`  Returns: ${hit.member.returns}`);
  const examples = hit.member ? examplesFor(hit.name) : [];
  if (examples.length > 0) lines.push(`  Examples: ${examples.map((example) => example.name).join(", ")}`);
  return lines.join("\n");
}
