using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// Conjugate gradients on one part, after Shewchuk, "An Introduction to the Conjugate Gradient Method Without the Agonizing
/// Pain", 1994, section B3. Sums are made in blocks of a fixed size and added in order, and rows of elements that share a node
/// never run at the same time, so the answer doesn't depend on the number of threads.
/// </summary>
internal sealed class StressRun
{
    /// <summary>How many numbers it keeps for each node and direction. See the fields.</summary>
    public const int Vectors = 4;

    private const int NodesInBlock = 4096;
    private const int FewElements = 4096; // Starting threads takes longer than the work.
    private const int MostRestarts = 5;

    private readonly ElementMesh _mesh;
    private readonly StressProblem _problem;
    private readonly SolverOptions _options;
    private readonly ParallelOptions _threads;
    private readonly double[] _stiffness;
    private readonly double[] _inverse = new double[9]; // 1 / the diagonal, for a node with that many elements around it.
    private readonly byte[] _held; // Bits 1, 2 and 4 for x, y and z.
    private readonly int[][] _rows; // Four groups. No two rows in a group share a node.
    private readonly double[] _sums;

    // Load less what the part pushes back with. At a held node that is minus the force of the support.
    private readonly double[] _residual;
    private readonly double[] _direction;
    private readonly double[] _product;
    private double _applied; // The squares of the applied forces, added up.

    public StressRun(StressProblem problem, ElementMesh mesh, BrickElement element, SolverOptions options, CancellationToken cancel)
    {
        (_problem, _mesh, _options) = (problem, mesh, options);
        _threads = new ParallelOptions
        {
            MaxDegreeOfParallelism = mesh.Elements < FewElements ? 1 : options.Threads ?? Environment.ProcessorCount,
        };
        var scale = problem.Material.YoungsModulusMPa * problem.Part.SizeMm;
        _stiffness = [.. element.Stiffness.Select(it => it * scale)];
        for (var around = 1; around <= 8; around++)
            _inverse[around] = 1 / (around * _stiffness[0]); // The diagonal of a cube is the same number 24 times.
        _held = new byte[mesh.Nodes];
        _rows = RowGroups(problem.Part, mesh);
        _sums = new double[(mesh.Nodes + NodesInBlock - 1) / NodesInBlock * 3];
        Movement = new double[mesh.Nodes * 3];
        _residual = new double[mesh.Nodes * 3];
        _direction = new double[mesh.Nodes * 3];
        _product = new double[mesh.Nodes * 3];
        foreach (var support in problem.Supports)
            Hold(support);
        Holding.Check(mesh, _held, cancel);
    }

    public double[] Movement { get; }

    public int Iterations { get; private set; }

    public double Unbalanced { get; private set; }

    public void Solve(IProgress<SolverProgress>? progress, CancellationToken cancel)
    {
        for (var restart = 0; ; restart++)
        {
            // Rounding adds up in the residual that is kept along the way, so it is worked out again from the movement.
            var state = FindResidual();
            var rounding = Rounding();
            Unbalanced = state.Unbalanced;
            // With no load but rounding, as when every support moves by the same amount, a share of the load means nothing.
            var isNothing = state.Size <= rounding && state.Load <= rounding * 1000;
            if (state.Size == 0 || isNothing || Unbalanced <= _options.Tolerance * 2
                || (state.Size <= rounding && Unbalanced <= Math.Max(_options.Tolerance, VoxelStressSolver.MostUnbalanced)))
                return;
            if (restart > MostRestarts)
                throw NotSolved(Invariant(
                    $"It got stuck with {Unbalanced:0.#E+0} of the load not balanced, and needs {_options.Tolerance:0.#E+0}. "));
            Descend(state, rounding, progress, cancel);
        }
    }

    /// <summary>What the supports push with.</summary>
    public Triple SupportForce()
    {
        var sum = new double[3];
        for (var node = 0; node < _held.Length; node++)
            for (var axis = 0; axis < 3; axis++)
                if ((_held[node] >> axis & 1) != 0)
                    sum[axis] -= _residual[node * 3 + axis];
        return new Triple(sum[0], sum[1], sum[2]);
    }

    private void Descend(State state, double rounding, IProgress<SolverProgress>? progress, CancellationToken cancel)
    {
        Array.Clear(_direction);
        var (turn, start) = (0.0, state.Unbalanced);
        while (true)
        {
            cancel.ThrowIfCancellationRequested();
            if (Iterations++ == _options.MostIterations)
                throw NotSolved(Invariant(
                    $"It was stopped after {_options.MostIterations:N0} steps, with {Unbalanced:0.#E+0} of the load not balanced. "));
            Turn(turn);
            Multiply(_direction, _product);
            var stiffness = Curvature();
            // Only rounding could do this, because every piece is held.
            if (!(stiffness > 0))
                throw NotSolved("Part of it hardly resists the load. ");
            var next = Step(state.Energy / stiffness);
            if (!double.IsFinite(next.Size) || !double.IsFinite(next.Energy))
                throw NotSolved("The numbers grew too large. ");
            Unbalanced = next.Unbalanced;
            var isDone = Unbalanced <= _options.Tolerance || next.Size <= rounding / 10;
            if (progress is not null && (Iterations % 20 == 0 || isDone))
                progress.Report(new SolverProgress(
                    Iterations, Unbalanced, isDone ? 1 : Math.Clamp(Math.Log(Unbalanced / start) / Math.Log(_options.Tolerance / start), 0, 1)));
            if (isDone)
                return;
            (turn, state) = (next.Energy / state.Energy, next);
        }
    }

    private static SolverException NotSolved(string why) => new(
        $"The simulation didn't reach an answer. {why}Check that the supports stop the part from sliding and turning, and that every loose piece is held.");

    private void Hold(NodeSupport support)
    {
        var node = Find(support.Node, "support");
        Span<double?> movement = [support.XMm, support.YMm, support.ZMm];
        for (var axis = 0; axis < 3; axis++)
        {
            if (movement[axis] is not { } moved)
                continue;
            var place = node * 3 + axis;
            if ((_held[node] >> axis & 1) != 0 && Movement[place] != moved)
                throw new SolverException(Invariant($"Two supports move the same place in different ways, at node {support.Node}."));
            if (!double.IsFinite(moved))
                throw new SolverException(Invariant($"A support has no usable movement, at node {support.Node}."));
            _held[node] |= (byte)(1 << axis);
            Movement[place] = moved;
        }
    }

    private int Find(Node node, string what)
    {
        var found = _mesh.Find(node);
        return found >= 0 ? found : throw new SolverException(Invariant($"A {what} is at node {node}, where the part has no solid voxel."));
    }

    private void AddForce(double[] sum, NodeForce force, double sign)
    {
        var node = Find(force.Node, "force");
        if (!double.IsFinite(force.XN + force.YN + force.ZN))
            throw new SolverException(Invariant($"A force isn't a usable number, at node {force.Node}."));
        sum[node * 3] += sign * force.XN;
        sum[node * 3 + 1] += sign * force.YN;
        sum[node * 3 + 2] += sign * force.ZN;
    }

    /// <summary>How far it is.</summary>
    /// <param name="Size">Of the forces that aren't balanced, on what is free to move.</param>
    /// <param name="Energy">Those forces times the same ones scaled by the diagonal.</param>
    /// <param name="Load">Of the forces that are applied and those of the supports.</param>
    private readonly record struct State(double Size, double Energy, double Load)
    {
        public double Unbalanced => Size == 0 ? 0 : Size / Load;
    }

    private State FindResidual()
    {
        Multiply(Movement, _product);
        Array.Clear(_residual);
        foreach (var force in _problem.Forces)
            AddForce(_residual, force, 1);
        _applied = _residual.Sum(it => it * it);
        var (size, energy, support) = InBlocks((from, to) =>
        {
            for (var i = from * 3; i < to * 3; i++)
                _residual[i] -= _product[i];
            return Squares(from, to);
        });
        return new State(Math.Sqrt(size), energy, Math.Sqrt(_applied + support));
    }

    private (double Free, double Scaled, double Held) Squares(int from, int to)
    {
        var (free, scaled, held) = (0.0, 0.0, 0.0);
        for (var node = from; node < to; node++)
        {
            var square = 0.0;
            for (var axis = 0; axis < 3; axis++)
            {
                var it = _residual[node * 3 + axis];
                if ((_held[node] >> axis & 1) != 0)
                    held += it * it;
                else
                    square += it * it;
            }
            free += square;
            scaled += square * _inverse[_mesh.Around[node]];
        }
        return (free, scaled, held);
    }

    /// <summary>
    /// What rounding can leave unbalanced. In a long, thin part the elements push on each other far harder than the load does,
    /// and those forces cancel only to the last digit that a number can hold.
    /// </summary>
    private double Rounding()
    {
        // Every number in a row adds its own rounding, not only the one on the diagonal.
        var row = _stiffness.Take(BrickElement.Size).Sum(Math.Abs);
        var (squares, _, _) = InBlocks((from, to) =>
        {
            var sum = 0.0;
            for (var node = from; node < to; node++)
            {
                var stiffness = _mesh.Around[node] * row;
                for (var i = node * 3; i < node * 3 + 3; i++)
                    sum += Movement[i] * stiffness * (Movement[i] * stiffness);
            }
            return (sum, 0, 0);
        });
        return Math.Sqrt(squares) * Math.Pow(2, -52);
    }

    /// <summary>direction = scaled residual + turn × direction, for what is free to move.</summary>
    private void Turn(double turn) => InBlocks((from, to) =>
    {
        for (var node = from; node < to; node++)
        {
            var inverse = _inverse[_mesh.Around[node]];
            for (var axis = 0; axis < 3; axis++)
            {
                var i = node * 3 + axis;
                if ((_held[node] >> axis & 1) == 0)
                    _direction[i] = _residual[i] * inverse + turn * _direction[i];
            }
        }
        return default;
    });

    private double Curvature() => InBlocks((from, to) =>
    {
        var sum = 0.0;
        for (var i = from * 3; i < to * 3; i++)
            sum += _direction[i] * _product[i];
        return (sum, 0, 0);
    }).Item1;

    private State Step(double step)
    {
        var (size, energy, support) = InBlocks((from, to) =>
        {
            for (var i = from * 3; i < to * 3; i++)
            {
                Movement[i] += step * _direction[i];
                _residual[i] -= step * _product[i];
            }
            return Squares(from, to);
        });
        return new State(Math.Sqrt(size), energy, Math.Sqrt(_applied + support));
    }

    private (double, double, double) InBlocks(Func<int, int, (double, double, double)> work)
    {
        var blocks = _sums.Length / 3;
        Parallel.For(0, blocks, _threads, block =>
            (_sums[block * 3], _sums[block * 3 + 1], _sums[block * 3 + 2]) =
                work(block * NodesInBlock, Math.Min(_mesh.Nodes, (block + 1) * NodesInBlock)));
        var (a, b, c) = (0.0, 0.0, 0.0);
        for (var block = 0; block < blocks; block++)
            (a, b, c) = (a + _sums[block * 3], b + _sums[block * 3 + 1], c + _sums[block * 3 + 2]);
        return (a, b, c);
    }

    private static int[][] RowGroups(VoxelGrid part, ElementMesh mesh)
    {
        var groups = new List<int>[] { [], [], [], [] };
        for (var row = 0; row < mesh.RowStarts.Length - 1; row++)
            if (mesh.RowStarts[row + 1] > mesh.RowStarts[row])
                groups[row % part.CountY % 2 + row / part.CountY % 2 * 2].Add(row);
        return [.. groups.Select(it => it.ToArray())];
    }

    /// <summary>product = stiffness of the part × movement, one element at a time.</summary>
    private void Multiply(double[] movement, double[] product)
    {
        Array.Clear(product);
        foreach (var group in _rows)
            Parallel.For(0, group.Length, _threads, i => MultiplyRow(group[i], movement, product));
    }

    private void MultiplyRow(int row, double[] movement, double[] product)
    {
        Span<double> corners = stackalloc double[BrickElement.Size];
        ref var stiffness = ref MemoryMarshal.GetArrayDataReference(_stiffness);
        for (var element = _mesh.RowStarts[row]; element < _mesh.RowStarts[row + 1]; element++)
        {
            var edges = _mesh.FirstNodes.AsSpan(element * ElementMesh.Edges, ElementMesh.Edges);
            for (var edge = 0; edge < edges.Length; edge++)
                movement.AsSpan(edges[edge] * 3, 6).CopyTo(corners[(edge * 6)..]);
            var (a, b, c) = (Vector256<double>.Zero, Vector256<double>.Zero, Vector256<double>.Zero);
            var (d, e, f) = (a, b, c);
            for (var i = 0; i < BrickElement.Size; i++)
            {
                // The matrix is symmetric, so its rows are its columns.
                var by = Vector256.Create(corners[i]);
                ref var column = ref Unsafe.Add(ref stiffness, i * BrickElement.Size);
                a = Vector256.FusedMultiplyAdd(by, Vector256.LoadUnsafe(ref column), a);
                b = Vector256.FusedMultiplyAdd(by, Vector256.LoadUnsafe(ref column, 4), b);
                c = Vector256.FusedMultiplyAdd(by, Vector256.LoadUnsafe(ref column, 8), c);
                d = Vector256.FusedMultiplyAdd(by, Vector256.LoadUnsafe(ref column, 12), d);
                e = Vector256.FusedMultiplyAdd(by, Vector256.LoadUnsafe(ref column, 16), e);
                f = Vector256.FusedMultiplyAdd(by, Vector256.LoadUnsafe(ref column, 20), f);
            }
            a.CopyTo(corners);
            b.CopyTo(corners[4..]);
            c.CopyTo(corners[8..]);
            d.CopyTo(corners[12..]);
            e.CopyTo(corners[16..]);
            f.CopyTo(corners[20..]);
            for (var edge = 0; edge < edges.Length; edge++)
            {
                var sum = product.AsSpan(edges[edge] * 3, 6);
                for (var i = 0; i < 6; i++)
                    sum[i] += corners[edge * 6 + i];
            }
        }
    }
}
