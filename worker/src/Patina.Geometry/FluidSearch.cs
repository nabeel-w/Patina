using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// Follows each fluid through the empty points of the finished part. Only the part's own voxels say what is open. A model's marks
/// say which fluid a channel is for, and where to look for its mouths.
/// </summary>
/// <param name="solid">The distance to the part's surface.</param>
/// <param name="spaces">What the model marked for each fluid, at most 8.</param>
internal sealed class FluidSearch(DistanceField solid, IReadOnlyList<(string Name, DistanceField Space)> spaces)
{
    // How far a fluid may go beyond its mark before that counts as another space, in steps. A mark can be a voxel too small.
    private const int StepsBeyond = 2;

    // Fewer points than this are what rounding leaves where curved surfaces meet.
    private const int FewPoints = 8;

    // Of a mouth's edge, which voxels round off.
    private const int StepsFromRim = 2;

    private const float Wide = 3; // In voxels. The part's distances go no further.

    private readonly List<FluidFinding> _findings = [];
    private readonly List<FluidMouth> _mouths = [];
    private readonly PointList _rims = new();
    private FluidGrid _grid = null!;
    private bool _isLost;

    public FluidPaths Find(
        IReadOnlyList<FluidPath> needed, Func<string, DistanceField> opening, Mesh surface, CancellationToken cancel)
    {
        _grid = new FluidGrid(solid, [.. spaces.Select(it => it.Space)], cancel);
        var caps = needed.Select(it => (In: _grid.MarkCap(opening(it.Inlet), FluidGrid.CapIn), Out: _grid.MarkCap(opening(it.Outlet), FluidGrid.CapOut))).ToList();
        foreach (var it in caps)
        {
            foreach (var at in it.In.Span)
                _grid.What[at] |= FluidGrid.AnyCap;
            foreach (var at in it.Out.Span)
                _grid.What[at] |= FluidGrid.AnyCap;
        }
        var marked = Marked(cancel);
        for (var i = 0; i < needed.Count; i++)
        {
            Array.Clear(_grid.Notes);
            foreach (var at in caps[i].In.Span)
                _grid.Notes[at] |= FluidGrid.CapIn;
            foreach (var at in caps[i].Out.Span)
                _grid.Notes[at] |= FluidGrid.CapOut;
            var number = spaces.Index().First(it => it.Item.Name == needed[i].Fluid).Index + 1;
            Follow(needed[i], number, marked[number], cancel);
        }
        return new FluidPaths(_findings, _mouths, needed.Count > 1 && !_isLost ? Thinnest(surface, cancel) : null);
    }

    /// <summary>The points of each fluid that aren't solid, by its number.</summary>
    private PointList[] Marked(CancellationToken cancel)
    {
        var points = Enumerable.Range(0, spaces.Count + 1).Select(_ => new PointList()).ToArray();
        for (var at = 0; at < _grid.What.Length; at++)
        {
            if ((at & 0xFFFFFF) == 0)
                cancel.ThrowIfCancellationRequested();
            if (_grid.OwnerOf(at) is > 0 and var owner)
                points[owner].Add(at);
        }
        return points;
    }

    private void Follow(FluidPath path, int number, PointList own, CancellationToken cancel)
    {
        var (what, notes) = (_grid.What, _grid.Notes);

        // 1. From outside the part, through everything empty but its own openings.
        _grid.Spread([0], FluidGrid.Empty, FluidGrid.Cap, FluidGrid.Outside, corners: false, cancel);
        NoteEdge(FluidGrid.Outside, cancel);
        var hasEscaped = false;
        foreach (var at in own.Span)
            hasEscaped |= (what[at] & FluidGrid.Empty) != 0 && (notes[at] & FluidGrid.Outside) != 0;
        if (hasEscaped)
        {
            AddLeak(path, number, own, FluidGrid.Empty, FluidGrid.Cap, corners: false, isCertain: true, cancel);
            _isLost = true;
            return; // Where its mouths and its walls are means nothing then.
        }
        var maybe = new PointList();
        if (_grid.Spread(own.Each(), FluidGrid.NotSolid, FluidGrid.Cap, FluidGrid.Maybe, corners: true, cancel, maybe, FluidGrid.Outside) >= 0)
            AddLeak(path, number, own, FluidGrid.NotSolid, FluidGrid.Cap, corners: true, isCertain: false, cancel);
        Forget(maybe, FluidGrid.Maybe);

        // 2. Where the outside ends in its openings. From here on, they are like any other point.
        var caps = new PointList();
        for (var at = 0; at < notes.Length; at++)
            if ((notes[at] & FluidGrid.Cap) != 0)
                caps.Add(at);
        var alone = new FluidMouths(_grid).Find(caps, cancel);
        Forget(caps, FluidGrid.Seen);
        // A short channel that its openings cover from end to end would otherwise count as outside, with every hole in it.
        var (covered, last) = (0, 0);
        foreach (var at in alone.Span)
            if (_grid.OwnerOf(at) == number)
                (covered, last) = (covered + 1, at);
        if (covered >= FewPoints)
            _findings.Add(new(FluidTrouble.AllCovered, path.Fluid, null, false, _grid.PlaceMm(last)));

        // 3. Everywhere the fluid gets to, for certain and perhaps.
        var inside = new PointList();
        _grid.Spread(own.Each(), FluidGrid.Empty, FluidGrid.Away, FluidGrid.Inside, corners: false, cancel, inside);
        if (inside.Count == 0)
        {
            if (covered < FewPoints)
                _findings.Add(new(FluidTrouble.AllCovered, path.Fluid, null, false, _grid.PlaceMm(own.Count > 0 ? own[own.Count / 2] : 0)));
            _isLost = true;
            return;
        }
        _grid.Spread(inside.Each(), FluidGrid.NotSolid, FluidGrid.Away, FluidGrid.Maybe, corners: true, cancel, maybe);
        FindOthers(path, number, own, maybe, cancel);
        FindUnmarked(path, number, maybe, cancel);
        FindOtherHoles(path, caps, cancel);
        var (inlet, outlet) = FindMouths(path, maybe, cancel);
        FindDeadEnds(path, inside, inlet, outlet, cancel);

        // From now on, the points that it gets to are its own.
        foreach (var at in maybe.Span)
            if (_grid.OwnerOf(at) == 0)
                what[at] |= (byte)(number << 4);
        NoteRims(own, maybe);
    }

    /// <summary>
    /// Right at a mouth, the rounded rim and the face around it are beside the fluid too, so a wall between two mouths would look
    /// thinner than it is. <see cref="Thinnest"/> leaves out what is this close to one.
    /// </summary>
    private void NoteRims(PointList own, PointList maybe)
    {
        var rim = new PointList();
        foreach (var at in maybe.Span)
        {
            if (!_grid.IsBeside(at, FluidGrid.Away))
                continue;
            _grid.Notes[at] |= FluidGrid.Seen;
            rim.Add(at);
        }
        for (int step = 0, start = 0; step < StepsFromRim; step++)
        {
            for (var (i, end) = (start, start = rim.Count); i < end; i++)
            {
                foreach (var way in _grid.All)
                {
                    var at = rim[i] + way;
                    if ((_grid.Notes[at] & FluidGrid.Maybe) == 0 || (_grid.Notes[at] & FluidGrid.Seen) != 0)
                        continue;
                    _grid.Notes[at] |= FluidGrid.Seen;
                    rim.Add(at);
                }
            }
        }
        foreach (var at in rim.Span)
            _rims.Add(at);
        foreach (var at in own.Span)
            if ((_grid.Notes[at] & FluidGrid.Away) != 0)
                _rims.Add(at);
    }

    /// <summary>Points right beside those noted that the surface goes through belong to them, or a flat face on the grid would look like a crack.</summary>
    private void NoteEdge(byte note, CancellationToken cancel)
    {
        var found = new PointList();
        for (var at = _grid.Layer; at < _grid.What.Length - _grid.Layer; at++)
        {
            if ((at & 0xFFFFFF) == 0)
                cancel.ThrowIfCancellationRequested();
            if ((_grid.What[at] & FluidGrid.Doubt) != 0 && (_grid.Notes[at] & FluidGrid.Cap) == 0 && _grid.IsBeside(at, note))
                found.Add(at);
        }
        foreach (var at in found.Span)
            _grid.Notes[at] |= note;
    }

    private void Forget(PointList points, byte note)
    {
        foreach (var at in points.Span)
            _grid.Notes[at] &= (byte)~note;
        points.Clear();
    }

    private void FindOthers(FluidPath path, int number, PointList own, PointList maybe, CancellationToken cancel)
    {
        var (isReached, isCertain) = (false, false);
        foreach (var at in maybe.Span)
        {
            var owner = _grid.OwnerOf(at);
            if (owner == 0 || owner == number)
                continue;
            isReached = true;
            isCertain |= (_grid.Notes[at] & FluidGrid.Inside) != 0;
        }
        if (isReached)
            AddLeak(path, number, own, isCertain ? FluidGrid.Empty : FluidGrid.NotSolid, FluidGrid.Away, corners: !isCertain, isCertain, cancel);
    }

    /// <summary>Follows the widest way from a fluid to another or to the outside, and adds where that is narrowest.</summary>
    private void AddLeak(FluidPath path, int number, PointList own, byte allowed, byte blocked, bool corners, bool isCertain, CancellationToken cancel)
    {
        const int levels = 13;
        var (what, notes, from) = (_grid.What, _grid.Notes, _grid.Numbers); // Each point keeps where it was reached from, plus 1.
        var touched = new PointList();
        var waiting = Enumerable.Range(0, levels).Select(_ => new Queue<int>()).ToArray();
        var ways = corners ? _grid.All.ToArray() : _grid.Faces.ToArray();
        int Level(int at) => (what[at] & FluidGrid.Doubt) != 0 ? 0 : (int)(_grid.ClearVoxels(at) / Wide * (levels - 1));
        foreach (var at in own.Span)
        {
            if ((what[at] & allowed) == 0 || (notes[at] & blocked) != 0)
                continue;
            from[at] = at + 1;
            touched.Add(at);
        }
        var starts = touched.Count;
        var end = -1;
        for (var i = 0; i < starts && end < 0; i++)
            end = Visit(touched[i], levels - 1);
        for (var level = levels - 1; level >= 0 && end < 0; level--)
        {
            cancel.ThrowIfCancellationRequested();
            while (end < 0 && waiting[level].TryDequeue(out var at))
                end = Visit(at, level);
        }

        bool IsOther(int owner) => owner != 0 && owner != number;

        // -1, or the first point of another fluid or of the outside beside it.
        int Visit(int at, int level)
        {
            foreach (var way in ways)
            {
                var to = at + way;
                if ((what[to] & allowed) == 0 || (notes[to] & blocked) != 0 || from[to] != 0)
                    continue;
                from[to] = at + 1;
                touched.Add(to);
                if (IsOther(_grid.OwnerOf(to)))
                    return to;
                if (((what[to] & FluidGrid.AnyCap) != 0 && (notes[to] & FluidGrid.Cap) == 0) || _grid.IsRim(to))
                {
                    // Rounding leaves points between a fluid's mark and its wall.
                    foreach (var beside in _grid.All)
                    {
                        if ((uint)(to + beside) >= (uint)what.Length || !IsOther(_grid.OwnerOf(to + beside)))
                            continue;
                        from[to + beside] = to + 1;
                        touched.Add(to + beside);
                        return to + beside;
                    }
                    return to;
                }
                waiting[Math.Min(level, Level(to))].Enqueue(to);
            }
            return -1;
        }

        if (end >= 0)
        {
            // What the model marked is the channel, so what lies between is the leak.
            var between = new List<int>();
            for (var at = end; ; at = from[at] - 1)
            {
                if (_grid.OwnerOf(at) == 0 && !_grid.IsRim(at))
                    between.Add(at);
                if (from[at] - 1 == at)
                {
                    if (between.Count == 0)
                        between.Add(end);
                    break;
                }
            }
            var widths = between.ToDictionary(at => at, ClearAround);
            var narrowest = widths.Values.Min();
            var there = between.Where(at => widths[at] <= narrowest + 0.05f).ToList();
            var other = _grid.OwnerOf(end);
            var isFluid = IsOther(other);
            var name = isFluid ? spaces[other - 1].Name : null;
            // The other fluid finds the same leak.
            if (!isFluid || !_findings.Any(it => it.Trouble == FluidTrouble.ReachesFluid && it.Fluid == name && it.Other == path.Fluid && it.IsCertain == isCertain))
            {
                _findings.Add(new(isFluid ? FluidTrouble.ReachesFluid : FluidTrouble.ReachesOutside, path.Fluid, name, isCertain,
                    // The way ends far outside, so a wide leak is where it begins.
                    _grid.PlaceMm(narrowest >= Wide && !isFluid ? there[^1] : there[there.Count / 2]),
                    isCertain && narrowest < Wide ? 2 * narrowest * _grid.VoxelSizeMm : null));
            }
        }
        foreach (var at in touched.Span)
            from[at] = 0;
    }

    /// <summary>The largest distance to the surface, in voxels, in the cube around a point. The middle of a hole hardly ever goes through a point.</summary>
    private float ClearAround(int at)
    {
        var (middle, most) = (_grid.PlaceMm(at) / _grid.VoxelSizeMm, 0f);
        for (var i = 0; i < 125; i++)
            most = MathF.Max(most, solid.Distance((middle + (new Vector3(i % 5, i / 5 % 5, i / 25) - new Vector3(2)) / 4) * _grid.VoxelSizeMm) / _grid.VoxelSizeMm);
        return MathF.Min(most, Wide);
    }

    /// <summary>Space beyond what was marked, such as a gap in the part that a hole leads to.</summary>
    private void FindUnmarked(FluidPath path, int number, PointList maybe, CancellationToken cancel)
    {
        var notes = _grid.Notes;
        // Everything within a few steps of the mark is accounted for, and so is everything in an opening.
        var near = new PointList();
        foreach (var at in maybe.Span)
        {
            if (_grid.OwnerOf(at) != number)
                continue;
            notes[at] |= FluidGrid.Seen;
            near.Add(at);
        }
        for (int step = 0, start = 0; step < StepsBeyond; step++)
        {
            cancel.ThrowIfCancellationRequested();
            for (var (i, end) = (start, start = near.Count); i < end; i++)
            {
                foreach (var way in _grid.All)
                {
                    var at = near[i] + way;
                    if ((notes[at] & FluidGrid.Maybe) == 0 || (notes[at] & FluidGrid.Seen) != 0)
                        continue;
                    notes[at] |= FluidGrid.Seen;
                    near.Add(at);
                }
            }
        }
        var (count, first) = (0, -1);
        foreach (var at in maybe.Span)
        {
            if ((notes[at] & (FluidGrid.Seen | FluidGrid.Cap)) != 0 || _grid.OwnerOf(at) != 0 || (_grid.What[at] & FluidGrid.Empty) == 0)
                continue;
            count++;
            // The nearest one was reached first.
            if (first < 0 || ((notes[at] & FluidGrid.Inside) != 0 && (notes[first] & FluidGrid.Inside) == 0))
                first = at;
        }
        Forget(near, FluidGrid.Seen);
        if (count >= FewPoints && !_findings.Any(it => it.Fluid == path.Fluid && it.Trouble is FluidTrouble.ReachesFluid or FluidTrouble.ReachesOutside && it.IsCertain))
        {
            _findings.Add(new(FluidTrouble.ReachesUnmarked, path.Fluid, null, (notes[first] & FluidGrid.Inside) != 0, _grid.PlaceMm(first),
                VolumeMm3: count * Math.Pow(_grid.VoxelSizeMm, 3)));
        }
    }

    /// <summary>
    /// What else the openings cover: a space that no fluid was marked in, or a hole that only joins two places outside. The second can
    /// be a leak too, in a wide mouth where the ball goes in.
    /// </summary>
    private void FindOtherHoles(FluidPath path, PointList caps, CancellationToken cancel)
    {
        var notes = _grid.Notes;
        var seen = new PointList();
        foreach (var start in caps.Span)
        {
            if ((notes[start] & (FluidGrid.Away | FluidGrid.Maybe | FluidGrid.Seen)) != 0)
                continue;
            var piece = new PointList();
            _grid.Spread([start], FluidGrid.NotSolid, FluidGrid.Away | FluidGrid.Maybe, FluidGrid.Seen, corners: true, cancel, piece);
            foreach (var at in piece.Span)
                seen.Add(at);
            if (piece.Count < FewPoints)
                continue;
            var (beyond, edges) = (-1, new HashSet<int>()); // The outside at its ends.
            var beyondCount = 0;
            foreach (var at in piece.Span)
            {
                if ((notes[at] & FluidGrid.Cap) == 0 && (beyondCount++ == 0))
                    beyond = at;
                foreach (var way in _grid.All)
                    if ((notes[at + way] & FluidGrid.Away) != 0)
                        edges.Add(at + way);
            }
            if (beyondCount >= FewPoints)
                Add(beyond);
            else if (Groups(edges, 1, cancel) is { Count: > 1 } pieces && pieces[1].Count >= 4)
                Add(pieces[1][0]);
        }
        // Where the ball goes into a wide mouth, a hole from its side to the outside can't be told from the mouth by what is left. But
        // it is another place where the opening ends.
        var outer = new List<int>();
        foreach (var at in caps.Span)
            if ((notes[at] & FluidGrid.Air) != 0 && _grid.IsBeside(at, FluidGrid.Outside))
                outer.Add(at);
        foreach (var opening in Groups(outer, 2, cancel).GroupBy(it => Opening(path, it[0])))
            foreach (var it in opening.Where(it => it.Count >= 3 && it.Count < opening.Max(other => other.Count) / 2))
                Add(it[0]);
        Forget(seen, FluidGrid.Seen);

        void Add(int at) => _findings.Add(new(FluidTrouble.OtherHole, path.Fluid, Opening(path, at), false, _grid.PlaceMm(at)));
    }

    private string Opening(FluidPath path, int at) => (_grid.Notes[at] & FluidGrid.CapOut) != 0 && (_grid.Notes[at] & FluidGrid.CapIn) == 0 ? path.Outlet : path.Inlet;

    /// <summary>Where the fluid borders on the outside. Returns the points at the inlet and those at the outlet.</summary>
    private (IReadOnlyCollection<int> Inlet, IReadOnlyCollection<int> Outlet) FindMouths(FluidPath path, PointList maybe, CancellationToken cancel)
    {
        // Grouped by the points outside. Those of two holes in one wall are as far apart as the wall is thick, or as the holes are.
        var edge = new HashSet<int>();
        foreach (var at in maybe.Span)
            foreach (var way in _grid.All)
                if ((_grid.Notes[at + way] & FluidGrid.Away) != 0)
                    edge.Add(at + way);
        var pieces = Number(maybe, cancel);
        var (inlet, outlet) = (new List<int>(), new List<int>());
        var found = new List<(bool IsInlet, bool IsOpen, double Area, Vector3 At, HashSet<int> Pieces)>();
        foreach (var away in Groups(edge, 1, cancel))
        {
            var beside = new HashSet<int>();
            foreach (var at in away)
                foreach (var way in _grid.All)
                    if ((_grid.Notes[at + way] & FluidGrid.Maybe) != 0)
                        beside.Add(at + way);
            var group = beside.ToList();
            var (ins, outs) = (0, 0);
            foreach (var at in group)
            {
                ins += _grid.Notes[at] & FluidGrid.CapIn;
                outs += (_grid.Notes[at] & FluidGrid.CapOut) >> 1;
            }
            var (area, middle) = Across(away, FluidGrid.Maybe);
            if (ins + outs == 0)
            {
                // Not at an opening, so it is a leak in doubt, which has been found before.
                if (!_findings.Any(it => it.Trouble is FluidTrouble.ReachesFluid or FluidTrouble.ReachesOutside && (it.Fluid == path.Fluid || it.Other == path.Fluid)))
                    _findings.Add(new(FluidTrouble.ReachesOutside, path.Fluid, null, false, middle));
                continue;
            }
            // The marks reach two steps further than the model's, so two that are side by side may share a few points.
            if (Math.Min(ins, outs) > group.Count / 4)
            {
                _findings.Add(new(FluidTrouble.SameMouth, path.Fluid, null, false, middle));
                continue;
            }
            var isInlet = ins >= outs;
            // Only what shares a face with the outside is certainly open. A thin skin across the mouth can be open over corners.
            var open = group.Where(at => (_grid.Notes[at] & FluidGrid.Inside) != 0 && IsOpen(at)).ToList();
            (isInlet ? inlet : outlet).AddRange(open);
            found.Add((isInlet, open.Count > 0, area, middle, [.. group.Select(at => pieces[at])]));
        }
        foreach (var at in maybe.Span)
            pieces[at] = 0;
        foreach (var isInlet in new[] { true, false })
        {
            var name = isInlet ? path.Inlet : path.Outlet;
            var mouths = found.Where(it => it.IsInlet == isInlet).OrderByDescending(it => it.Area).ToList();
            _mouths.AddRange(mouths.Where(it => it.IsOpen).Select(it => new FluidMouth(name, it.Area, it.At)));
            if (!mouths.Any(it => it.IsOpen) && !_findings.Any(it => it.Fluid == path.Fluid && it.Trouble == FluidTrouble.SameMouth))
                _findings.Add(new(FluidTrouble.Closed, path.Fluid, name, mouths.Count == 0, CapPlace(isInlet ? FluidGrid.CapIn : FluidGrid.CapOut)));
            // A row of channels that are fed together has a mouth for each. A second one into the same channel can be a leak that the
            // model marked as part of the opening, whatever its size.
            var fed = new HashSet<int>();
            foreach (var it in mouths)
            {
                if (it.Pieces.Overlaps(fed))
                    _findings.Add(new(FluidTrouble.SecondHole, path.Fluid, name, false, it.At, AreaMm2: it.Area));
                fed.UnionWith(it.Pieces);
            }
        }
        return (inlet, outlet);

        bool IsOpen(int at)
        {
            foreach (var way in _grid.Faces)
                if ((_grid.Notes[at + way] & FluidGrid.Away) != 0 && (_grid.What[at + way] & FluidGrid.Empty) != 0)
                    return true;
            return false;
        }
    }

    /// <summary>A number over 0 for each separate piece of a fluid, on each of its points.</summary>
    private int[] Number(PointList maybe, CancellationToken cancel)
    {
        var (numbers, waiting, count) = (_grid.Numbers, new PointList(), 0);
        foreach (var start in maybe.Span)
        {
            if (numbers[start] != 0)
                continue;
            count++;
            waiting.Clear();
            waiting.Add(start);
            numbers[start] = count;
            for (var i = 0; i < waiting.Count; i++)
            {
                if ((i & 0xFFFFF) == 0)
                    cancel.ThrowIfCancellationRequested();
                foreach (var way in _grid.All)
                {
                    var at = waiting[i] + way;
                    if ((_grid.Notes[at] & FluidGrid.Maybe) == 0 || numbers[at] != 0)
                        continue;
                    numbers[at] = count;
                    waiting.Add(at);
                }
            }
        }
        return numbers;
    }

    private Vector3 CapPlace(byte note)
    {
        var (sum, count) = (Vector3.Zero, 0);
        for (var at = 0; at < _grid.Notes.Length; at++)
        {
            if ((_grid.Notes[at] & note) == 0)
                continue;
            var (x, y, z) = _grid.Split(at);
            (sum, count) = (sum + (new Vector3(x, y, z) / 1024), count + 1);
        }
        return count == 0 ? default : _grid.PlaceMm(sum / count * 1024);
    }

    /// <summary>
    /// The area of the hole that a group of points fills, and its middle. Adding up the faces towards the other side with their
    /// directions gives the same area whatever the shape of the surface between them, because only its rim counts.
    /// </summary>
    private (double AreaMm2, Vector3 AtMm) Across(List<int> group, byte other)
    {
        var (area, middle) = (Vector3.Zero, Vector3.Zero);
        foreach (var at in group)
        {
            var (x, y, z) = _grid.Split(at);
            middle += new Vector3(x, y, z) / group.Count;
            for (var i = 0; i < 6; i++)
            {
                if ((_grid.Notes[at + _grid.Faces[i]] & other) == 0)
                    continue;
                var sign = (i & 1) == 0 ? -1 : 1;
                area += i < 2 ? new Vector3(sign, 0, 0) : i < 4 ? new Vector3(0, sign, 0) : new Vector3(0, 0, sign);
            }
        }
        return (area.Length() * _grid.VoxelSizeMm * _grid.VoxelSizeMm, _grid.PlaceMm(middle));
    }

    /// <summary>Points that are at most so many steps from each other, largest group first.</summary>
    private List<List<int>> Groups(IEnumerable<int> points, int steps, CancellationToken cancel)
    {
        var left = new HashSet<int>(points);
        var ways = (from z in Enumerable.Range(-steps, (2 * steps) + 1)
                    from y in Enumerable.Range(-steps, (2 * steps) + 1)
                    from x in Enumerable.Range(-steps, (2 * steps) + 1)
                    select _grid.Number(x, y, z)).ToArray();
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
                foreach (var way in ways)
                    if (left.Remove(group[i] + way))
                        group.Add(group[i] + way);
            }
            groups.Add(group);
        }
        return [.. groups.OrderByDescending(it => it.Count)];
    }

    private void FindDeadEnds(FluidPath path, PointList inside, IReadOnlyCollection<int> inlet, IReadOnlyCollection<int> outlet, CancellationToken cancel)
    {
        var found = new FluidRoutes(_grid).Find(inside, inlet, outlet, FewPoints, cancel);
        var voxel = _grid.VoxelSizeMm;
        foreach (var it in found.DeadEnds.OrderByDescending(it => it.Points))
        {
            _findings.Add(new(it.IsCutOff ? FluidTrouble.Blocked : FluidTrouble.DeadEnd, path.Fluid, null, it.IsCertain, _grid.PlaceMm(it.End),
                it.IsCutOff ? null : it.Width * voxel, it.IsCutOff ? null : it.Length * voxel, VolumeMm3: it.Points * Math.Pow(voxel, 3), ThroughMm: found.Width * voxel));
        }
    }

    private FluidWall? Thinnest(Mesh surface, CancellationToken cancel)
    {
        MarkVoids(cancel);
        foreach (var at in _rims.Span)
            _grid.What[at] &= 0xF;
        var found = new FluidWalls(_grid, solid).Find(surface, cancel);
        if (found.Between is not { } wall)
            return null;
        var hasSpace = found.ToVoid.TryGetValue(wall.First, out var first) && found.ToVoid.TryGetValue(wall.Second, out var second)
            && first.ThicknessMm + second.ThicknessMm < wall.ThicknessMm;
        return new FluidWall(spaces[wall.First - 1].Name, spaces[wall.Second - 1].Name, wall.ThicknessMm, wall.MiddleMm, hasSpace);
    }

    /// <summary>Empty space that neither a fluid nor the outside reaches. It isn't solid, so it can't count as part of a wall.</summary>
    private void MarkVoids(CancellationToken cancel)
    {
        var (what, notes) = (_grid.What, _grid.Notes);
        Array.Clear(notes);
        _grid.Spread([0], FluidGrid.NotSolid, 0, FluidGrid.Outside, corners: true, cancel);
        var piece = new PointList();
        for (var at = 0; at < what.Length; at++)
        {
            if ((what[at] & FluidGrid.Empty) == 0 || notes[at] != 0 || _grid.OwnerOf(at) != 0)
                continue;
            piece.Clear();
            _grid.Spread([at], FluidGrid.NotSolid, FluidGrid.Outside, FluidGrid.Seen, corners: true, cancel, piece);
            if (piece.Count < FewPoints)
                continue;
            foreach (var point in piece.Span)
                if (_grid.OwnerOf(point) == 0)
                    what[point] |= FluidWalls.Void << 4;
        }
    }
}
