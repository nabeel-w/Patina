using System.Text.RegularExpressions;
using PicoGK;

namespace Patina.Geometry;

/// <summary>The shapes that a model marked as regions. The file comes from code we don't trust.</summary>
internal static partial class RegionFile
{
    // The same limits as Regions in Patina.Sdk, which a model can get around.
    private const int Most = 100;

    public static IReadOnlyList<(string Name, Voxels Where)> Read(Library library, string path)
    {
        const string Unreadable = "The regions that the model marked can't be read.";
        try
        {
            using var file = new OpenVdbFile(library, path);
            var count = file.nFieldCount();
            if (count is < 1 or > Most)
                throw new PartException($"The model saved {count} regions. A part can have at most {Most}.");
            var regions = new List<(string, Voxels)>();
            var names = new HashSet<string>();
            for (var i = 0; i < count; i++)
            {
                var name = file.strFieldName(i);
                // Not repeated in the message, because it could hold anything.
                if (!Name().IsMatch(name) || !names.Add(name) || file.eFieldType(i) != OpenVdbFile.EFieldType.Voxels)
                    throw new PartException(Unreadable);
                var where = file.voxGet(i);
                if (where.fVoxelSize != library.fVoxelSize)
                    throw new PartException($"The region {name} was saved with {where.fVoxelSize} mm voxels instead of {library.fVoxelSize} mm.");
                regions.Add((name, where));
            }
            return regions;
        }
        catch (Exception error) when (error is not PartException and not OutOfMemoryException)
        {
            throw new PartException(Unreadable, error);
        }
    }

    [GeneratedRegex(@"\A[A-Za-z][A-Za-z0-9_-]{0,63}\z")]
    private static partial Regex Name();
}
