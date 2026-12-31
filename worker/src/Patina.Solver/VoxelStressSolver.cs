using System.Diagnostics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// Patina's own solver, on the processor. Every solid voxel is one brick, and all bricks are the same, so it stores the
/// stiffness of one brick and never the matrix of the whole part. It solves with conjugate gradients, helped by
/// <see cref="Multigrid"/> unless the part is small.
/// </summary>
public sealed class VoxelStressSolver : IStressSolver
{
    /// <summary>The most that may be left unbalanced, as a share of the load, where rounding allows no better.</summary>
    public const double MostUnbalanced = 1e-5;

    public string Name => "Patina voxel solver";

    /// <summary>Goes up when the same problem could give another answer.</summary>
    public string Version => "2";

    public SolverEstimate Estimate(StressProblem problem) => Plan(problem, new SolverOptions(), default).Size;

    private static (SolverEstimate Size, MultigridPlan? Multigrid) Plan(StressProblem problem, SolverOptions options, CancellationToken cancel)
    {
        var size = ElementMesh.Measure(problem.Part, StressRun.Numbers);
        if (options.MostGuesses == 0 || MultigridPlan.Make(problem, size.Nodes, cancel) is not { } plan)
            return (size, null);
        // Conjugate gradients keep the guess as well.
        var whole = size with { Bytes = size.Bytes + plan.Bytes + size.Nodes * 3L * sizeof(double) };
        // Slower is better than not at all.
        return whole.Bytes > options.MostBytes ? (size, null) : (whole, plan);
    }

    /// <summary>Throws <see cref="SolverException"/> if the elements can't stand for this material.</summary>
    internal static void Check(ElasticMaterial material)
    {
        var (modulus, ratio) = material;
        if (!(modulus > 0) || !double.IsFinite(modulus))
            throw new SolverException(Invariant($"Young's modulus is {modulus} MPa. It has to be above 0."));
        // At 0.5 a material can't be squeezed at all, which this kind of element can't represent.
        if (!(ratio is > -1 and < 0.5))
            throw new SolverException(Invariant($"Poisson's ratio is {ratio}. It has to be above -1 and below 0.5."));
    }

    public StressSolution Solve(
        StressProblem problem, SolverOptions? options = null, IProgress<SolverProgress>? progress = null,
        CancellationToken cancel = default)
    {
        options ??= new SolverOptions();
        Check(problem.Material);
        if (problem.Warming is { } warming)
        {
            if (!double.IsFinite(warming.ExpansionPerK) || !double.IsFinite(warming.StressFreeCelsius))
                throw new SolverException("The thermal expansion or the temperature without stress isn't a usable number.");
            // The nodes of both are counted in the same way, so a temperature is found by its node's number.
            if (!ReferenceEquals(warming.Temperatures.Part, problem.Part))
                throw new ArgumentException("The temperatures have to be of the same voxels.", nameof(problem));
        }

        var clock = Stopwatch.StartNew();
        var (size, plan) = Plan(problem, options, cancel);
        options.Check(size);
        cancel.ThrowIfCancellationRequested();
        var mesh = new ElementMesh(problem.Part, size, cancel);
        var element = new BrickElement(problem.Material.PoissonsRatio);
        var run = new StressRun(problem, mesh, element, plan, options, cancel);
        run.Solve(progress, cancel);
        return new StressSolution(problem, mesh, element, run.Answer)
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
}
