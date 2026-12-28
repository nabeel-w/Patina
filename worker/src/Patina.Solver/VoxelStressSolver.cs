using System.Diagnostics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// Patina's own solver, on the processor. Every solid voxel is one brick, and all bricks are the same, so it stores the
/// stiffness of one brick and never the matrix of the whole part. It solves with conjugate gradients, scaled by the diagonal.
/// </summary>
public sealed class VoxelStressSolver : IStressSolver
{
    /// <summary>The most that may be left unbalanced, as a share of the load, where rounding allows no better.</summary>
    public const double MostUnbalanced = 1e-5;

    public string Name => "Patina voxel solver";

    /// <summary>Goes up when the same problem could give another answer.</summary>
    public string Version => "1";

    public SolverEstimate Estimate(VoxelGrid part) => ElementMesh.Measure(part);

    public StressSolution Solve(
        StressProblem problem, SolverOptions? options = null, IProgress<SolverProgress>? progress = null,
        CancellationToken cancel = default)
    {
        options ??= new SolverOptions();
        if (!(options.Tolerance is > 0 and < 1) || options.MostIterations < 1 || options.Threads < 1)
            throw new ArgumentOutOfRangeException(nameof(options));
        var (modulus, ratio) = problem.Material;
        if (!(modulus > 0) || !double.IsFinite(modulus))
            throw new SolverException(Invariant($"Young's modulus is {modulus} MPa. It has to be above 0."));
        // At 0.5 a material can't be squeezed at all, which this kind of element can't represent.
        if (!(ratio is > -1 and < 0.5))
            throw new SolverException(Invariant($"Poisson's ratio is {ratio}. It has to be above -1 and below 0.5."));

        var clock = Stopwatch.StartNew();
        var size = Estimate(problem.Part);
        if (size.Elements == 0)
            throw new SolverException("The part has no solid voxels, so there is nothing to simulate.");
        if (size.Bytes > options.MostBytes)
            throw new SolverException(
                Invariant($"This needs about {Gigabytes(size.Bytes)} GB of memory for {size.Elements:N0} voxels, and {Gigabytes(options.MostBytes.Value)} GB is allowed. ") +
                "Use larger voxels, or allow more memory.");
        cancel.ThrowIfCancellationRequested();
        var mesh = new ElementMesh(problem.Part, size, cancel);
        var element = new BrickElement(ratio);
        var run = new StressRun(problem, mesh, element, options, cancel);
        run.Solve(progress, cancel);
        return new StressSolution(problem, mesh, element, run.Movement)
        {
            Solver = Name,
            Version = Version,
            Size = size,
            Iterations = run.Iterations,
            Unbalanced = run.Unbalanced,
            SupportForceN = run.SupportForce(),
            Time = clock.Elapsed,
        };
    }

    private static string Gigabytes(long bytes) => Invariant($"{bytes / 1e9:0.0##}");
}
