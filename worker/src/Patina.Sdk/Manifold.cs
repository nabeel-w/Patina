using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// The space that joins the ends of a row of channels to one round port in an outer face of the part. Add it to the shape of its
/// channels, and use both together: subtract them from the part, and give them to Fluids.Fill. It ends where the first and the last
/// channel do, so that nothing in it leads nowhere.
/// </summary>
/// <param name="row">The channels that it feeds or collects from. Its space continues them, with the same height.</param>
/// <param name="port">Middle of the port in the outer face, in mm. Straight out from a side of the space, and square to it.</param>
/// <param name="diameter">Of the port, in mm. At least 3 voxels, and at most the side that it leaves from.</param>
public sealed class Manifold(Channels row, Vector3 port, float diameter)
{
    /// <summary>Whether it is at the end of the row, and not at its start.</summary>
    public bool AtEnd { get; init; }

    /// <summary>How far the space goes on from the ends of the channels, in mm. Give it at least the diameter of a port that leaves sideways.</summary>
    public float Depth { get; init; } = 5;

    /// <summary>How much higher than the channels the space is, in mm, to each side. Leave it at 0 if another fluid is above or below.</summary>
    public float Extra { get; init; }

    /// <summary>Builds the space, with its port. It reaches two voxels past the outer face.</summary>
    public Voxels Build(Library lib)
    {
        var it = EnsureValid(lib);
        var past = Channels.BeyondVoxels * lib.fVoxelSize;
        var (low, high) = (it.Middle - it.Half, it.Middle + it.Half);
        var tip = it.Port + (it.Way * past);
        var room = new Vector3(diameter / 2);
        var (min, max) = it.Place.Around(Vector3.Min(low, tip - room), Vector3.Max(high, tip + room));
        return Solid.Render(lib, min, max, p =>
        {
            var q = it.Place.Place(p);
            return MathF.Min(Solid.Box(q - it.Middle, it.Half), Pipe(q, it, past));
        });
    }

    /// <summary>A shape across the port, for Fluids.Open.</summary>
    public Voxels Mouth(Library lib)
    {
        var it = EnsureValid(lib);
        var (room, reach) = (Channels.MouthRoomVoxels * lib.fVoxelSize, Channels.MouthReachVoxels * lib.fVoxelSize);
        var around = new Vector3((diameter / 2) + room + reach);
        var (min, max) = it.Place.Around(it.Port - around, it.Port + around);
        return Solid.Render(lib, min, max, p =>
        {
            var away = it.Place.Place(p) - it.Port;
            var along = Vector3.Dot(away, it.Way);
            return MathF.Max((away - (it.Way * along)).Length() - (diameter / 2) - room, MathF.Abs(along) - reach);
        });
    }

    /// <param name="Middle">Of the space, seen from the middle of the row.</param>
    /// <param name="Way">From the space to the port.</param>
    private sealed record Shape(Corner Place, Vector3 Middle, Vector3 Half, Vector3 Port, Vector3 Way);

    /// <summary>The port, from the middle of the space to beyond the face.</summary>
    private float Pipe(Vector3 q, Shape it, float past)
    {
        var away = q - it.Port;
        var along = Vector3.Dot(away, it.Way);
        var back = -Vector3.Dot(it.Middle - it.Port, it.Way);
        return MathF.Max((away - (it.Way * along)).Length() - (diameter / 2), MathF.Max(along - past, -back - along));
    }

    private Shape EnsureValid(Library lib)
    {
        ArgumentNullException.ThrowIfNull(row);
        var place = row.EnsureValid(lib);
        Solid.Need(Solid.IsFinite(port), "A manifold needs the middle of its port, in mm.");
        Solid.Need(float.IsFinite(Extra) && Extra >= 0, "Extra must be 0 mm or more.");
        Solid.NeedThickness(lib, diameter, "The port of a manifold");
        Solid.NeedThickness(lib, Depth, "The depth of a manifold");
        var side = AtEnd ? 1 : -1;
        var half = new Vector3(Depth / 2, row.Across / 2, (row.High / 2) + Extra);
        var middle = new Vector3(side * ((row.Length + Depth) / 2), 0, 0);
        var at = place.Place(port);
        var from = at - middle;
        var beyond = Vector3.Abs(from) - half;
        var axis = beyond.X > beyond.Y && beyond.X > beyond.Z ? 0 : beyond.Y > beyond.Z ? 1 : 2;
        Solid.Need(beyond[axis] > 0, "The port of a manifold must be outside of its space, in an outer face of the part.");
        Solid.Need(axis != 0 || from.X * side > 0, "The port of a manifold can't be on the side of its channels.");
        var fits = true;
        for (var i = 0; i < 3; i++)
            fits &= i == axis || beyond[i] + (diameter / 2) <= 0.001f * diameter;
        var (first, second) = (half[(axis + 1) % 3] * 2, half[(axis + 2) % 3] * 2);
        Solid.Need(fits, $"The port of a manifold has to fit in the side that it leaves from, which is {first:0.##} by {second:0.##} mm, and go straight out from it. {WhatFits(place, middle, half, at, axis)}");
        return new Shape(place, middle, half, at, Vector3.Zero.With(axis, MathF.Sign(from[axis])));
    }

    /// <summary>A diameter and a place for the port that work, and what has to change for the diameter that was asked for (#286).</summary>
    /// <param name="at">The port, seen from the middle of the row.</param>
    /// <param name="axis">The way that it leaves the space.</param>
    private string WhatFits(Corner place, Vector3 middle, Vector3 half, Vector3 at, int axis)
    {
        const int AlongChannels = 0, AcrossRow = 1, AlongHeight = 2;
        // Half of what the check itself allows, because the place is rounded. Every comparison here has to be the same one.
        bool Fits(float halfSide) => (diameter / 2) - halfSide <= 0.0005f * diameter;
        var least = MathF.Min(half[(axis + 1) % 3], half[(axis + 2) % 3]);
        if (Fits(least))
            return $"Its {diameter:0.###} mm fit with its middle at {Nearest(middle, half, diameter)} mm.";
        var most = MathF.Floor(2000 * least) / 1000;
        var narrower = $"It is {diameter:0.###} mm wide, and at most {most:0.###} mm fits there, with its middle at {Nearest(middle, half, most)} mm.";
        if (axis != AcrossRow && !Fits(half.Y))
            return $"{narrower} A wider port needs a wider row.";

        // The space grows away from the channels, and to both sides of their height.
        var changes = new List<string>();
        var (wideMiddle, wideHalf) = (middle, half);
        if (axis != AlongChannels && !Fits(half.X))
        {
            changes.Add($"Depth = {diameter:0.###}");
            wideMiddle.X += MathF.Sign(middle.X) * ((diameter / 2) - half.X);
            wideHalf.X = diameter / 2;
        }
        if (axis != AlongHeight && !Fits(half.Z))
        {
            changes.Add($"Extra = {(diameter - row.High) / 2:0.###}");
            wideHalf.Z = diameter / 2;
        }
        return $"{narrower} For {diameter:0.###} mm, give it {string.Join(" and ", changes)}, with the port's middle at {Nearest(wideMiddle, wideHalf, diameter)} mm, if the part has room for that.";

        // The place closest to what was asked for, in the model's own directions.
        string Nearest(Vector3 middle, Vector3 half, float wide)
        {
            var (low, high) = (middle - half + new Vector3(wide / 2), middle + half - new Vector3(wide / 2));
            var moved = Vector3.Min(Vector3.Max(at, low), high).With(axis, at[axis]);
            var it = place.At(moved.X, moved.Y, moved.Z);
            return $"({it.X:0.###}, {it.Y:0.###}, {it.Z:0.###})";
        }
    }
}
