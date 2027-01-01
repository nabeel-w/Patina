using System.Diagnostics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// The heat that walls take from a steady flow through a piece that repeats, far enough along for each piece to be like the last
/// (<see cref="FlowHeatRun"/>). Nothing here decides a result.
/// </summary>
public static class FlowHeat
{
    public const string Name = "Patina voxel heat solver";

    /// <summary>Goes up when the same problem could give another answer.</summary>
    public const string Version = "1";

    // In voxels per step: the method is for speeds well below its own speed of sound, 0.5.
    private const double MostSpeed = 0.1;

    // In voxels² per step. Slower spreading needs smaller voxels, and faster spreading moves a slanted wall.
    private const double LeastSpreading = 0.002, MostSpreading = 0.1;

    /// <summary>
    /// How much faster than it spreads over one voxel the fastest point of a flow may carry heat, for <see cref="Solve"/> to give an answer.
    /// It follows from the fastest speed and the slowest spreading that the method allows.
    /// </summary>
    public const double MostPecletPerVoxel = MostSpeed / LeastSpreading;

    /// <summary>The fastest speed in a shape from <see cref="FlowSolution.Velocities"/>, as a share of the average speed along x.</summary>
    public static double Fastest(float[] shape)
    {
        var fastest = 0.0;
        for (var i = 0; i < shape.Length; i += 3)
            fastest = Math.Max(fastest, Math.Sqrt((shape[i] * shape[i]) + (shape[i + 1] * shape[i + 1]) + (shape[i + 2] * shape[i + 2])));
        return fastest;
    }

    /// <summary>About how much memory <see cref="Solve"/> needs for a piece.</summary>
    public static long BytesFor(FlowPiece piece) => (4L * piece.CountX * piece.CountY * piece.CountZ) + (FlowHeatRun.BytesPerOpenVoxel * piece.OpenVoxels);

    // How much the answer may still change from one part of the run to the next.
    private const double Settled = 1e-6;

    /// <summary>
    /// How much the answer may still change from one part of the run to the next in a check, where the answer is also predicted from how
    /// the changes shrink. In built gyroid cores that landed within 0.3% of where the number settles, in a quarter of the steps or fewer
    /// (docs/simulation.md).
    /// </summary>
    public const double SettledInChecks = 1e-3;

    // The answer is predicted only while each change is a steady share of the one before, and moves it by no more than this.
    private const double MostShrink = 0.98, MostPredicted = 0.05;

    /// <summary>
    /// Where the answers settle, from the last three, if each change is about the same share of the one before (Aitken's extrapolation),
    /// or null.
    /// </summary>
    internal static double? Predicted(IReadOnlyList<double> found)
    {
        if (found.Count < 3)
            return null;
        var (before, last) = (found[^2] - found[^3], found[^1] - found[^2]);
        var shrink = last / before;
        if (!(shrink is > 0 and < MostShrink))
            return null;
        var added = last * shrink / (1 - shrink);
        return Math.Abs(added) <= MostPredicted * Math.Abs(found[^1]) ? found[^1] + added : null;
    }

    /// <param name="shape">From <see cref="FlowSolution.Velocities"/>.</param>
    /// <param name="pecletPerVoxel">The average speed along x in the open space, times the voxel size, divided by how fast heat spreads in the fluid.</param>
    /// <param name="acrossVoxels">The hydraulic diameter in voxels, which sets how long heat takes to spread across.</param>
    /// <param name="settled">How much the answer may still change, as a share, in each of three parts of the run in a row.</param>
    /// <param name="predict">
    /// Whether to stop when the answer that <see cref="Predicted"/> gives changes that little twice in a row, and give that one.
    /// </param>
    public static FlowHeatSolution Solve(
        FlowPiece piece, float[] shape, double pecletPerVoxel, double acrossVoxels, WallHeat wall, SolverOptions? options = null, CancellationToken cancel = default,
        double settled = Settled, bool predict = false)
    {
        options ??= new SolverOptions(MostIterations: 400_000);
        if (!(pecletPerVoxel > 0) || !double.IsFinite(pecletPerVoxel))
            throw new SolverException(Invariant($"The flow carries heat {pecletPerVoxel} times as fast as it spreads. It has to be above 0."));
        if (piece.OpenVoxels == 0)
            throw new SolverException("The piece has no open voxels, so no heat can flow through it.");
        if (!(settled is > 0 and < 1))
            throw new ArgumentOutOfRangeException(nameof(settled), "How much the answer may still change has to be between 0 and 1.");
        options.Check(new SolverEstimate(piece.OpenVoxels, piece.OpenVoxels, BytesFor(piece)));
        var clock = Stopwatch.StartNew();
        var fastest = Fastest(shape);
        var scale = Math.Min(MostSpeed / Math.Max(fastest, 1), MostSpreading * pecletPerVoxel);
        var spreading = scale / pecletPerVoxel;
        if (spreading < LeastSpreading)
            throw new SolverException("The flow carries heat too fast for these voxels to follow how it spreads. Use smaller voxels.", SolverTrouble.TooFast);
        var run = new FlowHeatRun(piece, shape, scale, spreading, wall, options.Threads, cancel);
        run.Start();

        // Heat spreads across in about this many steps, and the flow goes along the piece in the second.
        var across = acrossVoxels * acrossVoxels / spreading;
        var window = (int)Math.Clamp(Math.Max(across / 20, piece.CountX / scale / 4), 100, 20_000);
        var (steps, found, predicted) = (0, new List<double>(), new List<double?>());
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
            if (predict)
            {
                predicted.Add(Predicted(found));
                if (predicted.Count >= 3 && predicted[^3..].All(it => it is not null) && Enumerable.Range(1, 2).All(
                    it => Math.Abs(predicted[^it]!.Value - predicted[^(it + 1)]!.Value) <= settled * Math.Abs(predicted[^1]!.Value)))
                {
                    conductance = predicted[^1]!.Value;
                    return new(conductance * piece.SizeMm, Math.Log(run.Fall) / piece.LengthMm, balance, pecletPerVoxel * acrossVoxels, steps, clock.Elapsed);
                }
            }
            if (found.Count >= 4 && Enumerable.Range(1, 3).All(it => Math.Abs(found[^it] - found[^(it + 1)]) <= settled * Math.Abs(found[^1])))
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
        var fastest = Fastest(shape);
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
