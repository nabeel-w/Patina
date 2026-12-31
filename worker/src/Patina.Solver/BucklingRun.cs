using System.Runtime.Intrinsics;

namespace Patina.Solver;

/// <summary>
/// How many times a load can grow before the part bends away sideways. The stress of the load makes the part softer where it is pressed
/// and stiffer where it is pulled, by G. With the load λ times as large the part has the stiffness K + λG, and it gives way when that has a
/// shape that nothing holds back. So S is G, and each value is -1 / λ. See Cook, Malkus, Plesha and Witt, "Concepts and Applications of
/// Finite Element Analysis", 4th edition, 2002, chapter 18.
/// </summary>
internal sealed class BucklingRun : LowestShapes
{
    /// <summary>How many times the load has to grow is only looked for up to here.</summary>
    public const double MostTimes = 1000;

    /// <summary>What it keeps for each element.</summary>
    public const int BytesPerElement = 6 * sizeof(float);

    private const int Corners = BrickElement.Corners;

    // For xx, yy, zz, xy, yz and zx: 8 × 8 numbers, the slopes of two corners' shapes along those directions, over a cube of side 1.
    private static readonly double[] Slopes = MakeSlopes();

    private readonly float[] _stress; // Six for each element, in MPa × mm, × how full it is.

    public BucklingRun(StressProblem problem, StressSolution loaded, MultigridPlan? plan, SolverOptions options, CancellationToken cancel)
        : base(problem.Part, problem.Material, problem.Supports, loaded.Mesh, plan, options, cancel)
    {
        _stress = new float[Mesh.Elements * 6];
        Parallel.For(0, (Mesh.Elements + 4095) / 4096, Threads, block =>
        {
            for (var element = block * 4096; element < Math.Min(Mesh.Elements, (block + 1) * 4096); element++)
            {
                var it = loaded.StressMPa(element);
                var scale = Mesh.Fill[element] / (double)VoxelGrid.Full * problem.Part.SizeMm;
                ReadOnlySpan<double> all = [it.XX, it.YY, it.ZZ, it.XY, it.YZ, it.ZX];
                for (var i = 0; i < all.Length; i++)
                    _stress[element * 6 + i] = (float)(all[i] * scale);
            }
        });
    }

    /// <summary>Infinite if it is over <see cref="MostTimes"/>, or if nothing is pressed.</summary>
    public double Times => Values[0] < -1 / MostTimes ? -1 / Values[0] : double.PositiveInfinity;

    protected override double Nothing => 1 / MostTimes;

    protected override string Sought => "the load at which the part buckles";

    protected override void Pull(double[] shape, double[] into)
    {
        Array.Clear(into);
        foreach (var group in Rows)
            Parallel.For(0, group.Length, Threads, i => PullRow(group[i], shape, into));
    }

    private void PullRow(int row, double[] shape, double[] into)
    {
        Span<double> matrix = stackalloc double[Corners * Corners];
        Span<int> nodes = stackalloc int[Corners];
        for (var element = Mesh.RowStarts[row]; element < Mesh.RowStarts[row + 1]; element++)
        {
            matrix.Clear();
            for (var part = 0; part < 6; part++)
            {
                var by = Vector256.Create((double)_stress[element * 6 + part]);
                for (var i = 0; i < matrix.Length; i += 4)
                    Vector256.FusedMultiplyAdd(by, Vector256.Create<double>(Slopes.AsSpan(part * Corners * Corners + i, 4)), Vector256.Create<double>(matrix.Slice(i, 4)))
                        .CopyTo(matrix[i..]);
            }
            for (var corner = 0; corner < Corners; corner++)
                nodes[corner] = (Mesh.FirstNodes[element * ElementMesh.Edges + (corner >> 1)] + (corner & 1)) * 3;
            for (var a = 0; a < Corners; a++)
            {
                var (x, y, z) = (0.0, 0.0, 0.0);
                for (var b = 0; b < Corners; b++)
                {
                    var it = matrix[a * Corners + b];
                    (x, y, z) = (x + (it * shape[nodes[b]]), y + (it * shape[nodes[b] + 1]), z + (it * shape[nodes[b] + 2]));
                }
                into[nodes[a]] += x;
                into[nodes[a] + 1] += y;
                into[nodes[a] + 2] += z;
            }
        }
    }

    private static double[] MakeSlopes()
    {
        // Along one direction a corner's shape goes from 1 to 0. Over a side of 1: both as they are, one of them as a slope, and both as slopes.
        static double Plain(int a, int b) => a == b ? 1.0 / 3 : 1.0 / 6;
        static double One(int a) => a == 0 ? -0.5 : 0.5;
        static double Both(int a, int b) => a == b ? 1 : -1;
        (int, int)[] directions = [(0, 0), (1, 1), (2, 2), (0, 1), (1, 2), (2, 0)];
        double Together(int first, int second, int a, int b)
        {
            var product = 1.0;
            for (var axis = 0; axis < 3; axis++)
            {
                var (i, j) = (a >> axis & 1, b >> axis & 1);
                product *= axis == first && axis == second ? Both(i, j) : axis == first ? One(i) : axis == second ? One(j) : Plain(i, j);
            }
            return product;
        }
        var slopes = new double[6 * Corners * Corners];
        foreach (var (part, (first, second)) in directions.Index())
            for (var a = 0; a < Corners; a++)
                for (var b = 0; b < Corners; b++)
                    slopes[(part * Corners + a) * Corners + b] = first == second
                        ? Together(first, second, a, b) : Together(first, second, a, b) + Together(second, first, a, b);
        return slopes;
    }
}
