using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// Measures the channels of a fluid on the finished part (#72). It looks for straight pieces that keep their section, cuts across
/// each many times, and takes the sizes from the outlines of those cuts. What a model or a building block says isn't used.
/// </summary>
internal sealed class FluidChannels(FluidGrid grid, DistanceField solid)
{
    /// <summary>Channels whose sizes differ by less than this count as equal, and a section that changes by less as the same.</summary>
    private const double Same = 0.03;

    // Across, in voxels. In the trials, everything from here on was within the limits.
    private const float FewestVoxels = 8;

    // Of all the surface that the fluid touches, how much has to be in the channels for their sizes to say something about its way.
    private const double LeastShare = 0.4;

    // In voxels. A sharp corner is rounded by up to about 0.7, and anything flat or round is exact to far less.
    private const float MostOff = 0.8f, MostOffOnAverage = 0.15f;

    // How near the edge of a circle has to be to that of a cut. A hexagon's is 5% longer.
    private const double SameEdge = 0.02;

    // What voxels take off a sharp corner, in voxels of its edge and in square voxels of its area. In the trials that was up to about 0.5,
    // and 0.9 or more for a corner with a radius of 2 voxels.
    private const double MostOffACorner = 0.65;

    // Of cross-sections to look for a channel in, after the ones that follow each other.
    private const int MostTries = 300;

    // Voxels round the edge where a channel ends, so the last cut that fits is this much too early, in voxels. It is the average of the trials.
    private const float EndTooEarly = 0.4f;

    // A cut is this fine in voxels, or coarser for a wide channel, so that there are never more than about 200 by 200 samples.
    private const float FinestCut = 0.5f, MostSamples = 200;

    // Between two samples of a cut across the whole part, in voxels, or coarser for a large one.
    private const float FinestSection = 0.25f;

    private const int MostInSection = 1_500_000;

    // With fewer samples across the thinnest wall or channel, the heat through a cut can be more than 3% off (docs/verification.md).
    private const float FewestAcross = 12;

    private readonly float _voxel = grid.VoxelSizeMm;

    // The first of the equal channels of each fluid that has straight ones.
    private readonly Dictionary<string, Channel> _rows = [];

    /// <summary>One straight channel. Sizes are in mm.</summary>
    /// <param name="Start">Where it begins, on the side of the inlet. In the middle, if that is open.</param>
    /// <param name="Way">From there to its end, with a length of 1.</param>
    private sealed record Channel(ChannelOutline Outline, Vector3 Start, Vector3 Way, float Length, double Area, double Edge, float Width, float Height, Cut Cut)
    {
        public double Wetted => Edge * Length;
    }

    /// <summary>What a flat cut shows, seen from the point it was made at, in mm.</summary>
    /// <param name="Fine">Between two samples.</param>
    /// <param name="Open">The samples in the channel, and the box around them.</param>
    private sealed record Cut(
        double Area, double Edge, Vector2 Middle, List<(Vector2 A, Vector2 B)> Lines, float Fine, HashSet<(int, int)> Open, (int X, int Y) Low, (int X, int Y) High);

    /// <param name="inside">Every point of the fluid, noted as <see cref="FluidGrid.Inside"/>.</param>
    /// <param name="wetted">All the surface that it touches, in mm².</param>
    public ChannelSizes Find(string fluid, PointList inside, IReadOnlyCollection<int> inlet, IReadOnlyCollection<int> outlet, double wetted, CancellationToken cancel)
    {
        var numbers = grid.Numbers;
        List<FluidRoutes.Node> nodes;
        List<(int, int)> edges;
        try
        {
            (nodes, edges) = new FluidRoutes(grid).CrossSections(numbers, inlet, outlet, cancel);
        }
        finally
        {
            foreach (var at in inside.Span)
                numbers[at] = 0;
        }
        var channels = Straight(nodes, edges, cancel);
        // The equal ones that most of the surface belongs to.
        var best = channels.Select(it => channels.Where(other => AreEqual(it, other)).ToList()).MaxBy(it => it.Sum(channel => channel.Wetted)) ?? [];
        var share = best.Sum(it => it.Wetted) / wetted;
        if (best.Count == 0 || share < LeastShare)
            return Average(fluid, nodes, inside, inlet, outlet, wetted);
        var first = best[0];
        // Next to a good part of the first one, so not a port or a header at its end.
        var beside = channels.Where(it => !best.Contains(it) && AreBeside(first, it) && it.Length > first.Length / 4).ToList();
        var doubt = best.Exists(it => Vector3.Dot(it.Way, first.Way) < 0 || !AreBeside(first, it)) ? ChannelDoubt.OneAfterAnother
            : beside.Count > 0 || Misses(nodes, best, first) ? ChannelDoubt.Unequal
            : MathF.Min(first.Width, first.Height) < (FewestVoxels - 0.2f) * _voxel ? ChannelDoubt.TooNarrow
            : ChannelDoubt.None;
        double Mean(Func<Channel, double> size) => best.Average(size);
        var (area, edge, length) = (Mean(it => it.Area), Mean(it => it.Edge), Mean(it => it.Length));
        var (narrow, narrowest) = Rest(nodes, edges, best, best.Count * area, cancel);
        // One channel that bends or changes, with a straight piece in it. If the rest has other room, it can be a port or a header, unless it's as long.
        if (best.Count == 1 && narrowest > 0.5 * area && narrow > (narrowest > 0.85 * area ? length / 3 : 0.9 * length))
            return Average(fluid, nodes, inside, inlet, outlet, wetted) with { NarrowestMm2 = narrowest };
        _rows[fluid] = first;
        return new(fluid, first.Outline, best.Count, area, Mean(it => it.Wetted), 4 * area / edge, length,
            first.Outline == ChannelOutline.Rectangular ? Mean(it => MathF.Min(it.Width, it.Height) / MathF.Max(it.Width, it.Height)) : null,
            first.Way, Math.Clamp(1 - share, 0, 1), doubt, narrow, narrowest);
    }

    /// <summary>
    /// Looks at the way outside the channels, such as ports, headers and bends: for how long it has less than about 1.4 times the room of
    /// the channels, and the least that it has anywhere, in mm and mm². A slanted cut
    /// through a thin plate shows more than its hole, so the least can be less than that.
    /// </summary>
    /// <param name="room">Of all the channels together.</param>
    private (double LengthMm, double? NarrowestMm2) Rest(
        List<FluidRoutes.Node> nodes, List<(int, int)> edges, List<Channel> channels, double room, CancellationToken cancel)
    {
        const int window = 2, most = 32; // Cross-sections to each side, and pieces of one.
        // Only what leads on to the outlet. The corners of a header, and what a cross-section lost in front of a plate, don't.
        var next = new List<int>[nodes.Count];
        var onTheWay = new HashSet<int>();
        foreach (var (a, b) in edges)
        {
            if (a < FluidRoutes.FirstNode)
            {
                if (a == FluidRoutes.Sink && b >= FluidRoutes.FirstNode)
                    onTheWay.Add(b);
                continue;
            }
            var (low, high) = nodes[a].Section < nodes[b].Section ? (a, b) : (b, a);
            (next[low] ??= []).Add(high);
        }
        foreach (var node in Enumerable.Range(FluidRoutes.FirstNode, nodes.Count - FluidRoutes.FirstNode).OrderByDescending(it => nodes[it].Section))
            if (next[node]?.Exists(onTheWay.Contains) == true)
                onTheWay.Add(node);
        var sections = onTheWay.GroupBy(it => nodes[it].Section).OrderBy(it => it.Key).Select(it => it.ToList()).ToList();
        var (length, narrowest) = (0.0, double.PositiveInfinity);
        for (var s = 0; s + 1 < sections.Count; s++)
        {
            cancel.ThrowIfCancellationRequested();
            var (first, last) = (Math.Max(0, s - window), Math.Min(sections.Count - 1, s + 1 + window));
            var pieces = sections[s].OrderByDescending(it => nodes[it].Points).SelectMany(it => (next[it] ?? []).Where(onTheWay.Contains).Select(to =>
                (From: nodes[it].Middle, To: nodes[to].Middle, Way: Nearest(sections[last], nodes[to].Middle) - Nearest(sections[first], nodes[it].Middle)))).ToList();
            if (pieces.Count is 0 or > most)
                continue;
            // Where the fluid spreads out or splits, the middle hardly moves, and says nothing about the way.
            if (pieces.Exists(it => it.Way.Length() < 0.4f * (last - first)))
                continue;
            // Every voxel on the way to the next one, because a plate with a hole can be that thin.
            var on = pieces.Max(it => Vector3.Distance(it.From, it.To));
            var cuts = Math.Max(1, (int)MathF.Ceiling(on));
            for (var i = 0; i < cuts; i++)
            {
                var at = pieces.Select(it => grid.PlaceMm(Vector3.Lerp(it.From, it.To, (float)i / cuts))).ToList();
                if (at.Exists(it => channels.Exists(channel => Holds(channel, it))))
                    continue;
                var here = Room(at, [.. pieces.Select(it => Vector3.Normalize(it.Way))]);
                narrowest = Math.Min(narrowest, here);
                if (here < 1.4 * room)
                    length += on / cuts * _voxel;
            }
        }
        return (length, double.IsFinite(narrowest) ? narrowest : null);

        Vector3 Nearest(List<int> section, Vector3 to) => section.Select(it => nodes[it].Middle).MinBy(it => Vector3.DistanceSquared(it, to));

        // Pieces that a cross-section lost at its edge are often in the same cut as the rest of it.
        double Room(List<Vector3> at, List<Vector3> ways)
        {
            var cuts = new List<Channel>();
            foreach (var (it, way) in at.Zip(ways))
            {
                var fine = 2 * FinestCut;
                if (cuts.Exists(cut => Holds(cut, it)))
                    continue;
                if (Open(it, way) is not { } open || Across(open, way, ref fine) is not { } across)
                    return double.PositiveInfinity;
                cuts.Add(new Channel(ChannelOutline.Other, open - (way * 4 * _voxel), way, 8 * _voxel, across.Area, across.Edge, 0, 0, across));
            }
            return cuts.Sum(it => it.Area);
        }
    }

    /// <summary>Whether a place is in a channel, by the cut across its middle.</summary>
    private static bool Holds(Channel channel, Vector3 at)
    {
        var along = Vector3.Dot(at - channel.Start, channel.Way);
        if (along < 0 || along > channel.Length)
            return false;
        var (x, y) = Sides(channel.Way);
        var away = (at - channel.Start) / channel.Cut.Fine;
        var (i, j) = ((int)MathF.Round(Vector3.Dot(away, x)), (int)MathF.Round(Vector3.Dot(away, y)));
        // The middle of its points can be in a fin or a rod that it goes round.
        return channel.Cut.Low.X <= i && i <= channel.Cut.High.X && channel.Cut.Low.Y <= j && j <= channel.Cut.High.Y
            && (channel.Cut.Open.Contains((i, j)) || IsAround(channel.Cut.Open, i, j));
    }

    /// <summary>Whether what is open lies on at least three of the four sides of a sample.</summary>
    private static bool IsAround(HashSet<(int, int)> open, int i, int j)
    {
        const int far = (int)MostSamples;
        var sides = 0;
        foreach (var (di, dj) in ((int, int)[])[(1, 0), (-1, 0), (0, 1), (0, -1)])
            if (Enumerable.Range(1, far).Any(n => open.Contains((i + (di * n), j + (dj * n)))))
                sides++;
        return sides >= 3;
    }

    private bool AreEqual(Channel one, Channel other)
    {
        static bool Near(double a, double b) => Math.Abs(a - b) <= Same * Math.Max(a, b);
        // Where an end is, is known to about a voxel.
        return one.Outline == other.Outline && Near(one.Area, other.Area) && Near(one.Edge, other.Edge)
            && MathF.Abs(one.Length - other.Length) <= MathF.Max(3 * _voxel, 2 * (float)Same * MathF.Max(one.Length, other.Length));
    }

    /// <summary>Whether two go the same way or straight back, next to each other for most of their length.</summary>
    private static bool AreBeside(Channel one, Channel other)
    {
        if (MathF.Abs(Vector3.Dot(one.Way, other.Way)) < 0.98f)
            return false;
        var (a, b) = (Vector3.Dot(other.Start - one.Start, one.Way), Vector3.Dot(other.Start + (other.Way * other.Length) - one.Start, one.Way));
        var both = MathF.Min(one.Length, MathF.Max(a, b)) - MathF.Max(0, MathF.Min(a, b));
        return both > 0.5f * MathF.Min(one.Length, other.Length);
    }

    /// <summary>Whether the fluid also goes past the middle of the channels somewhere else.</summary>
    private bool Misses(List<FluidRoutes.Node> nodes, List<Channel> channels, Channel first)
    {
        var middle = Vector3.Dot(first.Start, first.Way) + (first.Length / 2);
        var least = nodes.Skip(FluidRoutes.FirstNode).Where(it => channels.Exists(channel => Holds(channel, grid.PlaceMm(it.Middle)))).Select(it => it.Points).DefaultIfEmpty(0).Max() / 10;
        return nodes.Skip(FluidRoutes.FirstNode).Any(it =>
        {
            var at = grid.PlaceMm(it.Middle);
            return it.Points > least && MathF.Abs(Vector3.Dot(at, first.Way) - middle) < first.Length / 4 && !channels.Exists(channel => Holds(channel, at));
        });
    }

    /// <summary>For a space without channels that can be measured one by one: its volume and surface, spread over the way through.</summary>
    private ChannelSizes Average(string fluid, List<FluidRoutes.Node> nodes, PointList inside, IReadOnlyCollection<int> inlet, IReadOnlyCollection<int> outlet, double wetted)
    {
        Vector3 Middle(IEnumerable<int> points)
        {
            var (sum, count) = (Vector3.Zero, 0);
            foreach (var at in points)
                (sum, count) = (sum + grid.PlaceMm(at), count + 1);
            return sum / Math.Max(1, count);
        }
        var volume = Volume(inside);
        var (from, to) = (Middle(inlet), Middle(outlet));
        // One piece in most cross-sections is a bent channel, and its length is that of the line through their middles.
        var sections = nodes.Skip(FluidRoutes.FirstNode).GroupBy(it => it.Section).OrderBy(it => it.Key).ToList();
        // Where a cross-section meets a bend, a few points can come loose from it.
        var isOne = sections.Count(it => it.Count(node => node.Points * 5 > it.Max(other => other.Points)) == 1) > sections.Count * 0.8;
        double length = Vector3.Distance(from, to);
        if (isOne)
        {
            var (before, along) = (from, 0f);
            foreach (var section in sections.Where((_, i) => i % 4 == 2))
            {
                var at = grid.PlaceMm(section.MaxBy(it => it.Points).Middle);
                (before, along) = (at, along + Vector3.Distance(before, at));
            }
            length = Math.Max(length, along + Vector3.Distance(before, to));
        }
        length = Math.Max(length, _voxel);
        var way = to - from;
        return new(fluid, isOne ? ChannelOutline.Other : ChannelOutline.Lattice, 1, volume / length, wetted, 4 * volume / wetted, length, null,
            way == Vector3.Zero ? Vector3.UnitX : Vector3.Normalize(way), 0, ChannelDoubt.NotStraight);
    }

    /// <summary>
    /// The space of a fluid in mm³. A point near the surface counts for the part of its voxel that is open. Whole points alone would be
    /// short by half a voxel at every wall that lies exactly on the grid.
    /// </summary>
    private double Volume(PointList inside)
    {
        var numbers = grid.Numbers;
        var (sum, beside) = (0.0, new PointList());
        foreach (var at in inside.Span)
        {
            sum += Open(at);
            foreach (var way in grid.Faces)
            {
                var next = at + way;
                // What is open there belongs to something else, such as the air in front of a mouth.
                if ((grid.Notes[next] & FluidGrid.Inside) != 0 || numbers[next] != 0 || solid.Distance(grid.PlaceMm(next)) > 0)
                    continue;
                numbers[next] = -1;
                beside.Add(next);
                sum += Open(next);
            }
        }
        foreach (var at in beside.Span)
            numbers[at] = 0;
        return sum * Math.Pow(_voxel, 3);

        double Open(int at) => Math.Clamp(0.5 + (solid.Distance(grid.PlaceMm(at)) / _voxel), 0, 1);
    }

    /// <summary>All straight pieces that keep their section, however short.</summary>
    private List<Channel> Straight(List<FluidRoutes.Node> nodes, List<(int, int)> edges, CancellationToken cancel)
    {
        // The only cross-section before and after each one, or -1 where there are several.
        var (before, after) = (new int[nodes.Count], new int[nodes.Count]);
        foreach (var (a, b) in edges)
        {
            if (a < FluidRoutes.FirstNode || b < FluidRoutes.FirstNode)
                continue;
            var (first, second) = nodes[a].Section < nodes[b].Section ? (a, b) : (b, a);
            after[first] = after[first] == 0 ? second : -1;
            before[second] = before[second] == 0 ? first : -1;
        }
        var chains = new List<List<int>>();
        for (var node = FluidRoutes.FirstNode; node < nodes.Count; node++)
        {
            if (before[node] > 0 && after[before[node]] == node)
                continue; // Not the first one.
            var chain = new List<int> { node };
            while (after[chain[^1]] is > 0 and var next && before[next] == chain[^1])
                chain.Add(next);
            if (chain.Count >= 4)
                chains.Add(chain);
        }

        var found = new List<Channel>();
        foreach (var chain in chains.OrderByDescending(it => it.Count))
        {
            // A long way with a bend in it can have a straight piece at each side of that.
            var tries = new Queue<(int From, int To)>([(0, chain.Count - 1)]);
            while (tries.TryDequeue(out var part))
            {
                cancel.ThrowIfCancellationRequested();
                if (part.To - part.From < 3)
                    continue;
                var middle = (part.From + part.To) / 2;
                var at = grid.PlaceMm(nodes[chain[middle]].Middle);
                if (!found.Exists(it => Holds(it, at)))
                {
                    var reach = Math.Clamp((part.To - part.From) / 4, 1, 8);
                    var way = nodes[chain[middle + reach]].Middle - nodes[chain[middle - reach]].Middle;
                    if (Measure(at, way, cancel) is { } channel)
                        Keep(channel);
                    else if (part.To - part.From < 16)
                        continue;
                }
                // What is left of the chain on both sides.
                bool IsFree(int i) => !found.Exists(it => Holds(it, grid.PlaceMm(nodes[chain[i]].Middle)));
                var (low, high) = (middle - 1, middle + 1);
                while (low > part.From && !IsFree(low))
                    low--;
                while (high < part.To && !IsFree(high))
                    high++;
                tries.Enqueue((part.From, low));
                tries.Enqueue((high, part.To));
            }
        }

        // Pieces can come loose at the sides of a slanted cross-section, and then a channel is no chain.
        var beside = new Dictionary<int, int>();
        foreach (var (a, b) in edges)
            if (a >= FluidRoutes.FirstNode && b >= FluidRoutes.FirstNode)
                (beside[a], beside[b]) = (b, a);
        foreach (var node in Enumerable.Range(0, nodes.Count).Skip(FluidRoutes.FirstNode).OrderByDescending(it => nodes[it].Points).Where((_, i) => i < MostTries))
        {
            cancel.ThrowIfCancellationRequested();
            var at = grid.PlaceMm(nodes[node].Middle);
            if (beside.TryGetValue(node, out var other) && !found.Exists(it => Holds(it, at)))
            {
                var way = nodes[other].Middle - nodes[node].Middle;
                if (Measure(at, nodes[other].Section < nodes[node].Section ? -way : way, cancel) is { } channel)
                    Keep(channel);
            }
        }
        return found;

        // From just past its end, the same channel is found again.
        void Keep(Channel channel)
        {
            if (!found.Exists(it => Holds(it, channel.Start + (channel.Way * channel.Length / 2))))
                found.Add(channel);
        }
    }

    /// <summary>The straight channel around a point, or null if its section changes right there.</summary>
    /// <param name="way">Roughly along it, towards the outlet.</param>
    private Channel? Measure(Vector3 at, Vector3 way, CancellationToken cancel)
    {
        if (way == Vector3.Zero)
            return null;
        way = Vector3.Normalize(way);
        if (Open(at, way) is not { } open)
            return null;
        at = open;
        // Every wall of a straight channel is square to its cuts. That gives the way from a single cut, however slanted.
        var fine = FinestCut;
        for (var i = 0; i < 3; i++)
        {
            if (Across(at, way, ref fine) is not { } here || AlongWalls(here, at, way) is not { } along)
                return null;
            // Along the middle, unless a fin or a rod is there.
            var centre = at + Place(here.Middle, way);
            if (IsInFluid(centre))
                at = centre;
            way = along;
        }
        // The middles of two cuts far apart give it more exactly.
        if (Across(at, way, ref fine) is { } cut)
        {
            var apart = MathF.Max(2 * _voxel, (float)Math.Sqrt(cut.Area) / 2);
            if (Across(at + (way * apart), way, ref fine) is { } next && Across(at - (way * apart), way, ref fine) is { } last
                && Math.Abs(next.Area - last.Area) < Same * cut.Area)
                way = Vector3.Normalize((way * 2 * apart) + Place(next.Middle, way) - Place(last.Middle, way));
        }
        // As fine as this channel allows. A cut in a header can have made it coarser, and then corners look round.
        fine = FinestCut;
        if (Across(at, way, ref fine) is not { } middle)
            return null;

        // Rounding moves an outline by a small part of a voxel.
        var most = (Same * middle.Area) + (0.1 * _voxel * middle.Edge);
        var step = MathF.Max(_voxel, (float)Math.Sqrt(middle.Area) / 8);
        // About every voxel of the section, and far enough from its edge for a way that is off by up to a voxel at the end.
        var every = Math.Max(1, (int)(_voxel / middle.Fine));
        var clear = middle.Open.Where(it => it.Item1 % every == 0 && it.Item2 % every == 0)
            .Select(it => Place(new Vector2(it.Item1, it.Item2) * middle.Fine, way)).Where(it => solid.Distance(at + it) > 1.5f * _voxel).DefaultIfEmpty().ToList();
        var cuts = new List<Cut> { middle };
        var (forward, back) = (Reach(1), Reach(-1));
        var sizes = cuts.Select(it => Fit(it)).ToList();
        // The middle one of each number, so that a cut at the very end doesn't count.
        double Median(Func<(ChannelOutline Outline, double Area, double Edge, float Width, float Height), double> size)
        {
            var all = sizes.Select(size).Order().ToList();
            return all[all.Count / 2];
        }
        var outline = sizes.CountBy(it => it.Outline).MaxBy(it => it.Value).Key;
        sizes.RemoveAll(it => it.Outline != outline);
        var early = EndTooEarly * _voxel;
        // Anything shorter than it is wide is a piece of a header or of a bend.
        if (forward + back < 4 * middle.Area / middle.Edge)
            return null;
        return new Channel(outline, at - (way * (back + early)), way, forward + back + (2 * early), Median(it => it.Area), Median(it => it.Edge), (float)Median(it => it.Width), (float)Median(it => it.Height), middle);

        bool IsSame(float along)
        {
            var own = fine;
            if (Across(at + (way * along), way, ref own) is not { } cut || Math.Abs(cut.Area - middle.Area) > most || (cut.Middle - middle.Middle).Length() > _voxel)
                return false;
            cuts.Add(cut);
            return true;
        }

        // A step can be longer than a wall or a plate with a hole is thick, and what follows can have the same section.
        bool IsOpen(float from, float to)
        {
            for (var along = from; along < to; along += _voxel)
            {
                var closed = 0;
                foreach (var it in clear)
                    if (solid.Distance(at + it + (way * along)) <= 0)
                        closed++;
                if (closed * 20 > clear.Count)
                    return false;
            }
            return true;
        }

        float Reach(int side)
        {
            var reach = 0f;
            while ((side > 0 ? IsOpen(reach, reach + step) : IsOpen(-reach - step, -reach)) && IsSame(side * (reach + step)))
            {
                cancel.ThrowIfCancellationRequested();
                reach += step;
            }
            for (var less = step / 2; less > _voxel / 8; less /= 2)
                if (IsSame(side * (reach + less)))
                    reach += less;
            return reach;
        }
    }

    /// <summary>The direction that is most square to the walls that a cut meets, on the side of the way it was made in.</summary>
    private Vector3? AlongWalls(Cut cut, Vector3 at, Vector3 way)
    {
        // The least of a sum of squares: the smallest eigenvector, by inverse iteration.
        var all = new Matrix4x4 { M44 = 1 };
        var sum = 0f;
        foreach (var (a, b) in cut.Lines)
        {
            var (n, length) = (solid.Normal(at + Place((a + b) / 2, way)), Vector2.Distance(a, b));
            sum += length;
            (all.M11, all.M12, all.M13) = (all.M11 + (length * n.X * n.X), all.M12 + (length * n.X * n.Y), all.M13 + (length * n.X * n.Z));
            (all.M22, all.M23, all.M33) = (all.M22 + (length * n.Y * n.Y), all.M23 + (length * n.Y * n.Z), all.M33 + (length * n.Z * n.Z));
        }
        var least = 1e-4f * sum;
        (all.M11, all.M22, all.M33) = (all.M11 + least, all.M22 + least, all.M33 + least);
        (all.M21, all.M31, all.M32) = (all.M12, all.M13, all.M23);
        if (sum <= 0 || !Matrix4x4.Invert(all, out var inverse))
            return null;
        var found = way;
        for (var i = 0; i < 20; i++)
            found = Vector3.Normalize(Vector3.TransformNormal(found, inverse));
        return !float.IsFinite(found.X) ? null : Vector3.Dot(found, way) < 0 ? -found : found;
    }

    /// <summary>The open point nearest to one, straight across. The middle of a cross-section can be in a fin.</summary>
    private Vector3? Open(Vector3 at, Vector3 way)
    {
        const int most = 60, angles = 24; // In voxels.
        for (var far = 0; far < most; far++)
        {
            for (var i = 0; i < angles; i++)
            {
                var (sin, cos) = MathF.SinCos(2 * MathF.PI * i / angles);
                var there = at + Place(new Vector2(cos, sin) * far * _voxel, way);
                if (IsInFluid(there))
                    return there;
            }
        }
        return null;
    }

    /// <summary>Whether a place is in this fluid, more than a voxel from any wall. A neighbour can lie straight across.</summary>
    private bool IsInFluid(Vector3 at)
    {
        var (x, y, z) = grid.Nearest(at);
        return solid.Distance(at) > _voxel && grid.Holds(x, y, z) && (grid.Notes[grid.Number(x, y, z)] & FluidGrid.Inside) != 0;
    }

    // Two directions across a third, always the same for it.
    private static (Vector3 X, Vector3 Y) Sides(Vector3 way)
    {
        var x = Vector3.Normalize(Vector3.Cross(way, MathF.Abs(way.X) < 0.6f ? Vector3.UnitX : Vector3.UnitY));
        return (x, Vector3.Cross(way, x));
    }

    private static Vector3 Place(Vector2 at, Vector3 way)
    {
        var (x, y) = Sides(way);
        return (x * at.X) + (y * at.Y);
    }

    /// <summary>Cuts across the channel at a point in it. Null if that is solid, or if the cut gets out of the part.</summary>
    /// <param name="fine">Between two samples, in voxels. It gets coarser for a wide channel.</param>
    private Cut? Across(Vector3 at, Vector3 way, ref float fine)
    {
        while (true)
        {
            var cut = Across(at, way, fine * _voxel, out var isTooWide);
            if (!isTooWide || fine > 32)
                return cut;
            fine *= 2;
        }
    }

    private Cut? Across(Vector3 at, Vector3 way, float fine, out bool isTooWide)
    {
        const int half = (int)MostSamples / 2 + 1, side = (2 * half) + 1;
        isTooWide = false;
        var (x, y) = Sides(way);
        float Distance(int i, int j) => solid.Distance(at + (((x * i) + (y * j)) * fine));
        if (Distance(0, 0) <= 0)
            return null;
        // 0 for a sample that wasn't looked at. Everything open that is connected to the middle keeps its distance, and all else is below 0.
        var values = new float[side * side];
        var waiting = new List<(int, int)> { (0, 0) };
        values[(half * side) + half] = Distance(0, 0);
        var (box, low, high) = (_voxel * 1.5f, grid.PlaceMm(0), grid.PlaceMm(grid.What.Length - 1));
        for (var n = 0; n < waiting.Count; n++)
        {
            var (i, j) = waiting[n];
            foreach (var (di, dj) in ((int, int)[])[(1, 0), (-1, 0), (0, 1), (0, -1)])
            {
                var (a, b) = (i + di, j + dj);
                if (Math.Abs(a) >= half || Math.Abs(b) >= half)
                {
                    isTooWide = true;
                    return null;
                }
                ref var value = ref values[((b + half) * side) + a + half];
                if (value != 0)
                    continue;
                var there = at + (((x * a) + (y * b)) * fine);
                if (there.X < low.X + box || there.Y < low.Y + box || there.Z < low.Z + box || there.X > high.X - box || there.Y > high.Y - box || there.Z > high.Z - box)
                    return null; // Outside.
                var distance = solid.Distance(there);
                value = distance > 0 ? distance : MathF.Min(distance, -1e-6f);
                if (value > 0)
                    waiting.Add((a, b));
            }
        }

        // Squares between four samples, each with the line where the distance is zero.
        var (area, edge, sum, lines) = (0.0, 0.0, Vector2.Zero, new List<(Vector2, Vector2)>());
        Span<Vector2> outline = stackalloc Vector2[8];
        Span<bool> isEdge = stackalloc bool[8];
        ReadOnlySpan<(int I, int J)> corners = [(0, 0), (1, 0), (1, 1), (0, 1)];
        var seen = new HashSet<int>();
        foreach (var (i, j) in waiting)
        {
            for (var square = 0; square < 4; square++)
            {
                var (left, down) = (i - (square & 1), j - (square >> 1));
                if (!seen.Add(((down + half) * side) + left + half))
                    continue;
                var count = 0;
                for (var corner = 0; corner < 4; corner++)
                {
                    var (one, two) = (corners[corner], corners[(corner + 1) % 4]);
                    var (a, b) = (Value(left + one.I, down + one.J), Value(left + two.I, down + two.J));
                    var (from, to) = (new Vector2(left + one.I, down + one.J) * fine, new Vector2(left + two.I, down + two.J) * fine);
                    if (a > 0)
                        (outline[count], isEdge[count++]) = (from, false);
                    if (a > 0 != b > 0)
                        (outline[count], isEdge[count++]) = (Vector2.Lerp(from, to, a / (a - b)), a > 0); // The line starts where it leaves the open side.
                }
                for (var k = 0; k < count; k++)
                {
                    var (p, q) = (outline[k], outline[(k + 1) % count]);
                    var twice = (p.X * q.Y) - (p.Y * q.X);
                    area += twice / 2;
                    sum += (p + q) * twice / 6;
                    if (isEdge[k])
                    {
                        edge += Vector2.Distance(p, q);
                        lines.Add((p, q));
                    }
                }
            }
        }
        return area <= 0 ? null : new Cut(area, edge, sum / (float)area, lines, fine, [.. waiting],
            (waiting.Min(it => it.Item1), waiting.Min(it => it.Item2)), (waiting.Max(it => it.Item1), waiting.Max(it => it.Item2)));

        // One that wasn't reached is solid, or the open space of something else.
        float Value(int i, int j)
        {
            var value = values[((j + half) * side) + i + half];
            if (value != 0)
                return value;
            var distance = Distance(i, j);
            return distance > 0 ? -distance : MathF.Min(distance, -1e-6f);
        }
    }

    /// <summary>Its sizes as a circle or a rectangle, if the outline of a cut is one to within the rounding of voxels.</summary>
    private (ChannelOutline Outline, double Area, double Edge, float Width, float Height) Fit(Cut cut)
    {
        var radius = MathF.Sqrt((float)cut.Area / MathF.PI);
        var round = Off(cut, p => MathF.Abs((p - cut.Middle).Length() - radius));

        // The direction that most of the outline has, where a quarter turn doesn't matter.
        var (sin, cos) = (0f, 0f);
        foreach (var (a, b) in cut.Lines)
        {
            var angle = 4 * MathF.Atan2(b.Y - a.Y, b.X - a.X);
            var length = Vector2.Distance(a, b);
            (sin, cos) = (sin + (length * MathF.Sin(angle)), cos + (length * MathF.Cos(angle)));
        }
        var turn = MathF.Atan2(sin, cos) / 4;
        var (x, y) = (new Vector2(MathF.Cos(turn), MathF.Sin(turn)), new Vector2(-MathF.Sin(turn), MathF.Cos(turn)));
        var (right, left, top, bottom) = (Side(x, y), Side(-x, y), Side(y, x), Side(-y, x));
        var (width, height) = (right + left, top + bottom);
        var flat = !(width > 0 && height > 0) ? (Most: float.PositiveInfinity, Average: float.PositiveInfinity) : Off(cut, p =>
        {
            var (a, b) = (Vector2.Dot(p, x), Vector2.Dot(p, y));
            var beyond = new Vector2(MathF.Max(a - right, -left - a), MathF.Max(b - top, -bottom - b));
            return beyond.X > 0 || beyond.Y > 0 ? Vector2.Max(beyond, Vector2.Zero).Length() : MathF.Min(-beyond.X, -beyond.Y);
        });

        // A small shape with round corners, or a hexagon, is as near to a rectangle or a circle, but has another area or edge.
        bool Fits((float Most, float Average) off) => off.Most <= MostOff * _voxel && off.Average <= MostOffOnAverage * _voxel;
        if (Fits(round) && round.Average <= flat.Average && Math.Abs((cut.Edge / (2 * Math.PI * radius)) - 1) < SameEdge)
            return (ChannelOutline.Round, cut.Area, 2 * Math.PI * radius, 2 * radius, 2 * radius);
        var (offArea, offEdge) = (((double)width * height) - cut.Area, (2.0 * (width + height)) - cut.Edge);
        if (Fits(flat) && offArea < 4 * MostOffACorner * _voxel * _voxel && offEdge < 4 * MostOffACorner * _voxel)
            return (ChannelOutline.Rectangular, (double)width * height, 2.0 * (width + height), width, height);
        var (wide, high) = (Extent(x), Extent(y));
        var (moreArea, moreEdge) = Corners(cut);
        return (ChannelOutline.Other, cut.Area + moreArea, cut.Edge + moreEdge, wide, high);

        // How far out the side is that looks this way: where half of its length is further out.
        float Side(Vector2 outwards, Vector2 along)
        {
            var on = new List<(float At, float Length)>();
            foreach (var (a, b) in cut.Lines)
            {
                var (way, middle) = (b - a, ((a + b) / 2) - cut.Middle);
                if (MathF.Abs(Vector2.Dot(way, along)) > 0.94f * way.Length() && Vector2.Dot(middle, outwards) > 0)
                    on.Add((Vector2.Dot((a + b) / 2, outwards), way.Length()));
            }
            var (half, sum) = (on.Sum(it => it.Length) / 2, 0f);
            foreach (var (at, length) in on.OrderBy(it => it.At))
                if ((sum += length) >= half)
                    return at;
            return float.NegativeInfinity;
        }

        float Extent(Vector2 along) => cut.Lines.Max(it => Vector2.Dot(it.A, along)) - cut.Lines.Min(it => Vector2.Dot(it.A, along));
    }

    /// <summary>
    /// What voxels cut off the corners of an outline. Where two straight sides nearly meet, they would go on to one point. Each corner
    /// is short by up to a voxel, and a channel with fins has many.
    /// </summary>
    private (double Area, double Edge) Corners(Cut cut)
    {
        const float gap = 2.5f, straight = 2, least = 0.5f; // In voxels, in voxels, and in radians.
        var next = new Dictionary<(int, int), (Vector2 A, Vector2 B)>();
        (int, int) Key(Vector2 at) => ((int)MathF.Round(at.X / _voxel * 1000), (int)MathF.Round(at.Y / _voxel * 1000));
        foreach (var line in cut.Lines)
            next[Key(line.A)] = line;
        var (area, edge) = (0.0, 0.0);
        while (next.Count > 0)
        {
            var loop = new List<Vector2>();
            var key = next.Keys.First();
            while (next.Remove(key, out var line))
            {
                if (line.A != line.B)
                    loop.Add(line.A);
                key = Key(line.B);
            }
            var count = loop.Count;
            if (count < 8)
                continue;
            Vector2 At(int i) => loop[((i % count) + count) % count];
            // For each point, whether the outline goes on straight from it for a while, and back.
            Vector2? Way(int i, int step)
            {
                var (from, far, to) = (At(i), 0f, i);
                while (far < straight * _voxel && Math.Abs(to - i) < count)
                {
                    to += step;
                    far = Vector2.Distance(from, At(to));
                }
                if (far < straight * _voxel)
                    return null;
                var way = Vector2.Normalize(At(to) - from);
                for (var k = i + step; k != to; k += step)
                {
                    var off = At(k) - from;
                    if (MathF.Abs((off.X * way.Y) - (off.Y * way.X)) > 0.04f * _voxel)
                        return null;
                }
                return way;
            }
            var (before, after) = (Enumerable.Range(0, count).Select(i => Way(i, -1)).ToArray(), Enumerable.Range(0, count).Select(i => Way(i, 1)).ToArray());
            for (var i = 0; i < count; i++)
            {
                // The last point of a straight side.
                if (before[i] is not { } back || before[(i + 1) % count] is { } same && Vector2.Dot(same, back) > 0.999f)
                    continue;
                var arc = 0f;
                for (var j = i + 1; j < i + count; j++)
                {
                    arc += Vector2.Distance(At(j - 1), At(j));
                    if (arc > gap * _voxel)
                        break;
                    if (after[j % count] is not { } on)
                        continue;
                    // Both lead away from the corner.
                    var turn = (-back.X * on.Y) + (back.Y * on.X);
                    if (MathF.Abs(turn) < MathF.Sin(least))
                        break;
                    var (from, to) = (At(i), At(j));
                    var along = (((to.X - from.X) * on.Y) - ((to.Y - from.Y) * on.X)) / turn;
                    var corner = from - (back * along);
                    if (along < 0 || Vector2.Dot(corner - to, on) > 0 || Vector2.Distance(corner, from) > gap * _voxel)
                        break;
                    edge += Vector2.Distance(from, corner) + Vector2.Distance(corner, to) - arc;
                    // Out over the corner, and back along what was measured.
                    var twice = Twice(from, corner) + Twice(corner, to);
                    for (var k = j; k > i; k--)
                        twice += Twice(At(k), At(k - 1));
                    area += twice / 2;
                    break;
                }
            }
        }
        return (area, edge);

        static double Twice(Vector2 a, Vector2 b) => (a.X * b.Y) - (a.Y * b.X);
    }

    private static (float Most, float Average) Off(Cut cut, Func<Vector2, float> distance)
    {
        var (most, sum, all) = (0f, 0f, 0f);
        foreach (var (a, b) in cut.Lines)
        {
            var (off, length) = (distance((a + b) / 2), Vector2.Distance(a, b));
            (most, sum, all) = (MathF.Max(most, off), sum + (off * length), all + length);
        }
        return (most, sum / MathF.Max(all, 1e-9f));
    }

    /// <summary>The surface that points with a note touch, in mm².</summary>
    public double Wetted(Mesh surface, byte note, CancellationToken cancel)
    {
        var area = 0.0;
        Facing(surface, at => (grid.Notes[at] & note) != 0, (_, _, _, size) => area += size, cancel);
        return area;
    }

    /// <summary>The solid between two fluids, by <see cref="FluidGrid.OwnerOf"/>, or null if neither faces the other.</summary>
    public (double AreaMm2, double ThicknessMm)? Between(Mesh surface, int first, int second, CancellationToken cancel)
    {
        const int most = 400_000; // More samples would hardly change an average.
        var count = surface.nTriangleCount();
        var every = Math.Max(1, count / most);
        var (areas, walls) = (new double[2], new List<(double Thick, double Area)>());
        Facing(surface, at => grid.OwnerOf(at) == first || grid.OwnerOf(at) == second, (middle, normal, from, size) =>
        {
            var other = grid.OwnerOf(from) == first ? second : first;
            if (Through(middle, -normal, other) is not { } thick)
                return;
            areas[other == second ? 0 : 1] += size * every;
            walls.Add((thick, size));
        }, cancel, every);
        if (walls.Count == 0)
            return null;
        // The one thickness that would let as much heat through.
        return ((areas[0] + areas[1]) / 2, walls.Sum(it => it.Area) / walls.Sum(it => it.Area / it.Thick));
    }

    /// <summary>
    /// Three cuts through the part, square to the channels of two fluids, spread over the length where both have them. Null if one has no
    /// straight channels, they don't lie along each other, or the part is too large for samples that are fine enough.
    /// </summary>
    /// <param name="smallestMm">Of the wall between them and the hydraulic diameters of their channels.</param>
    public ChannelCuts? Cuts(string first, int firstNumber, string second, int secondNumber, double smallestMm, CancellationToken cancel)
    {
        const float along = 0.98f; // As for two channels side by side.
        if (!_rows.TryGetValue(first, out var one) || !_rows.TryGetValue(second, out var other) || MathF.Abs(Vector3.Dot(one.Way, other.Way)) < along)
            return null;
        var way = one.Way;
        var (a, b) = (Vector3.Dot(other.Start - one.Start, way), Vector3.Dot(other.Start + (other.Way * other.Length) - one.Start, way));
        var (from, to) = (MathF.Max(0, MathF.Min(a, b)), MathF.Min(one.Length, MathF.Max(a, b)));
        if (to - from < 4 * _voxel)
            return null;
        // The corners of the part's box, seen along the channels.
        var (x, y) = Sides(way);
        var (low, high) = (new Vector2(float.PositiveInfinity), new Vector2(float.NegativeInfinity));
        var (least, most) = (grid.PlaceMm(0), grid.PlaceMm(grid.What.Length - 1));
        for (var i = 0; i < 8; i++)
        {
            var corner = new Vector3((i & 1) == 0 ? least.X : most.X, (i & 2) == 0 ? least.Y : most.Y, (i & 4) == 0 ? least.Z : most.Z) - one.Start;
            var seen = new Vector2(Vector3.Dot(corner, x), Vector3.Dot(corner, y));
            (low, high) = (Vector2.Min(low, seen), Vector2.Max(high, seen));
        }
        var size = high - low;
        var fine = MathF.Max(FinestSection * _voxel, MathF.Sqrt(size.X * size.Y / MostInSection));
        if (smallestMm < FewestAcross * fine)
            return null;
        var (width, height) = ((int)(size.X / fine) + 1, (int)(size.Y / fine) + 1);
        return new(to - from, [.. new[] { 0.25f, 0.5f, 0.75f }.Select(share => Section(one.Start + (way * (from + ((to - from) * share)))))]);

        ChannelCut Section(Vector3 middle)
        {
            var (distances, places) = (new float[width * height], new CutPlace[width * height]);
            Parallel.For(0, height, new ParallelOptions { CancellationToken = cancel }, j =>
            {
                for (var i = 0; i < width; i++)
                {
                    var at = middle + (x * (low.X + (i * fine))) + (y * (low.Y + (j * fine)));
                    var distance = solid.Distance(at);
                    distances[(j * width) + i] = distance;
                    places[(j * width) + i] = distance < 0 ? CutPlace.Solid : OwnerAt(at) is var owner && owner == firstNumber ? CutPlace.First : owner == secondNumber ? CutPlace.Second : CutPlace.Neither;
                }
            });
            return new(width, height, fine, distances, places);
        }
    }

    /// <summary>The fluid at an open place, by the nearest point of the grid that isn't solid. 0 for none.</summary>
    private int OwnerAt(Vector3 at)
    {
        var (x, y, z) = grid.Nearest(at);
        if (x < 1 || y < 1 || z < 1 || x > grid.CountX - 2 || y > grid.CountY - 2 || z > grid.CountZ - 2)
            return 0;
        var centre = grid.Number(x, y, z);
        if ((grid.What[centre] & FluidGrid.NotSolid) != 0)
            return grid.OwnerOf(centre);
        // Right beside a surface, the nearest point can be in the solid.
        var (found, distance) = (0, float.PositiveInfinity);
        foreach (var way in grid.All)
        {
            var away = Vector3.DistanceSquared(grid.PlaceMm(centre + way), at);
            if ((grid.What[centre + way] & FluidGrid.NotSolid) != 0 && away < distance)
                (found, distance) = (grid.OwnerOf(centre + way), away);
        }
        return found;
    }

    /// <summary>From the surface straight through solid until it is open again. Null if that isn't space of the other fluid.</summary>
    private double? Through(Vector3 from, Vector3 way, int other)
    {
        var step = _voxel / 2;
        var before = 0f;
        for (var i = 1; ; i++)
        {
            var at = from + (way * (i * step));
            var (x, y, z) = grid.Nearest(at);
            if (x < 1 || y < 1 || z < 1 || x > grid.CountX - 2 || y > grid.CountY - 2 || z > grid.CountZ - 2)
                return null;
            var here = solid.Distance(at);
            if (here > 0 && i > 1)
            {
                var point = grid.Number(x, y, z);
                var isOther = grid.OwnerOf(point) == other;
                foreach (var beside in grid.All)
                    isOther |= grid.OwnerOf(point + beside) == other;
                return isOther ? (i - 1 + (before / (before - here))) * step : null;
            }
            before = MathF.Min(here, -1e-6f);
        }
    }

    /// <summary>Every triangle that a point faces which counts, with its middle, the direction away from the solid, that point, and its area.</summary>
    private void Facing(Mesh surface, Func<int, bool> counts, Action<Vector3, Vector3, int, double> take, CancellationToken cancel, int every = 1)
    {
        var count = surface.nTriangleCount();
        for (var i = 0; i < count; i += every)
        {
            if ((i & 0xFFFF) < every)
                cancel.ThrowIfCancellationRequested();
            surface.GetTriangle(i, out var a, out var b, out var c);
            var (middle, across) = ((a + b + c) / 3, Vector3.Cross(b - a, c - a));
            var (x, y, z) = grid.Nearest(middle);
            if (across == Vector3.Zero || x < 1 || y < 1 || z < 1 || x > grid.CountX - 2 || y > grid.CountY - 2 || z > grid.CountZ - 2)
                continue;
            var centre = grid.Number(x, y, z);
            var (found, distance) = (-1, float.PositiveInfinity);
            Consider(centre);
            foreach (var way in grid.All)
                Consider(centre + way);
            if (found >= 0 && counts(found))
                take(middle, Vector3.Normalize(across), found, across.Length() / 2);

            void Consider(int at)
            {
                if ((grid.What[at] & FluidGrid.NotSolid) == 0)
                    return;
                var away = grid.PlaceMm(at) - middle;
                if (Vector3.Dot(away, across) >= 0 && away.LengthSquared() < distance)
                    (found, distance) = (at, away.LengthSquared());
            }
        }
    }
}
