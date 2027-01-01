using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// Finds the undersides that are flatter than an angle to the build plate. The angle comes from the distances, because the
/// triangles of a curved surface are up to 20° off.
/// </summary>
internal sealed class Overhangs(DistanceField field)
{
    // To hold up the edge of a patch, there must be solid beside it that goes on downwards, either straight down as under a
    // shelf, or outwards at the limit as beside the peak of a teardrop hole. What hangs in
    // mid-air can seem to hold up its own patch, so that is looked for separately.
    // The solid must also reach there from above the edge without a gap, or a separate wall close by would count.
    // Comparing heights along the surface is fooled by its roughness.
    private const float AsideVoxels = 1.5f;
    private const int DownVoxels = 3;
    private const int Directions = 16;

    // Up to this far above the lowest point, the part stands on the plate. The rounded edge of its base goes on for up to a
    // voxel, and is left out if it is narrow, joined to what stands there, and has open air beside and above it. Anything
    // else is the ceiling of a shallow recess or groove, or something that ends just above the plate.
    private const float PlateVoxels = 0.3f;
    private const float BaseEdgeVoxels = 3;

    // Something that starts in mid-air rises this far before it meets anything lower. Less could be roughness. The patches up
    // to a few voxels above its lowest point belong to it.
    private const float StartVoxels = 0.5f;
    private const float AroundVoxels = 3;

    // A walk along an underside, to find what holds it up on each side.
    private const float StepVoxels = 0.5f;
    private const float SteepestWalk = 4;
    private const float InsideVoxels = 2;
    private const int WalkDirections = 32;
    private const float LeastTowards = 0.7f; // Within 45° of the walk.

    // The last search, because a check looks at the same surface with two limits.
    private (Mesh Surface, Vector3 Up, float Plate, Vector3[] Points, Triangle[] Triangles, float[] Angles,
        List<(int Start, List<int> Around)> Starts)? _last;

    /// <param name="up">Points away from the build plate, with length 1.</param>
    /// <param name="bridgeMm">The longest bridge to leave out of <see cref="Overhang.UnbridgedMm"/>.</param>
    /// <param name="leftOut">Corners of surfaces to ignore, because they are only rounding.</param>
    public IReadOnlyList<Overhang> Find(Mesh surface, float limitDegrees, Vector3 up, float bridgeMm, IReadOnlySet<int> leftOut) =>
        [.. FindPatches(surface, limitDegrees, up, bridgeMm, leftOut).Select(it => it.Found)];

    /// <summary>The same, each with its triangles. Something that starts in mid-air without a flat underside has none.</summary>
    public IReadOnlyList<(Overhang Found, int[] Triangles)> FindPatches(
        Mesh surface, float limitDegrees, Vector3 up, float bridgeMm, IReadOnlySet<int> leftOut)
    {
        if (_last is not { } last || last.Surface != surface || last.Up != up)
            _last = last = Measure(surface, up);
        var (points, triangles, angles) = (last.Points, last.Triangles, last.Angles);

        // Triangles that share a corner belong to the same patch.
        var next = new Dictionary<int, int>();
        int Last(int point)
        {
            while (next[point] != point)
                point = next[point] = next[next[point]];
            return point;
        }
        var flat = new List<int>();
        for (var i = 0; i < triangles.Length; i++)
        {
            if (!(angles[i] < limitDegrees) || leftOut.Contains(triangles[i].A))
                continue;
            flat.Add(i);
            var (a, b, c) = (triangles[i].A, triangles[i].B, triangles[i].C);
            next.TryAdd(a, a);
            next.TryAdd(b, b);
            next.TryAdd(c, c);
            next[Last(b)] = Last(a);
            next[Last(c)] = Last(a);
        }

        // Corners at the edge of a patch, and the patches that touch what stands on the plate.
        var edge = new HashSet<int>();
        var standing = new HashSet<int>();
        for (var i = 0; i < triangles.Length; i++)
        {
            if (angles[i] < limitDegrees)
                continue;
            foreach (var corner in (ReadOnlySpan<int>)[triangles[i].A, triangles[i].B, triangles[i].C])
            {
                if (!next.ContainsKey(corner))
                    continue;
                edge.Add(corner);
                if (Vector3.Dot(Middle(triangles[i]), up) < last.Plate + PlateVoxels * field.VoxelSizeMm)
                    standing.Add(Last(corner));
            }
        }

        var near = new Dictionary<int, List<int>>();
        foreach (var i in flat)
        {
            var (a, b, c) = (triangles[i].A, triangles[i].B, triangles[i].C);
            foreach (var (from, to) in (ReadOnlySpan<(int, int)>)[(a, b), (b, c), (c, a)])
            {
                Neighbours(from).Add(to);
                Neighbours(to).Add(from);
            }
        }
        List<int> Neighbours(int point) => near.TryGetValue(point, out var list) ? list : near[point] = [];

        var toEdge = Nearest(edge, near, points);
        var outwards = 1 / MathF.Tan(limitDegrees * MathF.PI / 180);
        var toSupport = Nearest(
            edge.Where(corner => IsHeldUp(points[corner], up, last.Plate, outwards)), near, points);

        // Patches near a point that starts in mid-air, and those points that aren't near any.
        var hanging = new HashSet<int>();
        var alone = new List<Overhang>();
        foreach (var (start, around) in last.Starts)
        {
            if (leftOut.Contains(start))
                continue;
            var patches = around.Where(next.ContainsKey).Select(Last).ToHashSet();
            hanging.UnionWith(patches);
            if (patches.Count == 0)
                alone.Add(new Overhang(0, 0, float.PositiveInfinity, float.PositiveInfinity, points[start], 0));
        }

        // PicoGK sometimes leaves a few triangles squeezed into one point, with no edge and no area.
        return [.. flat.GroupBy(i => Last(triangles[i].A))
            .Where(patch => patch.Any(i => Size(triangles[i]) > 0))
            .Select(patch => (Found: Describe(patch), Triangles: patch.ToArray(), Top: patch.Max(i => Vector3.Dot(Middle(triangles[i]), up)),
                IsOnBase: standing.Contains(patch.Key) && patch.All(i => IsOuterEdge(Middle(triangles[i]), up))))
            .Where(it => it.Top >= last.Plate + field.VoxelSizeMm || it.Found.WidthMm > BaseEdgeVoxels * field.VoxelSizeMm ||
                !it.IsOnBase)
            .Select(it => (it.Found, it.Triangles))
            .OrderByDescending(it => it.Found.AreaMm2), .. alone.Select(it => (it, Array.Empty<int>()))];

        Overhang Describe(IGrouping<int, int> patch)
        {
            var (width, reach, area, centre) = (0f, 0f, 0.0, Vector3.Zero);
            var (min, max) = (new Vector3(float.PositiveInfinity), new Vector3(float.NegativeInfinity));
            foreach (var i in patch)
            {
                var triangle = triangles[i];
                var middle = Middle(triangle);
                width = MathF.Max(width, 2 * Away(toEdge, triangle, middle));
                reach = MathF.Max(reach, Away(toSupport, triangle, middle));
                var size = Size(triangle);
                area += size;
                centre += (float)size * middle;
                foreach (var corner in (ReadOnlySpan<int>)[triangle.A, triangle.B, triangle.C])
                    (min, max) = (Vector3.Min(min, points[corner]), Vector3.Max(max, points[corner]));
            }
            centre /= (float)Math.Max(area, float.Epsilon);
            var at = Middle(triangles[patch.MinBy(i => Vector3.DistanceSquared(Middle(triangles[i]), centre))]);
            if (float.IsPositiveInfinity(width))
            {
                // A void of a voxel or two can look flat all round, so it has no edge. Use its size instead.
                width = 2 * patch.Max(i => Vector3.Distance(Middle(triangles[i]), at));
            }
            if (hanging.Contains(patch.Key))
                reach = float.PositiveInfinity;
            return new Overhang(Flattest(patch, area), width, reach, Unbridged(patch, MathF.Max(width, reach)), at, area) { SizeMm = max - min };
        }

        // Point by point, because a ledge can be joined to a bridge.
        float Unbridged(IEnumerable<int> patch, float widest)
        {
            if (!(bridgeMm > 0) || !float.IsFinite(widest))
                return widest;
            var least = 0f;
            foreach (var (triangle, middle, away) in patch
                .Select(i => (Triangle: triangles[i], Middle: Middle(triangles[i])))
                .Select(it => (it.Triangle, it.Middle, Away: MathF.Max(
                    2 * Away(toEdge, it.Triangle, it.Middle), Away(toSupport, it.Triangle, it.Middle))))
                .OrderByDescending(it => it.Away))
            {
                // Straight across a bridge, which matters at its open ends.
                var nearest = toSupport.TryGetValue(triangle.A, out var corner) ? points[corner] - middle : Vector3.Zero;
                if (away <= field.VoxelSizeMm || !IsBridged(middle, nearest, up, last.Plate, outwards, bridgeMm))
                    return MathF.Max(away, least);
                // The walk starts this far in, so a ledge as narrow as this beside a bridge isn't seen.
                least = MathF.Min(InsideVoxels * field.VoxelSizeMm, widest);
            }
            return least;
        }

        // A tenth of the area is flatter than this, so that a single triangle can't decide it.
        double Flattest(IEnumerable<int> patch, double area)
        {
            var sum = 0.0;
            foreach (var i in patch.OrderBy(i => angles[i]))
            {
                sum += Size(triangles[i]);
                if (sum >= 0.1 * area)
                    return angles[i];
            }
            return limitDegrees;
        }

        float Away(Dictionary<int, int> nearest, Triangle triangle, Vector3 from)
        {
            var least = float.PositiveInfinity;
            foreach (var corner in (ReadOnlySpan<int>)[triangle.A, triangle.B, triangle.C])
            {
                if (nearest.TryGetValue(corner, out var to))
                    least = MathF.Min(least, Vector3.Distance(from, points[to]));
            }
            return least;
        }

        Vector3 Middle(Triangle triangle) => (points[triangle.A] + points[triangle.B] + points[triangle.C]) / 3;

        double Size(Triangle triangle) => Vector3.Cross(
            points[triangle.B] - points[triangle.A], points[triangle.C] - points[triangle.A]).Length() / 2;
    }

    private (Mesh, Vector3, float, Vector3[], Triangle[], float[], List<(int, List<int>)>) Measure(Mesh surface, Vector3 up)
    {
        var points = new Vector3[surface.nVertexCount()];
        var plate = float.PositiveInfinity;
        for (var i = 0; i < points.Length; i++)
        {
            points[i] = surface.vecVertexAt(i);
            plate = MathF.Min(plate, Vector3.Dot(points[i], up));
        }
        var triangles = new Triangle[surface.nTriangleCount()];
        for (var i = 0; i < triangles.Length; i++)
            triangles[i] = surface.oTriangleAt(i);

        var angles = new float[triangles.Length];
        Parallel.For(0, triangles.Length, i =>
        {
            var (a, b, c) = (points[triangles[i].A], points[triangles[i].B], points[triangles[i].C]);
            var middle = (a + b + c) / 3;
            var outwards = field.Normal(middle);
            if (outwards == Vector3.Zero)
            {
                outwards = Vector3.Cross(b - a, c - a);
                outwards = outwards == Vector3.Zero ? up : Vector3.Normalize(outwards);
            }
            // What stands on the build plate needs no support.
            angles[i] = Vector3.Dot(middle, up) < plate + PlateVoxels * field.VoxelSizeMm
                ? 180
                : MathF.Acos(Math.Clamp(-Vector3.Dot(outwards, up), -1, 1)) * 180 / MathF.PI;
        });
        return (surface, up, plate, points, triangles, angles, FindStarts(points, triangles, up, plate));
    }

    /// <summary>
    /// Where the part starts in mid-air when it is printed from the plate up: the lowest points of undersides that rise by
    /// <see cref="StartVoxels"/> before they meet anything lower. Gives each with the points just above it.
    /// </summary>
    private List<(int Start, List<int> Around)> FindStarts(Vector3[] points, Triangle[] triangles, Vector3 up, float plate)
    {
        var heights = new float[points.Length];
        for (var i = 0; i < points.Length; i++)
            heights[i] = Vector3.Dot(points[i], up);
        bool IsLower(int a, int b) => heights[a] < heights[b] || (heights[a] == heights[b] && a < b);

        var isLowest = new bool[points.Length];
        Array.Fill(isLowest, true);
        foreach (var it in triangles)
        {
            isLowest[IsLower(it.A, it.B) ? it.B : it.A] = false;
            isLowest[IsLower(it.B, it.C) ? it.C : it.B] = false;
            isLowest[IsLower(it.C, it.A) ? it.A : it.C] = false;
        }
        var lowest = new List<int>();
        for (var i = 0; i < points.Length; i++)
        {
            // The lowest point of a hollow faces up, and rests on what is under it.
            if (isLowest[i] && heights[i] >= plate + PlateVoxels * field.VoxelSizeMm && Vector3.Dot(field.Normal(points[i]), up) <= 0)
                lowest.Add(i);
        }
        if (lowest.Count == 0)
            return [];

        // The triangles at each point, one point after another.
        var ends = new int[points.Length + 1];
        foreach (var it in triangles)
        {
            ends[it.A]++;
            ends[it.B]++;
            ends[it.C]++;
        }
        for (var i = 1; i < ends.Length; i++)
            ends[i] += ends[i - 1];
        var at = new int[3 * triangles.Length];
        for (var i = 0; i < triangles.Length; i++)
        {
            at[--ends[triangles[i].A]] = i;
            at[--ends[triangles[i].B]] = i;
            at[--ends[triangles[i].C]] = i;
        }

        var starts = new List<(int, List<int>)>();
        foreach (var start in lowest)
        {
            // Rises from the lowest point like water, always over the lowest edge.
            var (around, seen) = (new List<int>(), new HashSet<int> { start });
            var waiting = new PriorityQueue<int, float>();
            waiting.Enqueue(start, heights[start]);
            var (level, meetsLower) = (heights[start], false);
            while (waiting.TryDequeue(out var point, out var height) && height <= heights[start] + AroundVoxels * field.VoxelSizeMm)
            {
                level = MathF.Max(level, height);
                if (point != start && IsLower(point, start))
                {
                    meetsLower = true;
                    break;
                }
                around.Add(point);
                for (var i = ends[point]; i < ends[point + 1]; i++)
                {
                    var it = triangles[at[i]];
                    foreach (var other in (ReadOnlySpan<int>)[it.A, it.B, it.C])
                    {
                        if (seen.Add(other))
                            waiting.Enqueue(other, heights[other]);
                    }
                }
            }
            if (!meetsLower || level - heights[start] > StartVoxels * field.VoxelSizeMm)
                starts.Add((start, around));
        }
        return starts;
    }

    /// <summary>Whether something holds up the underside on two opposite sides of a point, at most this far apart.</summary>
    /// <param name="nearest">From the point to the nearest thing that holds the underside up. Tried first.</param>
    private bool IsBridged(Vector3 at, Vector3 nearest, Vector3 up, float plate, float outwards, float longestMm)
    {
        var (side, across) = Level(up);
        // A walk along the open end of a bridge would step over the edge, so start a little way in, on the side with solid.
        var inwards = Vector3.Zero;
        for (var i = 0; i < Directions; i++)
        {
            var (sin, cos) = MathF.SinCos(2 * MathF.PI * i / Directions);
            var beside = side * cos + across * sin;
            if (field.Distance(at + (beside * InsideVoxels + up) * field.VoxelSizeMm) < 0)
                inwards += beside;
        }
        if (Along(inwards) is { } inside)
        {
            for (var moved = 0f; moved < InsideVoxels; moved += StepVoxels)
            {
                var next = at;
                if (Follow(ref next, inside, up, outwards) != Step.Underside)
                    break;
                at = next;
            }
        }
        if (Along(nearest) is { } straight && IsHeldBothWays(straight))
            return true;
        for (var i = 0; i < WalkDirections; i++)
        {
            var (sin, cos) = MathF.SinCos(MathF.PI * i / WalkDirections);
            if (IsHeldBothWays(side * cos + across * sin))
                return true;
        }
        return false;

        Vector3? Along(Vector3 direction)
        {
            direction -= up * Vector3.Dot(direction, up);
            return direction.Length() > field.VoxelSizeMm / 100 ? Vector3.Normalize(direction) : null;
        }

        bool IsHeldBothWays(Vector3 beside)
        {
            var one = ToSupport(at, beside, up, plate, outwards, longestMm);
            return one + ToSupport(at, -beside, up, plate, outwards, longestMm - one) <= longestMm;
        }
    }

    /// <summary>
    /// How far away, measured level, the underside meets something that holds it up. Infinite if it ends in open air first,
    /// or goes on for longer than the limit.
    /// </summary>
    private float ToSupport(Vector3 at, Vector3 beside, Vector3 up, float plate, float outwards, float longestMm)
    {
        var step = StepVoxels * field.VoxelSizeMm;
        for (var away = step; away <= longestMm; away += step)
        {
            var before = at;
            switch (Follow(ref at, beside, up, outwards))
            {
                case Step.Wall:
                    return IsHeldUp(before, up, plate, outwards, beside) ? away : float.PositiveInfinity;
                case Step.Air:
                    return float.PositiveInfinity;
            }
            // The part stands on the plate here, beside a shallow groove.
            if (Vector3.Dot(at, up) < plate + PlateVoxels * field.VoxelSizeMm)
                return away;
            // Steeper than the limit, so the strip ends here, as it does in Find.
            if (Vector3.Dot(field.Normal(at), up) > -1 / MathF.Sqrt(1 + (1 / (outwards * outwards))) && IsHeldUp(at, up, plate, outwards, beside))
                return away;
        }
        return float.PositiveInfinity;
    }

    private enum Step { Underside, Wall, Air }

    /// <summary>One step along an underside, up or down with it. Anything that goes down faster than the limit is a wall.</summary>
    private Step Follow(ref Vector3 at, Vector3 beside, Vector3 up, float outwards)
    {
        var step = StepVoxels * field.VoxelSizeMm;
        var most = step * MathF.Min(1 / outwards, SteepestWalk) + step; // With room for roughness.
        at += beside * step;
        for (var moved = 0f; field.Distance(at) < 0; moved += step / 2)
        {
            if (moved > most)
                return Step.Wall;
            at -= up * (step / 2);
        }
        for (var moved = 0f; field.Distance(at + up * (step / 2)) >= 0; moved += step / 2)
        {
            if (moved > most)
                return Step.Air;
            at += up * (step / 2);
        }
        return Step.Underside;
    }

    /// <param name="towards">
    /// Only what is on this side counts. A chamfer on the free end of a ledge is held up by the ledge behind it. Any side if zero.
    /// </param>
    private bool IsHeldUp(Vector3 at, Vector3 up, float plate, float outwards, Vector3 towards = default)
    {
        var (side, across) = Level(up);
        var voxel = field.VoxelSizeMm;
        for (var i = 0; i < Directions; i++)
        {
            var (sin, cos) = MathF.SinCos(2 * MathF.PI * i / Directions);
            var beside = side * cos + across * sin;
            if (towards != Vector3.Zero && Vector3.Dot(beside, towards) < LeastTowards)
                continue;
            if (IsJoined(beside) && (GoesDown(beside, 0) || GoesDown(beside, outwards)))
                return true;
        }
        return false;

        bool IsJoined(Vector3 beside)
        {
            for (var aside = 0f; aside <= AsideVoxels; aside += 0.5f)
            {
                if (!(field.Distance(at + (beside * aside + up) * voxel) < 0))
                    return false;
            }
            return true;
        }

        bool GoesDown(Vector3 beside, float aside)
        {
            for (var down = 0; down <= DownVoxels; down++)
            {
                var point = at + (beside * (AsideVoxels + aside * Math.Max(down - 1, 0)) - up * down) * voxel;
                // The build plate holds things up too, but only what reaches it.
                var tooLow = plate + PlateVoxels / 2 * voxel - Vector3.Dot(point, up);
                if (tooLow >= 0)
                    return field.Distance(point + up * tooLow) < 0;
                if (!(field.Distance(point) < 0))
                    return false;
            }
            return true;
        }
    }

    private bool IsOuterEdge(Vector3 at, Vector3 up)
    {
        var (side, across) = Level(up);
        for (var i = 0; i < Directions; i++)
        {
            var (sin, cos) = MathF.SinCos(2 * MathF.PI * i / Directions);
            for (var aside = 1; aside <= 2; aside++)
            {
                if (field.Distance(at + ((side * cos + across * sin) * aside + up) * field.VoxelSizeMm) > 0)
                    return true;
            }
        }
        return false;
    }

    private static (Vector3 Side, Vector3 Across) Level(Vector3 up)
    {
        var side = Vector3.Normalize(Vector3.Cross(up, MathF.Abs(up.X) < 0.5f ? Vector3.UnitX : Vector3.UnitY));
        return (side, Vector3.Cross(up, side));
    }

    /// <summary>For each point of the patches, the nearest of these points, found by spreading out from them.</summary>
    private static Dictionary<int, int> Nearest(IEnumerable<int> from, Dictionary<int, List<int>> near, Vector3[] points)
    {
        var nearest = new Dictionary<int, int>();
        var waiting = new PriorityQueue<(int Point, int From), float>();
        foreach (var point in from)
            waiting.Enqueue((point, point), 0);
        while (waiting.TryDequeue(out var next, out _))
        {
            if (!nearest.TryAdd(next.Point, next.From))
                continue;
            foreach (var other in near[next.Point])
            {
                if (!nearest.ContainsKey(other))
                    waiting.Enqueue((other, next.From), Vector3.Distance(points[other], points[next.From]));
            }
        }
        return nearest;
    }
}
