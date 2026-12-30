using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// Finds the thinnest wall between two fluids: the shortest straight line through solid from a surface that one of them wets to a
/// surface that another wets. The search spreads from all fluids at once through the solid. Where two of them meet, it measures
/// between the triangles of the exported surface.
/// </summary>
internal sealed class FluidWalls(FluidGrid grid, DistanceField solid)
{
    /// <summary>Stands for sealed space that no fluid was marked in.</summary>
    public const int Void = 15;

    // In voxels. The surface lies up to 1.73 voxels from the point beside it, at both ends, so this much less can be left of the line.
    private const float BesideBoth = 3.5f;

    // In voxels. The line between two points is hardly ever quite the shortest one near them. In a wall 3 voxels thick it is up to 0.15 longer.
    private const float Spare = 0.25f;

    // A wall that is the same everywhere has millions of lines as short as each other. This many of the shortest are measured exactly.
    private const int MostLines = 400_000;

    // Of voxels that the search goes into the solid. An offset then fits into 10 bits for each axis.
    private const int MostSteps = 500;

    /// <summary>The thinnest wall, in mm, with its middle. The fluids are counted from 1.</summary>
    public sealed record Wall(int First, int Second, double ThicknessMm, Vector3 MiddleMm);

    /// <param name="Between">The thinnest between two fluids.</param>
    /// <param name="AtMouth">The same with either end at <see cref="FluidGrid.Rim"/>.</param>
    /// <param name="NearEdge">The same with either end at <see cref="FluidGrid.NearEdge"/>.</param>
    /// <param name="AtEdge">The same with either end at <see cref="FluidGrid.Edge"/>.</param>
    /// <param name="ToVoid">The thinnest solid between each fluid and sealed space, wherever it is.</param>
    public sealed record Found(Wall? Between, Wall? AtMouth, Wall? NearEdge, Wall? AtEdge, IReadOnlyList<Wall> ToVoid);

    private enum Place { Channel, Mouth, NearEdge, Edge }

    // Which fluids a line joins, the lower number first, and the end that is closest to the outside.
    private readonly record struct Key(int First, int Second, Place Place);

    private Key KeyOf(int one, int other) => new(grid.OwnerOf(one), grid.OwnerOf(other), (Place)Math.Max((int)PlaceOf(one), (int)PlaceOf(other)));

    private Place PlaceOf(int at) => (grid.Notes[at] & FluidGrid.Edge) != 0 ? Place.Edge : (grid.Notes[at] & FluidGrid.NearEdge) != 0 ? Place.NearEdge : (grid.Notes[at] & FluidGrid.Rim) != 0 ? Place.Mouth : Place.Channel;

    private readonly record struct Line(int One, int Other, float Voxels);

    /// <summary>Goes by <see cref="FluidGrid.OwnerOf"/>: a fluid, <see cref="Void"/>, or 0 for what doesn't count. Nothing may be noted but the edges and rims.</summary>
    public Found Find(Mesh surface, CancellationToken cancel)
    {
        var lines = Lines(cancel);
        var walls = Measure(lines, surface, cancel);
        Wall? Least(Place place) => walls.Where(it => it.Key.Second != Void && it.Key.Place == place).Select(it => it.Value).MinBy(it => it.ThicknessMm);
        return new Found(Least(Place.Channel), Least(Place.Mouth), Least(Place.NearEdge), Least(Place.Edge),
            [.. walls.Values.Where(it => it.Second == Void).GroupBy(it => it.First).Select(it => it.MinBy(wall => wall.ThicknessMm)!)]);
    }

    // Three offsets of 10 bits, each plus 512, and never 0 together with them.
    private static int Pack(int x, int y, int z) => ((x + 512) | ((y + 512) << 10) | ((z + 512) << 20)) + 1;

    private static (int X, int Y, int Z) Unpack(int packed) => (((packed - 1) & 1023) - 512, (((packed - 1) >> 10) & 1023) - 512, (((packed - 1) >> 20) & 1023) - 512);

    /// <summary>Short straight lines through the solid between points beside two regions. The shortest wall is on, or right beside, one of them.</summary>
    private List<Line> Lines(CancellationToken cancel)
    {
        // For each solid point that was reached, how far it is from the nearest point of a region. For a point of a region, the last one
        // that it was compared with, plus 1.
        var (what, numbers) = (grid.What, grid.Numbers);
        var (current, next, used) = (new PointList(), new PointList(), new PointList());
        var ways = (from z in Enumerable.Range(-1, 3)
                    from y in Enumerable.Range(-1, 3)
                    from x in Enumerable.Range(-1, 3)
                    where x != 0 || y != 0 || z != 0
                    select (X: x, Y: y, Z: z, Way: grid.Number(x, y, z))).ToArray();
        var shortest = new float[4 * (Void + 1) * (Void + 1)];
        Array.Fill(shortest, float.PositiveInfinity);
        int Index(Key key) => (((key.First * (Void + 1)) + key.Second) * 4) + (int)key.Place;
        var between = float.PositiveInfinity; // Two fluids, and not at a mouth.
        var lines = new List<Line>();
        try
        {
            for (var at = grid.Layer; at < what.Length - grid.Layer; at++)
            {
                if ((at & 0xFFFFFF) == 0)
                    cancel.ThrowIfCancellationRequested();
                if (grid.OwnerOf(at) == 0)
                    continue;
                foreach (var it in ways)
                {
                    var to = at + it.Way;
                    if ((what[to] & FluidGrid.Solid) != 0)
                        Offer(to, it.X, it.Y, it.Z);
                    else if (grid.OwnerOf(to) != 0 && grid.OwnerOf(to) != grid.OwnerOf(at))
                        Meet(at, to, MathF.Sqrt((it.X * it.X) + (it.Y * it.Y) + (it.Z * it.Z))); // Nothing is between them.
                }
            }
            // In step n, everything within n voxels of a region has been reached. Two meet halfway.
            for (var step = 1; next.Count > 0 && step < MostSteps && step <= (between + BesideBoth) / 2 + 1; step++)
            {
                cancel.ThrowIfCancellationRequested();
                (current, next) = (next, current);
                next.Clear();
                foreach (var from in current.Span)
                {
                    var (x, y, z) = Unpack(numbers[from]);
                    foreach (var it in ways)
                        if ((what[from + it.Way] & FluidGrid.Solid) != 0)
                            Offer(from + it.Way, x + it.X, y + it.Y, z + it.Z);
                }
            }
        }
        finally
        {
            foreach (var at in used.Span)
                numbers[at] = 0;
        }
        Trim();
        return lines;

        void Offer(int to, int x, int y, int z)
        {
            var before = numbers[to];
            if (before == 0)
                used.Add(to);
            else
            {
                var (i, j, k) = Unpack(before);
                if ((i, j, k) == (x, y, z))
                    return;
                var (one, other) = (to - grid.Number(i, j, k), to - grid.Number(x, y, z));
                if (grid.OwnerOf(one) != grid.OwnerOf(other))
                {
                    var (a, b, c) = (i - x, j - y, k - z);
                    Meet(one, other, MathF.Sqrt((a * a) + (b * b) + (c * c)));
                }
                if ((i * i) + (j * j) + (k * k) <= (x * x) + (y * y) + (z * z))
                    return;
            }
            numbers[to] = Pack(x, y, z);
            next.Add(to);
        }

        void Meet(int one, int other, float length)
        {
            if (grid.OwnerOf(one) > grid.OwnerOf(other))
                (one, other) = (other, one);
            var (joins, key) = (KeyOf(one, other), Index(KeyOf(one, other)));
            // The same two meet at every point between them.
            if (length > shortest[key] + Spare + BesideBoth || numbers[one] == other + 1)
                return;
            if (numbers[one] == 0)
                used.Add(one);
            numbers[one] = other + 1;
            if (Through(one, other, length) is not { } solid || solid > shortest[key] + Spare)
                return;
            lines.Add(new Line(one, other, solid));
            if (solid < shortest[key])
            {
                shortest[key] = solid;
                if (joins.Second != Void && joins.Place == Place.Channel)
                    between = MathF.Min(between, solid);
            }
            if (lines.Count == 4 * MostLines)
                Trim();
        }

        // Leaves the shortest between each two regions.
        void Trim()
        {
            lines = [.. lines.GroupBy(it => KeyOf(it.One, it.Other)).SelectMany(it =>
                it.Where(line => line.Voxels <= shortest[Index(it.Key)] + Spare).OrderBy(line => line.Voxels).Take(MostLines))];
        }
    }

    /// <summary>How much solid is on the line between two points, in voxels. Null if anything empty lies between, apart from the two ends.</summary>
    private float? Through(int one, int other, float length)
    {
        var (from, to) = (grid.PlaceMm(one), grid.PlaceMm(other));
        var steps = Math.Max(1, (int)MathF.Ceiling(length * 2));
        var step = length / steps;
        var (start, end, before) = (-1f, -1f, 0f);
        for (var i = 0; i <= steps; i++)
        {
            var here = solid.Distance(Vector3.Lerp(from, to, i / (float)steps));
            if (here < 0 && start < 0)
                start = i == 0 ? 0 : (i - 1 + (before / (before - here))) * step;
            else if (here < 0 && end >= 0)
                return null; // Solid again.
            else if (here >= 0 && start >= 0 && end < 0)
                end = (i - 1 + (before / (before - here))) * step;
            before = here;
        }
        return start < 0 ? 0 : (end < 0 ? length : end) - start;
    }

    private Dictionary<Key, Wall> Measure(List<Line> near, Mesh surface, CancellationToken cancel)
    {
        if (near.Count == 0)
            return new Dictionary<Key, Wall>();
        // Only triangles beside the ends of a line are needed.
        foreach (var it in near)
        {
            foreach (var end in new[] { it.One, it.Other })
            {
                grid.Notes[end] |= FluidGrid.Seen;
                foreach (var way in grid.All)
                    grid.Notes[end + way] |= FluidGrid.Seen;
            }
        }
        var triangles = new Dictionary<int, List<(Vector3 A, Vector3 B, Vector3 C)>>();
        var count = surface.nTriangleCount();
        for (var i = 0; i < count; i++)
        {
            if ((i & 0xFFFFF) == 0)
                cancel.ThrowIfCancellationRequested();
            surface.GetTriangle(i, out var a, out var b, out var c);
            // The point of a region that it faces: the nearest one in front of it.
            var middle = (a + b + c) / 3;
            var (x, y, z) = grid.Nearest(middle);
            if (x < 1 || y < 1 || z < 1 || x > grid.CountX - 2 || y > grid.CountY - 2 || z > grid.CountZ - 2)
                continue;
            var centre = grid.Number(x, y, z);
            if ((grid.Notes[centre] & FluidGrid.Seen) == 0 && !grid.IsBeside(centre, FluidGrid.Seen))
                continue;
            var across = Vector3.Cross(b - a, c - a);
            if (across == Vector3.Zero)
                continue;
            var (found, distance) = (-1, float.PositiveInfinity);
            Consider(centre);
            foreach (var way in grid.All)
                Consider(centre + way);
            if (found < 0 || (grid.Notes[found] & FluidGrid.Seen) == 0)
                continue;
            if (!triangles.TryGetValue(found, out var list))
                triangles[found] = list = [];
            list.Add((a, b, c));

            void Consider(int at)
            {
                if ((grid.What[at] & FluidGrid.NotSolid) == 0 || grid.OwnerOf(at) == 0)
                    return;
                var away = grid.PlaceMm(at) - middle;
                if (Vector3.Dot(away, across) >= 0 && away.LengthSquared() < distance)
                    (found, distance) = (at, away.LengthSquared());
            }
        }

        var results = new Dictionary<Key, Wall>();
        var gate = new Lock();
        Parallel.ForEach(near, new ParallelOptions { CancellationToken = cancel }, pair =>
        {
            var key = KeyOf(pair.One, pair.Other);
            Wall? soFar;
            lock (gate)
                soFar = results.GetValueOrDefault(key);
            // Each corner of the triangles at one end, and the triangles around the other end. A little further than the best so far
            // is measured too, so that the same part always gives the same place.
            var limit = soFar is null ? float.PositiveInfinity : (float)soFar.ThicknessMm;
            var (least, middle) = (float.PositiveInfinity, Vector3.Zero);
            Corners(pair.One, pair.Other, key, limit, ref least, ref middle);
            Corners(pair.Other, pair.One, key, limit, ref least, ref middle);
            if (!float.IsFinite(least))
                return;
            lock (gate)
            {
                if (!results.TryGetValue(key, out var before) || least < before.ThicknessMm
                    || (least == before.ThicknessMm && (middle.Z, middle.Y, middle.X).CompareTo((before.MiddleMm.Z, before.MiddleMm.Y, before.MiddleMm.X)) < 0))
                    results[key] = new Wall(key.First, key.Second, least, middle);
            }
        });
        // Two regions without a triangle between them touch.
        foreach (var it in near)
        {
            var key = KeyOf(it.One, it.Other);
            if (!results.ContainsKey(key))
                results[key] = new Wall(key.First, key.Second, it.Voxels * grid.VoxelSizeMm, (grid.PlaceMm(it.One) + grid.PlaceMm(it.Other)) / 2);
        }
        return results;

        void Corners(int from, int to, Key key, float limit, ref float least, ref Vector3 middle)
        {
            if (!triangles.TryGetValue(from, out var ones))
                return;
            Near(to, ref least, ref middle);
            foreach (var way in grid.All)
                if (grid.OwnerOf(to + way) == grid.OwnerOf(to) && PlaceOf(to + way) <= key.Place)
                    Near(to + way, ref least, ref middle);

            void Near(int at, ref float least, ref Vector3 middle)
            {
                if (!triangles.TryGetValue(at, out var others))
                    return;
                foreach (var other in others)
                {
                    var reach = MathF.Max(Vector3.Distance(other.A, other.B), Vector3.Distance(other.A, other.C));
                    foreach (var one in ones)
                    {
                        Corner(one.A, other, reach, limit, ref least, ref middle);
                        Corner(one.B, other, reach, limit, ref least, ref middle);
                        Corner(one.C, other, reach, limit, ref least, ref middle);
                    }
                }
            }
        }
    }

    /// <summary>
    /// From a corner of one triangle to another triangle. Two edges that cross could be nearer, by far less than a hundredth of a voxel.
    /// </summary>
    private static void Corner(Vector3 corner, in (Vector3 A, Vector3 B, Vector3 C) triangle, float reach, float limit, ref float least, ref Vector3 middle)
    {
        // The rest is slower, and most are further away than the nearest so far.
        if (Vector3.Distance(corner, triangle.A) - reach > MathF.Min(least, limit))
            return;
        var nearest = Nearest(corner, triangle);
        var distance = Vector3.Distance(corner, nearest);
        if (distance < least)
            (least, middle) = (distance, (corner + nearest) / 2);
    }

    /// <summary>The point of a triangle nearest to a point, by which corner, edge or face it lies in front of.</summary>
    private static Vector3 Nearest(Vector3 point, in (Vector3 A, Vector3 B, Vector3 C) it)
    {
        var (ab, ac, normal) = (it.B - it.A, it.C - it.A, Vector3.Cross(it.B - it.A, it.C - it.A));
        var (toA, square) = (point - it.A, normal.LengthSquared());
        if (square > 0)
        {
            // Its weights, if it lies in front of the face.
            var second = Vector3.Dot(Vector3.Cross(toA, ac), normal) / square;
            var third = Vector3.Dot(Vector3.Cross(ab, toA), normal) / square;
            if (second >= 0 && third >= 0 && second + third <= 1)
                return it.A + (ab * second) + (ac * third);
        }
        var (one, two, three) = (OnEdge(point, it.A, it.B), OnEdge(point, it.B, it.C), OnEdge(point, it.C, it.A));
        var best = Vector3.DistanceSquared(point, one) <= Vector3.DistanceSquared(point, two) ? one : two;
        return Vector3.DistanceSquared(point, best) <= Vector3.DistanceSquared(point, three) ? best : three;

        static Vector3 OnEdge(Vector3 point, Vector3 from, Vector3 to)
        {
            var edge = to - from;
            var length = edge.LengthSquared();
            return length == 0 ? from : from + (edge * Math.Clamp(Vector3.Dot(point - from, edge) / length, 0, 1));
        }
    }
}
