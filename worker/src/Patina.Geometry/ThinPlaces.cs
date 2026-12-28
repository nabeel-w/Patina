using System.Collections.Concurrent;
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

    // Distances are kept in square tiles. Those with one value, deep inside or far outside, share a tile.
    private const int TileBits = 4, TileSide = 1 << TileBits, InTile = TileSide - 1;

    private readonly float _voxel;
    private readonly float[]?[] _tiles;
    private readonly int _countX, _countY, _countZ, _tilesX, _tilesY;
    private readonly Vector3 _origin;

    // The last search, because a check looks at the same walls with two limits.
    private (Mesh Surface, bool Gaps, float Limit, float[] Widths, Vector3[] Middles, Facing[] Facings)? _last;

    /// <summary>Copies the distances out of PicoGK, because reading them one by one is slow.</summary>
    public ThinPlaces(Voxels voxels)
    {
        _voxel = voxels.fVoxelSize;
        voxels.GetVoxelDimensions(out var x, out var y, out var z, out _countX, out _countY, out _countZ);
        _origin = new Vector3(x, y, z);
        _tilesX = (_countX + InTile) >> TileBits;
        _tilesY = (_countY + InTile) >> TileBits;
        var count = (long)_tilesX * _tilesY * _countZ;
        if (count > Array.MaxLength)
            throw new PartException("The part is too large to search for thin places. Use a larger voxel size.");
        _tiles = new float[]?[count];
        var shared = new ConcurrentDictionary<float, float[]>();
        // PicoGK only reads here, so slices can be copied side by side. One at a time, a 100 mm lattice took 9 s.
        var damaged = false;
        Parallel.For(0, _countZ, () => voxels.imgAllocateSlice(out _, Voxels.ESliceAxis.Z), (k, _, slice) =>
        {
            voxels.GetVoxelSlice(k, ref slice, Voxels.ESliceMode.SignedDistance, Voxels.ESliceAxis.Z);
            // Something that isn't a number would never count as reaching a face, and so would hide a thin place.
            if (!Array.TrueForAll(slice.m_afValues, float.IsFinite))
                Volatile.Write(ref damaged, true);
            else
                CopySlice(slice.m_afValues, k, shared);
            return slice;
        }, _ => { });
        if (damaged)
            throw new PartException("The voxels are damaged, so thin places can't be found.");
    }

    private void CopySlice(float[] values, int k, ConcurrentDictionary<float, float[]> shared)
    {
        Span<float> tile = stackalloc float[TileSide * TileSide];
        for (var tileY = 0; tileY < _tilesY; tileY++)
        {
            for (var tileX = 0; tileX < _tilesX; tileX++)
            {
                int left = tileX << TileBits, low = tileY << TileBits;
                tile.Fill(3 * _voxel); // Beyond the last voxel is outside.
                for (var j = 0; j < Math.Min(TileSide, _countY - low); j++)
                {
                    // Slices are stored from the highest y down.
                    values.AsSpan((_countY - 1 - low - j) * _countX + left, Math.Min(TileSide, _countX - left))
                        .CopyTo(tile[(j << TileBits)..]);
                }
                var first = tile[0];
                _tiles[((long)k * _tilesY + tileY) * _tilesX + tileX] = tile.ContainsAnyExcept(first)
                    ? tile.ToArray()
                    : shared.GetOrAdd(first, value => Enumerable.Repeat(value, TileSide * TileSide).ToArray());
            }
        }
    }

    public IReadOnlyList<ThinPlace> Find(Mesh surface, float limit, bool gaps)
    {
        // Nothing in the part is wider than the box around it, however large the limit is.
        limit = MathF.Min(limit, _voxel * new Vector3(_countX, _countY, _countZ).Length());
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
                Parallel.For(0, size, i =>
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
            if (best != Facing.Around)
                places.Add(Describe(group, best));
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
    private float Width(Vector3 from, float limit, int sign, out Vector3 middle, out Facing facing)
    {
        middle = default;
        facing = Facing.Around;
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
        var towards = -Vector3.Dot(normal, Normal(from + direction * width));
        facing = towards >= Parallel15 ? Facing.Parallel : towards >= Blade30 ? Facing.Blade : Facing.Around;
        return width < limit && towards >= Around60 ? width : float.NaN;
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
        x < 0 || y < 0 || z < 0 || x >= _countX || y >= _countY || z >= _countZ
            ? 3 * _voxel
            : _tiles[((long)z * _tilesY + (y >> TileBits)) * _tilesX + (x >> TileBits)]![((y & InTile) << TileBits) | (x & InTile)];
}
