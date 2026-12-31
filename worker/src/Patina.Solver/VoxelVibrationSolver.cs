using System.Diagnostics;
using System.Numerics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// The lowest frequency at which a held part shakes by itself, on the same voxels and with the same stiffness as
/// <see cref="VoxelStressSolver"/>. Each voxel shares its mass over its corners.
/// </summary>
public sealed class VoxelVibrationSolver
{
    public string Name => "Patina vibration solver";

    /// <summary>Goes up when the same problem could give another answer.</summary>
    public string Version => "1";

    public SolverEstimate Estimate(VibrationProblem problem) => LowestShapes.Plan(problem.Part, problem.Material, problem.Supports, new SolverOptions(), default).Size;

    /// <summary>
    /// Throws <see cref="SolverException"/> if there is no answer to trust, and <see cref="OperationCanceledException"/> if it was
    /// cancelled.
    /// </summary>
    public VibrationSolution Solve(
        VibrationProblem problem, SolverOptions? options = null, IProgress<SolverProgress>? progress = null, CancellationToken cancel = default)
    {
        options ??= new SolverOptions();
        VoxelStressSolver.Check(problem.Material);
        if (!(problem.DensityKgPerMm3 > 0) || !double.IsFinite(problem.DensityKgPerMm3))
            throw new SolverException(Invariant($"The density is {problem.DensityKgPerMm3} kg/mm³. It has to be above 0."));
        if (problem.Carried.Any(it => !(it.Kg >= 0) || !double.IsFinite(it.Kg) || it.Follows.Any(follows => !follows.Share.All(double.IsFinite))))
            throw new SolverException("A carried mass isn't a usable number.");
        if (problem.Supports.Any(it => (it.XMm ?? 0) != 0 || (it.YMm ?? 0) != 0 || (it.ZMm ?? 0) != 0))
            throw new ArgumentException("A support has to hold its place still.", nameof(problem));
        var clock = Stopwatch.StartNew();
        var (size, plan) = LowestShapes.Plan(problem.Part, problem.Material, problem.Supports, options, cancel);
        options.Check(size);
        cancel.ThrowIfCancellationRequested();
        var mesh = new ElementMesh(problem.Part, size, cancel);
        var run = new VibrationRun(problem, mesh, plan, options, cancel);
        run.Solve(progress, cancel);
        var found = run.FrequenciesHz;
        return new VibrationSolution(found[0], run.MostMoving() * (float)problem.Part.SizeMm, size, run.Steps, run.Off, clock.Elapsed)
        {
            FrequenciesHz = found,
        };
    }
}

/// <param name="FrequencyHz">The lowest.</param>
/// <param name="MostMovingMm">Where the part moves most at that frequency, from node (0, 0, 0).</param>
/// <param name="Off">How far the frequency can be off for not being solved exactly, as a share of it. Voxels add more.</param>
public sealed record VibrationSolution(double FrequencyHz, Vector3 MostMovingMm, SolverEstimate Size, int Iterations, double Off, TimeSpan Time)
{
    /// <summary>The lowest few, from low to high. All but the first are rough.</summary>
    public IReadOnlyList<double> FrequenciesHz { get; init; } = [];
}
