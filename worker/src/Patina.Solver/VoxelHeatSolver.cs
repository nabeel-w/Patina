using System.Diagnostics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// Steady heat conduction in a part, on the same voxels and with the same method as <see cref="VoxelStressSolver"/>. It covers
/// no radiation, no air inside the part, and no change of the conductivity with temperature.
/// </summary>
public sealed class VoxelHeatSolver
{
    public string Name => "Patina voxel heat solver";

    /// <summary>Goes up when the same problem could give another answer.</summary>
    public string Version => "1";

    public SolverEstimate Estimate(VoxelGrid part) => ElementMesh.Measure(part, HeatRun.Numbers);

    /// <summary>
    /// Throws <see cref="SolverException"/> if there is no answer to trust, and <see cref="OperationCanceledException"/> if it
    /// was cancelled.
    /// </summary>
    public HeatSolution Solve(
        HeatProblem problem, SolverOptions? options = null, IProgress<SolverProgress>? progress = null,
        CancellationToken cancel = default)
    {
        options ??= new SolverOptions();
        if (!(problem.Conductivity > 0) || !double.IsFinite(problem.Conductivity))
            throw new SolverException(Invariant($"The thermal conductivity is {problem.Conductivity} W/(m K). It has to be above 0."));
        var clock = Stopwatch.StartNew();
        var size = Estimate(problem.Part);
        options.Check(size);
        cancel.ThrowIfCancellationRequested();
        var mesh = new ElementMesh(problem.Part, size, cancel);
        var run = new HeatRun(problem, mesh, options, cancel);
        run.Solve(progress, cancel);
        return new HeatSolution(problem, mesh, run)
        {
            Solver = Name,
            Version = Version,
            Size = size,
            Iterations = run.Iterations,
            Unbalanced = run.Unbalanced,
            FixedW = run.HeldWatts(),
            FluidW = run.FluidWatts(),
            Time = clock.Elapsed,
        };
    }
}

/// <summary>The answer of the heat solver. It keeps the temperatures and not the run, so that a stress run fits beside it.</summary>
public sealed class HeatSolution
{
    private readonly ElementMesh _mesh;
    private readonly double[] _celsius; // At each node.
    private readonly double _fluxScale;

    internal HeatSolution(HeatProblem problem, ElementMesh mesh, HeatRun run)
    {
        (Part, _mesh, _celsius) = (problem.Part, mesh, new double[mesh.Nodes]);
        for (var node = 0; node < _celsius.Length; node++)
            _celsius[node] = run.Celsius(node);
        _fluxScale = -problem.Conductivity / (problem.Part.SizeMm / 1000);
    }

    internal VoxelGrid Part { get; }

    public required string Solver { get; init; }

    public required string Version { get; init; }

    public required SolverEstimate Size { get; init; }

    public required int Iterations { get; init; }

    /// <summary>The heat that isn't balanced, as a share of the heat that goes in and out.</summary>
    public required double Unbalanced { get; init; }

    public required TimeSpan Time { get; init; }

    /// <summary>The heat that comes in where a temperature is given. Negative if more leaves there.</summary>
    public required double FixedW { get; init; }

    /// <summary>The heat that comes in from fluids. With <see cref="FixedW"/> and the given flows it should add up to 0.</summary>
    public required double FluidW { get; init; }

    public int Elements => _mesh.Elements;

    /// <summary>The voxel that an element was made from.</summary>
    public (int X, int Y, int Z) Voxel(int element) => _mesh.Voxel(element);

    /// <summary>The temperature of a node, or null if no solid voxel touches it.</summary>
    public double? Celsius(Node node)
    {
        var found = _mesh.Find(node);
        return found < 0 ? null : _celsius[found];
    }

    internal double Celsius(int node) => _celsius[node];

    /// <summary>How far the part is from a temperature, where that is most.</summary>
    public double FurthestFromK(double celsius) => _celsius.Max(it => Math.Abs(it - celsius));

    /// <summary>The heat that flows through the middle of an element, in W/m², in each direction.</summary>
    public Triple FluxWPerM2(int element)
    {
        var (x, y, z) = (0.0, 0.0, 0.0);
        for (var corner = 0; corner < 8; corner++)
        {
            var celsius = _celsius[_mesh.FirstNodes[element * ElementMesh.Edges + (corner >> 1)] + (corner & 1)];
            x += (corner & 1) == 0 ? -celsius : celsius;
            y += (corner >> 1 & 1) == 0 ? -celsius : celsius;
            z += corner >> 2 == 0 ? -celsius : celsius;
        }
        return new Triple(x / 4 * _fluxScale, y / 4 * _fluxScale, z / 4 * _fluxScale);
    }
}
