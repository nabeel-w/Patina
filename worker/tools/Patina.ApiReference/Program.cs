// Writes packages/reference/picogk.json from the PicoGK assembly the worker uses and its PicoGK.xml.
// Usage, from the repository root: patina-api-reference [--check]
// --check writes nothing, and fails if the committed file is out of date.
// The package's generate script runs this, then formats the file with Biome.
using Patina.ApiReference;

var check = args.Contains("--check");
var root = Directory.GetCurrentDirectory();
var assembly = Generator.PicoGK;
var reference = Generator.Build(assembly, Generator.DocumentationPathFor(assembly), Path.Combine(root, Generator.ExamplesPath));
var output = Path.Combine(root, Generator.OutputPath);

if (check)
{
    if (!File.Exists(output) || !Generator.IsSame(reference, File.ReadAllText(output)))
    {
        Console.Error.WriteLine($"{Generator.OutputPath} is out of date. Run \"bun run --cwd packages/reference generate\" and commit the result.");
        return 1;
    }
    Console.WriteLine($"{Generator.OutputPath} is up to date.");
    return 0;
}

File.WriteAllText(output, Generator.ToJson(reference));
var counts = reference.Counts;
Console.WriteLine(
    $"Wrote {Generator.OutputPath}: PicoGK {reference.Version}, {counts.Types} types, {counts.Members} members " +
    $"({counts.Undocumented} without documentation), {reference.Examples.Count} examples.");
return 0;
