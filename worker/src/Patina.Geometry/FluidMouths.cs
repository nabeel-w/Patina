namespace Patina.Geometry;

/// <summary>
/// Finds where a channel ends and the outside begins. A model marks an opening with any shape it likes, so the shape only says
/// where to look. Patina rolls a ball over the outside of the part that is wider than the widest way in through that shape. What the
/// ball can't reach belongs to the fluid, so a second hole under the same shape shows up as a second way out.
/// </summary>
internal sealed class FluidMouths(FluidGrid grid)
{
    // How much wider the ball is than the narrowest place on the widest way in. One that only just doesn't fit would sink deep into
    // the channel. In a funnel, the mouth is taken to be where this ball gets stuck.
    private const float Wider = 1.5f;

    // Of the box around one opening and the ball beside it. Five bytes are kept for each.
    private const long MostPoints = 100_000_000;

    // More separate shapes than anyone would mark. Each one costs time.
    private const int MostPieces = 2000;

    // What a point of the box is.
    private const byte Wall = 0, Marked = 1, Outside = 2, Other = 3;

    /// <summary>
    /// Notes as <see cref="FluidGrid.Air"/> what the ball reaches in the openings of one fluid. The points of the openings and
    /// those outside have to be noted already.
    /// </summary>
    /// <param name="caps">Every point in an opening.</param>
    /// <returns>Points in openings that lie outside with nothing behind them, so that no mouth can be found in them.</returns>
    public PointList Find(PointList caps, CancellationToken cancel)
    {
        var alone = new PointList();
        var pieces = 0;
        for (var i = 0; i < caps.Count; i++)
        {
            if ((grid.Notes[caps[i]] & FluidGrid.Seen) != 0)
                continue;
            cancel.ThrowIfCancellationRequested();
            var piece = Piece(caps[i], out var isInside, out var isOutside, cancel);
            if (!isOutside)
                continue; // It is nowhere near a mouth, so it changes nothing.
            if (!isInside)
            {
                foreach (var at in piece.Span)
                {
                    grid.Notes[at] |= FluidGrid.Air;
                    alone.Add(at);
                }
                continue;
            }
            if (++pieces > MostPieces)
                throw new PartException($"An opening is in more than {MostPieces} separate pieces, too many to look at each. Mark each mouth with one simple shape.");
            Roll(piece, cancel);
        }
        return alone;
    }

    /// <summary>Everything connected to a point of an opening, within the openings.</summary>
    /// <param name="isInside">Whether it borders on empty points that are neither outside nor in an opening.</param>
    private PointList Piece(int start, out bool isInside, out bool isOutside, CancellationToken cancel)
    {
        var (what, notes) = (grid.What, grid.Notes);
        var piece = new PointList();
        (isInside, isOutside) = (false, false);
        notes[start] |= FluidGrid.Seen;
        piece.Add(start);
        for (var i = 0; i < piece.Count; i++)
        {
            if ((i & 0xFFFFF) == 0)
                cancel.ThrowIfCancellationRequested();
            foreach (var way in grid.All)
            {
                var at = piece[i] + way;
                if ((what[at] & FluidGrid.NotSolid) == 0)
                    continue;
                if ((notes[at] & FluidGrid.Cap) == 0)
                {
                    if ((notes[at] & FluidGrid.Outside) != 0)
                        isOutside = true;
                    else
                        isInside = true;
                }
                else if ((notes[at] & FluidGrid.Seen) == 0)
                {
                    notes[at] |= FluidGrid.Seen;
                    piece.Add(at);
                }
            }
        }
        return piece;
    }

    private void Roll(PointList piece, CancellationToken cancel)
    {
        var (lowX, lowY, lowZ, highX, highY, highZ) = (int.MaxValue, int.MaxValue, int.MaxValue, 0, 0, 0);
        foreach (var at in piece.Span)
        {
            var (x, y, z) = grid.Split(at);
            (lowX, lowY, lowZ) = (Math.Min(lowX, x), Math.Min(lowY, y), Math.Min(lowZ, z));
            (highX, highY, highZ) = (Math.Max(highX, x), Math.Max(highY, y), Math.Max(highZ, z));
        }
        // The piece lies across the mouth, so nothing wider than the middle one of its sides fits through.
        var sides = new[] { highX - lowX + 1, highY - lowY + 1, highZ - lowZ + 1 };
        Array.Sort(sides);
        var pad = (int)MathF.Ceiling((Wider * sides[1] / 2) + 3);
        (lowX, lowY, lowZ) = (lowX - pad, lowY - pad, lowZ - pad);
        var (countX, countY, countZ) = (highX + pad + 1 - lowX, highY + pad + 1 - lowY, highZ + pad + 1 - lowZ);
        var layer = countX * countY;
        if ((long)countX * countY * countZ > MostPoints)
            throw new PartException("An opening is too large to look at with these voxels. Mark only the mouth of the channel, or use a larger voxel size.");

        var kinds = new byte[layer * countZ];
        Parallel.For(0, countZ, new ParallelOptions { CancellationToken = cancel }, k =>
        {
            for (var j = 0; j < countY; j++)
            {
                for (var i = 0; i < countX; i++)
                {
                    var (x, y, z) = (i + lowX, j + lowY, k + lowZ);
                    var at = grid.Holds(x, y, z) ? grid.Number(x, y, z) : -1;
                    kinds[i + (j * countX) + (k * layer)] = at < 0 || (grid.Notes[at] & FluidGrid.Outside) != 0 ? Outside
                        : (grid.What[at] & FluidGrid.NotSolid) == 0 ? Wall : Other;
                }
            }
        });
        int Here(int at)
        {
            var (x, y, z) = grid.Split(at);
            return x - lowX + ((y - lowY) * countX) + ((z - lowZ) * layer);
        }
        foreach (var at in piece.Span)
            kinds[Here(at)] = Marked;

        var clear = new float[kinds.Length];
        void Measure(Func<int, bool> from)
        {
            Parallel.For(0, countZ, k =>
            {
                for (var i = k * layer; i < (k + 1) * layer; i++)
                    clear[i] = from(i) ? 0 : Clearances.None;
            });
            Clearances.Fill(clear, countX, countY, countZ, cancel);
        }
        Measure(i => kinds[i] == Wall);
        var ways = (from z in Enumerable.Range(-1, 3)
                    from y in Enumerable.Range(-1, 3)
                    from x in Enumerable.Range(-1, 3)
                    where x != 0 || y != 0 || z != 0
                    select x + (y * countX) + (z * layer)).ToArray();

        var ball = MathF.Min((Widest() * Wider) + 1, pad - 1);
        var square = ball * ball;
        // Where its middle can get to from outside. It is a voxel narrower in the narrowest place than it would have to be.
        var middles = new bool[kinds.Length];
        var waiting = new List<int>();
        for (var i = 0; i < kinds.Length; i++)
        {
            if (kinds[i] != Outside || clear[i] <= square)
                continue;
            middles[i] = true;
            waiting.Add(i);
        }
        for (var i = 0; i < waiting.Count; i++)
        {
            if ((i & 0xFFFFF) == 0)
                cancel.ThrowIfCancellationRequested();
            foreach (var way in ways)
            {
                var at = waiting[i] + way;
                if ((uint)at >= (uint)kinds.Length || kinds[at] != Marked || middles[at] || clear[at] <= square)
                    continue;
                middles[at] = true;
                waiting.Add(at);
            }
        }
        Measure(i => middles[i]);
        foreach (var at in piece.Span)
            if (clear[Here(at)] <= square)
                grid.Notes[at] |= FluidGrid.Air;

        // The radius of the largest ball that gets through the piece, from what it borders on inside to what it borders on outside.
        float Widest()
        {
            var levels = new List<Stack<int>>();
            var reached = new Dictionary<int, float>(piece.Count);
            void Offer(int at, float radius)
            {
                radius = MathF.Min(radius, MathF.Sqrt(clear[at]));
                if (reached.TryGetValue(at, out var before) && before >= radius)
                    return;
                reached[at] = radius;
                var level = (int)(radius * 4);
                while (levels.Count <= level)
                    levels.Add(new Stack<int>());
                levels[level].Push(at);
            }
            foreach (var at in piece.Span)
            {
                var here = Here(at);
                foreach (var way in ways)
                {
                    if (kinds[here + way] != Outside)
                        continue;
                    Offer(here, pad);
                    break;
                }
            }
            for (var level = levels.Count - 1; level >= 0; level--)
            {
                cancel.ThrowIfCancellationRequested();
                while (levels[level].TryPop(out var from))
                {
                    var radius = reached[from];
                    if ((int)(radius * 4) != level)
                        continue; // It was reached by a wider way since.
                    foreach (var way in ways)
                    {
                        var at = from + way;
                        if (kinds[at] == Other)
                            return radius;
                        if (kinds[at] == Marked)
                            Offer(at, radius);
                    }
                }
            }
            return 0;
        }
    }
}
