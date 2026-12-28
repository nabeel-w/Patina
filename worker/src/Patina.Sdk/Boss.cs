using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>A round post that stands on a part, with an optional hole down its middle. Its wall needs at least 3 voxels.</summary>
/// <param name="foot">Centre of the post where it leaves the part, in mm.</param>
/// <param name="axis">The direction it stands in. Any length.</param>
/// <param name="diameter">In mm.</param>
/// <param name="height">From the foot to the end, in mm.</param>
public sealed class Boss(Vector3 foot, Vector3 axis, float diameter, float height)
{
    /// <summary>
    /// Diameter of the hole, in mm, of at least 3 voxels. 0 for none. It ends at the foot. For a hole through the part as well, subtract a
    /// <see cref="BoltHole"/> after joining the two.
    /// </summary>
    public float Hole { get; init; }

    /// <summary>How far the post also goes into the part, in mm, so that the two join. Less than the part's thickness.</summary>
    public float Root { get; init; } = 1;

    public Voxels Build(Library lib)
    {
        var along = EnsureValid(lib);
        var (min, max) = Around(along);
        return Solid.Render(lib, min, max, p =>
        {
            var (away, at) = Place(p, along);
            var post = MathF.Max(away - (diameter / 2), MathF.Max(-Root - at, at - height));
            return Hole > 0 ? MathF.Max(post, MathF.Min((Hole / 2) - away, at)) : post;
        });
    }

    /// <summary>The flat end, to mark as a region. A ring if there is a hole.</summary>
    public Voxels End(Library lib)
    {
        var along = EnsureValid(lib);
        var (min, max) = Around(along);
        return Solid.Region(lib, min, max, p => Place(p, along).At - height, p =>
        {
            var away = Place(p, along).Away;
            return MathF.Max(away - (diameter / 2), Hole > 0 ? (Hole / 2) - away : float.NegativeInfinity);
        });
    }

    /// <summary>The round outside, to mark as a region.</summary>
    public Voxels Side(Library lib)
    {
        var along = EnsureValid(lib);
        var (min, max) = Around(along);
        return Solid.Region(lib, min, max, p => Place(p, along).Away - (diameter / 2), p =>
        {
            var at = Place(p, along).At;
            return MathF.Max(-at, at - height);
        });
    }

    private (float Away, float At) Place(Vector3 p, Vector3 along)
    {
        var from = p - foot;
        var at = Vector3.Dot(from, along);
        return ((from - (along * at)).Length(), at);
    }

    private (Vector3 Min, Vector3 Max) Around(Vector3 along) => Solid.Around(diameter / 2, foot - (along * Root), foot + (along * height));

    private Vector3 EnsureValid(Library lib)
    {
        ArgumentNullException.ThrowIfNull(lib);
        var along = Solid.Direction(axis, "A boss");
        Solid.Need(Solid.IsFinite(foot) && float.IsFinite(diameter) && float.IsFinite(height) && height > 0 && Hole >= 0 && Root >= 0 && float.IsFinite(Root),
            "A boss needs a foot, a diameter and height above 0 mm, and a hole and root of 0 mm or more.");
        Solid.NeedThickness(lib, Hole > 0 ? (diameter - Hole) / 2 : diameter, Hole > 0 ? "The wall of a boss" : "A boss");
        if (Hole > 0)
            Solid.NeedThickness(lib, Hole, "The hole in a boss");
        Solid.NeedThickness(lib, height, "The height of a boss");
        return along;
    }
}
