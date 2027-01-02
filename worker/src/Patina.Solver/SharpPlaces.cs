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

/// <summary>The surface of a region that a support holds.</summary>
/// <param name="HeldX">Whether it can't move along x, and so on.</param>
public sealed record HeldSurface(SurfaceRegion Region, bool HeldX, bool HeldY, bool HeldZ);

/// <summary>
/// Finds the places on a surface where a stress can't be trusted, however well two voxel sizes agree. In theory it has no limit
/// at a sharp inside corner (Williams, "Stress singularities resulting from various boundary conditions in angular corners of
/// plates in extension", 1952), or at the edge of a face that is held.
/// </summary>
public sealed class SharpPlaces
{
    /// <summary>A round inside corner, or a hole, with a smaller radius than about this many voxels counts as sharp.</summary>
    public const double LeastRadius = 3;

    /// <summary>
    /// At a sharp corner of 90°, half the voxel size gives 1.37 times the stress. So anything above this share of the highest
    /// stress could be the highest next time.
    /// </summary>
    public const double CouldBeHighest = 0.7;

    // A stress is read from voxels up to 2.5 away, so the highest one beside a corner can be this far from it. In voxels.
    private const float Near = 3;

    // Around a place on a flat face, half of a ball is solid. Beside an inside corner it is more: three quarters at 90°. The
    // triangles of a surface are too uneven to tell a corner from the rim of a hole. Measured on PicoGK parts at 0.5 mm voxels, on
    // the grid and turned, this much more than half finds holes with a radius of 3 voxels but not of 4, and corners that turn by
    // 45° but not by 30°. Shallower ones grow slowly enough for the comparison of two voxel sizes to catch them.
    private const float BallRadius = 3;
    private const float MostSolid = 0.5f + 0.085f;

    // Marks stay a voxel away from the edges of a face, so what comes after the edge can be this far away. In voxels.
    private const float Beyond = 2;

    // The same place, as the middles of two triangles. In voxels.
    private const float Same = 0.75f;

    // cos 60°. Two faces that differ less go on from each other.
    private const float GoesOn = 0.5f;

    private readonly float _voxelMm;
    private readonly Dictionary<(int, int, int), List<Vector3>> _corners;
    private readonly Dictionary<(int, int, int), List<Vector3>> _supports;

    /// <param name="originMm">Where node (0, 0, 0) of the part is.</param>
    /// <param name="surface">The whole surface of the part.</param>
    /// <param name="held">What the supports hold.</param>
    public SharpPlaces(
        VoxelGrid part, Vector3 originMm, IReadOnlyList<SurfacePatch> surface, IEnumerable<HeldSurface> held, CancellationToken cancel = default)
    {
        _voxelMm = (float)part.SizeMm;
        var isCorner = new bool[surface.Count];
        Parallel.For(0, surface.Count, new ParallelOptions { CancellationToken = cancel }, i =>
            isCorner[i] = Solid(part, (surface[i].MiddleMm - originMm) / _voxelMm) > MostSolid);
        _corners = Group(surface.Where((_, i) => isCorner[i]).Select(it => it.MiddleMm), it => it);
        _supports = Group(held.SelectMany(it => Edge(it, surface, cancel)), it => it);
    }

    /// <summary>How much of the ball around a place is solid.</summary>
    private static float Solid(VoxelGrid part, Vector3 at)
    {
        var (solid, all) = (0f, 0f);
        const float reach = BallRadius + 0.5f;
        for (var z = (int)MathF.Floor(at.Z - reach); z <= at.Z + reach; z++)
            for (var y = (int)MathF.Floor(at.Y - reach); y <= at.Y + reach; y++)
                for (var x = (int)MathF.Floor(at.X - reach); x <= at.X + reach; x++)
                {
                    var share = Math.Clamp(reach - Vector3.Distance(new Vector3(x + 0.5f, y + 0.5f, z + 0.5f), at), 0, 1);
                    all += share;
                    solid += share * part.Fill(x, y, z) / VoxelGrid.Full;
                }
        return solid / all;
    }

    /// <summary>
    /// Where the surface goes on beyond what is held. A support that only stops a face from moving in or out, as a mirror does,
    /// has no such edge where the part ends there too, because the part can still get narrower.
    /// </summary>
    private List<Vector3> Edge(HeldSurface held, IReadOnlyList<SurfacePatch> surface, CancellationToken cancel)
    {
        var options = new ParallelOptions { CancellationToken = cancel };
        var places = Group(held.Region.Patches.Select(it => it.MiddleMm), it => it);
        bool IsHeld(Vector3 at) => Around(places, at).Any(it => Vector3.Distance(it, at) <= Same * _voxelMm);
        // Only what isn't held can be beyond the edge, so most of a held face has nothing around it to look at.
        var isBeyond = new bool[surface.Count];
        Parallel.For(0, surface.Count, options, i => isBeyond[i] = surface[i].AreaMm2 != Vector3.Zero && !IsHeld(surface[i].MiddleMm));
        var cells = Group(surface.Where((_, i) => isBeyond[i]), it => it.MiddleMm);
        var isEdge = new bool[held.Region.Patches.Count];
        Parallel.For(0, isEdge.Length, options, i => isEdge[i] = IsEdge(held.Region.Patches[i]));
        return [.. held.Region.Patches.Where((_, i) => isEdge[i]).Select(it => it.MiddleMm)];

        bool IsEdge(SurfacePatch patch)
        {
            if (patch.AreaMm2 == Vector3.Zero)
                return false;
            var outwards = Vector3.Normalize(patch.AreaMm2);
            var slides = !(held.HeldX && MathF.Abs(outwards.X) < 0.99f) && !(held.HeldY && MathF.Abs(outwards.Y) < 0.99f) && !(held.HeldZ && MathF.Abs(outwards.Z) < 0.99f);
            return Around(cells, patch.MiddleMm).Any(it =>
                Vector3.Distance(it.MiddleMm, patch.MiddleMm) <= Beyond * _voxelMm
                && (!slides || Vector3.Dot(outwards, Vector3.Normalize(it.AreaMm2)) > GoesOn));
        }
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

    /// <summary>Whether a place is beside a sharp inside corner or the edge of a support, whatever its stress.</summary>
    public bool IsSharp(Vector3 at) => IsNear(_corners, at) || IsNear(_supports, at);

    /// <summary>
    /// The patches with the highest stress that are away from everything sharp, from the highest down, and every other one within
    /// 10% of it. Away means twice as far as beside, so that voxels twice the size aren't beside it either. Empty if there are none.
    /// </summary>
    /// <param name="stresses">For each patch, from <see cref="StressReader.Read"/>.</param>
    public IReadOnlyList<int> Away(IReadOnlyList<SurfacePatch> patches, double[] stresses)
    {
        var found = new List<int>();
        foreach (var i in Enumerable.Range(0, stresses.Length).Where(i => !double.IsNaN(stresses[i])).OrderByDescending(i => stresses[i]))
        {
            if (found.Count > 0 && stresses[i] < stresses[found[0]] * 0.9)
                break;
            if (!IsNear(_corners, patches[i].MiddleMm, 2) && !IsNear(_supports, patches[i].MiddleMm, 2))
                found.Add(i);
        }
        return found;
    }

    private bool IsNear(Dictionary<(int, int, int), List<Vector3>> places, Vector3 at, int times = 1) =>
        Around(places, at, times).Any(it => Vector3.Distance(it, at) <= Near * times * _voxelMm);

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

    private IEnumerable<T> Around<T>(Dictionary<(int, int, int), List<T>> cells, Vector3 at, int reach = 1)
    {
        var (x, y, z) = Cell(at);
        for (var i = -reach; i <= reach; i++)
            for (var j = -reach; j <= reach; j++)
                for (var k = -reach; k <= reach; k++)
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
