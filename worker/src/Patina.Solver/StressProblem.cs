using static System.FormattableString;

namespace Patina.Solver;

/// <summary>What a stress solver is given. Lengths are in mm, forces in N and stresses in MPa.</summary>
/// <param name="Supports">Nodes that can't move freely. A direction may be given once for each node.</param>
/// <param name="Forces">Forces on nodes. Several on one node are added up.</param>
public sealed record StressProblem(
    VoxelGrid Part, ElasticMaterial Material, IReadOnlyList<NodeSupport> Supports, IReadOnlyList<NodeForce> Forces)
{
    /// <summary>What the part's temperatures do, or null if it is as warm everywhere as when it has no stress.</summary>
    public Warming? Warming { get; init; }
}

/// <summary>A part that is warmer or colder than when it has no stress, and wants to grow or shrink.</summary>
/// <param name="Temperatures">Of the same voxels as the stress.</param>
/// <param name="ExpansionPerK">How much longer the material gets for each kelvin, as a share. The same in every direction and at every temperature.</param>
/// <param name="StressFreeCelsius">Where nothing pushes or pulls, even if the part is held.</param>
public sealed record Warming(HeatSolution Temperatures, double ExpansionPerK, double StressFreeCelsius)
{
    /// <summary>How much longer it would get at a node if it were free, as a share.</summary>
    internal double Growth(int node) => ExpansionPerK * (Temperatures.Celsius(node) - StressFreeCelsius);
}

/// <summary>A material that behaves the same in every direction, and springs back when it is unloaded.</summary>
public sealed record ElasticMaterial(double YoungsModulusMPa, double PoissonsRatio);

/// <summary>The number of a node in each direction. See <see cref="VoxelGrid"/>.</summary>
public readonly record struct Node(int X, int Y, int Z)
{
    public override string ToString() => $"({X}, {Y}, {Z})";
}

/// <summary>Holds a node in some directions. Null leaves it free, 0 holds it still, and another value moves it that far.</summary>
public readonly record struct NodeSupport(Node Node, double? XMm, double? YMm, double? ZMm);

public readonly record struct NodeForce(Node Node, double XN, double YN, double ZN);

/// <param name="Tolerance">
/// It stops when the forces that aren't balanced yet are this share of the load, counting what the supports push back with. In
/// long, thin parts rounding alone leaves more, and up to <see cref="VoxelStressSolver.MostUnbalanced"/> is then accepted. This
/// isn't the error of the stress, which mostly comes from the voxels.
/// </param>
/// <param name="MostIterations">It gives up after this many.</param>
/// <param name="MostBytes">It doesn't start if it would need more memory than this. Null sets no limit.</param>
/// <param name="Threads">Null uses every processor. The answer is the same for any number.</param>
public sealed record SolverOptions(
    double Tolerance = 1e-8, int MostIterations = 50_000, long? MostBytes = null, int? Threads = null)
{
    /// <summary>
    /// After this many steps it stops using <see cref="Multigrid"/>, which normally needs far fewer, and goes on without it. 0 never uses it.
    /// </summary>
    internal int MostGuesses { get; init; } = 2_000;

    /// <summary>What to do if it needs more memory than <see cref="MostBytes"/>. Whoever chose the voxels knows what helps.</summary>
    public string MemoryAdvice { get; init; } = "Use larger voxels, or allow more memory.";

    /// <summary>Whether a run of this size may start.</summary>
    internal void Check(SolverEstimate size)
    {
        if (!(Tolerance is > 0 and < 1) || MostIterations < 1 || Threads < 1)
            throw new ArgumentOutOfRangeException(null, "The solver's options can't be used.");
        if (size.Elements == 0)
            throw new SolverException("The part has no solid voxels, so there is nothing to simulate.");
        if (size.Bytes > MostBytes)
            throw new SolverException(
                Invariant($"This needs about {size.Bytes / 1e9:0.0##} GB of memory for {size.Elements:N0} voxels, and {MostBytes / 1e9:0.0##} GB is allowed. ") +
                MemoryAdvice, SolverTrouble.Memory);
    }
}

/// <summary>How far a run is.</summary>
/// <param name="Share">From 0 to 1. A rough guess, because the last steps can be slower or faster than the first.</param>
public readonly record struct SolverProgress(int Iteration, double Unbalanced, double Share);

/// <summary>What a run would need. The memory leaves out the <see cref="VoxelGrid"/>, which exists already.</summary>
public sealed record SolverEstimate(int Elements, int Nodes, long Bytes);

/// <summary>A stress solver. Another one can take its place without changes to what uses it.</summary>
public interface IStressSolver
{
    string Name { get; }

    string Version { get; }

    /// <summary>Counts the elements and the memory. Takes far less time and memory than a run.</summary>
    SolverEstimate Estimate(StressProblem problem);

    /// <summary>
    /// Throws <see cref="SolverException"/> if there is no answer to trust, and <see cref="OperationCanceledException"/> if it
    /// was cancelled.
    /// </summary>
    StressSolution Solve(
        StressProblem problem, SolverOptions? options = null, IProgress<SolverProgress>? progress = null,
        CancellationToken cancel = default);
}

/// <summary>The solver has no answer. This says nothing about the design. The message is written for the user.</summary>
public sealed class SolverException(string message, SolverTrouble trouble = SolverTrouble.Other) : Exception(message)
{
    /// <summary>For code that chose the voxels itself, so that the message's advice about them doesn't help its user.</summary>
    public SolverTrouble Trouble => trouble;
}

public enum SolverTrouble
{
    Other,

    /// <summary>A flow that can't be followed in voxels of this size, or doesn't settle in the steps allowed.</summary>
    TooFast,
    Memory,
}
