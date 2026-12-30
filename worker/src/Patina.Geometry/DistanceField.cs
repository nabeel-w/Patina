using System.Collections.Concurrent;
using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// The distance to the surface at any point, copied out of PicoGK. The searches share one copy. PicoGK knows it up to 3 voxels to
/// each side, and gives 3 voxels everywhere beyond that.
/// </summary>
internal sealed class DistanceField
{
    // Distances are kept in square tiles. Those with one value, deep inside or far outside, share a tile.
    private const int TileBits = 4, TileSide = 1 << TileBits, InTile = TileSide - 1;

    private readonly float _voxel;
    private readonly float[]?[] _tiles;
    private readonly int _countX, _countY, _countZ, _tilesX, _tilesY;
    private readonly int _lowX, _lowY, _lowZ;
    private readonly Vector3 _origin;

    public float VoxelSizeMm => _voxel;

    /// <summary>The diagonal of the box around the voxels. Nothing in the part is longer.</summary>
    public float LongestMm => _voxel * new Vector3(_countX, _countY, _countZ).Length();

    /// <summary>The box that holds every point of the voxel grid with a distance of its own. The highest is one past the last.</summary>
    public GridBox Box => new(_lowX, _lowY, _lowZ, _lowX + _countX, _lowY + _countY, _lowZ + _countZ);

    /// <summary>Copies the distances out of PicoGK, because reading them one by one is slow.</summary>
    /// <param name="what">What the voxels are, and what they are needed for, in the messages.</param>
    public DistanceField(Voxels voxels, string what = "The part", string purpose = "check for thin places and overhangs")
    {
        _voxel = voxels.fVoxelSize;
        voxels.GetVoxelDimensions(out _lowX, out _lowY, out _lowZ, out _countX, out _countY, out _countZ);
        _origin = new Vector3(_lowX, _lowY, _lowZ);
        _tilesX = (_countX + InTile) >> TileBits;
        _tilesY = (_countY + InTile) >> TileBits;
        var count = (long)_tilesX * _tilesY * _countZ;
        if (count > Array.MaxLength)
            throw new PartException($"{what} is too large to {purpose}. Use a larger voxel size.");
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
            throw new PartException($"{what} has damaged voxels, so Patina can't {purpose}.");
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

    /// <summary>Outwards. Zero where there is no direction, which then counts as facing nothing.</summary>
    public Vector3 Normal(Vector3 at)
    {
        var (x, y, z) = (new Vector3(_voxel, 0, 0), new Vector3(0, _voxel, 0), new Vector3(0, 0, _voxel));
        var gradient = new Vector3(
            Distance(at + x) - Distance(at - x), Distance(at + y) - Distance(at - y), Distance(at + z) - Distance(at - z));
        return gradient == Vector3.Zero ? gradient : Vector3.Normalize(gradient);
    }

    /// <summary>To the surface, negative inside, between the eight nearest voxels.</summary>
    public float Distance(Vector3 at)
    {
        at = at / _voxel - _origin;
        int x = (int)MathF.Floor(at.X), y = (int)MathF.Floor(at.Y), z = (int)MathF.Floor(at.Z);
        float u = at.X - x, v = at.Y - y, w = at.Z - z;
        return Mix(
            Mix(Mix(Value(x, y, z), Value(x + 1, y, z), u), Mix(Value(x, y + 1, z), Value(x + 1, y + 1, z), u), v),
            Mix(Mix(Value(x, y, z + 1), Value(x + 1, y, z + 1), u), Mix(Value(x, y + 1, z + 1), Value(x + 1, y + 1, z + 1), u), v), w);
    }

    /// <summary>At a point of the voxel grid, counted in voxels from the origin of the part. Quicker, and exact.</summary>
    public float At(int x, int y, int z) => Value(x - _lowX, y - _lowY, z - _lowZ);

    private static float Mix(float a, float b, float share) => a + (b - a) * share;

    private float Value(int x, int y, int z) =>
        x < 0 || y < 0 || z < 0 || x >= _countX || y >= _countY || z >= _countZ
            ? 3 * _voxel
            : _tiles[((long)z * _tilesY + (y >> TileBits)) * _tilesX + (x >> TileBits)]![((y & InTile) << TileBits) | (x & InTile)];
}

/// <summary>A box of points on the voxel grid. The highest corner is one past the last point.</summary>
internal readonly record struct GridBox(int LowX, int LowY, int LowZ, int HighX, int HighY, int HighZ)
{
    /// <summary>What both boxes hold, which can be nothing.</summary>
    public GridBox And(GridBox other) => new(
        Math.Max(LowX, other.LowX), Math.Max(LowY, other.LowY), Math.Max(LowZ, other.LowZ),
        Math.Min(HighX, other.HighX), Math.Min(HighY, other.HighY), Math.Min(HighZ, other.HighZ));
}
