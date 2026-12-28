using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>Finds which of a region's triangles are within about a voxel of its edge, where it isn't sure that they belong to it.</summary>
internal static class RegionEdge
{
    // From middle to middle. The edge lies between a triangle inside and one outside, about half a voxel from both.
    private const float Voxels = 1.5f;

    // The far side of a thin wall, and the sides of a face, aren't beyond the region's edge. Only what goes on in the same direction is.
    private const float SameWay = 0.5f;

    /// <param name="places">For each triangle, inside or outside. Those near the edge are changed.</param>
    public static void Find(Mesh surface, MarkedSurface.Place[] places, float voxelSizeMm)
    {
        var reach = Voxels * voxelSizeMm;
        var (min, max) = (new Vector3(float.PositiveInfinity), new Vector3(float.NegativeInfinity));
        for (var i = 0; i < places.Length; i++)
        {
            if (places[i] == MarkedSurface.Place.Outside)
                continue;
            var (middle, _) = Triangle(i);
            (min, max) = (Vector3.Min(min, middle), Vector3.Max(max, middle));
        }
        (min, max) = (min - new Vector3(reach), max + new Vector3(reach));

        var beyond = new Dictionary<(int, int, int), List<(Vector3 Middle, Vector3 Normal)>>();
        for (var i = 0; i < places.Length; i++)
        {
            if (places[i] != MarkedSurface.Place.Outside)
                continue;
            var (middle, normal) = Triangle(i);
            // Without a direction, it is a line or a point, which has no area either.
            if (normal == Vector3.Zero || Vector3.Clamp(middle, min, max) != middle)
                continue;
            var cell = Cell(middle);
            if (!beyond.TryGetValue(cell, out var list))
                beyond[cell] = list = [];
            list.Add((middle, normal));
        }

        for (var i = 0; i < places.Length; i++)
        {
            if (places[i] == MarkedSurface.Place.Inside && IsNearEdge(Triangle(i)))
                places[i] = MarkedSurface.Place.NearEdge;
        }

        bool IsNearEdge((Vector3 Middle, Vector3 Normal) it)
        {
            var (x, y, z) = Cell(it.Middle);
            for (var dx = -1; dx <= 1; dx++)
                for (var dy = -1; dy <= 1; dy++)
                    for (var dz = -1; dz <= 1; dz++)
                        if (beyond.TryGetValue((x + dx, y + dy, z + dz), out var list)
                            && list.Any(other => Vector3.DistanceSquared(other.Middle, it.Middle) <= reach * reach && Vector3.Dot(other.Normal, it.Normal) > SameWay))
                            return true;
            return false;
        }

        (Vector3 Middle, Vector3 Normal) Triangle(int i)
        {
            surface.GetTriangle(i, out var a, out var b, out var c);
            var normal = Vector3.Cross(b - a, c - a);
            return ((a + b + c) / 3, normal == Vector3.Zero ? normal : Vector3.Normalize(normal));
        }

        (int, int, int) Cell(Vector3 at) =>
            ((int)MathF.Floor(at.X / reach), (int)MathF.Floor(at.Y / reach), (int)MathF.Floor(at.Z / reach));
    }
}
