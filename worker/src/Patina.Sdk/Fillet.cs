using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// Rounds the inside edge between two faces that are square to each other, which spreads the stress there. The radius needs at
/// least 3 voxels. Its top is level under a ceiling, so it doesn't make an overhang printable. Use a <see cref="Rib"/> or a
/// straight slope for that.
/// </summary>
/// <param name="start">Where the edge between the two faces starts, in mm.</param>
/// <param name="edge">From there to its end, in mm, such as new(0, 40, 0).</param>
/// <param name="first">The direction from the edge along one face. Any length.</param>
/// <param name="second">The direction from the edge along the other face. Any length.</param>
/// <param name="radius">In mm.</param>
public sealed class Fillet(Vector3 start, Vector3 edge, Vector3 first, Vector3 second, float radius)
{
    /// <summary>How far the fillet also goes into both faces, in mm, so that they join. Less than the thickness of either.</summary>
    public float Root { get; init; } = 1;

    public Voxels Build(Library lib)
    {
        var place = EnsureValid(lib);
        var length = edge.Length();
        var (min, max) = place.Around(new(-Root, -Root, 0), new(radius, radius, length));
        return Solid.Render(lib, min, max, p =>
        {
            var q = place.Place(p);
            var outside = MathF.Max(MathF.Max(-Root - q.X, -Root - q.Y), MathF.Max(q.X - radius, q.Y - radius));
            return MathF.Max(MathF.Max(outside, Round(q)), MathF.Max(-q.Z, q.Z - length));
        });
    }

    /// <summary>The rounded face, to mark as a region.</summary>
    public Voxels Curve(Library lib)
    {
        var place = EnsureValid(lib);
        var length = edge.Length();
        var (min, max) = place.Around(Vector3.Zero, new(radius, radius, length));
        return Solid.Region(lib, min, max, p => Round(place.Place(p)), p =>
        {
            var q = place.Place(p);
            // Not cut back from the two faces, because the curve runs into them so slowly that a third of it would be lost.
            return MathF.Max(MathF.Max(q.X, q.Y) - radius, MathF.Max(-q.Z, q.Z - length));
        });
    }

    /// <summary>Solid is outside the circle.</summary>
    private float Round(Vector3 q) => radius - new Vector2(q.X - radius, q.Y - radius).Length();

    private Corner EnsureValid(Library lib)
    {
        ArgumentNullException.ThrowIfNull(lib);
        var z = Solid.Direction(edge, "The edge of a fillet");
        var (x, y) = (Solid.Direction(first, "The first side of a fillet"), Solid.Direction(second, "The second side of a fillet"));
        Solid.Need(Solid.IsFinite(start) && Root >= 0 && float.IsFinite(Root), "A fillet needs a start, and a root of 0 mm or more.");
        Solid.Need(Solid.AreSquare(x, y) && Solid.AreSquare(x, z) && Solid.AreSquare(y, z),
            "The edge and the two sides of a fillet must all be square to each other, such as an edge of new(0, 40, 0) with Vector3.UnitX and Vector3.UnitZ.");
        Solid.NeedThickness(lib, radius, "The radius of a fillet");
        Solid.NeedThickness(lib, edge.Length(), "The length of a fillet");
        return new Corner(start, x, y, z);
    }
}
