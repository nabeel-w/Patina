using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// A block in which two fluids exchange heat through the walls of a gyroid. A gyroid has two spaces that never meet, and each is for
/// one fluid. The first fluid goes in and out through the ends, along x. The second goes in and out through the top, near the ends.
/// Each has a header at both ends that opens only its own space.
/// </summary>
/// <param name="min">Lowest corner of the block, in mm.</param>
/// <param name="max">Highest corner of the block, in mm.</param>
/// <param name="cell">
/// Size of one cell, in mm. Half cells have to fit between the headers and the rim exactly, so the real size can be up to a sixth
/// smaller or a quarter larger.
/// </param>
/// <param name="wall">Thickness of the walls between the fluids, in mm. At least 3 voxels, better 4, and at most a sixth of the real cell.</param>
public sealed class GyroidCore(Vector3 min, Vector3 max, float cell, float wall)
{
    // With thicker walls, some of its channels closed at the sides in the trials, although a gyroid as such stays open up to 0.35 of a cell.
    private const float MostWall = 1 / 6f;

    /// <summary>Thickness of the solid around everything, in mm.</summary>
    public float Rim { get; init; } = 2;

    /// <summary>Depth of the headers, in mm: along x for the first fluid, and down from the top for the second.</summary>
    public float Header { get; init; } = 4;

    /// <summary>Diameter of the four round ports, in mm.</summary>
    public float Port { get; init; } = 6;

    /// <summary>How far each header of the second fluid reaches along x, in mm. The two fluids only flow past each other between those two.</summary>
    public float Window { get; init; } = 8;

    /// <summary>Builds the solid. Both spaces are cut out of it already.</summary>
    public Voxels Build(Library lib)
    {
        var it = EnsureValid(lib);
        return Solid.Render(lib, min, max, p => MathF.Max(Solid.Box(p - ((min + max) / 2), (max - min) / 2), -MathF.Min(it.First(p), it.Second(p))));
    }

    /// <summary>The space of one fluid, for Fluids.Fill.</summary>
    /// <param name="isFirst">Whether it is the one that goes in and out through the ends.</param>
    public Voxels Space(Library lib, bool isFirst)
    {
        var it = EnsureValid(lib);
        return Solid.Render(lib, min, max, p => MathF.Max(Solid.Box(p - ((min + max) / 2), (max - min) / 2), isFirst ? it.First(p) : it.Second(p)));
    }

    /// <summary>What <see cref="Space"/> draws, as a function: below 0 in the fluid. It goes on past the ports.</summary>
    internal Func<Vector3, float> Drawn(Library lib, bool isFirst)
    {
        var it = EnsureValid(lib);
        return isFirst ? it.First : it.Second;
    }

    /// <summary>A shape across one of the ports, for Fluids.Open.</summary>
    /// <param name="atEnd">Whether it is the one with the higher x.</param>
    public Voxels Mouth(Library lib, bool isFirst, bool atEnd)
    {
        var it = EnsureValid(lib);
        var (at, axis) = it.Port(isFirst, atEnd);
        var (room, reach) = (Channels.MouthRoomVoxels * lib.fVoxelSize, Channels.MouthReachVoxels * lib.fVoxelSize);
        var around = new Vector3((Port / 2) + room + reach);
        return Solid.Render(lib, at - around, at + around, p =>
        {
            var away = p - at;
            var along = away[axis];
            away = away.With(axis, 0);
            return MathF.Max(away.Length() - (Port / 2) - room, MathF.Abs(along) - reach);
        });
    }

    private Shape EnsureValid(Library lib)
    {
        ArgumentNullException.ThrowIfNull(lib);
        Solid.Need(Solid.IsFinite(min) && Solid.IsFinite(max), "A gyroid core needs two corners, in mm.");
        Solid.Need(cell > 0 && float.IsFinite(cell), "A gyroid core needs a cell above 0 mm.");
        foreach (var (size, what) in new[] { (wall, "The wall of a gyroid core"), (Rim, "The rim of a gyroid core"), (Header, "The header of a gyroid core"), (Port, "The port of a gyroid core") })
            Solid.NeedThickness(lib, size, what);
        // The core itself, between the headers.
        var (low, high) = (min + new Vector3(Rim + Header, Rim, Rim), max - new Vector3(Rim + Header, Rim, Rim + Header));
        // The second fluid is closed in front of the headers of the first, and the first under those of the second, both by a wall. With
        // whole half cells between all places where a space is closed, no blind pockets are left there.
        var room = high - low - new Vector3(2 * wall, 0, wall);
        Solid.Need(MathF.Min(room.X, MathF.Min(room.Y, room.Z)) >= cell,
            $"A gyroid core needs room for one {cell:0.##} mm cell between its headers and its rim, and has {room.X:0.##} by {room.Y:0.##} by {room.Z:0.##} mm. Make it larger, or the cell smaller.");
        var real = new Vector3(Whole(room.X), Whole(room.Y), Whole(room.Z));
        var least = MathF.Min(real.X, MathF.Min(real.Y, real.Z));
        Solid.Need(wall <= MostWall * least, $"Half cells have to fit this core exactly, which makes them {least:0.##} mm. That needs walls of at most {MostWall * least:0.##} mm, or parts of its channels close.");
        // As much solid as the walls have stays between the two headers at the top.
        var widestWindow = (room.X - wall) / 2;
        Solid.Need(Window >= least / 2 && Window <= widestWindow, $"Window has to be between {least / 2:0.##} and {widestWindow:0.##} mm here, so that both headers of the second fluid fit over the core with a wall between them.");
        var widest = MathF.Min(Window, MathF.Min(room.Y, room.Z));
        Solid.Need(Port <= widest, $"The ports have to fit in their headers, so they can be at most {widest:0.##} mm here.");
        return new Shape(this, low, high, new GyroidSurface(low + new Vector3(wall, 0, 0), real), min, max, wall, Channels.BeyondVoxels * lib.fVoxelSize);

        float Whole(float length) => 2 * length / MathF.Round(2 * length / cell);
    }

    /// <param name="low">Lowest corner of the space between the headers.</param>
    private sealed class Shape(GyroidCore core, Vector3 low, Vector3 high, GyroidSurface gyroid, Vector3 min, Vector3 max, float wall, float past)
    {
        private readonly float _startOfWindow = low.X + wall, _endOfWindow = high.X - wall;

        public (Vector3 At, int Axis) Port(bool isFirst, bool atEnd) => isFirst
            ? (new(atEnd ? max.X : min.X, (low.Y + high.Y) / 2, (low.Z + high.Z - wall) / 2), 0)
            : (new(atEnd ? _endOfWindow - (core.Window / 2) : _startOfWindow + (core.Window / 2), (low.Y + high.Y) / 2, max.Z), 2);

        public float First(Vector3 p)
        {
            // Between the headers only its own side of the gyroid is open.
            var isHeader = MathF.Min(p.X - low.X, high.X - p.X);
            var open = MathF.Max(Between(p, low with { X = low.X - core.Header }, new(high.X + core.Header, high.Y, high.Z - wall)), MathF.Min((wall / 2) - gyroid.Distance(p), isHeader));
            return MathF.Min(open, Ports(p, true));
        }

        public float Second(Vector3 p)
        {
            var own = gyroid.Distance(p) + (wall / 2);
            var (least, most) = (low with { X = _startOfWindow }, new Vector3(_endOfWindow, high.Y, high.Z - wall));
            var open = MathF.Max(Between(p, least, most), own);
            foreach (var start in new[] { _startOfWindow, _endOfWindow - core.Window })
                open = MathF.Min(open, MathF.Max(Between(p, least with { X = start }, new(start + core.Window, high.Y, high.Z + core.Header)), MathF.Min(own, high.Z - p.Z)));
            return MathF.Min(open, Ports(p, false));
        }

        private float Ports(Vector3 p, bool isFirst)
        {
            var closest = float.PositiveInfinity;
            foreach (var atEnd in new[] { false, true })
            {
                var (at, axis) = Port(isFirst, atEnd);
                var away = p - at;
                var outwards = axis == 0 && !atEnd ? -away[axis] : away[axis];
                away = away.With(axis, 0);
                // From the middle of the header to beyond the face.
                closest = MathF.Min(closest, MathF.Max(away.Length() - (core.Port / 2), MathF.Max(outwards - past, -outwards - core.Rim - (core.Header / 2))));
            }
            return closest;
        }

        private static float Between(Vector3 p, Vector3 low, Vector3 high) => Solid.Box(p - ((low + high) / 2), (high - low) / 2);
    }
}
