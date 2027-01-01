using System.Diagnostics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// The heat that walls take from a steady flow through a piece that repeats, far enough along for each piece to be like the last
/// (<see cref="FlowHeatRun"/>). Nothing here decides a result.
/// </summary>
internal static class FlowHeat
{
    // In voxels per step: the method is for speeds well below its own speed of sound, 0.5.
    private const double MostSpeed = 0.1;

    // In voxels² per step. Slower spreading needs smaller voxels, and faster spreading moves a slanted wall.
    private const double LeastSpreading = 0.002, MostSpreading = 0.1;

    // How much the answer may still change from one part of the run to the next.
    private const double Settled = 1e-6;

    /// <param name="shape">From <see cref="FlowSolution.Velocities"/>.</param>
    /// <param name="pecletPerVoxel">The average speed along x in the open space, times the voxel size, divided by how fast heat spreads in the fluid.</param>
    /// <param name="acrossVoxels">The hydraulic diameter in voxels, which sets how long heat takes to spread across.</param>
    public static FlowHeatSolution Solve(
        FlowPiece piece, float[] shape, double pecletPerVoxel, double acrossVoxels, WallHeat wall, SolverOptions? options = null, CancellationToken cancel = default)
    {
        options ??= new SolverOptions(MostIterations: 400_000);
        if (!(pecletPerVoxel > 0) || !double.IsFinite(pecletPerVoxel))
            throw new SolverException(Invariant($"The flow carries heat {pecletPerVoxel} times as fast as it spreads. It has to be above 0."));
        var clock = Stopwatch.StartNew();
        var fastest = 0.0;
        for (var i = 0; i < shape.Length; i += 3)
            fastest = Math.Max(fastest, Math.Sqrt((shape[i] * shape[i]) + (shape[i + 1] * shape[i + 1]) + (shape[i + 2] * shape[i + 2])));
        var scale = Math.Min(MostSpeed / Math.Max(fastest, 1), MostSpreading * pecletPerVoxel);
        var spreading = scale / pecletPerVoxel;
        if (spreading < LeastSpreading)
            throw new SolverException("The flow carries heat too fast for these voxels to follow how it spreads. Use smaller voxels.", SolverTrouble.TooFast);
        var run = new FlowHeatRun(piece, shape, scale, spreading, wall, options.Threads, cancel);
        run.Start();

        // Heat spreads across in about this many steps, and the flow goes along the piece in the second.
        var across = acrossVoxels * acrossVoxels / spreading;
        var window = (int)Math.Clamp(Math.Max(across / 20, piece.CountX / scale / 4), 100, 20_000);
        var (steps, found) = (0, new List<double>());
        while (true)
        {
            for (var i = 0; i < window; i++)
            {
                if (i % 16 == 0)
                    cancel.ThrowIfCancellationRequested();
                run.Step();
            }
            steps += window;
            var (conductance, balance) = run.Measure();
            if (!double.IsFinite(conductance))
                throw new SolverException("The temperatures blew up. Use smaller voxels.", SolverTrouble.TooFast);
            found.Add(conductance);
            if (found.Count >= 4 && Enumerable.Range(1, 3).All(it => Math.Abs(found[^it] - found[^(it + 1)]) <= Settled * Math.Abs(found[^1])))
                return new(conductance * piece.SizeMm, Math.Log(run.Fall) / piece.LengthMm, balance, pecletPerVoxel * acrossVoxels, steps, clock.Elapsed);
            if (steps >= options.MostIterations)
                throw new SolverException(Invariant($"The temperatures didn't settle in {steps:N0} steps."), SolverTrouble.TooFast);
        }
    }

    /// <summary>
    /// The fluid comes in at x = 0 with the temperature 1, above the walls' 0, and leaves at the far end. For comparing with simulations
    /// that have an inlet; the checks use a piece that repeats.
    /// </summary>
    /// <param name="shape">For each open voxel, its speed along x, y and z as a share of the average speed along x in the open space.</param>
    internal static FlowEntrySolution Entry(
        FlowPiece piece, float[] shape, double pecletPerVoxel, double acrossVoxels, SolverOptions? options = null, CancellationToken cancel = default)
    {
        options ??= new SolverOptions(MostIterations: 1_000_000);
        var fastest = 0.0;
        for (var i = 0; i < shape.Length; i += 3)
            fastest = Math.Max(fastest, Math.Sqrt((shape[i] * shape[i]) + (shape[i + 1] * shape[i + 1]) + (shape[i + 2] * shape[i + 2])));
        var scale = Math.Min(MostSpeed / Math.Max(fastest, 1), MostSpreading * pecletPerVoxel);
        var spreading = scale / pecletPerVoxel;
        if (spreading < LeastSpreading)
            throw new SolverException("The flow carries heat too fast for these voxels to follow how it spreads. Use smaller voxels.", SolverTrouble.TooFast);
        var run = new FlowHeatRun(piece, shape, scale, spreading, WallHeat.SameTemperature, options.Threads, cancel, entry: true);
        run.Start();
        var across = acrossVoxels * acrossVoxels / spreading;
        var window = (int)Math.Clamp(Math.Max(across / 20, piece.CountX / scale / 4), 100, 20_000);
        var (steps, found) = (0, new List<double>());
        while (true)
        {
            for (var i = 0; i < window; i++)
            {
                if (i % 16 == 0)
                    cancel.ThrowIfCancellationRequested();
                run.Step();
            }
            steps += window;
            var (heat, mixed, balance) = run.Crossings();
            var taken = heat[0] - heat[^1];
            if (!double.IsFinite(taken))
                throw new SolverException("The temperatures blew up. Use smaller voxels.", SolverTrouble.TooFast);
            found.Add(taken);
            if (found.Count >= 4 && Enumerable.Range(1, 3).All(it => Math.Abs(found[^it] - found[^(it + 1)]) <= Settled * Math.Abs(found[^1])))
                return new(heat, mixed, balance, steps);
            if (steps >= options.MostIterations)
                throw new SolverException(Invariant($"The temperatures didn't settle in {steps:N0} steps."), SolverTrouble.TooFast);
        }
    }
}

/// <param name="Heat">The heat that crosses each boundary between slices across the flow, from the inlet to the outlet, divided by the fluid's conductivity, in voxels.</param>
/// <param name="Mixed">The mixed temperature at each of those boundaries, above the walls'.</param>
internal sealed record FlowEntrySolution(double[] Heat, double[] Mixed, double Balance, int Steps);

/// <summary>The heat that the walls of one piece take from the flow.</summary>
/// <param name="ConductanceMm">
/// The heat that the walls of one piece take for each degree between them and the mixed fluid, divided by the fluid's conductivity: the
/// heat transfer coefficient times the wall's area, divided by the conductivity.
/// </param>
/// <param name="FallPerMm">For <see cref="WallHeat.SameTemperature"/>, how quickly the temperature above the wall's falls: it is e^(−this × length). Otherwise 0.</param>
/// <param name="Balance">
/// How far the heat that the walls take is from what it should be, as a share: for <see cref="WallHeat.SameHeat"/> the heat that the fluid
/// gives, and for <see cref="WallHeat.SameTemperature"/> the heat that comes in through the ends of the piece.
/// </param>
/// <param name="Peclet">The average speed in the open space times the hydraulic diameter, divided by how fast heat spreads.</param>
public sealed record FlowHeatSolution(double ConductanceMm, double FallPerMm, double Balance, double Peclet, int Steps, TimeSpan Time)
{
    /// <summary>With the wall's area in one piece, and the hydraulic diameter.</summary>
    public double Nusselt(double wallMm2, double hydraulicDiameterMm) => ConductanceMm * hydraulicDiameterMm / wallMm2;
}
