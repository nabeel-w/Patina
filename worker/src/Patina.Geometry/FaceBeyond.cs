using System.Numerics;

namespace Patina.Geometry;

/// <summary>
/// Adds the strip of a face that a mark leaves out along its edges. The strip is measured on the real surface: PicoGK bevels the
/// edges of a part, and seen from the face, the bevel covers just what it took away.
/// </summary>
internal static class FaceBeyond
{
    // In voxels, from a mark to the far side of the bevel: 1.5 for the strip, half for the bevel, and a little for the size of the
    // triangles. Further would take more of the uneven triangles around a hole.
    private const float Reach = 2.25f;

    // In voxels. The marked surface curls a little at its end, so which way it faces is averaged over more of it.
    private const float Around = 4;

    /// <param name="marked">The patches of one region.</param>
    /// <param name="surface">The whole surface of the part, from the same triangles.</param>
    /// <returns>An area for each marked patch.</returns>
    public static Vector3[] Add(
        IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> marked, IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> surface, float voxelMm)
    {
        var sizes = marked.Select(it => (double)it.AreaMm2.Length()).ToArray();
        var extra = new double[marked.Count];
        var isMarked = marked.Select(it => it.MiddleMm).ToHashSet();
        var cells = Enumerable.Range(0, marked.Count).Where(i => sizes[i] > 0).GroupBy(i => Cell(marked[i].MiddleMm)).ToDictionary(it => it.Key, it => it.ToArray());
        var near = new List<int>();
        foreach (var (middle, area) in surface)
        {
            near.Clear();
            var (x, y, z) = Cell(middle);
            var (closest, facing, all) = (float.MaxValue, Vector3.Zero, 0.0);
            for (var i = 0; i < 27; i++)
                if (cells.TryGetValue((x + (i % 3) - 1, y + (i / 3 % 3) - 1, z + (i / 9) - 1), out var some))
                    foreach (var it in some)
                    {
                        var away = Vector3.Distance(marked[it].MiddleMm, middle) / voxelMm;
                        if (away > Around)
                            continue;
                        near.Add(it);
                        (closest, facing, all) = (Math.Min(closest, away), facing + marked[it].AreaMm2, all + sizes[it]);
                    }
            if (closest > Reach || facing == Vector3.Zero || isMarked.Contains(middle))
                continue;
            // Another face that meets this one at an edge is seen from the side, so it adds nothing.
            var seen = Vector3.Dot(area, Vector3.Normalize(facing));
            foreach (var it in near)
                extra[it] += seen * sizes[it] / all;
        }
        return [.. marked.Select((it, i) => sizes[i] > 0 ? it.AreaMm2 * (float)Math.Max(0, 1 + (extra[i] / sizes[i])) : it.AreaMm2)];

        (int, int, int) Cell(Vector3 it) =>
            ((int)MathF.Floor(it.X / (Around * voxelMm)), (int)MathF.Floor(it.Y / (Around * voxelMm)), (int)MathF.Floor(it.Z / (Around * voxelMm)));
    }
}
