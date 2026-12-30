using System.Numerics;

namespace Patina.Geometry;

/// <summary>
/// Looks for parts of a channel that lead nowhere. It follows the fluid from the inlet, step by step. All the points reached in
/// the same few steps, and connected to each other, are one cross-section. A cross-section that everything behind it depends on, with
/// no outlet behind it, is the entrance of a dead end. Tarjan's search for such places takes one pass: "Depth-first search and
/// linear graph algorithms", 1972 (https://doi.org/10.1137/0201010).
/// </summary>
internal sealed class FluidRoutes(FluidGrid grid)
{
    /// <summary>
    /// How many steps make one cross-section. A step goes through one face, so two are the fewest with which the points of a slanted
    /// cross-section share faces with each other.
    /// </summary>
    private const int StepsAcross = 3;

    // This close to an entrance, its ragged edge touches the points beside it at corners.
    private const int SectionsBeside = 2;

    public const int FirstNode = 2;

    private const int Source = 0, Sink = 1;

    private static readonly float Diagonal = MathF.Sqrt(3);

    /// <summary>Part of a fluid's space without a way through it.</summary>
    /// <param name="Points">How many points of the voxel grid it has.</param>
    /// <param name="Length">From its entrance to its far end, in voxels. If it is cut off, from one end to the other.</param>
    /// <param name="Width">Of its entrance, as if that were round, in voxels. If it is cut off, the width of a round channel of its length and volume, and at least 3.</param>
    /// <param name="End">A point at the far end.</param>
    /// <param name="IsCutOff">Whether it is cut off from the inlet, the outlet or both.</param>
    /// <param name="IsCertain">Whether it is still closed when the fluid can also go over edges and corners.</param>
    public sealed record DeadEnd(long Points, float Length, float Width, int End, bool IsCutOff, bool IsCertain);

    /// <param name="Width">
    /// Of the narrowest place on the widest way from the inlet to the outlet, as if that were round, in voxels. 0 if there is none.
    /// </param>
    public sealed record Found(float Width, IReadOnlyList<DeadEnd> DeadEnds);

    /// <param name="inside">Every point of the fluid, noted as <see cref="FluidGrid.Inside"/>.</param>
    /// <param name="inlet">Those at the mouth where it enters.</param>
    /// <param name="fewest">Leaves out anything with fewer points.</param>
    public Found Find(PointList inside, IReadOnlyCollection<int> inlet, IReadOnlyCollection<int> outlet, int fewest, CancellationToken cancel)
    {
        var numbers = grid.Numbers;
        foreach (var at in inside.Span)
            numbers[at] = 0;
        try
        {
            return Find(numbers, inside, inlet, outlet, fewest, cancel);
        }
        finally
        {
            foreach (var at in inside.Span)
                numbers[at] = 0;
        }
    }

    private Found Find(int[] numbers, PointList inside, IReadOnlyCollection<int> inlet, IReadOnlyCollection<int> outlet, int fewest, CancellationToken cancel)
    {
        var notes = grid.Notes;
        var dead = new List<DeadEnd>();
        var (nodes, edges) = CrossSections(numbers, inlet, outlet, cancel);
        var waiting = new PointList();

        var (width, branches) = FindBranches(nodes, edges, cancel);
        // What the inlet doesn't lead to at all. Each piece gets a number below 0.
        var pieces = new List<DeadEnd>();
        for (var i = 0; i < inside.Count; i++)
        {
            if (numbers[inside[i]] != 0)
                continue;
            var number = -1 - pieces.Count;
            waiting.Clear();
            waiting.Add(inside[i]);
            numbers[inside[i]] = number;
            for (var j = 0; j < waiting.Count; j++)
            {
                foreach (var way in grid.Faces)
                {
                    var at = waiting[j] + way;
                    if ((notes[at] & FluidGrid.Inside) == 0 || numbers[at] != 0)
                        continue;
                    numbers[at] = number;
                    waiting.Add(at);
                }
            }
            var (length, wide) = Size(waiting[waiting.Count - 1], waiting.Count, other => other == number);
            pieces.Add(new DeadEnd(waiting.Count, length, wide, waiting[waiting.Count - 1], true, true));
        }

        // Then whether each is still closed over corners.
        foreach (var (end, gate, holds) in branches.Where(it => it.End.Points >= fewest))
        {
            var (length, wide) = gate == Source ? Size(end.End, end.Points, holds) : (end.Length, end.Width);
            dead.Add(end with { Length = length, Width = wide, IsCertain = !IsOpenOverCorners(end.End, gate == Source ? null : gate, end.Width, holds) });
        }
        foreach (var (index, it) in pieces.Index().Where(it => it.Item.Points >= fewest))
            dead.Add(it with { IsCertain = !IsOpenOverCorners(it.End, null, 0, other => other == -1 - index) });
        return new Found(width, dead);

        // Of a piece that is cut off. The point is at one end, and the last one reached from there at the other. Slivers count as 3 voxels wide.
        (float Length, float Width) Size(int start, long points, Func<int, bool> holds)
        {
            var (line, steps, end) = (new PointList(), 0, 0);
            line.Add(start);
            notes[start] |= FluidGrid.Seen;
            for (var i = 0; i < line.Count; i++)
            {
                if (i == end)
                    (steps, end) = (steps + 1, line.Count);
                foreach (var way in grid.Faces)
                {
                    var at = line[i] + way;
                    if ((notes[at] & (FluidGrid.Inside | FluidGrid.Seen)) != FluidGrid.Inside || !holds(numbers[at]))
                        continue;
                    notes[at] |= FluidGrid.Seen;
                    line.Add(at);
                }
            }
            foreach (var at in line.Span)
                notes[at] &= unchecked((byte)~FluidGrid.Seen);
            var straight = Math.Clamp(Vector3.Distance(Place(start), Place(line[line.Count - 1])) + 1, steps / Diagonal, steps);
            return (straight, MathF.Max(3, 2 * MathF.Sqrt(points / straight / MathF.PI)));
        }

        Vector3 Place(int at)
        {
            var (x, y, z) = grid.Split(at);
            return new(x, y, z);
        }

        // From the far end of a dead end, over corners as well, but not through its entrance or right beside it.
        bool IsOpenOverCorners(int from, int? gate, float width, Func<int, bool> holds)
        {
            // What flows past the entrance is still beside it for about as far in as it is wide.
            var entrance = gate is { } node ? nodes[node].Section + SectionsBeside + (int)(width * Diagonal / StepsAcross) : 0;
            var (seen, sections) = (new PointList(), new PointList());
            // Points that the surface goes through line the walls of the entrance too.
            bool IsBesideGate(int at)
            {
                foreach (var way in grid.All)
                    if (gate is { } it && numbers[at + way] == it)
                        return true;
                return false;
            }
            void Add(int at, int before)
            {
                notes[at] |= FluidGrid.Seen;
                seen.Add(at);
                // A point that the surface goes through has no cross-section of its own.
                sections.Add(numbers[at] >= FirstNode ? nodes[numbers[at]].Section : before);
            }
            Add(from, int.MaxValue);
            var isOpen = false;
            for (var i = 0; i < seen.Count && !isOpen; i++)
            {
                foreach (var way in grid.All)
                {
                    var at = seen[i] + way;
                    if ((notes[at] & FluidGrid.Maybe) == 0 || (notes[at] & FluidGrid.Seen) != 0 || numbers[at] == gate || (numbers[at] == 0 && IsBesideGate(at)))
                        continue;
                    if (numbers[at] == 0 || holds(numbers[at]))
                        Add(at, sections[i]);
                    else
                        isOpen |= sections[i] > entrance;
                }
            }
            foreach (var at in seen.Span)
                notes[at] &= unchecked((byte)~FluidGrid.Seen);
            return isOpen;
        }
    }

    /// <summary>All points reached in the same few steps from the inlet that are connected to each other. The first two stand for the inlet and the outlet.</summary>
    /// <param name="Middle">In points of the grid.</param>
    /// <param name="Any">One of its points.</param>
    public readonly record struct Node(int Section, int Points, Vector3 Middle, int Any);

    /// <summary>
    /// The cross-sections of a fluid's space, and which of them border on each other. It leaves the number of its cross-section on each point.
    /// </summary>
    /// <param name="numbers">0 on every point of the fluid.</param>
    public (List<Node> Nodes, List<(int, int)> Edges) CrossSections(int[] numbers, IReadOnlyCollection<int> inlet, IReadOnlyCollection<int> outlet, CancellationToken cancel)
    {
        var notes = grid.Notes;

        // Steps from the inlet, as minus the number of the cross-section, counted from 1.
        var reached = new PointList();
        foreach (var at in inlet)
        {
            if (numbers[at] != 0)
                continue;
            numbers[at] = -1;
            reached.Add(at);
        }
        for (int step = 1, start = 0; start < reached.Count; step++)
        {
            cancel.ThrowIfCancellationRequested();
            var end = reached.Count;
            var section = (step / StepsAcross) + 1;
            for (; start < end; start++)
            {
                foreach (var way in grid.Faces)
                {
                    var at = reached[start] + way;
                    if ((notes[at] & FluidGrid.Inside) == 0 || numbers[at] != 0)
                        continue;
                    numbers[at] = -section;
                    reached.Add(at);
                }
            }
        }

        // One node for each connected piece of a cross-section, and edges to those before it.
        var nodes = new List<Node> { default, default };
        var edges = new List<(int, int)> { (Source, Sink) };
        var lastSeen = new List<int> { 0, 0 };
        var outlets = outlet.ToHashSet();
        var waiting = new PointList();
        for (var i = 0; i < reached.Count; i++)
        {
            if (numbers[reached[i]] > 0)
                continue;
            if ((nodes.Count & 1023) == 0)
                cancel.ThrowIfCancellationRequested();
            var (section, node) = (numbers[reached[i]], nodes.Count);
            var (sum, isOutlet) = (Vector3.Zero, false);
            nodes.Add(default);
            lastSeen.Add(0);
            waiting.Clear();
            waiting.Add(reached[i]);
            numbers[reached[i]] = node;
            for (var j = 0; j < waiting.Count; j++)
            {
                var (x, y, z) = grid.Split(waiting[j]);
                sum += new Vector3(x, y, z) / 1024; // Sums of large whole numbers would lose digits.
                isOutlet |= outlets.Contains(waiting[j]);
                foreach (var way in grid.Faces)
                {
                    var at = waiting[j] + way;
                    var number = numbers[at];
                    if ((notes[at] & FluidGrid.Inside) == 0)
                        continue;
                    if (number == section)
                    {
                        numbers[at] = node;
                        waiting.Add(at);
                    }
                    else if (number > 0 && number != node && lastSeen[number] != node)
                    {
                        lastSeen[number] = node;
                        edges.Add((number, node));
                    }
                }
            }
            nodes[node] = new(-section, waiting.Count, sum / waiting.Count * 1024, waiting[0]);
            if (section == -1)
                edges.Add((Source, node));
            if (isOutlet)
                edges.Add((Sink, node));
        }
        return (nodes, edges);
    }

    /// <summary>
    /// The width of the way from the source to the sink, and everything that hangs on that way by one node, the gate. Each comes with
    /// a test for the nodes that belong to it.
    /// </summary>
    private static (float Width, List<(DeadEnd End, int Gate, Func<int, bool> Holds)> Branches) FindBranches(
        List<Node> nodes, List<(int, int)> edges, CancellationToken cancel)
    {
        var count = nodes.Count;
        var firsts = new int[count + 1];
        foreach (var (a, b) in edges)
            (firsts[a], firsts[b]) = (firsts[a] + 1, firsts[b] + 1);
        for (int i = 0, sum = 0; i <= count; i++)
            (firsts[i], sum) = (sum, sum + firsts[i]);
        var next = firsts.AsSpan(0, count).ToArray();
        var ends = new int[edges.Count * 2];
        foreach (var (a, b) in edges) // The first is from the source to the sink, so the search goes that way first.
            (ends[next[a]++], ends[next[b]++]) = (b, a);

        // Depth first. The order in which nodes are found puts everything below a node right after it.
        var (order, found, lowest, parent, size) = (new int[count], new int[count], new int[count], new int[count], new int[count]);
        Array.Fill(found, -1);
        Array.Copy(firsts, next, count);
        var total = 0;
        found[Source] = lowest[Source] = total;
        order[total++] = Source;
        parent[Source] = -1;
        for (var at = Source; at >= 0;)
        {
            if (next[at] < firsts[at + 1])
            {
                var to = ends[next[at]++];
                if (found[to] < 0)
                {
                    parent[to] = at;
                    found[to] = lowest[to] = total;
                    order[total++] = to;
                    at = to;
                }
                else if (to != parent[at])
                    lowest[at] = Math.Min(lowest[at], found[to]);
                continue;
            }
            size[at] = total - found[at];
            var above = parent[at];
            if (above >= 0)
                lowest[above] = Math.Min(lowest[above], lowest[at]);
            at = above;
        }
        cancel.ThrowIfCancellationRequested();

        // The furthest and all points below each node.
        var (furthest, points) = (new int[count], new long[count]);
        for (var i = total - 1; i > 0; i--)
        {
            var node = order[i];
            if (furthest[node] == 0 || nodes[furthest[node]].Section < nodes[node].Section)
                furthest[node] = node;
            points[node] += nodes[node].Points;
            var above = parent[node];
            points[above] += points[node];
            if (furthest[above] == 0 || nodes[furthest[above]].Section < nodes[furthest[node]].Section)
                furthest[above] = furthest[node];
        }

        var branches = new List<(DeadEnd, int, Func<int, bool>)>();
        bool IsCut(int node) => lowest[node] >= found[parent[node]] && !(parent[node] == Source && node == Sink);
        for (var i = 1; i < total;)
        {
            var node = order[i];
            if (!IsCut(node))
            {
                i++;
                continue;
            }
            // Nothing below it leads anywhere else. A neck further in can be narrower for its length than the entrance.
            var (best, length, width) = (-1f, 0f, 0f);
            for (var j = i; j < i + size[node]; j++)
            {
                var below = order[j];
                if (!IsCut(below) || parent[below] < FirstNode)
                    continue;
                var (gate, end) = (nodes[parent[below]], nodes[furthest[below]]);
                var steps = (float)(end.Section - gate.Section) * StepsAcross;
                // Steps go along the axes, so a slanted way takes up to 1.73 times as many as it is long.
                var straight = Math.Clamp(Vector3.Distance(gate.Middle, end.Middle), steps / Diagonal, steps);
                var wide = Across(gate.Points, steps / straight);
                var share = straight / wide * MathF.Min(wide / 3, 1); // Slivers count for less.
                if (share > best)
                    (best, length, width) = (share, straight, wide);
            }
            var (first, last) = (i, i + size[node]);
            branches.Add((new DeadEnd(points[node], length, width, nodes[furthest[node]].Any, parent[node] == Source, true), parent[node], other => other > 0 && found[other] >= first && found[other] < last));
            i = last;
        }
        return (size[Sink] > 1 ? Widest(nodes, firsts, ends) : 0, branches);
    }

    // How a cross-section's points were counted: steps go along the axes, so it is between 1 and 1.73 times as thick as it looks.
    private static float Across(int points, float stretch) => 2 * MathF.Sqrt(points * stretch / StepsAcross / MathF.PI);

    private static float Widest(List<Node> nodes, int[] firsts, int[] ends)
    {
        var width = new float[nodes.Count];
        var waiting = new PriorityQueue<int, float>();
        width[Source] = float.PositiveInfinity;
        waiting.Enqueue(Source, 0);
        while (waiting.TryDequeue(out var at, out var rank))
        {
            if (at != Source && -rank < width[at])
                continue;
            for (var i = firsts[at]; i < firsts[at + 1]; i++)
            {
                var to = ends[i];
                if (at == Source && to == Sink)
                    continue;
                var wide = to == Sink ? width[at] : MathF.Min(width[at], Across(nodes[to].Points, 1.3f));
                if (wide <= width[to])
                    continue;
                width[to] = wide;
                if (to != Sink)
                    waiting.Enqueue(to, -wide);
            }
        }
        return width[Sink];
    }
}
