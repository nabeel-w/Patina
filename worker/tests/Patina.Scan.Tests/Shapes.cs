using System.Numerics;

namespace Patina.Scan.Tests;

/// <summary>Surfaces whose every point is known, as three corners for each triangle.</summary>
internal static class Shapes
{
    /// <summary>In the middle of the base's top, and of the upright's back.</summary>
    public static readonly Vector3 BumpAt = new(30, 10, 8), DentAt = new(0, 10, 20);

    /// <summary>
    /// An L of 50 × 20 × 35 mm: a base 8 mm thick with a round end, and an upright 6 mm thick. No turn lays it over itself.
    /// </summary>
    /// <param name="stepMm">The size of its triangles.</param>
    /// <param name="bumpMm">The height of a round bump on the base, 5 mm across.</param>
    /// <param name="dentMm">The depth of such a dent in the upright's back.</param>
    /// <param name="noiseMm">The usual size of random errors outwards and inwards, as a scanner makes.</param>
    public static Vector3[] Bracket(float stepMm = 1, float bumpMm = 0, float dentMm = 0, float noiseMm = 0, bool underside = true)
    {
        var corners = new List<Vector3>();
        var random = new Random(84);
        float Noise() => noiseMm == 0 ? 0 : noiseMm * (float)(Math.Sqrt(-2 * Math.Log(1 - random.NextDouble())) * Math.Cos(2 * Math.PI * random.NextDouble()));
        static float Round(Vector3 at, Vector3 middle) =>
            Vector3.Distance(at, middle) is var r and < 2.5f ? MathF.Pow(MathF.Cos(r * MathF.PI / 5), 2) : 0;

        // A flat face from a corner along two edges, seen from outside with the first to the right and the second up.
        void Face(Vector3 from, Vector3 right, Vector3 up)
        {
            var outwards = Vector3.Normalize(Vector3.Cross(right, up));
            Grid(right.Length(), up.Length(), (u, v) => from + right * u + up * v, _ => outwards);
        }
        void Grid(float width, float height, Func<float, float, Vector3> place, Func<Vector3, Vector3> outwards, bool round = false)
        {
            // With at least 90 pieces, flat ones are no more than 0.001 mm off the round end. With 13 they were 0.029 mm off.
            int across = Math.Max(1, (int)MathF.Round(width / stepMm)), along = Math.Max(round ? 90 : 1, (int)MathF.Round(height / stepMm));
            var points = new Vector3[across + 1, along + 1];
            for (var i = 0; i <= across; i++)
            {
                for (var j = 0; j <= along; j++)
                {
                    var at = place((float)i / across, (float)j / along);
                    points[i, j] = at + outwards(at) * (Noise() + bumpMm * Round(at, BumpAt) - dentMm * Round(at, DentAt));
                }
            }
            for (var i = 0; i < across; i++)
            {
                for (var j = 0; j < along; j++)
                {
                    corners.AddRange([points[i, j], points[i + 1, j], points[i + 1, j + 1]]);
                    corners.AddRange([points[i, j], points[i + 1, j + 1], points[i, j + 1]]);
                }
            }
        }

        Face(new(6, 0, 8), new(40, 0, 0), new(0, 20, 0)); // The base's top.
        Face(new(6, 0, 8), new(0, 20, 0), new(0, 0, 27)); // The upright's front.
        Face(new(0, 0, 35), new(6, 0, 0), new(0, 20, 0)); // Its top.
        Face(new(0, 20, 0), new(0, -20, 0), new(0, 0, 35)); // Its back.
        Face(new(0, 0, 0), new(46, 0, 0), new(0, 0, 8)); // The two sides, each in two pieces.
        Face(new(0, 0, 8), new(6, 0, 0), new(0, 0, 27));
        Face(new(46, 20, 0), new(-46, 0, 0), new(0, 0, 8));
        Face(new(6, 20, 8), new(-6, 0, 0), new(0, 0, 27));
        if (underside)
            Face(new(0, 20, 0), new(46, 0, 0), new(0, -20, 0));
        // The round end, and the half discs beside it.
        Grid(20, 12.6f, (u, v) => new(46 + 4 * MathF.Cos((v - 0.5f) * MathF.PI), 20 * u, 4 + 4 * MathF.Sin((v - 0.5f) * MathF.PI)),
            at => Vector3.Normalize(new(at.X - 46, 0, at.Z - 4)), true);
        Grid(4, 12.6f, (u, v) => new(46 + 4 * u * MathF.Cos((v - 0.5f) * MathF.PI), 0, 4 + 4 * u * MathF.Sin((v - 0.5f) * MathF.PI)), _ => -Vector3.UnitY, true);
        Grid(4, 12.6f, (u, v) => new(46 + 4 * (1 - u) * MathF.Cos((v - 0.5f) * MathF.PI), 20, 4 + 4 * (1 - u) * MathF.Sin((v - 0.5f) * MathF.PI)), _ => Vector3.UnitY, true);
        return [.. corners];
    }

    /// <summary>
    /// A flat part 8 mm thick with one straight hole, which alone says which way round it lies.
    /// </summary>
    /// <param name="edge">How far the outline is from the middle of the hole, in this direction.</param>
    /// <param name="outer">The outline's corners, where a triangle always ends, so that none is cut off.</param>
    private static Vector3[] WithHole(Vector2 hole, float radiusMm, Func<Vector2, float> edge, int parts, params Vector2[] outer)
    {
        var corners = new List<Vector3>();
        void Four(Vector3 a, Vector3 b, Vector3 c, Vector3 d) => corners.AddRange([a, b, c, a, c, d]);
        Vector2[] ways =
        [
            .. Enumerable.Range(0, parts).Select(i => 2 * MathF.PI * i / parts - MathF.PI)
                .Concat(outer.Select(it => MathF.Atan2(it.Y - hole.Y, it.X - hole.X))).Order().Select(it => new Vector2(MathF.Cos(it), MathF.Sin(it))),
        ];
        for (var i = 0; i < ways.Length; i++)
        {
            var (a, b) = (ways[i], ways[(i + 1) % ways.Length]);
            Vector3 At(Vector2 way, bool outside, float z) => new(hole + way * (outside ? edge(way) : radiusMm), z);
            Four(At(a, false, 8), At(a, true, 8), At(b, true, 8), At(b, false, 8));
            Four(At(a, true, 0), At(a, false, 0), At(b, false, 0), At(b, true, 0));
            Four(At(a, true, 0), At(b, true, 0), At(b, true, 8), At(a, true, 8));
            Four(At(b, false, 0), At(a, false, 0), At(a, false, 8), At(b, false, 8));
        }
        return [.. corners];
    }

    /// <summary>A plate of 50 × 30 mm with a hole of 5 mm near one corner.</summary>
    public static Vector3[] Plate(int parts = 720)
    {
        var hole = new Vector2(17, 8);
        return WithHole(hole, 2.5f, way => MathF.Min(
            way.X == 0 ? float.MaxValue : ((way.X > 0 ? 25 : -25) - hole.X) / way.X,
            way.Y == 0 ? float.MaxValue : ((way.Y > 0 ? 15 : -15) - hole.Y) / way.Y), parts, new(25, 15), new(-25, 15), new(-25, -15), new(25, -15));
    }

    /// <summary>A round disc of 50 mm with a hole of 6 mm away from its middle.</summary>
    public static Vector3[] Disc(int parts = 720)
    {
        var hole = new Vector2(16, 0);
        return WithHole(hole, 3, way =>
        {
            var along = Vector2.Dot(hole, way);
            return -along + MathF.Sqrt(along * along - hole.LengthSquared() + 25 * 25);
        }, parts);
    }

    /// <summary>A box around the origin.</summary>
    public static Vector3[] Box(float x, float y, float z)
    {
        var size = new Vector3(x, y, z) / 2;
        int[][] faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
        Vector3 Corner(int i) => size * new Vector3((i & 1) * 2 - 1, (i & 2) - 1, (i & 4) / 2 - 1);
        return [.. faces.SelectMany(it => new[] { it[0], it[1], it[2], it[0], it[2], it[3] }).Select(Corner)];
    }

    public static Vector3[] Moved(Vector3[] corners, Quaternion turn, Vector3 by) => [.. corners.Select(it => Vector3.Transform(it, turn) + by)];
}
