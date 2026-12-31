using Patina.Checks;
using Patina.Geometry;
using Patina.Solver;

namespace Patina.Worker;

/// <summary>
/// Solves the flow through one repeat of each lattice that a requirement asks about (#80), with voxels of two sizes. It stops at the
/// deadline, and then gives what it has. Nothing it finds may pass or fail (docs/decisions.md, row 61).
/// </summary>
/// <param name="mostBytes">Asked before each run, because the last one may still hold some.</param>
internal sealed class LatticeFlows(Func<long?> mostBytes, CancellationToken deadline)
{
    // How many voxels to have across the lattice's channels. For a gyroid that is about 40 in a cell, where it is within 2% (docs/simulation.md).
    private const double WantedAcross = 18, LeastAcross = 9;

    // A large one gets fewer, so that it stays within the memory and the time.
    private const long MostVoxels = 1_200_000;

    private const string Rough = "Patina couldn't simulate the flow in this lattice, so this is the formula for a pipe.";

    private static readonly VoxelFlowSolver Solver = new();

    private readonly Dictionary<string, (FlowSolution? Solved, string? Why)> _coarse = [];
    private readonly Dictionary<string, (FlowSolution? Solved, string? Why)> _fine = [];

    /// <summary>One fluid's flow, or a sentence that says why there is none. A fluid is only solved once, however often it is asked for.</summary>
    /// <param name="alsoFine">Whether to go on with the smaller voxels. Every fluid needs the larger ones first, or one could take all the time.</param>
    public (LatticeFlow? Solved, string? Why) Solve(FlowingFluids.FlowInLattice it, bool alsoFine = true)
    {
        if (it.Channels.Repeat is not { } repeat)
        {
            return (null, $"{Rough} " + it.Channels.NoRepeat switch
            {
                NoRepeat.NotOneWay => "The fluid doesn't go straight through it from the inlet to the outlet, as where it turns round and comes back.",
                NoRepeat.OutOfTime => "Looking for the part of it that repeats took too long. Use a larger voxel size.",
                _ => "It found no part of it that repeats at least twice along x, y or z, the way the fluid goes.",
            });
        }
        // Thirds, so that the larger voxels fit too.
        var along = 3 * (int)Math.Ceiling(WantedAcross * repeat.PeriodMm / it.Channels.HydraulicDiameterMm / 3);
        while (along > 3 && repeat.CountFor(along) > MostVoxels)
            along -= 3;
        if (along * it.Channels.HydraulicDiameterMm / repeat.PeriodMm < LeastAcross)
            return (null, $"{Rough} The lattice is too large for that: its channels would be fewer than {LeastAcross} voxels across.");

        var name = it.Channels.Fluid;
        if (!_coarse.TryGetValue(name, out var coarse))
            _coarse[name] = coarse = Run(along * 2 / 3);
        if (coarse.Solved is not { } first)
            return (null, $"{Rough} {coarse.Why}");
        if (alsoFine && !_fine.ContainsKey(name))
            _fine[name] = Run(along);
        var fine = _fine.GetValueOrDefault(name);
        return (fine.Solved is { } second
            ? Result(second, along, Math.Abs((first.PressurePaPerM / second.PressurePaPerM) - 1))
            : Result(first, along * 2 / 3, null) with { NotFiner = fine.Why }, null);

        (FlowSolution? Solved, string? Why) Run(int count)
        {
            try
            {
                deadline.ThrowIfCancellationRequested();
                var cut = repeat.Cut(count);
                var piece = new FlowPiece(cut.Along, cut.Wide, cut.High, cut.SizeMm, cut.Depths);
                var problem = new FlowProblem(piece, it.MassFlowKgPerS / it.Fluid.DensityKgPerM3, it.Fluid.DensityKgPerM3, it.Fluid.ViscosityPaS);
                return (Solver.Solve(problem, new SolverOptions(MostIterations: 200_000, MostBytes: mostBytes()), cancel: deadline), null);
            }
            catch (SolverException error)
            {
                // The voxels are chosen here, so advice about them wouldn't help.
                return (null, error.Trouble switch
                {
                    SolverTrouble.TooFast => "The flow is too fast for the simulation to follow. Try a slower flow, or more room for it.",
                    SolverTrouble.Memory => "There was too little memory left for it. Allow the build more.",
                    _ => error.Message,
                });
            }
            catch (OperationCanceledException) when (deadline.IsCancellationRequested)
            {
                return (null, "There was no time left for it. Give the check more time, or use fewer other checks.");
            }
        }

        LatticeFlow Result(FlowSolution found, int count, double? difference) => new(
            found.PressurePaPerM * repeat.CoveredMm / 1000, repeat.CoveredMm, repeat.PeriodMm, repeat.PeriodMm / count, repeat.PeriodMm / (along * 2 / 3), difference,
            found.IsSteady, found.IsExactAtWalls, found.Reynolds, $"{Solver.Name} {Solver.Version}");
    }
}
