using System.Numerics;

namespace Patina.Solver;

/// <summary>Why the stress at a place may have no highest value: it can keep growing for as long as voxels get smaller.</summary>
public enum Sharp
{
    /// <summary>An inside corner, or a fillet or hole too tight for the voxels.</summary>
    Corner,

    /// <summary>The edge of what a support holds. There the part has to stop moving all at once.</summary>
    Support,
}

/// <summary>
/// Finds the places on a surface where a stress can't be trusted, however well two voxel sizes agree. In theory it has no limit
/// at a sharp inside corner (Williams, "Stress singularities resulting from various boundary conditions in angular corners of
/// plates in extension", 1952), or at the edge of a face that is held.
/// </summary>
public sealed class SharpPlaces
{
    /// <summary>A round inside corner with a smaller radius than this, in voxels, counts as sharp.</summary>
    public const double LeastRadius = 2;

    /// <summary>
    /// At a sharp corner of 90°, half the voxel size gives 1.37 times the stress. So anything above this share of the highest
    /// stress could be the highest next time.
    /// </summary>
    public const double CouldBeHighest = 0.7;

    // A stress is read from voxels up to 2.5 away, so the highest one beside a corner can be this far from it. In voxels.
    private const float Near = 3;

    // Two places on an arc of the smallest radius that are this far apart, in voxels, face 60° away from each other.
    private const float Apart = (float)LeastRadius;
    private const float MostAlike = 0.5f;

    // In square voxels. PicoGK sometimes leaves a sliver that faces anywhere.
    private const float LeastArea = 0.02f;

    private readonly float _voxelMm;
    private readonly Dictionary<(int, int, int), List<Vector3>> _corners;
    private readonly Dictionary<(int, int, int), List<Vector3>> _supports;

    /// <param name="surface">The whole surface of the part.</param>
    /// <param name="held">The surface of every region that a support holds.</param>
    public SharpPlaces(IReadOnlyList<SurfacePatch> surface, IEnumerable<SurfacePatch> held, double voxelMm, CancellationToken cancel = default)
    {
        _voxelMm = (float)voxelMm;
        var usable = surface.Where(it => it.AreaMm2.Length() > LeastArea * _voxelMm * _voxelMm).ToArray();
        var cells = Group(Enumerable.Range(0, usable.Length), i => usable[i].MiddleMm);
        var isCorner = new bool[usable.Length];
        Parallel.For(0, usable.Length, new ParallelOptions { CancellationToken = cancel }, i =>
        {
            var (at, outwards) = (usable[i].MiddleMm, Vector3.Normalize(usable[i].AreaMm2));
            isCorner[i] = Around(cells, at).Any(j =>
            {
                var away = usable[j].MiddleMm - at;
                // In front of this patch, so the corner is on the inside. On the outside it would be behind it.
                return away.Length() <= Apart * _voxelMm && Vector3.Dot(away, outwards) > 0
                    && Vector3.Dot(outwards, Vector3.Normalize(usable[j].AreaMm2)) < MostAlike;
            });
        });
        _corners = Group(usable.Where((_, i) => isCorner[i]).Select(it => it.MiddleMm), it => it);
        _supports = Group(held.Select(it => it.MiddleMm), it => it);
    }

    /// <summary>
    /// The first place, from the highest stress down, that is beside something sharp and could be the highest with smaller
    /// voxels. Null if there is none.
    /// </summary>
    /// <param name="stresses">For each patch, from <see cref="StressReader.Read"/>.</param>
    public (Sharp Why, Vector3 AtMm)? Find(IReadOnlyList<SurfacePatch> patches, double[] stresses)
    {
        var high = stresses.Where(it => !double.IsNaN(it)).DefaultIfEmpty().Max() * CouldBeHighest;
        foreach (var i in Enumerable.Range(0, stresses.Length).Where(i => stresses[i] >= high).OrderByDescending(i => stresses[i]))
        {
            var at = patches[i].MiddleMm;
            if (IsNear(_corners, at))
                return (Sharp.Corner, at);
            if (IsNear(_supports, at))
                return (Sharp.Support, at);
        }
        return null;
    }

    private bool IsNear(Dictionary<(int, int, int), List<Vector3>> places, Vector3 at) =>
        Around(places, at).Any(it => Vector3.Distance(it, at) <= Near * _voxelMm);

    private Dictionary<(int, int, int), List<T>> Group<T>(IEnumerable<T> items, Func<T, Vector3> where)
    {
        var cells = new Dictionary<(int, int, int), List<T>>();
        foreach (var item in items)
        {
            var cell = Cell(where(item));
            if (!cells.TryGetValue(cell, out var list))
                cells[cell] = list = [];
            list.Add(item);
        }
        return cells;
    }

    private IEnumerable<T> Around<T>(Dictionary<(int, int, int), List<T>> cells, Vector3 at)
    {
        var (x, y, z) = Cell(at);
        for (var i = -1; i <= 1; i++)
            for (var j = -1; j <= 1; j++)
                for (var k = -1; k <= 1; k++)
                    if (cells.TryGetValue((x + i, y + j, z + k), out var list))
                        foreach (var item in list)
                            yield return item;
    }

    private (int, int, int) Cell(Vector3 at)
    {
        var it = at / (Near * _voxelMm);
        return ((int)MathF.Floor(it.X), (int)MathF.Floor(it.Y), (int)MathF.Floor(it.Z));
    }
}
