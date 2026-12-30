using System.Text.RegularExpressions;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// The spaces inside a part where fluids flow, such as "hot" and "cold", and the openings through which they enter and leave.
/// The solid needs no name: it is what <see cref="IDesign.Build"/> returns. Two fluids can't share space, and neither can a
/// fluid and the solid.
/// </summary>
public sealed partial class Fluids
{
    /// <summary>The most fluids a part can have. A heat exchanger has two or three, and each one is compared with every other.</summary>
    public const int Most = 8;

    /// <summary>The most openings. That is an inlet and an outlet for every fluid, twice over.</summary>
    public const int MostOpenings = 32;

    private readonly Dictionary<string, Voxels> _spaces = [];
    private readonly Dictionary<string, (string Fluid, Voxels Where)> _openings = [];

    /// <summary>
    /// Says where a fluid flows: the whole inside of its channels. Give the shape that you cut out of the part, ended where the
    /// channel leaves the part. Call it again with the same name to add to it.
    /// </summary>
    /// <param name="fluid">Letters, digits, "_" and "-", starting with a letter, such as hot or coolant. At most 64.</param>
    /// <param name="space">Fits its channels to within a voxel. It is copied, so it can be changed afterwards.</param>
    public void Fill(string fluid, Voxels space)
    {
        ArgumentNullException.ThrowIfNull(space);
        Check(fluid, "a fluid", "hot");
        if (_spaces.TryGetValue(fluid, out var filled))
            filled.BoolAdd(space);
        else if (_spaces.Count == Most)
            throw new ArgumentException($"A part can have at most {Most} fluids. Give channels that carry the same fluid the same name.");
        else
            _spaces[fluid] = space.voxDuplicate();
    }

    /// <summary>
    /// Marks an opening through which a fluid enters or leaves the part. Call it again with the same name to add to it, such as
    /// for a row of small channels that are fed together.
    /// </summary>
    /// <param name="opening">Letters, digits, "_" and "-", starting with a letter, such as hot_in. At most 64.</param>
    /// <param name="fluid">The name that <see cref="Fill"/> is given.</param>
    /// <param name="where">
    /// A shape across the mouth of the channel, at least 2 voxels thick, that reaches into the fluid's space and into no other
    /// fluid's. If other channels are close, intersect it with the fluid's own space. It is copied, so it can be changed afterwards.
    /// </param>
    public void Open(string opening, string fluid, Voxels where)
    {
        ArgumentNullException.ThrowIfNull(where);
        Check(opening, "an opening", "hot_in");
        Check(fluid, "a fluid", "hot");
        if (_openings.TryGetValue(opening, out var marked))
        {
            if (marked.Fluid != fluid)
                throw new ArgumentException($"The opening {opening} is for the fluid {marked.Fluid}, so it can't be for {fluid} too. Give each fluid openings of its own.");
            marked.Where.BoolAdd(where);
        }
        else if (_openings.Count == MostOpenings)
            throw new ArgumentException($"A part can have at most {MostOpenings} openings. Give openings that are fed together the same name.");
        else
            _openings[opening] = (fluid, where.voxDuplicate());
    }

    /// <summary>Writes every space and opening to one file. Writes nothing if there are none.</summary>
    internal void Save(Library lib, string path)
    {
        if (_spaces.Count + _openings.Count == 0)
            return;
        using var file = new OpenVdbFile(lib);
        foreach (var (name, space) in _spaces)
            Add(space, $"fluid {name}", $"The space of the fluid {name}");
        foreach (var (name, (fluid, where)) in _openings)
        {
            if (!_spaces.ContainsKey(fluid))
                throw new InvalidOperationException($"The opening {name} is for the fluid {fluid}, which has no space. Say where it flows with Fluids.Fill(\"{fluid}\", ...).");
            Add(where, $"opening {fluid} {name}", $"The opening {name}");
        }
        file.SaveToFile(path);

        void Add(Voxels shape, string field, string what)
        {
            if (shape.fVoxelSize != lib.fVoxelSize)
                throw new InvalidOperationException($"{what} must use the Library that Build is given, not another one.");
            file.nAdd(shape, field);
        }
    }

    private static void Check(string name, string what, string example)
    {
        ArgumentNullException.ThrowIfNull(name);
        if (!Name().IsMatch(name))
            throw new ArgumentException($"\"{name}\" can't be the name of {what}. Use up to 64 letters, digits, \"_\" and \"-\", starting with a letter, such as {example}.");
    }

    // The same as for a region. $ would allow a line break at the end.
    [GeneratedRegex(@"\A[A-Za-z][A-Za-z0-9_-]{0,63}\z")]
    private static partial Regex Name();
}
