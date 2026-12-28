using System.Numerics;

namespace Patina.Geometry;

/// <summary>
/// Adds the strip of a face that a mark leaves out along its edges. The strip is measured on the real surface: PicoGK bevels the
/// edges of a part, and seen from the face, the bevel covers just what it took away. All distances here are in voxels.
/// </summary>
internal static class FaceBeyond
{
    // From a mark to the far side of the bevel: 1.5 for the strip, half for the bevel, and a little for the size of the triangles.
    private const float Reach = 2.25f;

    // The marked surface curls a little at its end, so which way it faces is averaged over this much of it.
    private const float Around = 2;

    // On an edge of 90° that lies on the voxel grid, the bevel has two facets. The second leans 63° away from the face, and its
    // middle is up to 1.2 below it. Off the grid it leans up to 73°.
    private const float Bevel = 1.25f;
    private const float Leaning = 0.29f;

    // The middles of a bevel's triangles are closer than this, down the slope. A chamfer goes on, just as flat.
    private const float Chamfer = 1.5f;

    // cos 18°: what faces just the same way.
    private const float Same = 0.95f;

    // If the face is still there this far from the mark, it doesn't end here, so the mark wasn't kept away from an edge.
    private const float GoesOn = 3.25f;

    // cos 60°: what faces the same way as a marked patch.
    private const float SameWay = 0.5f;

    // How far a place on the same face may be above or below the mark. A ledge is further.
    private const float Level = 0.5f;

    // A flat face goes on only if it is just as flat: cos 6°, and this far above or below. When in doubt the face ends, because
    // too much pressure is safer than too little.
    private const float Flat = 0.995f;
    private const float FlatLevel = 0.15f;

    /// <param name="marked">The patches of one region.</param>
    /// <param name="surface">The whole surface of the part, from the same triangles.</param>
    /// <returns>An area for each marked patch.</returns>
    public static Vector3[] Add(
        IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> marked, IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> surface, float voxelMm, CancellationToken cancel)
    {
        var region = new Places(marked, voxelMm, _ => true, cancel);
        var (min, max) = region.Box(GoesOn + 1);
        var part = new Places(surface, voxelMm, it => Vector3.Clamp(it, min, max) == it, cancel);
        var isMarked = marked.Select(it => it.MiddleMm).ToHashSet();
        var extra = new double[marked.Count];
        var used = new List<Vector3>();
        foreach (var i in part.All)
        {
            cancel.ThrowIfCancellationRequested();
            var (middle, area) = surface[i];
            if (isMarked.Contains(middle))
                continue;
            used.Clear();
            // A bevel belongs to both faces beside it, if the region has both.
            var isAlone = false;
            while (!isAlone && used.Count < 3 && Nearest(middle, area) is { } seed)
            {
                var facing = Vector3.Normalize(marked[seed].AreaMm2);
                used.Add(facing);
                isAlone = Vector3.Dot(area, facing) > Same * area.Length();
                var beside = region.Within(marked[seed].MiddleMm, Around).Where(it => Vector3.Dot(region.Facing(it), facing) > SameWay).ToArray();
                var mean = Vector3.Normalize(beside.Aggregate(Vector3.Zero, (sum, it) => sum + marked[it].AreaMm2));
                if (!IsStrip(marked[seed].MiddleMm, middle, Vector3.Normalize(area), mean) || IsChamfer(marked[seed].MiddleMm, middle, Vector3.Normalize(area), mean))
                    continue;
                var all = beside.Sum(it => marked[it].AreaMm2.Length());
                foreach (var it in beside)
                    extra[it] += Vector3.Dot(area, mean) * marked[it].AreaMm2.Length() / all;
            }
        }
        return [.. marked.Select((it, i) => extra[i] > 0 ? it.AreaMm2 * (float)(1 + (extra[i] / it.AreaMm2.Length())) : it.AreaMm2)];

        // The closest marked patch whose face this one could belong to, and that faces another way than those that had it already.
        int? Nearest(Vector3 middle, Vector3 area)
        {
            var (best, least) = ((int?)null, Reach);
            foreach (var it in region.Within(middle, Reach))
            {
                var away = Vector3.Distance(marked[it].MiddleMm, middle) / voxelMm;
                var facing = region.Facing(it);
                if (away < least && Vector3.Dot(area, facing) > Leaning * area.Length() && used.TrueForAll(other => IsBetween(area, other, facing)))
                    (best, least) = (it, away);
            }
            return best;
        }

        // Whether a leaning patch goes on down the slope, further than a bevel would. A small ledge looks like a slope too, but ends sooner.
        bool IsChamfer(Vector3 from, Vector3 middle, Vector3 leaning, Vector3 facing)
        {
            if (Vector3.Dot(leaning, facing) > Same)
                return false;
            var down = Vector3.Normalize((leaning * Vector3.Dot(leaning, facing)) - facing);
            return part.Within(middle + (down * Chamfer * voxelMm), 0.75f).Any(it =>
                Vector3.Dot(part.Facing(it), leaning) > Flat && Vector3.Dot(from - surface[it].MiddleMm, facing) > Bevel * voxelMm);
        }

        // Whether a patch lies between two faces that meet at an edge. The wall of a small hole faces many ways too, but its rim doesn't.
        static bool IsBetween(Vector3 area, Vector3 first, Vector3 second) => Vector3.Dot(first, second) <= SameWay
            && MathF.Abs(Vector3.Dot(area, Vector3.Normalize(Vector3.Cross(first, second)))) < 0.2f * area.Length();

        // Whether a place is on the face that a marked patch is on, where that face is about to end.
        bool IsStrip(Vector3 from, Vector3 to, Vector3 leaning, Vector3 facing)
        {
            var deep = Vector3.Dot(to - from, facing);
            var along = to - from - (facing * deep);
            if (MathF.Abs(deep) > (Vector3.Dot(leaning, facing) > Same ? Level : Bevel) * voxelMm || along == Vector3.Zero)
                return false;
            var way = Vector3.Normalize(along);
            // The last patches of a mark can lean already, so look from further back.
            if (Back(from, facing, way) is not { } near)
                return true;
            if (IsThere(near.Place + (near.Way * (Around + GoesOn) * voxelMm), near.Facing, Flat, FlatLevel))
                return false;
            // A round face goes on along the same circle.
            if (Back(near.Place, near.Facing, near.Way) is not { } far)
                return true;
            var turn = (near.Turn + far.Turn) / 2;
            if (MathF.Abs(turn) < 0.02f)
                return true;
            var (sin, cos) = MathF.SinCos(turn * GoesOn);
            return !IsThere(from + (((way * sin) - (facing * (1 - cos))) / turn * voxelMm), (facing * cos) + (way * sin), Same, Level);
        }

        // How much the mark turns for each voxel, going back from its end, and where that leads.
        (Vector3 Place, Vector3 Facing, Vector3 Way, float Turn)? Back(Vector3 place, Vector3 facing, Vector3 way)
        {
            var back = region.Within(place - (way * Around * voxelMm), 1).Where(it => Vector3.Dot(region.Facing(it), facing) > SameWay).ToArray();
            if (back.Length == 0)
                return null;
            var before = Vector3.Normalize(back.Aggregate(Vector3.Zero, (sum, it) => sum + region.Facing(it)));
            var middle = back.Aggregate(Vector3.Zero, (sum, it) => sum + marked[it].MiddleMm) / back.Length;
            return (middle, before, Vector3.Normalize(way - (before * Vector3.Dot(way, before))), MathF.Atan2(-Vector3.Dot(before, way), Vector3.Dot(before, facing)) / Around);
        }

        bool IsThere(Vector3 place, Vector3 facing, float alike, float level) => part.Within(place, 1).Any(it =>
            Vector3.Dot(part.Facing(it), facing) > alike && MathF.Abs(Vector3.Dot(surface[it].MiddleMm - place, facing)) < level * voxelMm);
    }


    /// <summary>Finds patches by where they are. It leaves out those without an area.</summary>
    private sealed class Places
    {
        private readonly IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> _patches;
        private readonly Dictionary<(int, int, int), List<int>> _cells = [];
        private readonly float _voxelMm;

        public Places(IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> patches, float voxelMm, Func<Vector3, bool> isWanted, CancellationToken cancel)
        {
            (_patches, _voxelMm) = (patches, voxelMm);
            for (var i = 0; i < patches.Count; i++)
            {
                cancel.ThrowIfCancellationRequested();
                if (patches[i].AreaMm2 == Vector3.Zero || !isWanted(patches[i].MiddleMm))
                    continue;
                All.Add(i);
                var cell = Cell(patches[i].MiddleMm);
                if (!_cells.TryGetValue(cell, out var there))
                    _cells[cell] = there = [];
                there.Add(i);
            }
        }

        public List<int> All { get; } = [];

        public Vector3 Facing(int patch) => Vector3.Normalize(_patches[patch].AreaMm2);

        public (Vector3 Min, Vector3 Max) Box(float wider)
        {
            var (min, max) = (new Vector3(float.PositiveInfinity), new Vector3(float.NegativeInfinity));
            foreach (var i in All)
                (min, max) = (Vector3.Min(min, _patches[i].MiddleMm), Vector3.Max(max, _patches[i].MiddleMm));
            return (min - new Vector3(wider * _voxelMm), max + new Vector3(wider * _voxelMm));
        }

        /// <param name="voxels">No more than <see cref="Reach"/>.</param>
        public IEnumerable<int> Within(Vector3 place, float voxels)
        {
            var (x, y, z) = Cell(place);
            for (var i = 0; i < 27; i++)
                if (_cells.TryGetValue((x + (i % 3) - 1, y + (i / 3 % 3) - 1, z + (i / 9) - 1), out var there))
                    foreach (var it in there)
                        if (Vector3.Distance(_patches[it].MiddleMm, place) <= voxels * _voxelMm)
                            yield return it;
        }

        private (int, int, int) Cell(Vector3 it) =>
            ((int)MathF.Floor(it.X / (Reach * _voxelMm)), (int)MathF.Floor(it.Y / (Reach * _voxelMm)), (int)MathF.Floor(it.Z / (Reach * _voxelMm)));
    }
}
