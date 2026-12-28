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
    // shelf, or outwards at the limit as beside the peak of a teardrop hole. It must go on past the lowest point of the
    // patch, because the tip of something that hangs in mid-air is also below the edge of its own patch, but ends there.
    // The solid must also reach there from above the edge without a gap, or a separate wall close by would count.
    // Comparing heights along the surface is fooled by its roughness.
    private const float AsideVoxels = 1.5f;
    private const int DownVoxels = 3;
    private const int Directions = 16;

    // Up to this far above the lowest point, the part stands on the plate. The rounded edge of its base goes on for up to a
    // voxel, and is left out if it is narrow and joined to what stands there. Anything else is the ceiling of a shallow
    // recess, or something that ends just above the plate.
    private const float PlateVoxels = 0.3f;
    private const float BaseEdgeVoxels = 3;

    // The last search, because a check looks at the same surface with two limits.
    private (Mesh Surface, Vector3 Up, float Plate, Vector3[] Points, Triangle[] Triangles, float[] Angles)? _last;

    /// <param name="up">Points away from the build plate, with length 1.</param>
    public IReadOnlyList<Overhang> Find(Mesh surface, float limitDegrees, Vector3 up)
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
            if (!(angles[i] < limitDegrees))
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
        var lowest = new Dictionary<int, float>();
        foreach (var point in next.Keys.ToList())
        {
            var height = Vector3.Dot(points[point], up);
            var patch = Last(point);
            lowest[patch] = lowest.TryGetValue(patch, out var least) ? MathF.Min(least, height) : height;
        }
        var outwards = 1 / MathF.Tan(limitDegrees * MathF.PI / 180);
        var toSupport = Nearest(
            edge.Where(corner => IsHeldUp(points[corner], up, last.Plate, lowest[Last(corner)], outwards)), near, points);
        // PicoGK sometimes leaves a few triangles squeezed into one point, with no edge and no area.
        return [.. flat.GroupBy(i => Last(triangles[i].A))
            .Where(patch => patch.Any(i => Size(triangles[i]) > 0))
            .Select(patch => (Found: Describe(patch), Top: patch.Max(i => Vector3.Dot(Middle(triangles[i]), up)),
                IsOnBase: standing.Contains(patch.Key)))
            .Where(it => it.Top >= last.Plate + field.VoxelSizeMm || it.Found.WidthMm > BaseEdgeVoxels * field.VoxelSizeMm ||
                !it.IsOnBase)
            .Select(it => it.Found)
            .OrderByDescending(it => it.AreaMm2)];

        Overhang Describe(IGrouping<int, int> patch)
        {
            var (width, reach, area, centre) = (0f, 0f, 0.0, Vector3.Zero);
            foreach (var i in patch)
            {
                var triangle = triangles[i];
                var middle = Middle(triangle);
                width = MathF.Max(width, 2 * Away(toEdge, triangle, middle));
                reach = MathF.Max(reach, Away(toSupport, triangle, middle));
                var size = Size(triangle);
                area += size;
                centre += (float)size * middle;
            }
            centre /= (float)Math.Max(area, float.Epsilon);
            var at = Middle(triangles[patch.MinBy(i => Vector3.DistanceSquared(Middle(triangles[i]), centre))]);
            if (float.IsPositiveInfinity(width))
            {
                // A void of a voxel or two can look flat all round, so it has no edge. Use its size instead.
                width = 2 * patch.Max(i => Vector3.Distance(Middle(triangles[i]), at));
            }
            return new Overhang(Flattest(patch, area), width, reach, at, area);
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

    private (Mesh, Vector3, float, Vector3[], Triangle[], float[]) Measure(Mesh surface, Vector3 up)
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
        return (surface, up, plate, points, triangles, angles);
    }

    private bool IsHeldUp(Vector3 at, Vector3 up, float plate, float lowest, float outwards)
    {
        var side = Vector3.Normalize(Vector3.Cross(up, MathF.Abs(up.X) < 0.5f ? Vector3.UnitX : Vector3.UnitY));
        var across = Vector3.Cross(up, side);
        var voxel = field.VoxelSizeMm;
        var deepest = DownVoxels + (int)MathF.Ceiling((Vector3.Dot(at, up) - lowest) / voxel);
        for (var i = 0; i < Directions; i++)
        {
            var (sin, cos) = MathF.SinCos(2 * MathF.PI * i / Directions);
            var beside = side * cos + across * sin;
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
            for (var down = 0; down <= deepest; down++)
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
