using System.Collections;
using System.Numerics;

namespace Patina.Geometry;

/// <summary>
/// One repeat of a lattice that a fluid flows through, cut out of the finished part, with everything that lies across the flow. The next
/// one along the flow looks the same.
/// </summary>
public sealed class LatticeRepeat
{
    private readonly float[] _depths; // In voxels, along the flow first. Above 0 in the fluid.
    private readonly int _along, _wide, _high;
    private readonly double _voxel, _period;

    internal LatticeRepeat(float[] depths, int along, int wide, int high, double voxelMm, double period, double covered)
    {
        (_depths, _along, _wide, _high, _voxel, _period) = (depths, along, wide, high, voxelMm, period);
        (PeriodMm, CoveredMm) = (period * voxelMm, covered * voxelMm);
    }

    /// <summary>After how much of the way it looks the same again.</summary>
    public double PeriodMm { get; }

    /// <summary>How much of the way it goes on like that, at least two repeats. What lies before and after it is something else.</summary>
    public double CoveredMm { get; }

    /// <summary>How many voxels of the size that <see cref="Cut"/> would use lie in the box around it.</summary>
    public long CountFor(int along) => along * (long)Across(_wide, along) * Across(_high, along);

    /// <summary>
    /// The same piece in voxels of another size, which fit into it exactly along the flow. Each has how far it is inside the fluid, in voxels
    /// of the part, along the flow first. 0 or less is a wall or another fluid.
    /// </summary>
    /// <param name="along">How many voxels go into one repeat.</param>
    public (int Along, int Wide, int High, double SizeMm, float[] Depths) Cut(int along)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(along, 1);
        var (wide, high, size) = (Across(_wide, along), Across(_high, along), _period / along);
        var depths = new float[(long)along * wide * high];
        Parallel.For(0, high, k =>
        {
            var z = Place(k, high, _high);
            for (var j = 0; j < wide; j++)
            {
                var y = Place(j, wide, _wide);
                for (var i = 0; i < along; i++)
                    depths[i + (along * (j + ((long)wide * k)))] = At((float)((i + 0.5) * size), y, z);
            }
        });
        return (along, wide, high, size * _voxel, depths);

        // The box is cut in the middle of both, so that what is left over is the same at each side.
        float Place(int at, int count, int points) => (float)(((points - 1) / 2.0) + ((at - ((count - 1) / 2.0)) * size));
    }

    private int Across(int points, int along) => (int)Math.Ceiling((points - 1) * along / _period) + 1;

    private float At(float x, float y, float z)
    {
        var (i, j, k) = ((int)MathF.Floor(x), (int)MathF.Floor(y), (int)MathF.Floor(z));
        var (u, v, w) = (x - i, y - j, z - k);
        float Row(int b, int c) => Mix(Value(i, b, c), Value(i + 1, b, c), u);
        return Mix(Mix(Row(j, k), Row(j + 1, k), v), Mix(Row(j, k + 1), Row(j + 1, k + 1), v), w);
    }

    private static float Mix(float a, float b, float share) => a + ((b - a) * share);

    // Nothing is open beyond the box.
    private float Value(int x, int y, int z) =>
        y < 0 || z < 0 || y >= _wide || z >= _high ? -1 : _depths[Math.Clamp(x, 0, _along - 1) + (_along * (y + ((long)_wide * z)))];
}

/// <summary>
/// Looks for the shift along the flow that lays the space of a fluid onto itself (#80), on the finished part only. What a model or a
/// building block says about its cells isn't used.
/// </summary>
internal sealed class FluidRepeat(FluidGrid grid, DistanceField solid)
{
    // The flow has to go along x, y or z within about 25°.
    private const float Along = 0.9f;

    // In voxels. A shorter one says more about the voxels than about a lattice.
    private const int Shortest = 8;

    // Of the points well inside the fluid, how many may lie in a wall after the shift. Rounding leaves a few in sharp corners.
    private const double Stray = 0.01;

    // On average over the walls, in voxels: how far they may be from where the shift puts them.
    private const double MostOff = 0.25;

    private const int MostSamples = 20_000;

    // Of the fluid where the repeats begin, how much the inlet has to reach without going through them, and the same at the outlet. Pockets
    // that the end of a lattice cuts off are a small part. Where a fluid turns round and comes back, it is half or less.
    private const double OneWay = 0.8;

    /// <param name="inside">Every point of the fluid, noted as <see cref="FluidGrid.Inside"/>.</param>
    /// <param name="way">From the inlet to the outlet.</param>
    /// <param name="ins">Points of the fluid at its inlet.</param>
    /// <param name="outs">The same at its outlet.</param>
    /// <returns>No repeat if there aren't at least two in a row that the fluid goes straight through.</returns>
    public (LatticeRepeat? Repeat, NoRepeat Why) Find(PointList inside, Vector3 way, IReadOnlyCollection<int> ins, IReadOnlyCollection<int> outs, CancellationToken cancel)
    {
        var axis = MathF.Abs(way.X) >= Along ? 0 : MathF.Abs(way.Y) >= Along ? 1 : MathF.Abs(way.Z) >= Along ? 2 : -1;
        if (axis < 0 || inside.Count == 0)
            return default;
        var layers = new Layers(grid, inside, axis);
        var best = new int[(layers.Count / 2) + 1]; // How far each shift holds.
        Parallel.For(Shortest, best.Length, new ParallelOptions { CancellationToken = cancel }, shift =>
        {
            var length = Longest(layers, shift).Length;
            if (length >= shift)
                best[shift] = length + shift;
        });
        if (best.Max() is var most && most == 0)
            return default;
        var first = Array.FindIndex(best, it => it >= 0.9 * most);
        cancel.ThrowIfCancellationRequested();

        // Its walls say it more exactly than whole voxels.
        var (start, count) = Longest(layers, first);
        var walls = Walls(inside, axis, layers.Low + start, count);
        if (walls.Count == 0)
            return default;
        var period = Finest(shift => Off(walls, axis, shift), first - 2, first + 4, cancel);
        // A plain channel matches after any shift, and so would half of this one. It isn't a lattice, and its length would be a guess.
        if (Off(walls, axis, period) > MostOff || Off(walls, axis, period / 2) <= MostOff)
            return default;
        (start, count) = Longest(layers, (int)Math.Round(period));
        if (count + 0.5 < period)
            return default;

        // Its first and last layer. The whole flow has to come in at one and go out at the other.
        var (low, high) = (layers.Low + start, layers.Low + start + (int)Math.Round(count - 1 + period));
        var (before, after) = way[axis] > 0 ? (ins, outs) : (outs, ins);
        if (Reached(inside, before, axis, low, 1, cancel) < OneWay || Reached(inside, after, axis, high, -1, cancel) < OneWay)
            return (null, NoRepeat.NotOneWay);

        // From the middle, where the ends matter least.
        var from = layers.Low + start + (int)((count - period) / 2);
        return (Take(inside, axis, from, period, count + period), default);
    }

    /// <summary>The share of a layer that a mouth reaches without going past it.</summary>
    /// <param name="past">1 if the mouth is on the side of the lower layers, and -1 if it is on the other.</param>
    private double Reached(PointList inside, IReadOnlyCollection<int> mouth, int axis, int layer, int past, CancellationToken cancel)
    {
        var seen = new BitArray(grid.What.Length);
        var next = new Stack<int>();
        var found = 0;
        void See(int at)
        {
            var beyond = (grid.On(at, axis) - layer) * past;
            if (beyond > 0 || seen[at] || (grid.Notes[at] & FluidGrid.Inside) == 0)
                return;
            seen[at] = true;
            found += beyond == 0 ? 1 : 0;
            next.Push(at);
        }
        foreach (var at in mouth)
            See(at);
        for (var steps = 0; next.TryPop(out var at); steps++)
        {
            if ((steps & 0xFFFFF) == 0)
                cancel.ThrowIfCancellationRequested();
            foreach (var way in grid.Faces)
                See(at + way);
        }
        var all = 0;
        foreach (var at in inside.Span)
            all += grid.On(at, axis) == layer ? 1 : 0;
        return found / (double)Math.Max(1, all);
    }

    /// <summary>The longest row of layers that look the same after a shift.</summary>
    private static (int Start, int Length) Longest(Layers layers, int shift)
    {
        var (best, length) = ((Start: 0, Length: 0), 0);
        for (var at = 0; at + shift < layers.Count; at++)
        {
            length = layers.AreSame(at, at + shift, Stray) ? length + 1 : 0;
            if (length > best.Length)
                best = (at - length + 1, length);
        }
        return best;
    }

    /// <summary>Points beside a wall, spread evenly.</summary>
    private List<Vector3> Walls(PointList inside, int axis, int low, int count)
    {
        var all = new List<int>();
        foreach (var at in inside.Span)
            if (grid.On(at, axis) - low is >= 0 and var layer && layer < count && solid.Distance(grid.PlaceMm(at)) < grid.VoxelSizeMm)
                all.Add(at);
        var every = (all.Count / MostSamples) + 1;
        return [.. all.Where((_, i) => i % every == 0).Select(it => grid.PlaceMm(it))];
    }

    private double Off(List<Vector3> walls, int axis, double shift)
    {
        // Not way[axis] = by, for which .NET 10 can set x instead (#207).
        var by = (float)shift * grid.VoxelSizeMm;
        var way = new Vector3(axis == 0 ? by : 0, axis == 1 ? by : 0, axis == 2 ? by : 0);
        return walls.Average(it => Math.Abs(solid.Distance(it) - solid.Distance(it + way))) / grid.VoxelSizeMm;
    }

    /// <summary>Where a function is lowest, to a hundredth.</summary>
    private static double Finest(Func<double, double> off, double from, double to, CancellationToken cancel)
    {
        var best = from;
        foreach (var step in new[] { 0.25, 0.05, 0.01 })
        {
            cancel.ThrowIfCancellationRequested();
            best = Enumerable.Range(0, (int)Math.Round((to - from) / step) + 1).Select(it => from + (it * step)).MinBy(off);
            (from, to) = (best - step, best + step);
        }
        return best;
    }

    private LatticeRepeat Take(PointList inside, int axis, int from, double period, double covered)
    {
        var along = (int)Math.Ceiling(period) + 2;
        var (one, other) = ((axis + 1) % 3, (axis + 2) % 3);
        var (lowY, highY, lowZ, highZ) = (int.MaxValue, 0, int.MaxValue, 0);
        foreach (var at in inside.Span)
        {
            var layer = grid.On(at, axis) - from;
            if (layer < 0 || layer >= along)
                continue;
            var (y, z) = (grid.On(at, one), grid.On(at, other));
            (lowY, highY, lowZ, highZ) = (Math.Min(lowY, y), Math.Max(highY, y), Math.Min(lowZ, z), Math.Max(highZ, z));
        }
        // With a wall around it. The grid has empty points around the part, so these are all in it.
        (lowY, lowZ) = (lowY - 1, lowZ - 1);
        var (wide, high) = (highY - lowY + 2, highZ - lowZ + 2);
        var depths = new float[(long)along * wide * high];
        Parallel.For(0, high, k =>
        {
            Span<int> place = stackalloc int[3];
            for (var j = 0; j < wide; j++)
            {
                for (var i = 0; i < along; i++)
                {
                    (place[axis], place[one], place[other]) = (from + i, lowY + j, lowZ + k);
                    var at = grid.Number(place[0], place[1], place[2]);
                    var depth = solid.Distance(grid.PlaceMm(at)) / grid.VoxelSizeMm;
                    depths[i + (along * (j + ((long)wide * k)))] = (grid.Notes[at] & FluidGrid.Inside) != 0
                        ? MathF.Max(depth, 0.01f) // Where the surface goes through a point, it counts as open.
                        : depth > 0 ? -1 : MathF.Min(depth, -0.01f); // Open, but for something else.
                }
            }
        });
        return new LatticeRepeat(depths, along, wide, high, grid.VoxelSizeMm, period, covered);
    }

    /// <summary>The space of a fluid in slices across the flow, one bit for each point.</summary>
    private sealed class Layers
    {
        private readonly ulong[] _open, _deep; // Deep points have the fluid on all six sides, so half a voxel more or less doesn't matter.
        private readonly int _words;

        public Layers(FluidGrid grid, PointList inside, int axis)
        {
            var (one, other) = ((axis + 1) % 3, (axis + 2) % 3);
            var (low, high) = ((int[])[int.MaxValue, int.MaxValue, int.MaxValue], (int[])[0, 0, 0]);
            foreach (var at in inside.Span)
                for (var i = 0; i < 3; i++)
                    (low[i], high[i]) = (Math.Min(low[i], grid.On(at, i)), Math.Max(high[i], grid.On(at, i)));
            (Low, Count) = (low[axis], high[axis] - low[axis] + 1);
            var wide = high[one] - low[one] + 1;
            _words = (int)((((long)wide * (high[other] - low[other] + 1)) + 63) / 64);
            (_open, _deep) = (new ulong[(long)Count * _words], new ulong[(long)Count * _words]);
            foreach (var at in inside.Span)
            {
                var place = grid.On(at, one) - low[one] + ((long)wide * (grid.On(at, other) - low[other]));
                var word = ((long)(grid.On(at, axis) - Low) * _words) + (place >> 6);
                _open[word] |= 1UL << (int)(place & 63);
                var isDeep = true;
                foreach (var way in grid.Faces)
                    isDeep &= (grid.Notes[at + way] & FluidGrid.Inside) != 0;
                if (isDeep)
                    _deep[word] |= 1UL << (int)(place & 63);
            }
        }

        public int Low { get; }

        public int Count { get; }

        public bool AreSame(int a, int b, double stray)
        {
            var (first, second) = ((long)a * _words, (long)b * _words);
            var (deep, off) = (0L, 0L);
            for (var i = 0; i < _words; i++)
            {
                deep += BitOperations.PopCount(_deep[first + i]) + BitOperations.PopCount(_deep[second + i]);
                off += BitOperations.PopCount(_deep[first + i] & ~_open[second + i]) + BitOperations.PopCount(_deep[second + i] & ~_open[first + i]);
            }
            return deep > 0 && off <= stray * deep;
        }
    }
}
