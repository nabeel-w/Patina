using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// One straight channel, or a row of equal ones side by side, to subtract from a part with BoolSubtract. It reaches two voxels past
/// both ends, so that no skin is left over them. That is enough for faces square to it. Give the same shape to Fluids.Fill, after
/// intersecting it with the block that it goes through.
/// </summary>
/// <param name="start">Middle of the row where it enters the part, in mm.</param>
/// <param name="end">Middle of the row where it leaves the part, in mm.</param>
/// <param name="across">Along the width of a channel, square to the way from start to end. The row lies side by side in this direction.</param>
/// <param name="width">Of one channel, in mm. At least 3 voxels.</param>
/// <param name="height">Of one channel, in mm. At least 3 voxels, and the same as the width for a round one.</param>
public sealed class Channels(Vector3 start, Vector3 end, Vector3 across, float width, float height)
{
    internal const float BeyondVoxels = 2;

    // An opening is this much wider than its mouth, and reaches this far to both sides of it.
    internal const float MouthRoomVoxels = 1.5f, MouthReachVoxels = 3;

    /// <summary>How many there are side by side.</summary>
    public int Count { get; init; } = 1;

    /// <summary>Thickness of the solid between two of them, in mm. At least 3 voxels.</summary>
    public float Wall { get; init; } = 1;

    /// <summary>Whether they are round. The width is then their diameter.</summary>
    public bool Round { get; init; }

    /// <summary>Builds the shape to subtract, which is also where the fluid flows.</summary>
    public Voxels Build(Library lib)
    {
        var place = EnsureValid(lib);
        var past = BeyondVoxels * lib.fVoxelSize;
        var half = new Vector3((Length / 2) + past, Across / 2, height / 2);
        var (min, max) = place.Around(-half, half);
        return Solid.Render(lib, min, max, p =>
        {
            var q = place.Place(p);
            return MathF.Max(Outline(q), MathF.Abs(q.X) - half.X);
        });
    }

    /// <summary>A shape across the mouths at the start, for Fluids.Open. Only for a row that begins at the outside of the part.</summary>
    public Voxels StartMouth(Library lib) => Mouth(lib, -1);

    /// <summary>The same at the end.</summary>
    public Voxels EndMouth(Library lib) => Mouth(lib, 1);

    internal float Length => (end - start).Length();

    /// <summary>Of the whole row, from the outer side of the first to that of the last.</summary>
    internal float Across => (Count * width) + ((Count - 1) * Wall);

    internal float High => height;

    /// <summary>From the middle of the row: x along the channels, y across them, and z along their height.</summary>
    internal Corner EnsureValid(Library lib)
    {
        ArgumentNullException.ThrowIfNull(lib);
        Solid.Need(Solid.IsFinite(start) && Solid.IsFinite(end), "Channels need a start and an end, in mm.");
        var x = Solid.Direction(end - start, "The way from the start of a channel to its end");
        var y = Solid.Direction(across, "The width of a channel");
        Solid.Need(Solid.AreSquare(x, y), "The direction across a channel must be square to the way from its start to its end, such as Vector3.UnitY for a channel along x.");
        Solid.NeedThickness(lib, MathF.Min(width, height), "A channel");
        Solid.NeedThickness(lib, Length, "The length of a channel");
        Solid.Need(Count is >= 1 and <= 1000, "A row has from 1 to 1000 channels.");
        if (Count > 1)
            Solid.NeedThickness(lib, Wall, "The wall between two channels");
        Solid.Need(!Round || MathF.Abs(width - height) <= 1e-3f * width, "A round channel needs the same width and height, which is its diameter.");
        return new Corner((start + end) / 2, x, y, Vector3.Cross(x, y));
    }

    private Voxels Mouth(Library lib, int side)
    {
        var place = EnsureValid(lib);
        var (room, reach) = (MouthRoomVoxels * lib.fVoxelSize, MouthReachVoxels * lib.fVoxelSize);
        var at = side * Length / 2;
        var half = new Vector3(0, (Across / 2) + room, (height / 2) + room);
        var (min, max) = place.Around(new Vector3(at - reach, 0, 0) - half, new Vector3(at + reach, 0, 0) + half);
        // Each channel has a shape of its own, so that nothing beside it is covered.
        return Solid.Render(lib, min, max, p =>
        {
            var q = place.Place(p);
            return MathF.Max(Outline(q) - room, MathF.Abs(q.X - at) - reach);
        });
    }

    /// <summary>The distance to the wall of the nearest channel, as if they were endless.</summary>
    private float Outline(Vector3 q)
    {
        var pitch = width + Wall;
        var first = -(Count - 1) * pitch / 2;
        var nearest = Math.Clamp(MathF.Round((q.Y - first) / pitch), 0, Count - 1);
        var side = q.Y - first - (nearest * pitch);
        return Round ? new Vector2(side, q.Z).Length() - (width / 2) : Flat(MathF.Abs(side) - (width / 2), MathF.Abs(q.Z) - (height / 2));
    }

    private static float Flat(float a, float b) =>
        new Vector2(MathF.Max(a, 0), MathF.Max(b, 0)).Length() + MathF.Min(MathF.Max(a, b), 0);
}
