using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>What the building blocks have in common.</summary>
internal static class Solid
{
    /// <summary>Anything thinner may be lost between voxels.</summary>
    public const float LeastVoxelsAcross = 3;

    private const float LeastNamedVoxelMm = 0.05f;

    // How far a region reaches to both sides of its surface. Voxels move that by up to half of one. With 1.5, a face that
    // gyroid walls stand on read 23% too large at 0.5 mm voxels, because the feet of the walls counted too.
    private const float RegionReachVoxels = 0.75f;

    // How far a region stays away from the edges of its face, so that it doesn't include the faces beside it.
    private const float RegionInsetVoxels = 1;

    /// <param name="distance">The distance to the surface in mm, negative inside.</param>
    public static Voxels Render(Library lib, Vector3 min, Vector3 max, Func<Vector3, float> distance)
    {
        // Bounds that cut through solid material can leave holes in the surface.
        var room = new Vector3(3 * lib.fVoxelSize);
        return new Voxels(lib, new Shape(distance), new BBox3(min - room, max + room));
    }

    /// <summary>The place for a region: near a surface, and away from its edges.</summary>
    /// <param name="surface">The distance to the surface, or to a larger one that it is part of.</param>
    /// <param name="edges">The distance to the nearest edge, negative on the face.</param>
    public static Voxels Region(Library lib, Vector3 min, Vector3 max, Func<Vector3, float> surface, Func<Vector3, float> edges)
    {
        var (reach, inset) = (RegionReachVoxels * lib.fVoxelSize, RegionInsetVoxels * lib.fVoxelSize);
        return Render(lib, min, max, p => MathF.Max(MathF.Abs(surface(p)) - reach, edges(p) + inset));
    }

    /// <summary>
    /// The vector with another value along one axis. Use this instead of v[axis] = value, for which .NET 10 can set x whatever
    /// the axis is, without a word, where it knows the vector and the value in advance (#207, dotnet/runtime #140155).
    /// </summary>
    public static Vector3 With(this Vector3 it, int axis, float value) => axis switch
    {
        0 => new(value, it.Y, it.Z),
        1 => new(it.X, value, it.Z),
        2 => new(it.X, it.Y, value),
        _ => throw new ArgumentOutOfRangeException(nameof(axis)),
    };

    public static float Box(Vector3 p, Vector3 half)
    {
        var q = Vector3.Abs(p) - half;
        return Vector3.Max(q, Vector3.Zero).Length() + MathF.Min(MathF.Max(q.X, MathF.Max(q.Y, q.Z)), 0);
    }

    /// <summary>One face of a box.</summary>
    /// <param name="block">Its name in an error message, such as "a plate".</param>
    /// <param name="edges">The distance to the nearest edge of the face, if it isn't a rectangle.</param>
    public static Voxels Face(Library lib, string block, Vector3 min, Vector3 max, Vector3 direction, Func<Vector3, float>? edges = null)
    {
        ArgumentNullException.ThrowIfNull(lib);
        var axis = direction.X != 0 ? 0 : direction.Y != 0 ? 1 : 2;
        var parts = (direction.X != 0 ? 1 : 0) + (direction.Y != 0 ? 1 : 0) + (direction.Z != 0 ? 1 : 0);
        Need(IsFinite(direction) && parts == 1,
            $"The face of {block} is given by the direction it looks in, along one axis, such as Vector3.UnitZ for the top or -Vector3.UnitZ for the bottom.");
        var (centre, half) = ((min + max) / 2, (max - min) / 2);
        var level = direction[axis] > 0 ? max[axis] : min[axis];
        // Only a slab around the face. The whole box of a 100 mm block took 1 s and hundreds of MB for each face.
        (min, max) = (min.With(axis, level), max.With(axis, level));
        return Region(lib, min, max, p => p[axis] - level, edges ?? (p =>
        {
            var q = (Vector3.Abs(p - centre) - half).With(axis, float.NegativeInfinity);
            return MathF.Max(q.X, MathF.Max(q.Y, q.Z));
        }));
    }

    public static void Need(bool isMet, string advice)
    {
        if (!isMet)
            throw new ArgumentException(advice);
    }

    /// <param name="what">Such as "A plate".</param>
    public static void NeedThickness(Library lib, float mm, string what)
    {
        var least = LeastVoxelsAcross * lib.fVoxelSize;
        // Sizes are often worked out, so 1.5 can arrive as 1.4999999.
        Need(mm >= least * 0.9999f, $"{what} needs to be at least {least:0.##} mm across with {lib.fVoxelSize:0.###} mm voxels, not {mm:0.##} mm. Make it larger{OrVoxelsFor(mm)}.");
    }

    /// <summary>
    /// The largest voxels with which something this thin can be built, as the end of an error message (#286). Empty for what is so
    /// thin that voxels to match would need far too much memory.
    /// </summary>
    public static string OrVoxelsFor(float mm)
    {
        // The small number is for 0.6 / 3, which is a little less than 0.2.
        var voxels = MathF.Floor((mm * 100 / LeastVoxelsAcross) + 1e-4f) / 100;
        return voxels >= LeastNamedVoxelMm ? $", or use voxels of {voxels:0.##} mm or smaller" : "";
    }

    public static bool IsFinite(Vector3 it) => float.IsFinite(it.X) && float.IsFinite(it.Y) && float.IsFinite(it.Z);

    /// <summary>The direction, with a length of 1.</summary>
    public static Vector3 Direction(Vector3 it, string what)
    {
        var length = it.Length();
        Need(float.IsFinite(length) && length > 0, $"{what} needs a direction, such as Vector3.UnitZ.");
        return it / length;
    }

    public static bool AreSquare(Vector3 a, Vector3 b) => MathF.Abs(Vector3.Dot(Vector3.Normalize(a), Vector3.Normalize(b))) < 1e-3f;

    /// <summary>The box around some points, larger by a distance on every side.</summary>
    public static (Vector3 Min, Vector3 Max) Around(float room, params ReadOnlySpan<Vector3> points)
    {
        var (min, max) = (new Vector3(float.PositiveInfinity), new Vector3(float.NegativeInfinity));
        foreach (var it in points)
            (min, max) = (Vector3.Min(min, it), Vector3.Max(max, it));
        return (min - new Vector3(room), max + new Vector3(room));
    }

    private sealed class Shape(Func<Vector3, float> distance) : IImplicit
    {
        public float fSignedDistance(in Vector3 p) => distance(p);
    }
}
