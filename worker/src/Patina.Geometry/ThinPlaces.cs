using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// Finds where two faces are closer together than a limit, through the solid for a wall or through empty space for a gap.
/// From every triangle it goes straight in, or out, to the next face, and counts the distance only if that face is
/// nearly parallel. Shrinking and regrowing the part would be simpler, but it also removes every sharp corner.
/// </summary>
internal sealed class ThinPlaces
{
    // Faces that meet at a corner are never this close to parallel, unless the corner is as sharp as a blade.
    private static readonly float Parallel15 = MathF.Cos(15 * MathF.PI / 180);

    // Followed out this far, a wall still ends in a rim, but a sharp edge runs down to nothing.
    private static readonly float Around60 = MathF.Cos(60 * MathF.PI / 180);

    private const int Bins = 200;

    private readonly float _voxel;
    private readonly float[] _distances;
    private readonly int _countX, _countY, _countZ;
    private readonly Vector3 _origin;

    /// <summary>Copies the distances out of PicoGK, at 4 bytes for each voxel in the box, because reading them one by one is slow.</summary>
    public ThinPlaces(Voxels voxels)
    {
        _voxel = voxels.fVoxelSize;
        voxels.GetVoxelDimensions(out var x, out var y, out var z, out _countX, out _countY, out _countZ);
        _origin = new Vector3(x, y, z);
        var size = (long)_countX * _countY * _countZ;
        if (size > Array.MaxLength)
            throw new PartException("The part is too large to search for thin places. Use a larger voxel size.");
        _distances = new float[size];
        // PicoGK only reads here, so slices can be copied side by side. One at a time, a 100 mm lattice took 9 s.
        var damaged = false;
        Parallel.For(0, _countZ, () => voxels.imgAllocateSlice(out _, Voxels.ESliceAxis.Z), (k, _, slice) =>
        {
            voxels.GetVoxelSlice(k, ref slice, Voxels.ESliceMode.SignedDistance, Voxels.ESliceAxis.Z);
            // Something that isn't a number would never count as reaching a face, and so would hide a thin place.
            if (!Array.TrueForAll(slice.m_afValues, float.IsFinite))
                Volatile.Write(ref damaged, true);
            // Slices are stored from the highest y down.
            for (var j = 0; j < _countY; j++)
                Array.Copy(slice.m_afValues, (_countY - 1 - j) * _countX, _distances, Index(0, j, k), _countX);
            return slice;
        }, _ => { });
        if (damaged)
            throw new PartException("The voxels are damaged, so thin places can't be found.");
    }

    public IReadOnlyList<ThinPlace> Find(Mesh surface, float limit, bool gaps)
    {
        var count = surface.nTriangleCount();
        var widths = new float[count];
        var middles = new Vector3[count];
        var parallel = new bool[count];
        Parallel.For(0, count, i =>
        {
            surface.GetTriangle(i, out var a, out var b, out var c);
            widths[i] = Width((a + b + c) / 3, limit, gaps ? 1 : -1, out middles[i], out parallel[i]);
        });

        // Both faces of a wall share the same middle, so grouping by where the middle is reports each wall once.
        var places = new List<ThinPlace>();
        var cells = new Dictionary<(int, int, int), List<int>>();
        for (var i = 0; i < count; i++)
        {
            if (float.IsNaN(widths[i]))
                continue;
            var cell = Cell(middles[i], limit);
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
            if (group.Any(i => parallel[i]))
                places.Add(Describe(group));
        }
        return [.. places.OrderByDescending(place => place.AreaMm2)];

        ThinPlace Describe(List<int> group)
        {
            var faces = group.Where(i => parallel[i]).ToList();
            var centre = Vector3.Zero;
            foreach (var i in faces)
                centre += middles[i] / faces.Count;
            var typical = Share(faces, 0.5, out var area);
            var at = faces.Where(i => widths[i] <= typical + limit / Bins).DefaultIfEmpty(faces[0])
                .MinBy(i => Vector3.DistanceSquared(middles[i], centre));
            return new ThinPlace(typical, Share(group, 0.1, out _), Share(group, 0.9, out _), middles[at], area);
        }

        // The width that this share of the area is below.
        double Share(List<int> group, double share, out double area)
        {
            var bins = new double[Bins];
            area = 0;
            foreach (var i in group)
            {
                surface.GetTriangle(i, out var a, out var b, out var c);
                var size = Vector3.Cross(b - a, c - a).Length() / 2;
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
    private float Width(Vector3 from, float limit, int sign, out Vector3 middle, out bool parallel)
    {
        middle = default;
        parallel = false;
        var normal = Normal(from);
        var direction = normal * sign;
        var step = _voxel / 2;
        var before = Distance(from + direction * step) * sign;
        var width = step;
        if (!(before <= 0))
        {
            for (var travelled = 2 * step; ; travelled += step)
            {
                if (travelled > limit + step)
                    return float.NaN;
                var here = Distance(from + direction * travelled) * sign;
                if (here <= 0)
                {
                    width = travelled - step + step * before / (before - here);
                    break;
                }
                before = here;
            }
        }
        middle = from + direction * (width / 2);
        var facing = -Vector3.Dot(normal, Normal(from + direction * width));
        parallel = facing >= Parallel15;
        return width < limit && facing >= Around60 ? width : float.NaN;
    }

    private static (int, int, int) Cell(Vector3 point, float size) =>
        ((int)MathF.Floor(point.X / size), (int)MathF.Floor(point.Y / size), (int)MathF.Floor(point.Z / size));

    /// <summary>Outwards. Zero where there is no direction, which then counts as facing nothing.</summary>
    private Vector3 Normal(Vector3 at)
    {
        var (x, y, z) = (new Vector3(_voxel, 0, 0), new Vector3(0, _voxel, 0), new Vector3(0, 0, _voxel));
        var gradient = new Vector3(
            Distance(at + x) - Distance(at - x), Distance(at + y) - Distance(at - y), Distance(at + z) - Distance(at - z));
        return gradient == Vector3.Zero ? gradient : Vector3.Normalize(gradient);
    }

    /// <summary>To the surface, negative inside, between the eight nearest voxels.</summary>
    private float Distance(Vector3 at)
    {
        at = at / _voxel - _origin;
        int x = (int)MathF.Floor(at.X), y = (int)MathF.Floor(at.Y), z = (int)MathF.Floor(at.Z);
        float u = at.X - x, v = at.Y - y, w = at.Z - z;
        return Mix(
            Mix(Mix(Value(x, y, z), Value(x + 1, y, z), u), Mix(Value(x, y + 1, z), Value(x + 1, y + 1, z), u), v),
            Mix(Mix(Value(x, y, z + 1), Value(x + 1, y, z + 1), u), Mix(Value(x, y + 1, z + 1), Value(x + 1, y + 1, z + 1), u), v), w);
    }

    private static float Mix(float a, float b, float share) => a + (b - a) * share;

    private float Value(int x, int y, int z) =>
        x < 0 || y < 0 || z < 0 || x >= _countX || y >= _countY || z >= _countZ ? 3 * _voxel : _distances[Index(x, y, z)];

    private long Index(int x, int y, int z) => ((long)z * _countY + y) * _countX + x;
}
