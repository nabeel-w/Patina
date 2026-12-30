using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// Finds where the fluids that a model marked share space with each other or with the solid, and what each opening reaches. It
/// looks at every point of the voxel grid, one after another, but only in the boxes around the fluids.
/// </summary>
/// <param name="solid">The distance to the part's surface.</param>
internal sealed class FluidSpaces(DistanceField solid)
{
    // In voxels. Two shapes that share a face come out this close to it, on either side, from single precision alone.
    private const float Noise = 0.01f;

    // The surfaces of two shapes that fit are each rounded to the voxels, so together they can be off by up to about a voxel.
    private const float Rounding = 1 - Noise;

    private readonly float _voxel = solid.VoxelSizeMm;

    /// <summary>Where a fluid and the solid share more space than rounding explains, or null.</summary>
    public Vector3? InSolid(DistanceField fluid) => Worst(fluid, solid, Rounding);

    /// <summary>Where two fluids share any space, or null.</summary>
    public Vector3? Shared(DistanceField one, DistanceField other) => Worst(one, other, 0);

    /// <summary>
    /// The point that is inside both and furthest from their surfaces. At least one of the surfaces has to be further away than
    /// <paramref name="deeper"/>, in voxels.
    /// </summary>
    private Vector3? Worst(DistanceField one, DistanceField other, float deeper)
    {
        var box = one.Box.And(other.Box);
        var worst = (Depth: 0f, X: 0, Y: 0, Z: 0);
        var gate = new Lock();
        Parallel.For(box.LowZ, Math.Max(box.LowZ, box.HighZ), z =>
        {
            var found = (Depth: 0f, X: 0, Y: 0, Z: z);
            for (var y = box.LowY; y < box.HighY; y++)
            {
                for (var x = box.LowX; x < box.HighX; x++)
                {
                    if (one.At(x, y, z) >= 0 || other.At(x, y, z) >= 0)
                        continue;
                    var (first, second) = (Depth(one, x, y, z), Depth(other, x, y, z));
                    if (first > 0 && second > 0 && Math.Max(first, second) > deeper && first + second > found.Depth)
                        found = (first + second, x, y, z);
                }
            }
            if (found.Depth == 0)
                return;
            lock (gate)
            {
                // The lowest of several that are as deep, so that the same part always gives the same place.
                if (found.Depth > worst.Depth || (found.Depth == worst.Depth && z < worst.Z))
                    worst = found;
            }
        });
        return worst.Depth > 0 ? new Vector3(worst.X, worst.Y, worst.Z) * _voxel : null;
    }

    /// <summary>The box around the points that are inside a fluid and an opening, but not in the solid. Null if there are none.</summary>
    public (Vector3 Min, Vector3 Max)? Reached(DistanceField fluid, DistanceField opening)
    {
        var box = fluid.Box.And(opening.Box);
        var (min, max) = (new Vector3(float.PositiveInfinity), new Vector3(float.NegativeInfinity));
        for (var z = box.LowZ; z < box.HighZ; z++)
        {
            for (var y = box.LowY; y < box.HighY; y++)
            {
                for (var x = box.LowX; x < box.HighX; x++)
                {
                    if (opening.At(x, y, z) < 0 && fluid.At(x, y, z) < 0
                        && Depth(opening, x, y, z) > 0 && Depth(fluid, x, y, z) > 0 && Depth(solid, x, y, z) == 0)
                        (min, max) = (Vector3.Min(min, new(x, y, z)), Vector3.Max(max, new(x, y, z)));
                }
            }
        }
        return min.X <= max.X ? ((min - new Vector3(0.5f)) * _voxel, (max + new Vector3(0.5f)) * _voxel) : null;
    }

    /// <summary>
    /// How far inside a shape a point is, in voxels, or 0 if it isn't. A shape function can give numbers far smaller or larger than
    /// the real distance, so this never goes by the numbers alone. It looks along the lines to the 26 points around it, and finds
    /// where the surface crosses them, which is the same whatever the scale. The nearest crossing can be up to 13% further away than
    /// the surface itself, never closer. A point with only the shape around it is at least a voxel deep.
    /// </summary>
    private float Depth(DistanceField shape, int x, int y, int z)
    {
        var here = shape.At(x, y, z);
        if (here >= 0)
            return 0;
        var nearest = float.PositiveInfinity;
        for (var i = -1; i <= 1; i++)
        {
            for (var j = -1; j <= 1; j++)
            {
                for (var k = -1; k <= 1; k++)
                {
                    if (shape.At(x + i, y + j, z + k) is >= 0 and var outside)
                        nearest = MathF.Min(nearest, here / (here - outside) * MathF.Sqrt((i * i) + (j * j) + (k * k)));
                }
            }
        }
        if (float.IsPositiveInfinity(nearest))
            return MathF.Max(1, -here / _voxel);
        return nearest > Noise ? nearest : 0;
    }
}
