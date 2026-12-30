using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// A row of equal flat fins with even gaps. Add them to a face, or subtract them from the shape of a channel before you cut it out, so
/// that they stay standing in it. In a channel, end them at least 2 voxels before an open mouth, or it looks like several mouths.
/// </summary>
/// <param name="foot">Middle of the row on the face that the fins stand on, in mm.</param>
/// <param name="up">From that face to the tips, in mm, such as new(0, 0, 5) for fins 5 mm high.</param>
/// <param name="along">The way the fluid flows between them, as long as the fins are, in mm, such as new(40, 0, 0).</param>
/// <param name="thickness">Of one fin, in mm. At least 3 voxels.</param>
/// <param name="gap">Between two fins, in mm. At least 3 voxels.</param>
/// <param name="count">How many there are.</param>
public sealed class Fins(Vector3 foot, Vector3 up, Vector3 along, float thickness, float gap, int count)
{
    /// <summary>How far the fins also go into the face, in mm, so that they join. Less than what is behind it.</summary>
    public float Root { get; init; } = 1;

    /// <summary>
    /// How far they go on beyond their tips, in mm. Use 1 for fins that reach from one side of a channel to the other, so that they join there too.
    /// </summary>
    public float Tip { get; init; }

    /// <summary>Builds the fins.</summary>
    public Voxels Build(Library lib)
    {
        ArgumentNullException.ThrowIfNull(lib);
        var (x, z) = (Solid.Direction(along, "The length of a fin"), Solid.Direction(up, "The height of a fin"));
        Solid.Need(Solid.AreSquare(x, z), "The height of a fin must be square to its length, such as new(0, 0, 5) and new(40, 0, 0).");
        Solid.Need(Solid.IsFinite(foot) && float.IsFinite(Root) && Root >= 0 && float.IsFinite(Tip) && Tip >= 0, "Fins need a foot, and a root and tip of 0 mm or more.");
        Solid.Need(count is >= 1 and <= 1000, "A row has from 1 to 1000 fins.");
        Solid.NeedThickness(lib, thickness, "A fin");
        if (count > 1)
            Solid.NeedThickness(lib, gap, "The gap between two fins");
        Solid.NeedThickness(lib, MathF.Min(along.Length(), up.Length()), "The length and the height of a fin");

        var place = new Corner(foot, x, Vector3.Cross(z, x), z);
        var (pitch, half) = (thickness + gap, along.Length() / 2);
        var side = ((count * thickness) + ((count - 1) * gap)) / 2;
        var (low, high) = (-Root, up.Length() + Tip);
        var (min, max) = place.Around(new(-half, -side, low), new(half, side, high));
        return Solid.Render(lib, min, max, p =>
        {
            var q = place.Place(p);
            var first = (thickness / 2) - side;
            var nearest = Math.Clamp(MathF.Round((q.Y - first) / pitch), 0, count - 1);
            var middle = new Vector3(0, first + (nearest * pitch), (low + high) / 2);
            return Solid.Box(q - middle, new(half, thickness / 2, (high - low) / 2));
        });
    }
}
