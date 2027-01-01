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
    private const int StepsFromRim = 3;

    // In voxels for each step towards the face. Between countersunk ports it is 1.7 or more, and between ports with a slight taper 0.3.
    private const float Steep = 1;

    private const float Wide = 3; // In voxels. The part's distances go no further.

    private readonly List<FluidFinding> _findings = [];
    private readonly List<FluidMouth> _mouths = [];
    private readonly List<ChannelSizes> _channels = [];
    private readonly PointList _edges = new(), _nearEdges = new(), _rims = new(); // At the mouths of all fluids.
    private readonly PointList _outside = new(); // Marked, but outside the part.
    private readonly List<(int At, int Number)> _later = []; // Not marked, and each fluid's own as far as walls go.
    private FluidGrid _grid = null!;
    private FluidSky _sky = null!;
    /// <summary>For the channels of one fluid, or the wall between two.</summary>
    public static readonly TimeSpan MostTimeToMeasure = TimeSpan.FromSeconds(15);

    private FluidChannels _channelSearch = null!;
    private int[] _followed = []; // The numbers of the fluids that are needed.
    private bool _isLost;

    public FluidPaths Find(
        IReadOnlyList<FluidPath> needed, Func<string, DistanceField> opening, Mesh surface, bool sizes, CancellationToken cancel)
    {
        _grid = new FluidGrid(solid, [.. spaces.Select(it => it.Space)], cancel);
        _sky = new FluidSky(_grid, solid);
        _channelSearch = new FluidChannels(_grid, solid);
        var caps = needed.Select(it => (In: _grid.MarkCap(opening(it.Inlet), FluidGrid.CapIn), Out: _grid.MarkCap(opening(it.Outlet), FluidGrid.CapOut))).ToList();
        foreach (var it in caps)
        {
            foreach (var at in it.In.Span)
                _grid.What[at] |= FluidGrid.AnyCap;
            foreach (var at in it.Out.Span)
                _grid.What[at] |= FluidGrid.AnyCap;
        }
        _followed = [.. needed.Select(it => spaces.Index().First(space => space.Item.Name == it.Fluid).Index + 1)];
        var marked = Marked(cancel);
        for (var i = 0; i < needed.Count; i++)
        {
            Array.Clear(_grid.Notes);
            foreach (var at in caps[i].In.Span)
                _grid.Notes[at] |= FluidGrid.CapIn;
            foreach (var at in caps[i].Out.Span)
                _grid.Notes[at] |= FluidGrid.CapOut;
            Follow(needed[i], _followed[i], marked[_followed[i]], sizes ? surface : null, cancel);
        }
        var found = needed.Count > 1 && !_isLost ? Thinnest(surface, cancel) : new FluidPaths(_findings, _mouths, null);
        if (!sizes)
            return found;
        // A hole can show up only when the other fluid is followed.
        found = found with { Channels = [.. _channels.Where(it => !HasTrouble(it.Fluid))] };
        if (found.Channels.Count != 2 || needed.Count != 2)
            return found;
        var wall = InTime(time => _channelSearch.Between(surface, _followed[0], _followed[1], time), cancel);
        var smallest = found.Channels.Select(it => it.HydraulicDiameterMm).Append(found.Thinnest?.ThicknessMm ?? 0).Min();
        var cuts = InTime(time => _channelSearch.Cuts(needed[0].Fluid, _followed[0], needed[1].Fluid, _followed[1], smallest, time), cancel);
        // Channels can lie beside each other with nothing straight between them. Heat then only goes sideways.
        return (wall?.ThicknessMm ?? (cuts is null ? null : found.Thinnest?.ThicknessMm)) is { } thickness
            ? found with { Contact = new(needed[0].Fluid, needed[1].Fluid, wall?.AreaMm2 ?? 0, thickness, cuts) }
            : found;
    }

    /// <summary>Measuring has a time of its own, so that a part that takes too long there keeps the answer about its leaks.</summary>
    private static T? InTime<T>(Func<CancellationToken, T?> measure, CancellationToken cancel)
    {
        using var time = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        time.CancelAfter(MostTimeToMeasure);
        try
        {
            return measure(time.Token);
        }
        catch (OperationCanceledException) when (!cancel.IsCancellationRequested)
        {
            return default;
        }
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

    // Every bend and corner shows up as a short dead end. What passes says whether one matters.
    private bool HasTrouble(string fluid) => _findings.Exists(it => (it.Fluid == fluid && it.Trouble is not (FluidTrouble.DeadEnd or FluidTrouble.Blocked)) || (it.Trouble == FluidTrouble.ReachesFluid && it.Other == fluid));

    /// <param name="surface">Of the part, to measure the channels too, or null.</param>
    private void Follow(FluidPath path, int number, PointList own, Mesh? surface, CancellationToken cancel)
    {
        var (what, notes) = (_grid.What, _grid.Notes);

        // 1. From outside the part, through everything empty but its own openings.
        _grid.Spread([0], FluidGrid.Empty, FluidGrid.Cap, FluidGrid.Outside, corners: false, cancel);
        NoteEdge(FluidGrid.Outside, cancel);
        if (HasEscaped(own, cancel))
        {
            AddLeak(path, number, Way(number, own, FluidGrid.Empty, corners: false, at => (notes[at] & FluidGrid.Cap) == 0, onlyFluids: false, cancel), isCertain: true);
            _isLost = true;
            return; // Where its mouths and its walls are means nothing then.
        }
        var maybe = new PointList();
        if (_grid.Spread(own.Each(), FluidGrid.NotSolid, FluidGrid.Cap | FluidGrid.Air, FluidGrid.Maybe, corners: true, cancel, maybe, FluidGrid.Outside) >= 0)
            AddLeak(path, number, Way(number, own, FluidGrid.NotSolid, corners: true, at => (notes[at] & FluidGrid.Cap) == 0, onlyFluids: false, cancel), isCertain: false);
        Forget(maybe, FluidGrid.Maybe);

        // 2. Everywhere the fluid gets to, for certain and perhaps. It ends where the part no longer closes it in, whatever the marks say.
        bool IsOutside(int at) => _sky.Sees(at, _grid.OwnerOf(at) == number ? FluidSky.OutsideMarked : FluidSky.Outside);
        var (inside, air) = (new PointList(), new PointList());
        _grid.SpreadInside(own.Each(), FluidGrid.Empty, FluidGrid.Inside, corners: false, IsOutside, inside, air, cancel);
        if (inside.Count == 0)
        {
            _findings.Add(new(FluidTrouble.NoChannel, path.Fluid, null, false, _grid.PlaceMm(own.Count > 0 ? own[own.Count / 2] : 0)));
            _isLost = true;
            return;
        }
        _grid.SpreadInside(inside.Each(), FluidGrid.NotSolid, FluidGrid.Maybe, corners: true, IsOutside, maybe, air, cancel);
        var ends = new FluidMouths(_grid, _sky, [.. _followed.Where(it => it != number)]);
        ends.TakeEnclosed(air, maybe, cancel);
        inside.Clear();
        foreach (var at in maybe.Span)
            if ((notes[at] & FluidGrid.Inside) != 0)
                inside.Add(at);

        // 3. What is wrong there.
        if (FindOthers(path, number, own, maybe, cancel))
        {
            _isLost = true;
            return; // Both fluids are one space now, so the rest would be about neither.
        }
        var mouths = ends.Find(air, cancel);
        var second = SecondMouths(mouths, maybe, cancel);
        var slopes = new PointList();
        var round = ends.FindWaysRound(mouths, cancel);
        if (round.Count == 0 && ends.FindTunnel(mouths, number, slopes, cancel) is { } tunnel)
            round.Add(tunnel);
        FindUnmarked(path, number, maybe, cancel);
        AddMouths(path, ends, mouths, second, round);
        // Where nothing says which end is the outlet, or the outside goes right through, a way from one to the other means nothing. Nor
        // does a missing one where only a skin without thickness closes a mouth. That is inconclusive already.
        var (ins, outs) = (OpenAt(mouths, isInlet: true), OpenAt(mouths, isInlet: false));
        if (!mouths.Exists(it => (it.IsInlet ? ins : outs).Count == 0))
            FindDeadEnds(path, inside, ins, outs, cancel);
        if (surface is not null && !HasTrouble(path.Fluid))
        {
            if (InTime(time => _channelSearch.Find(path.Fluid, inside, ins, outs, _channelSearch.Wetted(surface, FluidGrid.Maybe, time), time), cancel) is { } channels)
            {
                if (channels.Outline == ChannelOutline.Lattice)
                {
                    var (repeat, why) = InTime<(LatticeRepeat?, NoRepeat)?>(time => new FluidRepeat(_grid, solid).Find(inside, channels.Along, ins, outs, time), cancel) ?? (null, NoRepeat.OutOfTime);
                    channels = channels with { Repeat = repeat, NoRepeat = why };
                }
                _channels.Add(channels);
            }
        }

        NoteRims(own, maybe, air);
        // From now on, the points that it gets to in the part are its own. In front of it, or in a port that isn't marked, they
        // only count for the walls, or another fluid could seem to reach this one there.
        foreach (var at in maybe.Span)
        {
            if (_grid.OwnerOf(at) != 0)
                continue;
            if ((notes[at] & (FluidGrid.Cap | FluidGrid.Outside)) == 0)
                what[at] |= (byte)(number << 4);
            else
                _later.Add((at, number));
        }
        foreach (var at in slopes.Span)
        {
            _later.Add((at, number));
            _edges.Add(at);
        }
    }

    /// <summary>Whether the outside leads to any point that was marked for a fluid and is in the part. Marks that go on in front of it don't count.</summary>
    private bool HasEscaped(PointList own, CancellationToken cancel)
    {
        const int together = 4096;
        var (reached, isAir) = (new PointList(), new bool[together]);
        for (var i = 0; i < own.Count; i++)
        {
            if ((_grid.What[own[i]] & FluidGrid.Empty) != 0 && (_grid.Notes[own[i]] & FluidGrid.Outside) != 0)
                reached.Add(own[i]);
            if (reached.Count < together && i < own.Count - 1)
                continue;
            Parallel.For(0, reached.Count, new ParallelOptions { CancellationToken = cancel }, j => isAir[j] = _sky.Sees(reached[j], FluidSky.Outside));
            for (var j = 0; j < reached.Count; j++)
            {
                if (!isAir[j])
                    return true;
                _grid.Notes[reached[j]] |= FluidGrid.Air;
            }
            reached.Clear();
        }
        return false;
    }

    /// <summary>
    /// Right at a mouth, voxels round off the edge, and in front of one there is no wall between two fluids. So the least that is found
    /// there is kept apart from the rest.
    /// </summary>
    private void NoteRims(PointList own, PointList maybe, PointList air)
    {
        var rim = new PointList();
        foreach (var from in air.Span)
        {
            foreach (var way in _grid.All)
            {
                var at = from + way;
                if ((_grid.Notes[at] & (FluidGrid.Maybe | FluidGrid.Seen)) != FluidGrid.Maybe)
                    continue;
                _grid.Notes[at] |= FluidGrid.Seen;
                rim.Add(at);
            }
        }
        var (edges, nearEdges) = (rim.Count, 0);
        for (int step = 1, start = 0; step < StepsFromRim; step++)
        {
            for (var (i, end) = (start, start = rim.Count); i < end; i++)
            {
                foreach (var way in _grid.All)
                {
                    var at = rim[i] + way;
                    if ((_grid.Notes[at] & (FluidGrid.Maybe | FluidGrid.Seen)) != FluidGrid.Maybe)
                        continue;
                    _grid.Notes[at] |= FluidGrid.Seen;
                    rim.Add(at);
                }
            }
            if (step == 1)
                nearEdges = rim.Count;
        }
        for (var i = 0; i < rim.Count; i++)
            (i < edges ? _edges : i < nearEdges ? _nearEdges : _rims).Add(rim[i]);
        // Where nothing is marked, nothing says whether it is a port or a corner in front of the part.
        foreach (var at in maybe.Span)
            if ((_grid.Notes[at] & (FluidGrid.Cap | FluidGrid.Outside)) != 0 && (_grid.Notes[at] & FluidGrid.Seen) == 0 && _grid.OwnerOf(at) == 0)
                _rims.Add(at);
        foreach (var at in own.Span)
            if ((_grid.Notes[at] & FluidGrid.Air) != 0)
                _outside.Add(at);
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

    /// <summary>
    /// Whether its space holds points of another. Returns true if they are one space, and only one finding makes sense.
    /// </summary>
    private bool FindOthers(FluidPath path, int number, PointList own, PointList maybe, CancellationToken cancel)
    {
        var (notes, isReached, isOpen) = (_grid.Notes, false, false);
        foreach (var at in maybe.Span)
        {
            var owner = _grid.OwnerOf(at);
            if (owner == 0 || owner == number)
                continue;
            isReached = true;
            isOpen |= (notes[at] & FluidGrid.Inside) != 0;
        }
        if (!isReached)
            return false;
        if (!isOpen)
        {
            AddLeak(path, number, Way(number, own, FluidGrid.NotSolid, corners: true, at => (notes[at] & FluidGrid.Maybe) != 0, onlyFluids: true, cancel), isCertain: false);
            return false;
        }
        // Two channels can end side by side in a recess in front of the part, or between two flanges, and meet there. A hole between
        // them has a way that keeps away from everything that the outside leads to. Either way, nothing passes.
        NoteFront(cancel);
        var way = Way(number, own, FluidGrid.Empty, corners: false, at => (notes[at] & (FluidGrid.Inside | FluidGrid.Front)) == FluidGrid.Inside, onlyFluids: true, cancel);
        if (way.Count > 0)
        {
            AddLeak(path, number, way, isCertain: true);
            return true;
        }
        way = Way(number, own, FluidGrid.Empty, corners: false, at => (notes[at] & FluidGrid.Inside) != 0, onlyFluids: true, cancel);
        _findings.Add(new(FluidTrouble.MeetInFront, path.Fluid, spaces[_grid.OwnerOf(way[0]) - 1].Name, false, _grid.PlaceMm(way[0])));
        return true;
    }

    /// <summary>
    /// Notes every point that the outside leads to without going through a mark, as <see cref="FluidGrid.Front"/>. Rounding leaves gaps
    /// between a mark and its wall that lead into a channel, so those don't count.
    /// </summary>
    private void NoteFront(CancellationToken cancel)
    {
        var (what, notes) = (_grid.What, _grid.Notes);
        var (blocked, beside) = (new PointList(), new PointList());
        for (var at = 0; at < what.Length; at++)
        {
            if ((at & 0xFFFFFF) == 0)
                cancel.ThrowIfCancellationRequested();
            if (_grid.OwnerOf(at) == 0)
                continue;
            if ((notes[at] & FluidGrid.Seen) == 0)
                blocked.Add(at);
            notes[at] |= FluidGrid.Seen;
            foreach (var way in _grid.All)
            {
                if ((what[at + way] & FluidGrid.Empty) == 0 || _grid.OwnerOf(at + way) != 0 || (notes[at + way] & FluidGrid.Seen) != 0)
                    continue;
                notes[at + way] |= FluidGrid.Seen;
                blocked.Add(at + way);
                beside.Add(at + way);
            }
        }
        var isFront = new bool[beside.Count];
        Parallel.For(0, beside.Count, new ParallelOptions { CancellationToken = cancel }, i => isFront[i] = _sky.Sees(beside[i], FluidSky.NotInGap));
        for (var i = 0; i < beside.Count; i++)
            if (isFront[i])
                notes[beside[i]] &= unchecked((byte)~FluidGrid.Seen);
        _grid.Spread([0], FluidGrid.Empty, FluidGrid.Seen, FluidGrid.Front, corners: false, cancel);
        Forget(blocked, FluidGrid.Seen);
    }

    /// <summary>
    /// Follows the widest way from a fluid to another, or to the outside as well. Returns its points, the last one first, or none.
    /// </summary>
    private List<int> Way(int number, PointList own, byte allowed, bool corners, Func<int, bool> isOpen, bool onlyFluids, CancellationToken cancel)
    {
        const int levels = 13;
        var (what, notes, from) = (_grid.What, _grid.Notes, _grid.Numbers); // Each point keeps where it was reached from, plus 1.
        var touched = new PointList();
        var waiting = Enumerable.Range(0, levels).Select(_ => new Queue<int>()).ToArray();
        var ways = corners ? _grid.All.ToArray() : _grid.Faces.ToArray();
        int Level(int at) => (what[at] & FluidGrid.Doubt) != 0 ? 0 : (int)(_grid.ClearVoxels(at) / Wide * (levels - 1));
        foreach (var at in own.Span)
        {
            if ((what[at] & allowed) == 0 || !isOpen(at) || (notes[at] & FluidGrid.Air) != 0)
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
        var points = new List<int>();
        for (var at = end; at >= 0; at = from[at] - 1)
        {
            points.Add(at);
            if (from[at] - 1 == at)
                break;
        }
        foreach (var at in touched.Span)
            from[at] = 0;
        return points;

        bool IsOther(int owner) => owner != 0 && owner != number;

        // -1, or the first point of another fluid or of the outside beside it.
        int Visit(int at, int level)
        {
            foreach (var way in ways)
            {
                var to = at + way;
                if ((what[to] & allowed) == 0 || from[to] != 0 || !isOpen(to))
                    continue;
                from[to] = at + 1;
                touched.Add(to);
                if (IsOther(_grid.OwnerOf(to)))
                    return to;
                if (!onlyFluids && (((what[to] & FluidGrid.AnyCap) != 0 && (notes[to] & FluidGrid.Cap) == 0) || _grid.IsRim(to)))
                {
                    // Rounding leaves points between a fluid's mark and its wall.
                    foreach (var beside in _grid.All)
                    {
                        if ((uint)(to + beside) >= (uint)what.Length || !IsOther(_grid.OwnerOf(to + beside)) || from[to + beside] != 0)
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
    }

    /// <summary>Adds where a way to another fluid or to the outside is narrowest.</summary>
    private void AddLeak(FluidPath path, int number, List<int> way, bool isCertain)
    {
        if (way.Count == 0)
        {
            // It got there, so there is a way. Never leave a leak out for want of a place.
            _findings.Add(new(FluidTrouble.ReachesOutside, path.Fluid, null, isCertain, CapPlace(FluidGrid.CapIn)));
            return;
        }
        // What the model marked is the channel, so what lies between is the leak.
        var between = way.Where(at => _grid.OwnerOf(at) == 0 && !_grid.IsRim(at)).ToList();
        if (between.Count == 0)
            between.Add(way[0]);
        var widths = between.ToDictionary(at => at, ClearAround);
        var narrowest = widths.Values.Min();
        var there = between.Where(at => widths[at] <= narrowest + 0.05f).ToList();
        var other = _grid.OwnerOf(way[0]);
        var isFluid = other != 0 && other != number;
        var name = isFluid ? spaces[other - 1].Name : null;
        // The other fluid finds the same leak.
        if (isFluid && _findings.Any(it => it.Trouble == FluidTrouble.ReachesFluid && it.Fluid == name && it.Other == path.Fluid && it.IsCertain == isCertain))
            return;
        _findings.Add(new(isFluid ? FluidTrouble.ReachesFluid : FluidTrouble.ReachesOutside, path.Fluid, name, isCertain,
            // The way ends far outside, so a wide leak is where it begins.
            _grid.PlaceMm(narrowest >= Wide && !isFluid ? there[^1] : there[there.Count / 2]),
            isCertain && narrowest < Wide ? 2 * narrowest * _grid.VoxelSizeMm : null));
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
            if ((notes[at] & (FluidGrid.Seen | FluidGrid.Cap | FluidGrid.Outside)) != 0 || _grid.OwnerOf(at) != 0 || (_grid.What[at] & FluidGrid.Empty) == 0)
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
    /// A row of channels that are fed together has a mouth for each. A second one into the same channel can be a leak that the model
    /// marked as part of the opening, whatever its size.
    /// </summary>
    private List<FluidMouths.Mouth> SecondMouths(List<FluidMouths.Mouth> mouths, PointList maybe, CancellationToken cancel)
    {
        var (pieces, fed, second) = (Number(maybe, cancel), new HashSet<(bool, int)>(), new List<FluidMouths.Mouth>());
        // The largest first, because the smaller one is more likely to be the leak.
        foreach (var mouth in mouths.OrderByDescending(it => it.Outside.Count))
        {
            var into = mouth.Beside.Select(at => (mouth.IsInlet, pieces[at])).ToHashSet();
            if (into.Overlaps(fed))
                second.Add(mouth);
            fed.UnionWith(into);
        }
        foreach (var at in maybe.Span)
            pieces[at] = 0;
        return second;
    }

    /// <summary>The fluid's points beside mouths that are open for certain. A thin skin across one can be open over corners.</summary>
    private List<int> OpenAt(IEnumerable<FluidMouths.Mouth> mouths, bool isInlet) =>
        [.. mouths.Where(it => it.IsInlet == isInlet && !it.IsShared).SelectMany(it => it.Beside).Where(IsOpen)];

    private bool IsOpen(int at)
    {
        if ((_grid.Notes[at] & FluidGrid.Inside) == 0)
            return false;
        foreach (var way in _grid.Faces)
            if ((_grid.Notes[at + way] & FluidGrid.Air) != 0 && (_grid.What[at + way] & FluidGrid.Empty) != 0)
                return true;
        return false;
    }

    private void AddMouths(FluidPath path, FluidMouths ends, List<FluidMouths.Mouth> mouths, List<FluidMouths.Mouth> second, List<(int At, FluidMouths.Mouth Mouth)> round)
    {
        var shared = mouths.FirstOrDefault(it => it.IsShared);
        if (shared is not null)
            _findings.Add(new(FluidTrouble.SameMouth, path.Fluid, null, false, ends.Across(shared).AtMm));
        foreach (var isInlet in new[] { true, false })
        {
            var name = isInlet ? path.Inlet : path.Outlet;
            var here = mouths.Where(it => it.IsInlet == isInlet && !it.IsShared).ToList();
            var open = here.Where(it => it.Beside.Exists(IsOpen)).Select(ends.Across).OrderByDescending(it => it.AreaMm2).ToList();
            _mouths.AddRange(open.Select(it => new FluidMouth(name, it.AreaMm2, it.AtMm)));
            if (open.Count == 0 && shared is null)
                _findings.Add(new(FluidTrouble.Closed, path.Fluid, name, here.Count == 0, CapPlace(isInlet ? FluidGrid.CapIn : FluidGrid.CapOut)));
        }
        // Over a corner that may be open, the mouths of another fluid can show up here too. That leak is known already.
        if (_findings.Exists(it => it.Trouble is FluidTrouble.ReachesFluid or FluidTrouble.ReachesOutside && (it.Fluid == path.Fluid || it.Other == path.Fluid)))
            return;
        foreach (var it in second.Where(it => !it.IsShared))
        {
            var (area, at) = ends.Across(it);
            _findings.Add(new(FluidTrouble.SecondHole, path.Fluid, it.IsInlet ? path.Inlet : path.Outlet, false, at, AreaMm2: area));
        }
        foreach (var (at, mouth) in round)
            _findings.Add(new(FluidTrouble.HoleBeside, path.Fluid, mouth.IsInlet ? path.Inlet : path.Outlet, false, _grid.PlaceMm(at)));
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

    private void FindDeadEnds(FluidPath path, PointList inside, IReadOnlyCollection<int> inlet, IReadOnlyCollection<int> outlet, CancellationToken cancel)
    {
        var found = new FluidRoutes(_grid).Find(inside, inlet, outlet, FewPoints, cancel);
        var voxel = _grid.VoxelSizeMm;
        foreach (var it in found.DeadEnds.OrderByDescending(it => it.Points))
        {
            _findings.Add(new(it.IsCutOff ? FluidTrouble.Blocked : FluidTrouble.DeadEnd, path.Fluid, null, it.IsCertain, _grid.PlaceMm(it.End),
                it.Width * voxel, it.Length * voxel, VolumeMm3: it.Points * Math.Pow(voxel, 3), ThroughMm: found.Width * voxel));
        }
    }

    private FluidPaths Thinnest(Mesh surface, CancellationToken cancel)
    {
        MarkVoids(cancel);
        foreach (var at in _outside.Span)
            _grid.What[at] &= 0xF;
        foreach (var (at, number) in _later)
            if (_grid.OwnerOf(at) == 0)
                _grid.What[at] |= (byte)(number << 4);
        Array.Clear(_grid.Notes);
        foreach (var at in _rims.Span)
            _grid.Notes[at] = FluidGrid.Rim;
        foreach (var at in _nearEdges.Span)
            _grid.Notes[at] = FluidGrid.NearEdge;
        foreach (var at in _edges.Span)
            _grid.Notes[at] = FluidGrid.Edge;
        var found = new FluidWalls(_grid, solid).Find(surface, cancel);
        FluidWall? Named(FluidWalls.Wall? it) => it is null ? null : new(spaces[it.First - 1].Name, spaces[it.Second - 1].Name, it.ThicknessMm, it.MiddleMm);
        // Between any two fluids, and not only the two that are closest.
        var skins = found.ToVoid.OrderBy(it => it.ThicknessMm).Take(2).ToList();
        var hollow = skins.Count < 2 ? null : Named(skins[0] with { First = Math.Min(skins[0].First, skins[1].First), Second = Math.Max(skins[0].First, skins[1].First), ThicknessMm = skins.Sum(it => it.ThicknessMm) });
        // Towards the face of a straight port, the wall stays about as thick as it is.
        var getsThinner = found.NearEdge is { } near && (found.AtMouth is null || near.ThicknessMm < found.AtMouth.ThicknessMm - (Steep * _grid.VoxelSizeMm));
        var mouth = new[] { found.AtMouth, found.NearEdge }.OfType<FluidWalls.Wall>().MinBy(it => it.ThicknessMm);
        return new FluidPaths(_findings, _mouths, Named(found.Between), Named(mouth), Named(found.AtEdge), hollow, getsThinner);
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
