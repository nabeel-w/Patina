using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>The movements of one part.</summary>
internal sealed class StressRun : ConjugateGradients
{
    /// <summary>How many numbers it keeps for each node.</summary>
    public const int Numbers = Vectors * 3;

    private readonly StressProblem _problem;
    private readonly double[] _stiffness;
    private readonly double _row;
    private readonly double[] _growthForce;

    public StressRun(
        StressProblem problem, ElementMesh mesh, BrickElement element, MultigridPlan? plan, SolverOptions options, CancellationToken cancel)
        : base(problem.Part, mesh, 3, options)
    {
        _problem = problem;
        var scale = problem.Material.YoungsModulusMPa * problem.Part.SizeMm;
        _stiffness = [.. element.Stiffness.Select(it => it * scale)];
        _row = _stiffness.Take(BrickElement.Size).Sum(Math.Abs);
        _growthForce = [.. element.GrowthForce.Select(it => it * scale * problem.Part.SizeMm)];
        foreach (var support in problem.Supports)
            Hold(support);
        Holding.Check(mesh, Held, cancel);
        if (plan is not null)
            Multigrid = new Multigrid(problem.Part, mesh, plan, _stiffness, Held, Threads, cancel);
    }

    protected override string LoadWord => "load";

    protected override string Advice => "Check that the supports stop the part from sliding and turning, and that every loose piece is held.";

    /// <summary>What the supports push with.</summary>
    public Triple SupportForce()
    {
        var sum = new double[3];
        for (var node = 0; node < Held.Length; node++)
            for (var axis = 0; axis < 3; axis++)
                if ((Held[node] >> axis & 1) != 0)
                    sum[axis] -= Residual[node * 3 + axis];
        return new Triple(sum[0], sum[1], sum[2]);
    }

    protected override double Inverse(int node) => 1 / (Mesh.Around[node] / (double)VoxelGrid.Full * _stiffness[0]); // The diagonal of a cube is the same number 24 times.

    protected override double RowSize(int node) => Mesh.Around[node] / (double)VoxelGrid.Full * _row;

    protected override void AddLoads(double[] sum)
    {
        foreach (var force in _problem.Forces)
        {
            var node = Find(force.Node, "force");
            if (!double.IsFinite(force.XN + force.YN + force.ZN))
                throw new SolverException(Invariant($"A force isn't a usable number, at node {force.Node}."));
            sum[node * 3] += force.XN;
            sum[node * 3 + 1] += force.YN;
            sum[node * 3 + 2] += force.ZN;
        }
        if (_problem.Warming is { } warming)
            AddGrowth(warming, sum);
    }

    /// <summary>How hard the elements push on their nodes because they want to grow. One after another, so that rounding is always the same.</summary>
    private void AddGrowth(Warming warming, double[] sum)
    {
        Span<double> growth = stackalloc double[BrickElement.Corners];
        for (var element = 0; element < Mesh.Elements; element++)
        {
            var edges = Mesh.FirstNodes.AsSpan(element * ElementMesh.Edges, ElementMesh.Edges);
            var share = Mesh.Fill[element] / (double)VoxelGrid.Full;
            for (var corner = 0; corner < growth.Length; corner++)
                growth[corner] = warming.Growth(edges[corner >> 1] + (corner & 1)) * share;
            for (var row = 0; row < BrickElement.Size; row++)
            {
                var push = 0.0;
                for (var corner = 0; corner < growth.Length; corner++)
                    push += _growthForce[row * BrickElement.Corners + corner] * growth[corner];
                sum[edges[row / 6] * 3 + row % 6] += push;
            }
        }
    }

    protected override void MultiplyRow(int row, double[] numbers, double[] product) => MultiplyRow(Mesh, _stiffness, row, numbers, product);

    /// <summary>Adds the stiffness of each element in a row, times the movements of its nodes.</summary>
    /// <param name="ofFull">The stiffness of a full voxel.</param>
    internal static void MultiplyRow(ElementMesh mesh, double[] ofFull, int row, double[] numbers, double[] product)
    {
        Span<double> corners = stackalloc double[BrickElement.Size];
        ref var stiffness = ref MemoryMarshal.GetArrayDataReference(ofFull);
        for (var element = mesh.RowStarts[row]; element < mesh.RowStarts[row + 1]; element++)
        {
            var edges = mesh.FirstNodes.AsSpan(element * ElementMesh.Edges, ElementMesh.Edges);
            for (var edge = 0; edge < edges.Length; edge++)
                numbers.AsSpan(edges[edge] * 3, 6).CopyTo(corners[(edge * 6)..]);
            var share = mesh.Fill[element] / (double)VoxelGrid.Full;
            var (a, b, c) = (Vector256<double>.Zero, Vector256<double>.Zero, Vector256<double>.Zero);
            var (d, e, f) = (a, b, c);
            for (var i = 0; i < BrickElement.Size; i++)
            {
                // The matrix is symmetric, so its rows are its columns.
                var by = Vector256.Create(corners[i] * share);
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

    private void Hold(NodeSupport support)
    {
        var node = Find(support.Node, "support");
        Span<double?> movement = [support.XMm, support.YMm, support.ZMm];
        for (var axis = 0; axis < 3; axis++)
        {
            if (movement[axis] is not { } moved)
                continue;
            var place = node * 3 + axis;
            if ((Held[node] >> axis & 1) != 0 && Answer[place] != moved)
                throw new SolverException(Invariant($"Two supports move the same place in different ways, at node {support.Node}."));
            if (!double.IsFinite(moved))
                throw new SolverException(Invariant($"A support has no usable movement, at node {support.Node}."));
            Held[node] |= (byte)(1 << axis);
            Answer[place] = moved;
        }
    }
}
