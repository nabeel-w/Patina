using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// A triangular support in the inside corner between two faces that are square to each other, such as a shelf and its wall
/// plate. The thickness and both sides need at least 3 voxels.
/// </summary>
/// <param name="corner">Where the two faces meet, in the middle of the rib's thickness, in mm.</param>
/// <param name="first">From the corner along one face to the end of the rib, in mm, such as new(30, 0, 0).</param>
/// <param name="second">From the corner along the other face to the end of the rib, in mm, such as new(0, 0, 30).</param>
/// <param name="thickness">In mm.</param>
public sealed class Rib(Vector3 corner, Vector3 first, Vector3 second, float thickness)
{
    /// <summary>How far the rib also goes into both faces, in mm, so that they join. Less than the thickness of either.</summary>
    public float Root { get; init; } = 1;

    public Voxels Build(Library lib)
    {
        var place = EnsureValid(lib);
        var (a, b) = (first.Length(), second.Length());
        var (min, max) = place.Around(new(-Root, -Root, -thickness / 2), new(a, b, thickness / 2));
        return Solid.Render(lib, min, max, p =>
        {
            var q = place.Place(p);
            var outside = MathF.Max(MathF.Max(-Root - q.X, -Root - q.Y), MathF.Max(q.X - a, q.Y - b));
            return MathF.Max(MathF.Max(outside, Slope(q, a, b)), MathF.Abs(q.Z) - (thickness / 2));
        });
    }

    /// <summary>The sloping face, to mark as a region.</summary>
    public Voxels Edge(Library lib)
    {
        var place = EnsureValid(lib);
        var (a, b) = (first.Length(), second.Length());
        var (min, max) = place.Around(new(0, 0, -thickness / 2), new(a, b, thickness / 2));
        return Solid.Region(lib, min, max, p => Slope(place.Place(p), a, b), p =>
        {
            var q = place.Place(p);
            return MathF.Max(MathF.Max(-q.X, -q.Y), MathF.Abs(q.Z) - (thickness / 2));
        });
    }

    private static float Slope(Vector3 q, float a, float b) => ((q.X * b) + (q.Y * a) - (a * b)) / MathF.Sqrt((a * a) + (b * b));

    private Corner EnsureValid(Library lib)
    {
        ArgumentNullException.ThrowIfNull(lib);
        var (x, y) = (Solid.Direction(first, "The first side of a rib"), Solid.Direction(second, "The second side of a rib"));
        Solid.Need(Solid.IsFinite(corner) && Root >= 0 && float.IsFinite(Root), "A rib needs a corner, and a root of 0 mm or more.");
        Solid.Need(Solid.AreSquare(x, y), "The two sides of a rib must be square to each other, such as new(30, 0, 0) and new(0, 0, 30).");
        Solid.NeedThickness(lib, thickness, "A rib");
        Solid.NeedThickness(lib, MathF.Min(first.Length(), second.Length()), "Each side of a rib");
        return new Corner(corner, x, y, Vector3.Cross(x, y));
    }
}
