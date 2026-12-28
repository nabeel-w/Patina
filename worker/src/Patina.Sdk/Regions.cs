using System.Text.RegularExpressions;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// Named places on a part, such as "bolt_holes" or "load_face", which requirements.yaml refers to. A region is the part's
/// surface inside the shape that is marked, so it follows the model when its parameters change.
/// </summary>
public sealed partial class Regions
{
    /// <summary>The most regions a part can have.</summary>
    public const int Most = 100;

    private readonly Dictionary<string, Voxels> _marked = [];

    /// <summary>
    /// Marks the part's surface inside a shape. Building blocks give shapes that fit their own faces and holes, such as
    /// <see cref="BoltHole.Wall"/>. Mark the same name again to add to it. A region with nothing of the part's surface in it
    /// is an error.
    /// </summary>
    /// <param name="name">Letters, digits, "_" and "-", starting with a letter. At most 64.</param>
    /// <param name="where">Has to reach a little to both sides of the surface. It is copied, so it can be changed afterwards.</param>
    public void Mark(string name, Voxels where)
    {
        ArgumentNullException.ThrowIfNull(name);
        ArgumentNullException.ThrowIfNull(where);
        if (!Name().IsMatch(name))
            throw new ArgumentException($"\"{name}\" can't be the name of a region. Use up to 64 letters, digits, \"_\" and \"-\", starting with a letter, such as bolt_holes.");
        if (_marked.TryGetValue(name, out var marked))
            marked.BoolAdd(where);
        else if (_marked.Count == Most)
            throw new ArgumentException($"A part can have at most {Most} regions. Give places that belong together the same name.");
        else
            _marked[name] = where.voxDuplicate();
    }

    /// <summary>Writes every region to one file. Writes nothing if there are none.</summary>
    internal void Save(Library lib, string path)
    {
        if (_marked.Count == 0)
            return;
        using var file = new OpenVdbFile(lib);
        foreach (var (name, where) in _marked)
        {
            if (where.fVoxelSize != lib.fVoxelSize)
                throw new InvalidOperationException($"The region {name} must use the Library that Build is given, not another one.");
            file.nAdd(where, name);
        }
        file.SaveToFile(path);
    }

    // The same as in requirements.yaml, except for the length. $ would allow a line break at the end.
    [GeneratedRegex(@"\A[A-Za-z][A-Za-z0-9_-]{0,63}\z")]
    private static partial Regex Name();
}
