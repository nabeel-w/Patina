using System.Diagnostics;
using System.Numerics;

namespace Patina.Solver;

/// <summary>
/// How many times a load can grow before the part bends away sideways, from the stress that <see cref="VoxelStressSolver"/> found. It takes
/// the part as perfectly straight and the material as elastic, so a real part buckles earlier.
/// </summary>
public sealed class VoxelBucklingSolver
{
    public string Name => "Patina buckling solver";

    /// <summary>Goes up when the same problem could give another answer.</summary>
    public string Version => "1";

    public SolverEstimate Estimate(StressProblem problem) => Plan(problem, new SolverOptions(), default).Size;

    private static (SolverEstimate Size, MultigridPlan? Multigrid) Plan(StressProblem problem, SolverOptions options, CancellationToken cancel)
    {
        var (size, plan) = LowestShapes.Plan(problem.Part, problem.Material, problem.Supports, options, cancel);
        return (size with { Bytes = size.Bytes + (size.Elements * (long)BucklingRun.BytesPerElement) }, plan);
    }

    /// <summary>
    /// Throws <see cref="SolverException"/> if there is no answer to trust, and <see cref="OperationCanceledException"/> if it was
    /// cancelled.
    /// </summary>
    /// <param name="loaded">The answer of the stress solver for the same problem.</param>
    public BucklingSolution Solve(
        StressProblem problem, StressSolution loaded, SolverOptions? options = null, IProgress<SolverProgress>? progress = null, CancellationToken cancel = default)
    {
        options ??= new SolverOptions();
        VoxelStressSolver.Check(problem.Material);
        var clock = Stopwatch.StartNew();
        var (size, plan) = Plan(problem, options, cancel);
        options.Check(size);
        cancel.ThrowIfCancellationRequested();
        var run = new BucklingRun(problem, loaded, plan, options, cancel);
        run.Solve(progress, cancel);
        return new BucklingSolution(run.Times, run.MostMoving() * (float)problem.Part.SizeMm, size, run.Steps, run.Off, clock.Elapsed);
    }
}

/// <param name="Times">How many times the load can grow. Infinite if that is over 1,000 times, or if nothing is pressed.</param>
/// <param name="MostMovingMm">Where the part moves most as it gives way, from node (0, 0, 0).</param>
/// <param name="Off">How far the number can be off for not being solved exactly, as a share of it. Voxels add more.</param>
public sealed record BucklingSolution(double Times, Vector3 MostMovingMm, SolverEstimate Size, int Iterations, double Off, TimeSpan Time);
