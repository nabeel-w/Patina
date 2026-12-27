import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  examplesFor,
  explainCompilerError,
  findMember,
  findType,
  format,
  reference,
  search,
  suggest,
  suggestType,
  synonyms,
  words,
} from "./index.ts";

const root = join(import.meta.dir, "..", "..", "..");

describe("the committed reference", () => {
  test("is for the PicoGK version models are compiled against", async () => {
    const project = await readFile(join(root, "worker/src/Patina.Sdk/Patina.Sdk.csproj"), "utf8");
    const pinned = /Include="PicoGK" Version="\[([\d.]+)\]"/.exec(project)?.[1];
    expect(reference.package).toBe("PicoGK");
    expect(reference.version).toBe(pinned ?? "missing");
  });

  test("holds the examples exactly as they are on disk", async () => {
    // The C# tests check the whole file against the assembly. This catches an edited example without .NET.
    const folder = join(root, "packages/reference/examples");
    const files = (await readdir(folder)).filter((name) => name.endsWith(".cs")).sort();
    expect(reference.examples.map((example) => `${example.name}.cs`)).toEqual(files);
    for (const example of reference.examples) {
      const code = (await readFile(join(folder, `${example.name}.cs`), "utf8")).replaceAll("\r\n", "\n");
      expect(example.code).toBe(code);
    }
  });

  test("includes members that PicoGK's own documentation leaves out", () => {
    expect(findType("Voxels")?.documented).toBe(false);
    expect(reference.counts.undocumented).toBeGreaterThan(100);
    expect(reference.counts.members).toBe(reference.types.reduce((sum, type) => sum + type.members.length, 0));
  });

  test("every synonym points to a real member", () => {
    for (const [word, targets] of Object.entries(synonyms)) {
      for (const target of targets) {
        expect(findMember(target).length, `${word} → ${target}`).toBeGreaterThan(0);
      }
    }
  });

  test("every example's members exist", () => {
    for (const example of reference.examples) {
      for (const name of example.uses)
        expect(findMember(name).length, `${example.name} uses ${name}`).toBeGreaterThan(0);
    }
  });
});

describe("lookup", () => {
  test("types by short or full name", () => {
    expect(findType("Voxels")?.fullName).toBe("PicoGK.Voxels");
    expect(findType("PicoGK.Shapes.Circle")?.name).toBe("Circle");
    expect(findType("Viewer.Camera")?.fullName).toBe("PicoGK.Viewer.Camera");
    expect(findType("Box")).toBeUndefined();
  });

  test("members return every overload", () => {
    const overloads = findMember("Voxels.voxSphere").map((hit) => hit.member?.signature);
    expect(overloads).toEqual([
      "static Voxels voxSphere(Library libSet, Vector3 vecCenter, float fRadius)",
      "static Voxels voxSphere(Vector3 vecCenter, float fRadius)",
    ]);
    expect(findMember("Voxels.Union")).toEqual([]);
    expect(findMember("Voxels")).toEqual([]);
  });
});

describe("search", () => {
  test("splits PicoGK names into words", () => {
    expect(words("voxBoolAdd")).toEqual(["bool", "add"]);
    expect(words("fSignedDistance")).toEqual(["signed", "distance"]);
    expect(words("SaveToStlFile")).toEqual(["save", "to", "stl", "file"]);
    expect(words("bIsInside")).toEqual(["is", "inside"]);
  });

  test.each([
    ["offset", "Voxels.Offset"],
    ["boolean union", "Voxels.BoolAdd"],
    ["union", "Voxels.BoolAdd"],
    ["volume", "Voxels.CalculateProperties"],
    ["surface normal", "Voxels.vecSurfaceNormal"],
    ["save stl", "Mesh.SaveToStlFile"],
    ["signed distance", "IImplicit.fSignedDistance"],
    ["fillet", "Voxels.Fillet"],
    ["voxel size", "Library.fVoxelSize"],
  ])("%s finds %s first", (query, expected) => {
    expect(search(query)[0]?.name).toBe(expected);
  });

  test("lists each name once, however many overloads", () => {
    const names = search("sphere", 50).map((hit) => hit.name);
    expect(new Set(names).size).toBe(names.length);
  });

  test("a query with nothing to match finds nothing", () => {
    expect(search("")).toEqual([]);
    expect(search("zebra crossing")).toEqual([]);
  });

  test("respects the limit", () => {
    expect(search("voxels", 3)).toHaveLength(3);
  });
});

describe("suggestions for names that don't exist", () => {
  test.each([
    ["Union", "Voxels", "Voxels.BoolAdd"],
    ["Subtract", "Voxels", "Voxels.BoolSubtract"],
    ["Offest", "Voxels", "Voxels.Offset"],
    ["CalcProperties", "Voxels", "Voxels.CalculateProperties"],
    ["Smooth", "Voxels", "Voxels.Smoothen"],
    ["voxBox", "Voxels", "Voxels.Voxels"],
    ["AddCylinder", "Lattice", "Lattice.AddBeam"],
    ["SaveStl", "Mesh", "Mesh.SaveToStlFile"],
    ["GetVolume", undefined, "Voxels.CalculateProperties"],
  ])("%s on %s suggests %s", (name, type, expected) => {
    expect(suggest(name, type)[0]).toBe(expected);
  });

  test("stays within the named type", () => {
    for (const name of suggest("Union", "Lattice")) expect(name.startsWith("Lattice.")).toBe(true);
  });

  test("gives nothing rather than a wild guess", () => {
    expect(suggest("Teleport", "Voxels")).toEqual([]);
  });

  test("type names", () => {
    expect(suggestType("Latice")).toEqual(["Lattice"]);
    expect(suggestType("Voxel")).toContain("Voxels");
    expect(suggestType("Spaceship")).toEqual([]);
  });
});

// Messages captured from `dotnet build` with the .NET 10.0.116 SDK, compiling code against PicoGK 2.4.1.
describe("compiler errors", () => {
  test("CS1061: an instance member that doesn't exist", () => {
    const help = explainCompilerError(
      "/tmp/probe/Program.cs(4,3): error CS1061: 'Voxels' does not contain a definition for 'Union' and no accessible extension method 'Union' accepting a first argument of type 'Voxels' could be found (are you missing a using directive or an assembly reference?)",
    );
    expect(help).toEqual({
      code: "CS1061",
      name: "Union",
      type: "Voxels",
      suggestions: ["Voxels.BoolAdd", "Voxels.voxBoolAdd", "Voxels.voxCombine"],
      signatures: [],
    });
  });

  test("CS0117: a static member that doesn't exist", () => {
    const help = explainCompilerError(
      "/tmp/probe/Program.cs(5,16): error CS0117: 'Voxels' does not contain a definition for 'voxBox'",
    );
    expect(help?.code).toBe("CS0117");
    expect(help?.suggestions[0]).toBe("Voxels.Voxels");
  });

  test("CS0246: a type that doesn't exist", () => {
    const help = explainCompilerError(
      "/tmp/probe/Program.cs(6,13): error CS0246: The type or namespace name 'Latice' could not be found (are you missing a using directive or an assembly reference?)",
    );
    expect(help).toEqual({ code: "CS0246", name: "Latice", suggestions: ["Lattice"], signatures: [] });
  });

  test("CS7036: a real member called with missing arguments shows its signatures", () => {
    const help = explainCompilerError(
      "/tmp/probe/Program.cs(7,3): error CS7036: There is no argument given that corresponds to the required parameter 'oBBox' of 'Voxels.CalculateProperties(out float, out BBox3)'",
    );
    expect(help?.signatures).toEqual(["Voxels: void CalculateProperties(out float fVolumeCubicMM, out BBox3 oBBox)"]);
  });

  test("CS1501: too many or too few arguments", () => {
    const help = explainCompilerError(
      "Program.cs(3,1): error CS1501: No overload for method 'voxShell' takes 4 arguments",
    );
    expect(help?.signatures).toHaveLength(2);
  });

  test("errors about other libraries, or other kinds of error, are left alone", () => {
    expect(explainCompilerError("error CS1061: 'List<int>' does not contain a definition for 'Foo'")).toBeUndefined();
    expect(explainCompilerError("error CS1002: ; expected")).toBeUndefined();
    expect(
      explainCompilerError("error CS0246: The type or namespace name 'Zzzzzz' could not be found"),
    ).toBeUndefined();
  });
});

describe("formatting for an agent", () => {
  test("a documented member with its examples", () => {
    const text = format(findMember("Voxels.voxOffset")[0] as NonNullable<ReturnType<typeof findMember>[0]>);
    expect(text).toContain("Voxels voxOffset(float fDistMM)");
    expect(text).toContain("fDistMM: ");
    expect(text).toContain("Examples: ShellAndOffset");
  });

  test("an undocumented member says so", () => {
    const hit = findMember("Library.oLibrary")[0];
    expect(hit?.member?.documented).toBe(false);
    expect(format(hit as NonNullable<typeof hit>)).toContain("Not described in PicoGK's documentation.");
  });

  test("examples are found by member", () => {
    expect(examplesFor("Voxels.voxSphere").length).toBeGreaterThan(1);
    expect(examplesFor("Voxels.Union")).toEqual([]);
  });
});

describe("review follow-ups", () => {
  test("compiler messages as the worker sends them, with the code separate", () => {
    const help = explainCompilerError(
      "'Voxels' does not contain a definition for 'Union' and no accessible extension method 'Union' accepting a first argument of type 'Voxels' could be found (are you missing a using directive or an assembly reference?)",
      "CS1061",
    );
    expect(help?.suggestions[0]).toBe("Voxels.BoolAdd");
    expect(
      explainCompilerError("The type or namespace name 'Latice' could not be found", "CS0246")?.suggestions,
    ).toEqual(["Lattice"]);
    expect(explainCompilerError("'Voxels' does not contain a definition for 'Union'")).toBeUndefined();
  });

  test("an unknown type gives no guesses", () => {
    expect(suggest("Foo", "Nope")).toEqual([]);
  });

  test("short names need a close match", () => {
    expect(suggestType("Math")).toEqual([]);
    expect(suggestType("Mesh")).toEqual(["Mesh"]);
  });

  test("inherited members are found through the base class", () => {
    const derived = reference.types.find((type) => type.baseType && findType(type.baseType));
    expect(derived).toBeDefined();
    const base = findType(derived?.baseType ?? "") as NonNullable<ReturnType<typeof findType>>;
    const inherited = base.members.find((member) => !derived?.members.some((own) => own.name === member.name));
    expect(inherited).toBeDefined();
    const hits = findMember(`${derived?.name}.${inherited?.name}`);
    expect(hits[0]?.type.name).toBe(base.name);
  });

  test("abstract classes say so, so an agent doesn't try to create one", () => {
    expect(reference.types.filter((type) => type.kind === "abstract class").length).toBeGreaterThan(0);
  });
});

// Captured from `patina build` on a model that called part.Union(web), .NET 10.0.116 SDK.
test("CS0411: a made-up name that lands on a LINQ method is a guess", () => {
  const help = explainCompilerError(
    "The type arguments for method 'ParallelEnumerable.Union<TSource>(ParallelQuery<TSource>, IEnumerable<TSource>)' cannot be inferred from the usage. Try specifying the type arguments explicitly.",
    "CS0411",
  );
  expect(help).toEqual({
    code: "CS0411",
    name: "Union",
    suggestions: ["Voxels.BoolAdd", "Voxels.voxBoolAdd", "Voxels.voxCombine"],
    signatures: [],
    guess: true,
  });
  expect(
    explainCompilerError(
      "The type arguments for method 'Enumerable.Select<TSource, TResult>(…)' cannot be inferred from the usage.",
      "CS0411",
    ),
  ).toBeUndefined();
});
