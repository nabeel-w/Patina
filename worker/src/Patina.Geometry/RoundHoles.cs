using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// Finds round holes, whichever way they point. From every triangle it goes straight out into the empty space. In a round
/// hole, that leads across the axis to a face looking straight back, so the points halfway all lie on the axis. From
/// there it measures the hole in slices, going along the axis until the wall is no longer round.
/// </summary>
internal sealed class RoundHoles(DistanceField field)
{
    // A slice is measured in this many directions.
    private const int Rays = 72;

    // How far from parallel the two faces may be. Voxels turn the direction of a small hole's wall by a few degrees.
    private static readonly float FacesBack = MathF.Cos(15 * MathF.PI / 180);

    private const int BatchSize = 1 << 18;
    private const int LeastHits = 6;

    // Wide on purpose. What is reported says how round it is, and the check decides.
    private const float LeastRoundDegrees = 180, MostOffRound = 0.02f;

    // The radius may change this much from one slice to the next, so a draft is followed but a countersink isn't.
    private const float StepVoxels = 0.3f;

    // The wall is straight where the diameter stays this close to the narrowest.
    private const double StraightVoxels = 0.1;

    // And where its middle stays this close to the line between its ends.
    private const float BentVoxels = 0.25f;

    // Something open at the side is only like a hole if most of it is round. An open notch is round for less.
    private const float LeastRoundIfOpen = 200;

    // Beyond this many radii, a direction counts as open. The peak of a teardrop with sides of 65° is at 2.4.
    private const float ReachRadii = 3.5f;

    private readonly float _voxel = field.VoxelSizeMm;

    private readonly record struct Hit(Vector3 Middle, Vector3 Normal, float Width);

    private readonly record struct Slice(Vector3 Centre, float Radius, float RoundDegrees, float OffRound);

    public IReadOnlyList<RoundHole> Find(Mesh surface, float fromMm, float toMm)
    {
        toMm = MathF.Min(toMm, field.LongestMm);
        var cells = new Dictionary<(int, int, int), List<Hit>>();
        foreach (var hit in Hits(surface, fromMm, toMm))
        {
            var cell = Cell(hit.Middle);
            if (!cells.TryGetValue(cell, out var list))
                cells[cell] = list = [];
            list.Add(hit);
        }
        var holes = new List<RoundHole>();
        // The most hits first, because they give the best start. Then by place, so that the answer is always the same.
        foreach (var (cell, hits) in cells.Where(it => it.Value.Count >= LeastHits).OrderByDescending(it => it.Value.Count).ThenBy(it => it.Key))
        {
            var centre = hits.Aggregate(Vector3.Zero, (sum, hit) => sum + hit.Middle) / hits.Count;
            var radius = hits.Select(hit => hit.Width).Order().ElementAt(hits.Count / 2) / 2;
            if (holes.Any(hole => IsPartOf(hole, centre, radius)) || Axis(hits) is not { } axis)
                continue;
            if ((Follow(centre, axis, radius) ?? OpenAtSide(centre, axis, radius)) is { } found && !holes.Any(hole => IsPartOf(hole, found.CentreMm, (float)found.WidestMm / 2)))
                holes.Add(found);
        }
        return [.. holes.Where(hole => hole.WidestMm >= fromMm && hole.NarrowestMm <= toMm)];
    }

    private List<Hit> Hits(Mesh surface, float from, float to)
    {
        var found = new List<Hit>();
        var count = surface.nTriangleCount();
        var batch = new (Vector3 A, Vector3 B, Vector3 C)[Math.Min(count, BatchSize)];
        for (var start = 0; start < count; start += BatchSize)
        {
            var size = Math.Min(BatchSize, count - start);
            for (var i = 0; i < size; i++)
                surface.GetTriangle(start + i, out batch[i].A, out batch[i].B, out batch[i].C);
            var hits = new Hit?[size];
            Parallel.For(0, size, i =>
            {
                var (a, b, c) = batch[i];
                if (Vector3.Cross(b - a, c - a) != Vector3.Zero)
                    hits[i] = Across((a + b + c) / 3, from, to);
            });
            found.AddRange(hits.OfType<Hit>());
        }
        return found;
    }

    private Hit? Across(Vector3 from, float least, float most)
    {
        var normal = field.Normal(from);
        if (normal == Vector3.Zero || !(Reach(from + normal * _voxel / 2, normal, most) is { } rest))
            return null;
        var width = rest + _voxel / 2;
        return width >= least && Vector3.Dot(normal, field.Normal(from + normal * width)) <= -FacesBack
            ? new Hit(from + normal * (width / 2), normal, width)
            : null;
    }

    /// <summary>The distance through empty space to the next face, or null if there is none that near. 0 inside the solid.</summary>
    private float? Reach(Vector3 from, Vector3 direction, float most)
    {
        var step = _voxel / 2;
        var before = field.Distance(from);
        if (!(before > 0))
            return 0;
        for (var travelled = step; travelled <= most + step; travelled += step)
        {
            var here = field.Distance(from + direction * travelled);
            if (here <= 0)
                return travelled - step + step * before / (before - here);
            before = here;
        }
        return null;
    }

    /// <summary>The direction that all the normals are square to, or null if they only face two ways, as between flat walls.</summary>
    private static Vector3? Axis(List<Hit> hits)
    {
        var first = hits[0].Normal;
        var axis = hits.Select(hit => Vector3.Cross(first, hit.Normal)).MaxBy(it => it.LengthSquared());
        if (axis.Length() < 0.5f)
            return null;
        axis = Vector3.Normalize(axis);
        // Turns towards the direction in which the normals add up to the least.
        for (var i = 0; i < 40; i++)
        {
            var along = Vector3.Zero;
            foreach (var hit in hits)
                along += hit.Normal * Vector3.Dot(hit.Normal, axis);
            var next = axis - along / hits.Count;
            if (next.LengthSquared() < 1e-6f)
                return null;
            axis = Vector3.Normalize(next);
        }
        return axis;
    }

    private RoundHole? Follow(Vector3 centre, Vector3 axis, float radius)
    {
        List<Slice> slices = [];
        for (var round = 0; round < 3; round++)
        {
            if (Measure(centre, axis, radius) is not { } start)
                return null;
            slices = [.. Along(start, -axis).Reverse(), start, .. Along(start, axis)];
            var middle = slices[slices.Count / 2];
            (centre, radius) = (middle.Centre, middle.Radius);
            var length = slices[^1].Centre - slices[0].Centre;
            // Over a short length the normals are more exact.
            if (length.Length() < 2 * radius)
                continue;
            axis = Vector3.Normalize(length);
        }
        // The rims are rounded by the voxels, so the slices at the very ends read wide.
        var inner = slices.Count > 4 ? slices[1..^1] : slices;
        var widths = inner.Select(slice => 2.0 * slice.Radius).Order().ToList();
        var (from, to) = (slices[0].Centre, slices[^1].Centre);
        var along = to == from ? axis : Vector3.Normalize(to - from);
        bool IsStraight(Slice slice)
        {
            var beside = slice.Centre - from - Vector3.Dot(slice.Centre - from, along) * along;
            return 2 * slice.Radius <= widths[0] + StraightVoxels * _voxel && beside.Length() <= BentVoxels * _voxel;
        }
        // The slices can miss something thin that sticks out between two of their directions.
        var distance = Vector3.Distance(from, to);
        var isFree = Clear(from, along, (float)widths[0] / 2, distance) >= distance;
        return new RoundHole(
            widths[0], widths[^(1 + widths.Count / 10)], (from + to) / 2, axis, distance + _voxel,
            isFree ? (double)inner.Count(IsStraight) / inner.Count : 0,
            inner.Min(slice => slice.RoundDegrees), inner.Select(slice => (double)slice.OffRound).Order().ElementAt(inner.Count / 2),
            Math.Min(Clear(from, -axis, radius, 2 * radius), Clear(to, axis, radius, 2 * radius)));
    }

    /// <summary>A hole whose wall is nowhere whole, such as one nearly as wide as the tube it goes through.</summary>
    private RoundHole? OpenAtSide(Vector3 centre, Vector3 axis, float radius)
    {
        if (Measure(centre, axis, radius, mayBeOpen: true) is not { RoundDegrees: >= LeastRoundIfOpen } slice)
            return null;
        var clear = Math.Min(Clear(slice.Centre, -axis, slice.Radius, 2 * slice.Radius), Clear(slice.Centre, axis, slice.Radius, 2 * slice.Radius));
        return new RoundHole(2 * slice.Radius, 2 * slice.Radius, slice.Centre, axis, _voxel, 1, slice.RoundDegrees, slice.OffRound, clear, IsOpenAtSide: true);
    }

    private IEnumerable<Slice> Along(Slice start, Vector3 direction)
    {
        var last = start;
        for (var travelled = 0f; travelled < field.LongestMm; travelled += _voxel)
        {
            if (Measure(last.Centre + direction * _voxel, direction, last.Radius) is not { } next
                || MathF.Abs(next.Radius - last.Radius) > StepVoxels * _voxel)
                yield break;
            yield return last = next;
        }
    }

    /// <summary>How far a pin a little narrower than the hole could go on, up to a limit.</summary>
    private double Clear(Vector3 from, Vector3 direction, float radius, float most)
    {
        // The whole end of the pin, closely enough that nothing a voxel wide fits in between.
        var (u, v) = Square(direction);
        var pin = MathF.Max(radius - 0.75f * _voxel, radius / 2);
        var end = new List<Vector3> { Vector3.Zero };
        var rings = (int)MathF.Ceiling(pin / (0.7f * _voxel));
        for (var ring = rings; ring > 0; ring--)
        {
            var offCentre = pin * ring / rings;
            var points = (int)MathF.Ceiling(MathF.Tau * offCentre / (0.7f * _voxel));
            for (var i = 0; i < points; i++)
            {
                var (sin, cos) = MathF.SinCos(i * MathF.Tau / points);
                end.Add((u * cos + v * sin) * offCentre);
            }
        }
        var step = _voxel / 2;
        for (var travelled = step; travelled <= most; travelled += step)
        {
            var at = from + direction * travelled;
            foreach (var point in end)
            {
                if (field.Distance(at + point) <= 0)
                    return travelled;
            }
        }
        return most;
    }

    /// <summary>Fits a circle to the wall in one slice. Null if some of it is open, unless it may be, or it isn't at all round.</summary>
    private Slice? Measure(Vector3 centre, Vector3 axis, float radius, bool mayBeOpen = false)
    {
        var (u, v) = Square(axis);
        Span<Vector2> wall = stackalloc Vector2[Rays];
        for (var round = 0; ; round++)
        {
            for (var i = 0; i < Rays; i++)
            {
                var (sin, cos) = MathF.SinCos(i * MathF.Tau / Rays);
                var reach = Reach(centre, u * cos + v * sin, ReachRadii * radius);
                if (reach == 0 || (reach is null && !mayBeOpen))
                    return null;
                wall[i] = new Vector2(cos, sin) * (reach ?? 2 * ReachRadii * radius); // Too far out to count as wall.
            }
            // Leaves out the peak of a teardrop, whose wall is further away than the rest.
            Span<float> off = stackalloc float[Rays];
            var (x, y, r) = (0f, 0f, radius);
            var near = 0.25f * radius;
            for (var pass = 0; pass < 8; pass++)
            {
                if (Circle(wall, new Vector2(x, y), r, near) is not { } circle)
                    return null;
                (x, y, r) = circle;
                near = MathF.Max(near / 2, MostOffRound * 2 * r);
            }
            if (round < 2)
            {
                centre += u * x + v * y;
                radius = r;
                continue;
            }
            var on = 0;
            var misses = new List<float>(Rays);
            for (var i = 0; i < Rays; i++)
            {
                off[i] = Vector2.Distance(wall[i], new Vector2(x, y)) - r;
                if (off[i] < -near)
                    return null; // Something sticks into the circle.
                if (off[i] > near)
                    continue;
                on++;
                misses.Add(MathF.Abs(off[i]));
            }
            misses.Sort();
            var degrees = on * 360f / Rays;
            // Whatever sticks into the hole counts in full, because it could stop a screw.
            var most = MathF.Max(misses[(int)(0.9 * (misses.Count - 1))], -Least(off));
            return degrees < LeastRoundDegrees
                ? null
                : new Slice(centre + u * x + v * y, r, degrees, most / (2 * r));
        }
    }

    private static float Least(ReadOnlySpan<float> values)
    {
        var least = 0f;
        foreach (var value in values)
            least = MathF.Min(least, value);
        return least;
    }

    /// <summary>The circle that best fits the points near the last one, by least squares.</summary>
    private static (float X, float Y, float Radius)? Circle(ReadOnlySpan<Vector2> points, Vector2 centre, float radius, float near)
    {
        double n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sz = 0, sxz = 0, syz = 0;
        foreach (var point in points)
        {
            if (MathF.Abs(Vector2.Distance(point, centre) - radius) > near)
                continue;
            double x = point.X - centre.X, y = point.Y - centre.Y, z = x * x + y * y;
            (n, sx, sy, sxx, syy, sxy) = (n + 1, sx + x, sy + y, sxx + x * x, syy + y * y, sxy + x * y);
            (sz, sxz, syz) = (sz + z, sxz + x * z, syz + y * z);
        }
        if (n < Rays / 3)
            return null;
        double a = sxx - sx * sx / n, b = sxy - sx * sy / n, c = syy - sy * sy / n;
        double d = (sxz - sx * sz / n) / 2, e = (syz - sy * sz / n) / 2, scale = a * c - b * b;
        if (!(scale > 1e-9 * a * c))
            return null;
        double cx = (d * c - e * b) / scale, cy = (e * a - d * b) / scale;
        var square = (sz - 2 * cx * sx - 2 * cy * sy) / n + cx * cx + cy * cy;
        return square > 0 ? ((float)(cx + centre.X), (float)(cy + centre.Y), (float)Math.Sqrt(square)) : null;
    }

    private bool IsPartOf(RoundHole hole, Vector3 point, float radius)
    {
        var from = point - hole.CentreMm;
        var along = Vector3.Dot(from, hole.Axis);
        return MathF.Abs(along) <= hole.LengthMm / 2 + _voxel
            && (from - along * hole.Axis).Length() <= hole.NarrowestMm / 4
            && 2 * radius >= hole.NarrowestMm - 2 * _voxel && 2 * radius <= hole.WidestMm + 2 * _voxel;
    }

    private static (Vector3, Vector3) Square(Vector3 axis)
    {
        var other = MathF.Abs(axis.X) < 0.6f ? Vector3.UnitX : MathF.Abs(axis.Y) < 0.6f ? Vector3.UnitY : Vector3.UnitZ;
        var u = Vector3.Normalize(Vector3.Cross(axis, other));
        return (u, Vector3.Cross(axis, u));
    }

    private (int, int, int) Cell(Vector3 point) =>
        ((int)MathF.Floor(point.X / (2 * _voxel)), (int)MathF.Floor(point.Y / (2 * _voxel)), (int)MathF.Floor(point.Z / (2 * _voxel)));
}
