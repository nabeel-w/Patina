using Patina.Checks;
using Patina.Geometry;
using Patina.Solver;

namespace Patina.Worker;

/// <summary>
/// Solves the flow through one repeat of each lattice that a requirement asks about (#80), with voxels of two sizes. It stops at the
/// deadline, and then gives what it has. Nothing it finds may pass or fail (docs/decisions.md, row 61).
/// </summary>
/// <param name="mostBytes">Asked before each run, because the last one may still hold some.</param>
/// <param name="mostVoxels">For the tests, in place of <see cref="MostVoxels"/>.</param>
internal sealed class LatticeFlows(Func<long?> mostBytes, CancellationToken deadline, long mostVoxels = LatticeFlows.MostVoxels)
{
    // How many voxels to have across the lattice's channels. For a gyroid that is about 40 in a cell, where it is within 2% (docs/simulation.md).
    private const double WantedAcross = 18, LeastAcross = 9;

    // A large one gets fewer, so that it stays within the memory and the time.
    internal const long MostVoxels = 1_200_000;

    private const string Rough = "Patina couldn't simulate the flow in this lattice, so this is the formula for a pipe.";

    private const string RoughHeat = "Patina couldn't simulate the heat in this lattice, so this is the formula for a pipe.";

    private static readonly VoxelFlowSolver Solver = new();

    /// <summary>A solved flow with the speeds that carry heat, and how many voxels it had along one repeat. It holds no run.</summary>
    private sealed record Solved(FlowSolution Solution, FlowPiece Piece, float[] Velocities, int Along);

    private readonly Dictionary<string, (Solved? Solved, string? Why)> _coarse = [];
    private readonly Dictionary<string, (Solved? Solved, string? Why)> _fine = [];
    private readonly Dictionary<string, (SimulatedFilm? Film, string? Why)> _heat = [];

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
        while (along > 3 && repeat.CountFor(along) > mostVoxels)
            along -= 3;
        if (along * it.Channels.HydraulicDiameterMm / repeat.PeriodMm < LeastAcross)
            return (null, $"{Rough} The lattice is too large for that: its channels would be fewer than {LeastAcross} voxels across.");

        var name = it.Channels.Fluid;
        if (!_coarse.TryGetValue(name, out var coarse))
            _coarse[name] = coarse = Run(repeat, it, along * 2 / 3);
        if (coarse.Solved is not { } first)
            return (null, $"{Rough} {coarse.Why}");
        if (alsoFine && !_fine.ContainsKey(name))
            _fine[name] = Run(repeat, it, along);
        var fine = _fine.GetValueOrDefault(name);
        return (fine.Solved is { } second
            ? Result(second.Solution, along, Math.Abs((first.Solution.PressurePaPerM / second.Solution.PressurePaPerM) - 1))
            : Result(first.Solution, along * 2 / 3, null) with { NotFiner = fine.Why }, null);

        LatticeFlow Result(FlowSolution found, int count, double? difference) => new(
            found.PressurePaPerM * repeat.CoveredMm / 1000, repeat.CoveredMm, repeat.PeriodMm, repeat.PeriodMm / count, repeat.PeriodMm / (along * 2 / 3), difference,
            found.IsSteady, found.IsExactAtWalls, found.Reynolds, $"{Solver.Name} {Solver.Version}");
    }

    /// <summary>
    /// The Nusselt number of one fluid in its lattice, from the temperature that its solved flow carries through the same repeat, with all
    /// of the walls at one temperature (docs/decisions.md, row 68), or a sentence that says why there is none. It uses the flow with the
    /// smaller voxels, or solves the flow again with yet smaller ones if the heat needs them and the memory allows. A fluid is only solved
    /// once.
    /// </summary>
    public (SimulatedFilm? Film, string? Why) Heat(FlowingFluids.FlowInLattice it)
    {
        var name = it.Channels.Fluid;
        if (_heat.TryGetValue(name, out var known))
            return known;
        return _heat[name] = Film();

        (SimulatedFilm?, string?) Film()
        {
            var (flow, why) = Solve(it);
            if (flow is null)
                return (null, why!.Replace(Rough, RoughHeat, StringComparison.Ordinal));
            var repeat = it.Channels.Repeat!;
            // The larger voxels have too few across the channels for the limits of the heat (docs/decisions.md, row 68).
            if (_fine.GetValueOrDefault(name) is not { Solved: { } solved })
                return (null, $"{RoughHeat} The flow with the smaller voxels that the heat needs couldn't be solved. {_fine.GetValueOrDefault(name).Why}".TrimEnd());
            var prandtl = it.Fluid.Prandtl;
            // How much faster the fastest point carries heat than it spreads over one voxel: that falls as the voxels get smaller.
            var carried = FlowHeat.Fastest(solved.Velocities) * solved.Solution.Reynolds * prandtl / solved.Solution.AcrossVoxels;
            if (carried > FlowHeat.MostPecletPerVoxel)
            {
                var along = (int)Math.Ceiling(solved.Along * carried / (0.95 * FlowHeat.MostPecletPerVoxel));
                if (repeat.CountFor(along) > mostVoxels)
                {
                    return (null, $"{RoughHeat} The flow carries heat too fast for the voxels that fit: the fastest point would need about " +
                        $"{Math.Ceiling(solved.Solution.AcrossVoxels * along / solved.Along)} voxels across the channels, and there is room for fewer.");
                }
                var finer = Run(repeat, it, along);
                if (finer.Solved is not { } again)
                    return (null, $"{RoughHeat} Solving the flow again with the smaller voxels that the heat needs failed. {finer.Why}");
                solved = again;
                if (FlowHeat.Fastest(solved.Velocities) * solved.Solution.Reynolds * prandtl / solved.Solution.AcrossVoxels > FlowHeat.MostPecletPerVoxel)
                    return (null, $"{RoughHeat} The flow carries heat too fast for the voxels that fit, even after solving it again with smaller ones.");
            }
            try
            {
                deadline.ThrowIfCancellationRequested();
                var (found, piece) = (solved.Solution, solved.Piece);
                var heat = FlowHeat.Solve(
                    piece, solved.Velocities, found.Reynolds * prandtl / found.AcrossVoxels, found.AcrossVoxels, WallHeat.SameTemperature,
                    new SolverOptions(MostIterations: 400_000, MostBytes: mostBytes()), deadline, FlowHeat.SettledInChecks, predict: true);
                // 4 × volume ÷ surface, so this is the surface of the piece that the heat goes through.
                var wallMm2 = 4 * piece.OpenVoxels * piece.SizeMm * piece.SizeMm / found.AcrossVoxels;
                var nusselt = heat.Nusselt(wallMm2, it.Channels.HydraulicDiameterMm);
                if (!(nusselt > 0) || !double.IsFinite(nusselt))
                    return (null, $"{RoughHeat} The simulation gave no Nusselt number above zero.");
                return (new SimulatedFilm(
                    nusselt, found.Reynolds, heat.Peclet, piece.SizeMm, found.IsSteady, found.IsExactAtWalls,
                    $"{Solver.Name} {Solver.Version} and {FlowHeat.Name} {FlowHeat.Version}", heat.Balance), null);
            }
            catch (SolverException error)
            {
                return (null, $"{RoughHeat} " + error.Trouble switch
                {
                    // The voxels are chosen here, so advice about them wouldn't help.
                    SolverTrouble.TooFast => error.Message.Replace(" Use smaller voxels.", "", StringComparison.Ordinal),
                    SolverTrouble.Memory => "There was too little memory left for it. Allow the build more.",
                    _ => error.Message,
                });
            }
            catch (OperationCanceledException) when (deadline.IsCancellationRequested)
            {
                return (null, $"{RoughHeat} There was no time left for it. Give the check more time, or use fewer other checks.");
            }
        }
    }

    private (Solved? Solved, string? Why) Run(LatticeRepeat repeat, FlowingFluids.FlowInLattice it, int count)
    {
        try
        {
            deadline.ThrowIfCancellationRequested();
            var cut = repeat.Cut(count);
            var piece = new FlowPiece(cut.Along, cut.Wide, cut.High, cut.SizeMm, cut.Depths);
            var problem = new FlowProblem(piece, it.MassFlowKgPerS / it.Fluid.DensityKgPerM3, it.Fluid.DensityKgPerM3, it.Fluid.ViscosityPaS);
            var found = Solver.Solve(problem, new SolverOptions(MostIterations: 200_000, MostBytes: mostBytes()), cancel: deadline);
            // The speeds are kept and the run isn't, so that the next one has its memory.
            return (new(found.WithoutRun(), piece, found.Velocities!(), count), null);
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
}
