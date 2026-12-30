using System.Numerics;

namespace Patina.Geometry;

/// <summary>
/// Finds where a fluid's space ends and the outside begins, and whether each of those places is one simple mouth. A model marks an
/// opening with any shape it likes, so a second hole under the same shape must not look like part of the mouth.
/// </summary>
/// <param name="others">The numbers of the other fluids that are followed too.</param>
internal sealed class FluidMouths(FluidGrid grid, FluidSky sky, int[] others)
{
    // How far in front of a mouth to look for a way round, in steps.
    private const int StepsInFront = 3;

    // Mouths in a pattern can leave a gap in what is in front of them, and at a limit of the sky a few points can form a bridge of
    // their own. With more points around, both close. A way round something solid never does.
    private const int Tries = 3, StepsMore = 3;

    private readonly int[] _around = grid.All.ToArray();
    private readonly Dictionary<int, bool> _isMarked = [];

    /// <param name="IsInlet">By the opening that is nearest within the fluid.</param>
    /// <param name="IsShared">Whether both openings are there.</param>
    /// <param name="Beside">The fluid's own points that border on it.</param>
    /// <param name="Outside">Those outside that border on the fluid.</param>
    public sealed record Mouth(bool IsInlet, bool IsShared, List<int> Beside, List<int> Outside);

    /// <summary>
    /// Every place where a fluid's space, noted as <see cref="FluidGrid.Maybe"/>, borders on the outside. No group of points is left
    /// out, however small or large.
    /// </summary>
    /// <param name="air">Points beside the space, noted as <see cref="FluidGrid.Air"/>.</param>
    public List<Mouth> Find(PointList air, CancellationToken cancel)
    {
        var mouths = new List<Mouth>();
        foreach (var outside in Groups(air.Each().Where(at => (grid.Notes[at] & FluidGrid.Air) != 0 && grid.IsBeside(at, FluidGrid.Maybe)), cancel))
        {
            var beside = new HashSet<int>();
            foreach (var at in outside)
                foreach (var way in grid.All)
                    if ((grid.Notes[at + way] & FluidGrid.Maybe) != 0)
                        beside.Add(at + way);
            var (ins, outs, count) = Nearest(beside);
            // The marks reach two steps further than the model's, so two that are side by side may share a few points.
            mouths.Add(new(ins >= outs, Math.Min(ins, outs) > count / 4, [.. beside], outside));
        }
        return mouths;
    }

    /// <summary>How many points of each opening there are, nearest to some points of the fluid.</summary>
    private (int Ins, int Outs, int Count) Nearest(IEnumerable<int> start)
    {
        var (points, ins, outs) = (new PointList(), 0, 0);
        foreach (var at in start)
            Add(at);
        for (int i = 0, end = 0; i < points.Count; i++)
        {
            if (i == end && ins + outs == 0)
                end = points.Count; // Everything one step further.
            else if (i == end)
                break;
            foreach (var way in grid.All)
                if ((grid.Notes[points[i] + way] & (FluidGrid.Maybe | FluidGrid.Seen)) == FluidGrid.Maybe)
                    Add(points[i] + way);
        }
        foreach (var at in points.Span)
            grid.Notes[at] &= unchecked((byte)~FluidGrid.Seen);
        return (ins, outs, points.Count);

        void Add(int at)
        {
            grid.Notes[at] |= FluidGrid.Seen;
            points.Add(at);
            ins += grid.Notes[at] & FluidGrid.CapIn;
            outs += (grid.Notes[at] & FluidGrid.CapOut) >> 1;
        }
    }

    /// <summary>
    /// Points outside that the fluid's space closes in from every side are its own. Where the numbers of free directions are close to
    /// the limit, a few can come out like that.
    /// </summary>
    /// <param name="air">Those beside the space.</param>
    /// <param name="own">Gets the points that are the fluid's after all.</param>
    public void TakeEnclosed(PointList air, PointList own, CancellationToken cancel)
    {
        var (what, notes) = (grid.What, grid.Notes);
        var (seen, piece) = (new PointList(), new PointList());
        foreach (var start in air.Span)
        {
            // Only an opening can hold any: everything else that was asked about is where the outside leads to.
            if ((notes[start] & (FluidGrid.Seen | FluidGrid.Cap)) is 0 or >= FluidGrid.Seen)
                continue;
            piece.Clear();
            piece.Add(start);
            notes[start] |= FluidGrid.Seen;
            seen.Add(start);
            var isOutside = false;
            for (var i = 0; i < piece.Count; i++)
            {
                if ((i & 0xFFFFF) == 0)
                    cancel.ThrowIfCancellationRequested();
                foreach (var way in grid.All)
                {
                    var at = piece[i] + way;
                    if ((what[at] & FluidGrid.NotSolid) == 0 || (notes[at] & FluidGrid.Maybe) != 0)
                        continue;
                    // Openings never reach the outermost points, so a piece that goes on beyond them has got out.
                    if ((notes[at] & FluidGrid.Cap) == 0)
                        isOutside |= (notes[at] & FluidGrid.Outside) != 0;
                    else if ((notes[at] & FluidGrid.Seen) == 0)
                    {
                        notes[at] |= FluidGrid.Seen;
                        seen.Add(at);
                        piece.Add(at);
                    }
                }
            }
            if (isOutside)
                continue;
            foreach (var at in piece.Span)
            {
                notes[at] = (byte)((notes[at] & ~FluidGrid.Air) | FluidGrid.Maybe | ((what[at] & FluidGrid.Empty) != 0 ? FluidGrid.Inside : 0));
                own.Add(at);
            }
        }
        foreach (var at in seen.Span)
            notes[at] &= unchecked((byte)~FluidGrid.Seen);
    }

    /// <summary>
    /// Places where the space in front of the mouths leads round something solid, or on to the outside at more than one place. Then a
    /// hole joins the mouth there, with a bridge of solid between the two. Both openings and all points close to a mouth are looked at.
    /// </summary>
    /// <returns>A point at each place, and the mouth it is at.</returns>
    public List<(int At, Mouth Mouth)> FindWaysRound(IReadOnlyList<Mouth> mouths, CancellationToken cancel)
    {
        var (what, notes) = (grid.What, grid.Notes);
        var found = new List<(int, Mouth)>();
        var done = new HashSet<int>();
        foreach (var mouth in mouths)
        {
            if (done.Contains(mouth.Outside[0]))
                continue; // It shares its space in front with one before.
            // Everything in the openings that isn't the fluid's, a few steps beyond, and all that is still between sloping sides.
            var (front, steps) = (new PointList(), new PointList());
            void Add(int at, int step)
            {
                notes[at] |= FluidGrid.Seen;
                front.Add(at);
                steps.Add(step);
            }
            bool IsFree(int at) => (what[at] & FluidGrid.NotSolid) != 0 && (notes[at] & (FluidGrid.Maybe | FluidGrid.Seen)) == 0 && !grid.IsRim(at) && !IsOthers(at);
            var (next, seen) = (mouth.Outside.Where(IsFree).ToDictionary(at => at, _ => 0), Array.Empty<int>());
            while (next.Count > 0)
            {
                cancel.ThrowIfCancellationRequested();
                var asked = next.Keys.ToArray();
                if (seen.Length < asked.Length)
                    seen = new int[asked.Length * 2];
                // One slope is next to another. Less sky than that is the space of another fluid, or of a hole.
                Parallel.For(0, asked.Length, i => seen[i] = next[asked[i]] <= 1 ? sky.Count(asked[i]) : FluidSky.InFront);
                var start = front.Count;
                for (var i = 0; i < asked.Length; i++)
                {
                    // Beside another mouth, it starts anew.
                    var isMouth = (notes[asked[i]] & FluidGrid.Air) != 0 && grid.IsBeside(asked[i], FluidGrid.Maybe);
                    var step = isMouth || seen[i] is >= FluidSky.Outside and < FluidSky.Sloping ? 0 : next[asked[i]];
                    if (step <= StepsInFront || (notes[asked[i]] & FluidGrid.Cap) != 0)
                        Add(asked[i], step);
                }
                next.Clear();
                for (var i = start; i < front.Count; i++)
                    foreach (var way in grid.All)
                        if (IsFree(front[i] + way) && (!next.TryGetValue(front[i] + way, out var before) || before > steps[i] + 1))
                            next[front[i] + way] = steps[i] + 1;
            }
            foreach (var at in front.Span)
                if ((notes[at] & FluidGrid.Air) != 0)
                    done.Add(at);
            var place = WayRound(front, cancel);
            for (var i = 1; place is not null && i < Tries; i++)
            {
                for (int step = 0, from = 0; step < StepsMore; step++)
                {
                    for (var end = front.Count; from < end; from++)
                    {
                        foreach (var way in grid.All)
                        {
                            var at = front[from] + way;
                            if (IsFree(at) || (notes[at] & (FluidGrid.Maybe | FluidGrid.Seen)) == FluidGrid.Maybe)
                                Add(at, 0);
                        }
                    }
                }
                place = WayRound(front, cancel);
            }
            if (place is { } it)
                found.Add((it, mouth));
            foreach (var at in front.Span)
                notes[at] &= unchecked((byte)~FluidGrid.Seen);
        }
        return found;
    }

    /// <summary>
    /// A way from the mouths to another fluid that stays in shallow recesses in front of the part, and leads through a place well inside
    /// it. The part hardly closes in such a recess, so it isn't the fluid's space, but a hole can join two of them that nobody marked.
    /// </summary>
    /// <param name="number">Of the fluid.</param>
    /// <param name="slopes">Gets the points outside that the part still closes in more than a flat face does. A wall between two such recesses is one between two fluids.</param>
    /// <returns>The first point well inside that such a way goes through, and the mouth it starts at.</returns>
    public (int At, Mouth Mouth)? FindTunnel(IReadOnlyList<Mouth> mouths, int number, PointList slopes, CancellationToken cancel)
    {
        foreach (var mouth in mouths)
        {
            // For each point that was reached, the first one well inside on the way, or -1. A way through one goes on from anywhere.
            var (inside, seen, next) = (new Dictionary<int, int>(), new Dictionary<int, int>(), mouth.Outside.ToDictionary(at => at, _ => -1));
            while (next.Count > 0)
            {
                cancel.ThrowIfCancellationRequested();
                var asked = next.Keys.Where(at => !seen.ContainsKey(at)).ToArray();
                var counts = new int[asked.Length];
                Parallel.For(0, asked.Length, i => counts[i] = sky.Count(asked[i]));
                for (var i = 0; i < asked.Length; i++)
                {
                    seen[asked[i]] = counts[i];
                    if (counts[i] < FluidSky.Sloping)
                        slopes.Add(asked[i]);
                }
                var current = next;
                next = [];
                foreach (var (from, before) in current)
                {
                    if (seen[from] >= FluidSky.InFront)
                        continue;
                    var through = before >= 0 ? before : seen[from] < FluidSky.WellInside ? from : -1;
                    inside[from] = through;
                    foreach (var way in grid.All)
                    {
                        var at = from + way;
                        if ((grid.What[at] & FluidGrid.NotSolid) == 0 || (grid.Notes[at] & FluidGrid.Maybe) != 0 || grid.IsRim(at)
                            || (inside.TryGetValue(at, out var known) && (known >= 0 || through < 0)) || (next.TryGetValue(at, out known) && known >= 0))
                            continue;
                        // Rounding can leave points between a mark and its wall, which lead well inside too.
                        if (IsOther(at) || Array.Exists(_around, it => IsOther(at + it)))
                        {
                            if (through >= 0)
                                return (through, mouth);
                            continue;
                        }
                        next[at] = through;
                    }
                }
            }
        }
        return null;

        bool IsOther(int at) => grid.OwnerOf(at) != number && IsMarked(at);
    }

    // The mouth of another fluid can be in the same recess. A hole from here into its space shows up as a second mouth of that fluid.
    // Rounding can leave points between its mark and its wall.
    private bool IsOthers(int at)
    {
        if (grid.IsRim(at))
            return false; // Nothing is marked beside the outermost points either.
        if (IsMarked(at) && others.Contains(grid.OwnerOf(at)))
            return true;
        foreach (var way in grid.All)
            if (others.Contains(grid.OwnerOf(at + way)) && IsMarked(at + way))
                return true;
        return false;
    }

    /// <summary>
    /// Whether a point is marked for a fluid, and not only in the open air. A mark there says nothing about the part. If it counted, a
    /// model could mark the air in front of a hole, and hide it.
    /// </summary>
    private bool IsMarked(int at)
    {
        if (grid.OwnerOf(at) == 0)
            return false;
        if (!_isMarked.TryGetValue(at, out var isMarked))
            _isMarked[at] = isMarked = !sky.Sees(at, FluidSky.OutsideMarked);
        return isMarked;
    }

    /// <summary>
    /// Null if a connected group of points, noted as <see cref="FluidGrid.Seen"/>, is like a ball: it borders on the rest of the
    /// outside at one place, and has no ring in it that something else goes through.
    /// </summary>
    private int? WayRound(PointList group, CancellationToken cancel)
    {
        var beyond = new HashSet<int>();
        foreach (var from in group.Span)
        {
            foreach (var way in grid.All)
            {
                var at = from + way;
                if ((grid.What[at] & FluidGrid.NotSolid) != 0 && (grid.Notes[at] & (FluidGrid.Maybe | FluidGrid.Seen)) == 0 && !IsOthers(at))
                    beyond.Add(at);
            }
        }
        var ends = Groups(beyond, cancel);
        if (ends.Count > 1)
            return ends[1][0];
        // One step further, because two ends of the group can be next to each other.
        var wider = new PointList();
        foreach (var at in group.Span)
            wider.Add(at);
        foreach (var at in beyond)
        {
            if (grid.IsRim(at))
                continue;
            grid.Notes[at] |= FluidGrid.Seen;
            wider.Add(at);
        }
        var isRing = HasRing(wider, cancel);
        foreach (var at in beyond)
            grid.Notes[at] &= unchecked((byte)~FluidGrid.Seen);
        return isRing ? group[group.Count / 2] : null;
    }

    /// <summary>Whether a connected group of points, noted as <see cref="FluidGrid.Seen"/>, has a ring in it that something else goes through.</summary>
    /// <remarks>
    /// Rings are counted with Euler's number, corners - edges + faces - cubes, over all points as solid cubes. For one piece that is
    /// 1 - rings + hollows. The points around it fall into one more group than it has hollows. See Kong and Rosenfeld, "Digital topology:
    /// introduction and survey", 1989 (https://doi.org/10.1016/0734-189X(89)90147-3).
    /// </remarks>
    private bool HasRing(PointList group, CancellationToken cancel)
    {
        var notes = grid.Notes;
        var (around, euler) = (new HashSet<int>(), 0);
        for (var i = 0; i < group.Count; i++)
        {
            if ((i & 0xFFFF) == 0)
                cancel.ThrowIfCancellationRequested();
            var at = group[i];
            euler--; // The cube.
            for (var way = 0; way < Corners.Length; way++)
            {
                var (corner, sign) = (Corners[way], CornerSigns[way]);
                // It belongs to the lowest of the cubes that share it.
                var isMine = true;
                for (var j = 1; j < 8 && isMine; j++)
                {
                    // Each combination of the axes that this corner, edge or face goes along.
                    var (x, y, z) = ((j & 1) != 0 ? corner.X : 0, (j & 2) != 0 ? corner.Y : 0, (j & 4) != 0 ? corner.Z : 0);
                    var other = grid.Number(x, y, z);
                    isMine = other >= 0 || (notes[at + other] & FluidGrid.Seen) == 0;
                }
                if (isMine)
                    euler += sign;
                var beside = at + grid.Number(corner.X, corner.Y, corner.Z);
                if ((notes[beside] & FluidGrid.Seen) == 0)
                    around.Add(beside);
            }
        }
        return euler < 1 || Pieces(around, grid.Faces) != euler;
    }

    /// <summary>How many pieces points form. It empties the set.</summary>
    private static int Pieces(HashSet<int> points, ReadOnlySpan<int> ways)
    {
        var (pieces, waiting) = (0, new Stack<int>());
        foreach (var start in points.ToList())
        {
            if (!points.Remove(start))
                continue;
            pieces++;
            waiting.Push(start);
            while (waiting.TryPop(out var from))
                foreach (var way in ways)
                    if (points.Remove(from + way))
                        waiting.Push(from + way);
        }
        return pieces;
    }

    // The corners, edges and faces of a cube, by the direction from its middle, and how Euler's number counts them.
    private static readonly (int X, int Y, int Z)[] Corners =
        [.. from z in Enumerable.Range(-1, 3) from y in Enumerable.Range(-1, 3) from x in Enumerable.Range(-1, 3) where x != 0 || y != 0 || z != 0 select (x, y, z)];

    private static readonly int[] CornerSigns = [.. Corners.Select(it => Math.Abs(it.X) + Math.Abs(it.Y) + Math.Abs(it.Z) == 2 ? -1 : 1)];

    /// <summary>Points that share at least a corner, largest group first.</summary>
    public List<List<int>> Groups(IEnumerable<int> points, CancellationToken cancel)
    {
        var left = new HashSet<int>(points);
        var groups = new List<List<int>>();
        foreach (var start in left.ToList())
        {
            if (!left.Remove(start))
                continue;
            var group = new List<int> { start };
            for (var i = 0; i < group.Count; i++)
            {
                if ((i & 0xFFFF) == 0)
                    cancel.ThrowIfCancellationRequested();
                foreach (var way in grid.All)
                    if (left.Remove(group[i] + way))
                        group.Add(group[i] + way);
            }
            groups.Add(group);
        }
        return [.. groups.OrderByDescending(it => it.Count)];
    }

    /// <summary>
    /// The area of the hole that a mouth fills, and its middle. Adding up the faces towards the fluid with their directions gives the
    /// same area whatever the shape of the surface between them, because only its rim counts.
    /// </summary>
    public (double AreaMm2, Vector3 AtMm) Across(Mouth mouth)
    {
        var (area, middle) = (Vector3.Zero, Vector3.Zero);
        foreach (var at in mouth.Outside)
        {
            var (x, y, z) = grid.Split(at);
            middle += new Vector3(x, y, z) / mouth.Outside.Count;
            for (var i = 0; i < 6; i++)
            {
                if ((grid.Notes[at + grid.Faces[i]] & FluidGrid.Maybe) == 0)
                    continue;
                var sign = (i & 1) == 0 ? -1 : 1;
                area += i < 2 ? new Vector3(sign, 0, 0) : i < 4 ? new Vector3(0, sign, 0) : new Vector3(0, 0, sign);
            }
        }
        return (area.Length() * grid.VoxelSizeMm * grid.VoxelSizeMm, grid.PlaceMm(middle));
    }
}
