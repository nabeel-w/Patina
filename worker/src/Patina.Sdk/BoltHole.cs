using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// A round hole that goes right through, to subtract from a part with BoolSubtract. It reaches two voxels past both ends, so
/// that no skin is left over them. That is enough for faces square to the hole. For others, set <see cref="Past"/>. The diameter needs at least 3 voxels, and 8 for the through_holes check.
/// </summary>
/// <param name="start">Centre of the hole where it enters the part, in mm.</param>
/// <param name="axis">The direction it goes in. Any length.</param>
/// <param name="diameter">In mm. Leave room for the bolt.</param>
/// <param name="length">Thickness of the part along the hole, in mm.</param>
public sealed class BoltHole(Vector3 start, Vector3 axis, float diameter, float length)
{
    private const float BeyondVoxels = 2;

    /// <summary>
    /// Gives the hole a pointed top, so that it prints without supports when it lies on its side. Only for a hole at least 45°
    /// away from upright, along z.
    /// </summary>
    public bool Teardrop { get; init; }

    /// <summary>
    /// Angle between the build plate and the sides of the pointed top, in degrees. From 40 to 80. For an overhang limit of 45°,
    /// use at least 50.
    /// </summary>
    public float TeardropAngle { get; init; } = 50;

    /// <summary>
    /// How much further the hole reaches past both ends, in mm. A face that isn't square to the hole needs at least half the
    /// diameter times the tangent of its slant: half the diameter at 45°. A teardrop needs more, for its point.
    /// </summary>
    public float Past { get; init; }

    /// <summary>Builds the shape to subtract.</summary>
    public Voxels Build(Library lib)
    {
        var along = EnsureValid(lib);
        var beyond = BeyondVoxels * lib.fVoxelSize;
        var (min, max) = Around(along, beyond);
        return Solid.Render(lib, min, max, p => MathF.Max(Outline(p, along), Ends(p, along) - beyond));
    }

    /// <summary>The inside of the hole, to mark as a region. Its pointed top is part of it.</summary>
    public Voxels Wall(Library lib)
    {
        var along = EnsureValid(lib);
        var (min, max) = Around(along, BeyondVoxels * lib.fVoxelSize);
        return Solid.Region(lib, min, max, p => Outline(p, along), p => Ends(p, along));
    }

    private float Radius => diameter / 2;

    private float Ends(Vector3 p, Vector3 along)
    {
        var at = Vector3.Dot(p - start, along);
        return MathF.Max(-Past - at, at - length - Past);
    }

    /// <summary>The distance to the wall of an endless hole.</summary>
    private float Outline(Vector3 p, Vector3 along)
    {
        var away = p - start;
        away -= along * Vector3.Dot(away, along);
        var round = away.Length() - Radius;
        if (!Teardrop)
            return round;
        var up = Up(along);
        var height = Vector3.Dot(away, up);
        var side = (away - (up * height)).Length();
        var (sin, cos) = MathF.SinCos(TeardropAngle * MathF.PI / 180);
        // Two flat sides, which touch the circle where it has the same slope and take over above that point.
        return height * sin > side * cos ? (side * sin) + (height * cos) - Radius : round;
    }

    private static Vector3 Up(Vector3 along) => Vector3.Normalize(Vector3.UnitZ - (along * along.Z));

    private (Vector3 Min, Vector3 Max) Around(Vector3 along, float beyond) => Solid.Around(
        beyond + (Teardrop ? Radius / MathF.Cos(TeardropAngle * MathF.PI / 180) : Radius), start - (along * Past), start + (along * (length + Past)));

    private Vector3 EnsureValid(Library lib)
    {
        ArgumentNullException.ThrowIfNull(lib);
        var along = Solid.Direction(axis, "A bolt hole");
        Solid.Need(Solid.IsFinite(start) && float.IsFinite(diameter) && float.IsFinite(length) && length > 0,
            "A bolt hole needs a start, and a diameter and length above 0 mm.");
        Solid.Need(Past >= 0 && float.IsFinite(Past), "Past must be 0 mm or more.");
        var least = Solid.LeastVoxelsAcross * lib.fVoxelSize;
        Solid.Need(diameter >= least * 0.9999f, $"A bolt hole needs to be at least {least:0.##} mm wide with {lib.fVoxelSize:0.###} mm voxels, not {diameter:0.##} mm. Make it wider{Solid.OrVoxelsFor(diameter)}.");
        Solid.Need(!Teardrop || TeardropAngle is >= 40 and <= 80, "The angle of a teardrop must be from 40° to 80°. For an overhang limit of 45°, use at least 50°.");
        Solid.Need(!Teardrop || MathF.Abs(along.Z) <= 0.7072f, "Only a hole at least 45° away from upright can be a teardrop. An upright hole prints without one.");
        return along;
    }
}
