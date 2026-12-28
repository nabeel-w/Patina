using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// Finds where two faces are closer together than a limit, through the solid for a wall or through empty space for a gap.
/// From every triangle it goes straight in, or out, to the next face, and counts the distance only if that face is
/// nearly parallel. Shrinking and regrowing the part would be simpler, but it also removes every sharp corner.
/// </summary>
internal sealed class ThinPlaces(DistanceField field)
{
    // Two faces this close to parallel make a wall, or a gap.
    private static readonly float Parallel15 = MathF.Cos(15 * MathF.PI / 180);

    // Between the two, it is a blade: thin near its tip, but not a wall. Ordinary corners are blunter.
    private static readonly float Blade30 = MathF.Cos(30 * MathF.PI / 180);

    // Followed out this far, a wall still ends in a rim, but a sharp edge runs down to nothing.
    private static readonly float Around60 = MathF.Cos(60 * MathF.PI / 180);

    private enum Facing : byte { Around, Blade, Parallel }

    private const int Bins = 200;

    // Middles this close together, or up to twice as far, belong to the same place. Neighbouring triangles are closer.
    private const float CellVoxels = 2;

    // PicoGK takes a lock for every triangle it hands out, so asking from several threads is slower than from one. Reading
    // them all first would need about 1 GB for a 100 mm lattice.
    private const int BatchSize = 1 << 18;

    private readonly float _voxel = field.VoxelSizeMm;

    // The last search, because a check looks at the same walls with two limits.
    private (Mesh Surface, bool Gaps, float Limit, float[] Widths, Vector3[] Middles, Facing[] Facings)? _last;

    /// <param name="region">Leaves out what isn't in this region, but still says what each place is part of.</param>
    public IReadOnlyList<ThinPlace> Find(Mesh surface, float limit, bool gaps, CancellationToken cancel = default, MarkedSurface? region = null)
    {
        // Nothing in the part is wider than the box around it, however large the limit is.
        limit = MathF.Min(limit, field.LongestMm);
        var count = surface.nTriangleCount();
        if (_last is not { } last || last.Surface != surface || last.Gaps != gaps || last.Limit < limit)
        {
            _last = null; // So that the old search can be freed first.
            last = (surface, gaps, limit, new float[count], new Vector3[count], new Facing[count]);
            var batch = new (Vector3 A, Vector3 B, Vector3 C)[Math.Min(count, BatchSize)];
            for (var start = 0; start < count; start += BatchSize)
            {
                var (first, size) = (start, Math.Min(BatchSize, count - start));
                for (var i = 0; i < size; i++)
                    surface.GetTriangle(first + i, out batch[i].A, out batch[i].B, out batch[i].C);
                Parallel.For(0, size, new ParallelOptions { CancellationToken = cancel }, i =>
                {
                    var (a, b, c) = batch[i];
                    // PicoGK sometimes squeezes a triangle into a line or a point, which has no direction and no area.
                    last.Widths[first + i] = Vector3.Cross(b - a, c - a) == Vector3.Zero
                        ? float.NaN
                        : Width((a + b + c) / 3, limit, gaps ? 1 : -1, out last.Middles[first + i], out last.Facings[first + i]);
                });
            }
            _last = last;
        }
        var (widths, middles, facings) = (last.Widths, last.Middles, last.Facings);

        // Both faces of a wall share the same middle, so grouping by where the middle is reports each wall once.
        var places = new List<ThinPlace>();
        var cells = new Dictionary<(int, int, int), List<int>>();
        for (var i = 0; i < count; i++)
        {
            if (!(widths[i] < limit)) // Also when it isn't a number.
                continue;
            var cell = Cell(middles[i], CellVoxels * _voxel);
            if (!cells.TryGetValue(cell, out var list))
                cells[cell] = list = [];
            list.Add(i);
        }
        foreach (var start in cells.Keys.ToList())
        {
            var group = new List<int>();
            var waiting = new Queue<(int, int, int)>();
            waiting.Enqueue(start);
            while (waiting.TryDequeue(out var cell))
            {
                if (!cells.Remove(cell, out var list))
                    continue;
                group.AddRange(list);
                var (x, y, z) = cell;
                for (var dx = -1; dx <= 1; dx++)
                    for (var dy = -1; dy <= 1; dy++)
                        for (var dz = -1; dz <= 1; dz++)
                            if (cells.ContainsKey((x + dx, y + dy, z + dz)))
                                waiting.Enqueue((x + dx, y + dy, z + dz));
            }
            if (group.Count == 0)
                continue; // Already part of an earlier place.
            var best = group.Max(i => facings[i]);
            if (best == Facing.Around)
                continue;
            var whole = Describe(group, best);
            if (region is null)
            {
                places.Add(whole);
                continue;
            }
            // Grouped over the whole part first, because a sharp edge that a region cuts off could look like a wall.
            var marked = group.Where(i => region.Places[i] != MarkedSurface.Place.Outside).ToList();
            var bestMarked = marked.Count == 0 ? Facing.Around : marked.Max(i => facings[i]);
            if (bestMarked == Facing.Around)
                continue;
            var clear = marked.Where(i => facings[i] == bestMarked && region.Places[i] == MarkedSurface.Place.Inside).Sum(Area);
            places.Add(Describe(marked, bestMarked) with { Whole = whole, ClearAreaMm2 = clear });
        }
        return [.. places.OrderByDescending(place => place.AreaMm2)];

        ThinPlace Describe(List<int> group, Facing best)
        {
            var faces = group.Where(i => facings[i] == best).ToList();
            var (centre, min, max) = (Vector3.Zero, middles[faces[0]], middles[faces[0]]);
            foreach (var i in faces)
            {
                centre += middles[i] / faces.Count;
                min = Vector3.Min(min, middles[i]);
                max = Vector3.Max(max, middles[i]);
            }
            var typical = Share(faces, 0.5, out var area);
            var at = faces.Where(i => widths[i] <= typical + limit / Bins).DefaultIfEmpty(faces[0])
                .MinBy(i => Vector3.DistanceSquared(middles[i], centre));
            return new ThinPlace(typical, Share(group, 0.1, out _), Share(group, 0.9, out _), middles[at], min, max, area,
                best == Facing.Parallel);
        }

        double Area(int i)
        {
            surface.GetTriangle(i, out var a, out var b, out var c);
            return Vector3.Cross(b - a, c - a).Length() / 2;
        }

        // The width that this share of the area is below.
        double Share(List<int> group, double share, out double area)
        {
            var bins = new double[Bins];
            area = 0;
            foreach (var i in group)
            {
                var size = Area(i);
                bins[Math.Clamp((int)(widths[i] / limit * Bins), 0, Bins - 1)] += size;
                area += size;
            }
            var sum = 0.0;
            for (var bin = 0; bin < Bins; bin++)
            {
                sum += bins[bin];
                if (sum >= share * area)
                    return (bin + 0.5) / Bins * limit;
            }
            return limit;
        }
    }

    /// <summary>The distance to the opposite face, or NaN if it isn't under the limit or doesn't face back at all.</summary>
    private float Width(Vector3 from, float limit, int sign, out Vector3 middle, out Facing facing)
    {
        middle = default;
        facing = Facing.Around;
        var normal = field.Normal(from);
        var direction = normal * sign;
        var step = _voxel / 2;
        var before = field.Distance(from + direction * step) * sign;
        var width = step;
        if (!(before <= 0))
        {
            for (var travelled = 2 * step; ; travelled += step)
            {
                if (travelled > limit + step)
                    return float.NaN;
                var here = field.Distance(from + direction * travelled) * sign;
                if (here <= 0)
                {
                    width = travelled - step + step * before / (before - here);
                    break;
                }
                before = here;
            }
        }
        middle = from + direction * (width / 2);
        var towards = -Vector3.Dot(normal, field.Normal(from + direction * width));
        facing = towards >= Parallel15 ? Facing.Parallel : towards >= Blade30 ? Facing.Blade : Facing.Around;
        return width < limit && towards >= Around60 ? width : float.NaN;
    }

    private static (int, int, int) Cell(Vector3 point, float size) =>
        ((int)MathF.Floor(point.X / size), (int)MathF.Floor(point.Y / size), (int)MathF.Floor(point.Z / size));

}
