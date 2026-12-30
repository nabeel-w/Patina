using System.Text.RegularExpressions;
using PicoGK;

namespace Patina.Geometry;

/// <summary>The shapes that a model marked as fluids and their openings. The file comes from code we don't trust.</summary>
internal static partial class FluidFile
{
    // The same limits as Fluids in Patina.Sdk, which a model can get around.
    private const int Most = 8, MostOpenings = 32;

    private const string Unreadable = "The fluids that the model marked can't be read.";

    public sealed record Opening(string Name, string Fluid, Voxels Where);

    /// <summary>In the order of their names, because the file doesn't keep the model's.</summary>
    public static (IReadOnlyList<(string Name, Voxels Space)> Fluids, IReadOnlyList<Opening> Openings) Read(Library library, string path)
    {
        try
        {
            using var file = new OpenVdbFile(library, path);
            var count = file.nFieldCount();
            if (count is < 1 or > Most + MostOpenings)
                throw TooMany();
            // Every name is checked before any shape is opened.
            var fields = Enumerable.Range(0, count).Select(i => (Index: i, Match: FieldName().Match(file.strFieldName(i)))).ToList();
            // Not repeated in the message, because it could hold anything.
            if (fields.Any(it => !it.Match.Success || file.eFieldType(it.Index) != OpenVdbFile.EFieldType.Voxels))
                throw new PartException(Unreadable);
            var spaces = fields.Where(it => it.Match.Groups["space"].Success).Select(it => (Name: it.Match.Groups["space"].Value, it.Index))
                .OrderBy(it => it.Name, StringComparer.Ordinal).ToList();
            var openings = fields.Where(it => it.Match.Groups["opening"].Success)
                .Select(it => (Name: it.Match.Groups["opening"].Value, Fluid: it.Match.Groups["of"].Value, it.Index))
                .OrderBy(it => it.Name, StringComparer.Ordinal).ToList();
            if (spaces.Count > Most || openings.Count > MostOpenings)
                throw TooMany();
            if (spaces.DistinctBy(it => it.Name).Count() != spaces.Count || openings.DistinctBy(it => it.Name).Count() != openings.Count
                || openings.Any(it => !spaces.Any(space => space.Name == it.Fluid)))
            {
                throw new PartException(Unreadable);
            }
            return (
                [.. spaces.Select(it => (it.Name, Shape(it.Index, $"fluid {it.Name}")))],
                [.. openings.Select(it => new Opening(it.Name, it.Fluid, Shape(it.Index, $"opening {it.Name}")))]);

            Voxels Shape(int index, string what)
            {
                var shape = file.voxGet(index);
                // PicoGK opens a file of any voxel size, and keeps the size it was saved with.
                return shape.fVoxelSize == library.fVoxelSize ? shape
                    : throw new PartException($"The {what} was saved with {shape.fVoxelSize} mm voxels instead of {library.fVoxelSize} mm.");
            }
        }
        catch (Exception error) when (error is not PartException and not OutOfMemoryException)
        {
            throw new PartException(Unreadable, error);
        }
    }

    private static PartException TooMany() =>
        new($"The model saved too many fluids or openings. A part can have at most {Most} fluids and {MostOpenings} openings.");

    // As Fluids.Save writes them. A name has no spaces, so nothing can be read in two ways.
    [GeneratedRegex(@"\A(fluid (?<space>[A-Za-z][A-Za-z0-9_-]{0,63})|opening (?<of>[A-Za-z][A-Za-z0-9_-]{0,63}) (?<opening>[A-Za-z][A-Za-z0-9_-]{0,63}))\z")]
    private static partial Regex FieldName();
}
