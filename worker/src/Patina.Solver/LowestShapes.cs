using System.Numerics;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// The shapes in which a held part gives way first. With the stiffness K, and a second symmetric matrix S that says what works against
/// it, it finds the lowest v for which S x = v K x has an answer. <see cref="VibrationRun"/> and <see cref="BucklingRun"/> say what S is.
/// <para>
/// It uses LOBPCG: A. V. Knyazev, "Toward the optimal preconditioned eigensolver: Locally optimal block preconditioned conjugate gradient
/// method", SIAM Journal on Scientific Computing 23 (2001) 517-541. It improves a few shapes at once. In each step it adds what
/// <see cref="Multigrid"/> guesses would balance each of them, and what the last step changed, and takes the lowest shapes out of all of
/// these together.
/// </para>
/// <para>
/// Several at once, because one alone could settle on a higher one, and two that are equally low would never settle. As in
/// <see cref="ConjugateGradients"/>, sums are made in blocks and added in order, so the answer doesn't depend on the number of threads.
/// </para>
/// </summary>
internal abstract class LowestShapes
{
    /// <summary>How many shapes it improves at once.</summary>
    public const int Shapes = 4;

    /// <summary>
    /// How many numbers it keeps for each node: the shapes, what is added to them and what the last step changed, and what K and S make of one of
    /// them. Keeping those for all of them would take almost twice the memory.
    /// </summary>
    public const int Numbers = ((Shapes * 3) + 2) * 3;

    private const int NodesInBlock = 1024;
    private const int MostSteps = 300;

    // How far the lowest value can be off, as a share of it. What it really is off is far less.
    private const double Tolerance = 1e-4;

    // The same for the others, which only have to be good enough to show that none of them becomes the lowest.
    private const double RoughTolerance = 0.1;

    // The same for a lowest value that doesn't matter, and how often it has to improve before it is believed that there is none.
    private const double NothingTolerance = 0.01;
    private const int LeastSteps = 20;

    // Of the longest direction. What is shorter is mostly rounding.
    private const double LeastNew = 1e-10;

    private readonly double[] _stiffness;
    private readonly byte[] _held;
    private readonly Multigrid? _multigrid;
    private readonly double[][] _shapes = new double[Shapes * 3][];
    private readonly double[] _force;
    private readonly double[] _rest;

    // For every two shapes in use: what K and S make of them together.
    private readonly double[,] _stiff = new double[Shapes * 3, Shapes * 3];
    private readonly double[,] _pull = new double[Shapes * 3, Shapes * 3];

    /// <param name="supports">What they hold can't be part of a shape, however far they moved it.</param>
    protected LowestShapes(
        VoxelGrid part, ElasticMaterial material, IReadOnlyList<NodeSupport> supports, ElementMesh mesh, MultigridPlan? plan,
        SolverOptions options, CancellationToken cancel)
    {
        Mesh = mesh;
        Threads = new ParallelOptions
        {
            MaxDegreeOfParallelism = mesh.Elements < ConjugateGradients.FewElements ? 1 : options.Threads ?? Environment.ProcessorCount,
        };
        Rows = ConjugateGradients.RowGroups(part, mesh);
        var scale = material.YoungsModulusMPa * part.SizeMm;
        _stiffness = [.. new BrickElement(material.PoissonsRatio).Stiffness.Select(it => it * scale)];
        _held = new byte[mesh.Nodes];
        foreach (var it in supports)
            _held[Find(it.Node, "support")] |= (byte)((it.XMm is null ? 0 : 1) | (it.YMm is null ? 0 : 2) | (it.ZMm is null ? 0 : 4));
        Holding.Check(mesh, _held, cancel);
        if (plan is not null)
            _multigrid = new Multigrid(part, mesh, plan, _stiffness, _held, Threads, cancel);
        for (var i = 0; i < _shapes.Length; i++)
            _shapes[i] = new double[mesh.Nodes * 3];
        _force = new double[mesh.Nodes * 3];
        _rest = new double[mesh.Nodes * 3];
    }

    /// <summary>The lowest values, from low to high. Only the first is exact.</summary>
    public double[] Values { get; private set; } = [];

    /// <summary>How each node moves in the lowest shape.</summary>
    public double[] Lowest => _shapes[0];

    protected ElementMesh Mesh { get; }

    protected ParallelOptions Threads { get; }

    /// <summary>Four groups. No two rows in a group share a node.</summary>
    protected int[][] Rows { get; }

    /// <summary>A lowest value this close to 0, or over 0, doesn't matter. Then it is enough to know that it isn't lower.</summary>
    protected virtual double Nothing => 0;

    /// <summary>What wasn't found, for a message.</summary>
    protected abstract string Sought { get; }

    /// <summary>Works out S times a shape, for every node, held or not.</summary>
    protected abstract void Pull(double[] shape, double[] into);

    /// <summary>The memory that a run needs, and the larger voxels for its guesses.</summary>
    public static (SolverEstimate Size, MultigridPlan? Multigrid) Plan(
        VoxelGrid part, ElasticMaterial material, IReadOnlyList<NodeSupport> supports, SolverOptions options, CancellationToken cancel)
    {
        var size = ElementMesh.Measure(part, Numbers);
        // Even a small part needs it: without a good guess, a slender one never gets there.
        var plan = options.MostGuesses == 0 ? null
            : MultigridPlan.Make(new StressProblem(part, material, supports, []), size.Nodes, cancel, few: 0);
        return plan is null ? (size, null) : (size with { Bytes = size.Bytes + plan.Bytes }, plan);
    }

    public int Steps { get; private set; }

    /// <summary>How far the lowest value can be off, as a share of it.</summary>
    public double Off { get; private set; }

    public void Solve(IProgress<SolverProgress>? progress, CancellationToken cancel)
    {
        Begin();
        var (used, start) = (Shapes, 0.0);
        while (true)
        {
            cancel.ThrowIfCancellationRequested();
            Values = Combine(used, out var hasLast);
            used = Shapes * (hasLast ? 2 : 1);
            var others = 0.0;
            for (var i = 0; i < Shapes; i++)
            {
                // What isn't balanced for it: S x - v K x.
                Measure(i, 0, used);
                InBlocks(0, (from, to, _) => Add(_force.AsSpan(from * 3, (to - from) * 3), -Values[i], _rest.AsSpan(from * 3, (to - from) * 3)));
                Free(_rest);
                Guess(_shapes[used + i]);
                var off = OffBy(_shapes[used + i]);
                if (!double.IsFinite(off) || !double.IsFinite(Values[i]))
                    throw NotSolved("The numbers grew too large. ");
                if (i == 0)
                    (Off, start) = (off, start == 0 ? off : start);
                others = Math.Max(others, off);
            }
            var isDone = IsDone(others);
            progress?.Report(new SolverProgress(Steps, Off, isDone ? 1 : Math.Clamp(Math.Log(Off / start) / Math.Log(Tolerance / start), 0, 0.99)));
            if (isDone)
                break;
            if (Steps++ == MostSteps)
                throw NotSolved(Invariant($"It was stopped after {MostSteps} steps. "));
            // The first ones have been measured with all of these already.
            for (var i = Shapes; i < used + Shapes; i++)
                Measure(i, i < used ? Shapes : 0, i + 1);
            used += Shapes;
        }
    }

    /// <summary>
    /// Whether the lowest value is known well enough. One weak strut in a strong part hardly shows in the first shapes, and then everything looks
    /// settled before it is found. So a value that is close to 0 still has to settle, only less exactly.
    /// </summary>
    /// <param name="others">The most that any of the values is off.</param>
    private bool IsDone(double others)
    {
        // As a share of the value itself, these don't depend on how large the load is.
        var size = Math.Abs(Values[0]) / Math.Max(Math.Abs(Values[0]), Nothing);
        if (others <= RoughTolerance * size && Off <= Tolerance * size)
            return true;
        if (!(Values[0] > -Nothing * (1 - RoughTolerance)))
            return false;
        return (others <= RoughTolerance * size && Off <= NothingTolerance * size)
            // A part that is only pulled has no lowest value to settle on: there are always more, closer to 0.
            || (Steps >= LeastSteps && others <= RoughTolerance && Off <= NothingTolerance / 10);
    }

    /// <summary>
    /// The first shapes: how the part bends if it is pushed evenly along x, y and z, and one that is pushed at random. The last has
    /// something of every shape in it, so that none is missed.
    /// </summary>
    private void Begin()
    {
        var random = 0x9E3779B97F4A7C15UL;
        for (var i = 0; i < Shapes; i++)
        {
            for (var node = 0; node < Mesh.Nodes; node++)
                for (var axis = 0; axis < 3; axis++)
                {
                    random ^= random << 13;
                    random ^= random >> 7;
                    random ^= random << 17;
                    _rest[node * 3 + axis] = Mesh.Around[node] * (i < 3 ? (axis == i ? 1 : 0) : (random >> 11) / (double)(1UL << 53) - 0.5);
                }
            Free(_rest);
            Guess(_shapes[i]);
            Measure(i, 0, i + 1);
        }
    }

    /// <summary>Takes the lowest shapes out of all that are in use, and what changed for them.</summary>
    /// <returns>Their values.</returns>
    private double[] Combine(int used, out bool hasLast)
    {
        var (stiff, pull) = (new double[used, used], new double[used, used]);
        // First each to the same length, so that a short one isn't taken for rounding.
        var length = new double[used];
        for (var i = 0; i < used; i++)
            length[i] = _stiff[i, i] > 0 ? 1 / Math.Sqrt(_stiff[i, i]) : 0;
        for (var i = 0; i < used; i++)
            for (var j = 0; j < used; j++)
                (stiff[i, j], pull[i, j]) = (_stiff[i, j] * length[i] * length[j], _pull[i, j] * length[i] * length[j]);
        var (sizes, directions) = SmallMatrix.Stretches(stiff);
        var kept = Enumerable.Range(0, used).Where(it => sizes[it] > LeastNew * sizes[^1]).ToArray();
        if (kept.Length < Shapes)
            throw NotSolved("The part has too few ways to move for these voxels. ");
        // In these directions K is 1, so what is left is an ordinary matrix.
        var into = new double[used, kept.Length];
        for (var i = 0; i < used; i++)
            for (var j = 0; j < kept.Length; j++)
                into[i, j] = directions[i, kept[j]] / Math.Sqrt(sizes[kept[j]]);
        var inside = new double[kept.Length, kept.Length];
        for (var i = 0; i < kept.Length; i++)
            for (var j = 0; j <= i; j++)
            {
                var sum = 0.0;
                for (var k = 0; k < used; k++)
                    for (var l = 0; l < used; l++)
                        sum += into[k, i] * pull[k, l] * into[l, j];
                inside[i, j] = inside[j, i] = sum;
            }
        var (values, best) = SmallMatrix.Stretches(inside);
        var parts = new double[used, Shapes];
        for (var i = 0; i < used; i++)
            for (var shape = 0; shape < Shapes; shape++)
            {
                for (var j = 0; j < kept.Length; j++)
                    parts[i, shape] += into[i, j] * best[j, shape];
                parts[i, shape] *= length[i];
            }
        hasLast = used > Shapes;
        Mix(parts, used);
        return [.. values.Take(Shapes)];
    }

    /// <summary>The first shapes become the new ones, and the next what was added to the old ones to get there.</summary>
    private void Mix(double[,] parts, int used) => InBlocks(0, (from, to, _) =>
    {
        // A few at a time, so that what they become fits on the stack. An array for each block would take more memory than the shapes.
        const int most = 256;
        var kept = used > Shapes ? Shapes * 2 : Shapes;
        Span<double> results = stackalloc double[Shapes * 2 * most];
        for (var at = from * 3; at < to * 3; at += most)
        {
            var count = Math.Min(most, (to * 3) - at);
            results.Clear();
            for (var shape = 0; shape < Shapes; shape++)
            {
                var added = results.Slice((Shapes + shape) * most, count);
                for (var i = Shapes; i < used; i++)
                    Add(_shapes[i].AsSpan(at, count), parts[i, shape], added);
                var whole = results.Slice(shape * most, count);
                added.CopyTo(whole);
                for (var i = 0; i < Shapes; i++)
                    Add(_shapes[i].AsSpan(at, count), parts[i, shape], whole);
            }
            for (var i = 0; i < kept; i++)
                results.Slice(i * most, count).CopyTo(_shapes[i].AsSpan(at));
        }
    });

    /// <summary>Works out what K and S make of a shape, and of it with each of the others from one place to another.</summary>
    private void Measure(int shape, int first, int end)
    {
        Multiply(_shapes[shape], _force);
        Pull(_shapes[shape], _rest);
        var sums = InBlocks((end - first) * 2, (from, to, sums) =>
        {
            var (start, count) = (from * 3, (to - from) * 3);
            for (var j = first; j < end; j++)
            {
                var other = _shapes[j].AsSpan(start, count);
                sums[(j - first) * 2] = Dot(_force.AsSpan(start, count), other);
                sums[(j - first) * 2 + 1] = Dot(_rest.AsSpan(start, count), other);
            }
        });
        for (var j = first; j < end; j++)
            (_stiff[shape, j], _stiff[j, shape], _pull[shape, j], _pull[j, shape]) = (sums[(j - first) * 2], sums[(j - first) * 2], sums[(j - first) * 2 + 1], sums[(j - first) * 2 + 1]);
    }

    /// <summary>
    /// How far a value can be off for what isn't balanced, as a share of the lowest. For a shape with xᵀK x = 1 there is a real one at most the
    /// square root of rᵀK⁻¹r away, where r is what isn't balanced. The guess stands in for K⁻¹r.
    /// </summary>
    private double OffBy(double[] guess) => Math.Sqrt(Math.Max(0, InBlocks(1, (from, to, sums) =>
        sums[0] = Dot(_rest.AsSpan(from * 3, (to - from) * 3), guess.AsSpan(from * 3, (to - from) * 3)))[0])) / Math.Max(Math.Abs(Values[0]), Nothing);

    /// <summary>Roughly how the part would move under what isn't balanced.</summary>
    private void Guess(double[] into)
    {
        var size = Math.Sqrt(InBlocks(1, (from, to, sums) => sums[0] = Dot(_rest.AsSpan(from * 3, (to - from) * 3), _rest.AsSpan(from * 3, (to - from) * 3)))[0]);
        if (size == 0)
            Array.Clear(into);
        else if (_multigrid is not null)
            _multigrid.Guess(_rest, size, into);
        else
            for (var node = 0; node < Mesh.Nodes; node++)
                for (var i = node * 3; i < node * 3 + 3; i++)
                    into[i] = _rest[i] / (Mesh.Around[node] / (double)VoxelGrid.Full * _stiffness[0]);
    }

    private void Multiply(double[] numbers, double[] product)
    {
        Array.Clear(product);
        foreach (var group in Rows)
            Parallel.For(0, group.Length, Threads, i => StressRun.MultiplyRow(Mesh, _stiffness, group[i], numbers, product));
        Free(product);
    }

    private void Free(double[] numbers)
    {
        for (var node = 0; node < _held.Length; node++)
            if (_held[node] != 0)
                for (var axis = 0; axis < 3; axis++)
                    if ((_held[node] >> axis & 1) != 0)
                        numbers[node * 3 + axis] = 0;
    }

    protected delegate void Work(int from, int to, Span<double> sums);

    protected double[] InBlocks(int numbers, Work work)
    {
        var blocks = (Mesh.Nodes + NodesInBlock - 1) / NodesInBlock;
        var sums = new double[blocks * numbers];
        Parallel.For(0, blocks, Threads, block =>
            work(block * NodesInBlock, Math.Min(Mesh.Nodes, (block + 1) * NodesInBlock), sums.AsSpan(block * numbers, numbers)));
        var all = new double[numbers];
        for (var block = 0; block < blocks; block++)
            for (var i = 0; i < numbers; i++)
                all[i] += sums[block * numbers + i];
        return all;
    }

    private static double Dot(ReadOnlySpan<double> a, ReadOnlySpan<double> b)
    {
        ref var first = ref MemoryMarshal.GetReference(a);
        ref var second = ref MemoryMarshal.GetReference(b);
        var (sum, i) = (Vector256<double>.Zero, 0);
        for (; i <= a.Length - 4; i += 4)
            sum = Vector256.FusedMultiplyAdd(Vector256.LoadUnsafe(ref first, (nuint)i), Vector256.LoadUnsafe(ref second, (nuint)i), sum);
        var total = Vector256.Sum(sum);
        for (; i < a.Length; i++)
            total += a[i] * b[i];
        return total;
    }

    /// <summary>sum += share × numbers.</summary>
    private static void Add(ReadOnlySpan<double> numbers, double share, Span<double> sum)
    {
        ref var first = ref MemoryMarshal.GetReference(numbers);
        ref var second = ref MemoryMarshal.GetReference(sum);
        var by = Vector256.Create(share);
        var i = 0;
        for (; i <= numbers.Length - 4; i += 4)
            Vector256.FusedMultiplyAdd(Vector256.LoadUnsafe(ref first, (nuint)i), by, Vector256.LoadUnsafe(ref second, (nuint)i)).StoreUnsafe(ref second, (nuint)i);
        for (; i < numbers.Length; i++)
            sum[i] += share * numbers[i];
    }

    protected int Find(Node node, string what)
    {
        var found = Mesh.Find(node);
        return found >= 0 ? found : throw new SolverException(Invariant($"A {what} is at node {node}, where the part has no solid voxel."));
    }

    private SolverException NotSolved(string why) =>
        new($"The simulation didn't find {Sought}. {why}Check that the supports stop the part from sliding and turning, and that every loose piece is held.");

    /// <summary>The corner of a voxel that is at least half full where the part moves most in the lowest shape, in voxels.</summary>
    public Vector3 MostMoving()
    {
        var (most, at) = (-1.0, default(Vector3));
        for (var element = 0; element < Mesh.Elements; element++)
        {
            if (Mesh.Fill[element] <= VoxelGrid.Full / 2)
                continue;
            for (var corner = 0; corner < 8; corner++)
            {
                var moved = Lowest.AsSpan((Mesh.FirstNodes[element * ElementMesh.Edges + (corner >> 1)] + (corner & 1)) * 3, 3);
                var square = (moved[0] * moved[0]) + (moved[1] * moved[1]) + (moved[2] * moved[2]);
                if (square <= most)
                    continue;
                var (x, y, z) = Mesh.Voxel(element);
                (most, at) = (square, new Vector3(x + (corner & 1), y + (corner >> 1 & 1), z + (corner >> 2)));
            }
        }
        return at;
    }
}
