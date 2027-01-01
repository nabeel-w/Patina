using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>A flat plate, or any other box. Every side needs at least 3 voxels.</summary>
/// <param name="min">Lowest corner, in mm.</param>
/// <param name="max">Highest corner, in mm.</param>
public sealed class Plate(Vector3 min, Vector3 max)
{
    /// <summary>
    /// Rounds the four short edges, which run through the thinnest side, in mm. From 0 to half of the shorter of the other two sides.
    /// </summary>
    public float CornerRadius { get; init; }

    /// <summary>Builds the plate. Join it to other shapes with an overlap, because shapes that only touch stay apart.</summary>
    public Voxels Build(Library lib)
    {
        EnsureValid(lib);
        var (centre, half) = ((min + max) / 2, (max - min) / 2);
        return CornerRadius == 0
            ? Solid.Render(lib, min, max, p => Solid.Box(p - centre, half))
            : Solid.Render(lib, min, max, p =>
            {
                var beyond = new Vector2(Outline(p), MathF.Abs(p[Thin] - centre[Thin]) - half[Thin]);
                return Vector2.Max(beyond, Vector2.Zero).Length() + MathF.Min(MathF.Max(beyond.X, beyond.Y), 0);
            });
    }

    /// <summary>One face, to mark as a region. Rounded corners aren't part of the four narrow faces.</summary>
    /// <param name="direction">Where the face looks, along one axis: Vector3.UnitZ for the top, -Vector3.UnitZ for the bottom.</param>
    public Voxels Face(Library lib, Vector3 direction)
    {
        EnsureValid(lib);
        if (direction[Thin] != 0)
            return Solid.Face(lib, "a plate", min, max, direction, Outline);
        // The flat part of a narrow face ends where its corners start.
        var room = new Vector3(CornerRadius).With(Thin, 0);
        for (var axis = 0; axis < 3; axis++)
        {
            if (direction[axis] != 0)
                room = room.With(axis, 0);
        }
        return Solid.Face(lib, "a plate", min + room, max - room, direction);
    }

    private int Thin
    {
        get
        {
            var size = max - min;
            return size.Z <= size.X && size.Z <= size.Y ? 2 : size.Y <= size.X ? 1 : 0;
        }
    }

    /// <summary>The distance to the plate's outline, seen through its thinnest side.</summary>
    private float Outline(Vector3 p)
    {
        var q = Vector3.Abs(p - ((min + max) / 2)) - ((max - min) / 2) + new Vector3(CornerRadius);
        var (a, b) = (q[(Thin + 1) % 3], q[(Thin + 2) % 3]);
        return new Vector2(MathF.Max(a, 0), MathF.Max(b, 0)).Length() + MathF.Min(MathF.Max(a, b), 0) - CornerRadius;
    }

    private void EnsureValid(Library lib)
    {
        ArgumentNullException.ThrowIfNull(lib);
        var size = max - min;
        Solid.Need(Solid.IsFinite(min) && Solid.IsFinite(max) && size.X > 0 && size.Y > 0 && size.Z > 0,
            "A plate needs its lowest corner first and its highest corner second, such as new Plate(new(0, 0, 0), new(60, 40, 5)).");
        Solid.NeedThickness(lib, size[Thin], "A plate");
        var most = MathF.Min(size[(Thin + 1) % 3], size[(Thin + 2) % 3]) / 2;
        Solid.Need(CornerRadius >= 0 && CornerRadius <= most, $"The corner radius of this plate must be from 0 to {most:0.##} mm, half of its shorter side.");
    }
}
