using System.Diagnostics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// The flow of a liquid or a slow gas through a piece that repeats, with inertia. It uses the lattice Boltzmann method: in each voxel,
/// 19 numbers say how much fluid goes to each neighbour, and they meet and move on in small steps of time. Krüger and others, The Lattice
/// Boltzmann Method, 2017, describe it: two relaxation times (section 10.7), walls that send back what reaches them (5.3.3), with where they
/// lie between two voxels (Bouzidi and others, 2001), and a force
/// that drives the flow (6.3). It stops once both that force and the speeds have settled, because a flow can change its pattern while the
/// force stays the same (#282). A flow that never settles is averaged over time. It has no model for turbulence, so it says so if there
/// are too few voxels for the speed.
/// </summary>
public sealed class VoxelFlowSolver
{
    /// <summary>The number that keeps the wall of a straight channel exactly between two voxels (Ginzburg and d'Humières, 2003).</summary>
    internal const double Magic = 3.0 / 16;

    /// <summary>The average speed in the open space, in voxels per step. The method is for flows much slower than its own speed of sound, 0.58.</summary>
    internal const double Speed = 0.03;

    /// <summary>With more, a wall would no longer be where it is.</summary>
    private const double MostViscosity = 1.0 / 6;

    // Above this, in voxels per step, the numbers mean nothing any more.
    private const double MostSpeed = 0.4;

    // How far the pressure may still be from where it settles, and how much two halves of the time may differ if it goes on changing.
    private const double Settled = 0.001, SettledOnAverage = 0.02;
    private const int LeastWindows = 24;

    // How much the speeds may still change, as a share of their size (proposed in docs/decisions.md, #282). Each part is compared with the one before,
    // so this too is divided by how many parts friction needs. A change of pattern starts small and grows, so growing changes aren't settled
    // either, unless they are much smaller than this.
    private const double SpeedsSettled = 0.01;

    // Changes of the speeds that shrink by this much over three parts mean that the flow is still settling, so it isn't averaged yet. After
    // twice the parts that averaging needs, it is averaged anyway, so that a flow that never settles still gets an answer.
    private const double Shrinking = 0.8;

    public string Name => "Patina voxel flow solver";

    /// <summary>Goes up when the same problem could give another answer.</summary>
    public string Version => "2";

    public SolverEstimate Estimate(FlowPiece piece)
    {
        return new SolverEstimate(piece.OpenVoxels, piece.OpenVoxels, FlowRun.BytesFor(piece));
    }

    /// <summary>
    /// Throws <see cref="SolverException"/> if there is no answer to trust, and <see cref="OperationCanceledException"/> if it was
    /// cancelled.
    /// </summary>
    public FlowSolution Solve(FlowProblem problem, SolverOptions? options = null, IProgress<SolverProgress>? progress = null, CancellationToken cancel = default)
    {
        options ??= new SolverOptions(MostIterations: 200_000);
        foreach (var (value, what) in new[] { (problem.FlowM3PerS, "flow"), (problem.DensityKgPerM3, "density"), (problem.ViscosityPaS, "viscosity") })
            if (!(value > 0) || !double.IsFinite(value))
                throw new SolverException(Invariant($"The {what} of the fluid is {value}. It has to be above 0."));
        var clock = Stopwatch.StartNew();
        var piece = problem.Piece;
        var size = Estimate(piece);
        if (size.Elements == 0)
            throw new SolverException("The piece has no open voxels, so nothing can flow through it.");
        options.Check(size);
        var run = new FlowRun(piece, problem.IsCreeping, options.Threads, cancel);

        // The same Reynolds number in voxels and steps as in millimetres and seconds.
        var side = piece.SizeMm / 1000;
        var viscosity = problem.ViscosityPaS / problem.DensityKgPerM3;
        var across = piece.HasLid ? piece.CountX : run.HydraulicDiameter;
        var speed = problem.FlowM3PerS / (piece.HasLid ? piece.CountY * piece.CountZ * side * side : piece.OpenVoxels / (double)piece.CountX * side * side);
        var reynolds = speed * across * side / viscosity;
        var (own, thick) = (Speed, Speed * across / reynolds);
        if (problem.IsCreeping || thick > MostViscosity)
            (own, thick) = (problem.IsCreeping ? Speed : MostViscosity * reynolds / across, MostViscosity);

        // Friction evens out the speeds in about this many steps.
        var slow = across * across / (20 * thick);
        // The parts of a run that are compared. Long enough for the fluid to go through once, if friction doesn't act sooner.
        var window = (int)Math.Clamp(Math.Max(Math.Min(piece.CountX / own, slow), slow / 8), 200, 50_000);
        // What still changes from one part to the next is only a share of what is missing.
        var settled = Settled / Math.Max(1, slow / window);
        var speedsSettled = SpeedsSettled / Math.Max(1, slow / window);
        var speeds = (new float[3 * run.Open], new float[3 * run.Open]);
        var (steps, care) = (0, 0);
        (double Force, bool IsSteady, double Swing)? found = null;
        for (; found is null && care < FlowRun.Care.Length; care++)
        {
            run.Start(own, thick, care);
            found = Settle(run, window, settled, speedsSettled, speeds, options.MostIterations, ref steps, progress, cancel);
        }
        if (found is not { } it || (!piece.HasLid && !(it.Force > 0)))
            throw new SolverException("The flow is too fast for these voxels. Use smaller voxels.", SolverTrouble.TooFast);

        // Pressure for each metre, from steps and voxels back to seconds and metres.
        var scale = problem.DensityKgPerM3 * viscosity * viscosity / (thick * thick * side * side * side);
        if (problem.IsCreeping)
            scale *= reynolds * thick / (across * own);
        return new FlowSolution(it.Force * scale, it.IsSteady, it.Swing, care == 1, reynolds, across, piece.OpenVoxels / (double)piece.Depths.Length, size, steps, clock.Elapsed)
        {
            Speed = (x, y, z) => run.SpeedAt(x, y, z) / own,
            Velocities = () => run.Velocities(own),
        };
    }

    /// <summary>The force that drives the flow once it has settled, or null if the numbers blew up.</summary>
    /// <param name="speeds">Room for the speeds at the end of this part and of the one before.</param>
    private static (double Force, bool IsSteady, double Swing)? Settle(
        FlowRun run, int window, double settled, double speedsSettled, (float[] Now, float[] Before) speeds, int mostSteps, ref int steps,
        IProgress<SolverProgress>? progress, CancellationToken cancel)
    {
        var means = new List<double>();
        var changes = new List<double>();
        while (true)
        {
            var sum = 0.0;
            for (var i = 0; i < window; i++)
            {
                // Some of what the numbers hold swings back and forth at every step. The speeds of the last two steps together leave it out.
                if (i == window - 1)
                {
                    Array.Clear(speeds.Now);
                    run.AddVelocities(speeds.Now, 0.5);
                }
                if (i % 16 == 0)
                {
                    cancel.ThrowIfCancellationRequested();
                    if (run.MostSpeed > MostSpeed)
                        return null;
                }
                sum += run.Step();
                steps++;
            }
            means.Add(sum / window);
            if (!double.IsFinite(means[^1]))
                return null;
            run.AddVelocities(speeds.Now, 0.5);
            if (means.Count > 1)
                changes.Add(Change(speeds.Now, speeds.Before));
            speeds = (speeds.Before, speeds.Now);
            if (means.Count >= 4 && Enumerable.Range(1, 3).All(it => Math.Abs(means[^it] - means[^(it + 1)]) <= settled * Math.Abs(means[^1]))
                && Enumerable.Range(1, 3).All(it => changes[^it] <= speedsSettled) && (changes[^1] <= changes[^3] || changes[^1] <= speedsSettled / 10))
                return (means[^1], true, 0);
            var isSettling = changes.Count >= 4 && means.Count < 2 * LeastWindows && changes[^1] > speedsSettled / 10 && changes[^1] < Shrinking * changes[^4];
            if (means.Count >= LeastWindows && !isSettling)
            {
                // The first third is left out, because the flow starts from rest.
                var part = means.Count / 3;
                var (first, second) = (means.Skip(means.Count - (2 * part)).Take(part).Average(), means.TakeLast(part).Average());
                var swing = Math.Abs(second - first) / Math.Abs(second);
                if (swing <= SettledOnAverage)
                    return ((first + second) / 2, false, swing);
            }
            if (steps >= mostSteps)
                throw new SolverException(Invariant($"The flow didn't settle in {steps:N0} steps. Use smaller voxels, or a slower flow."), SolverTrouble.TooFast);
            progress?.Report(new SolverProgress(steps, 1, Math.Min(0.99, means.Count / (double)LeastWindows)));
        }
    }

    /// <summary>How far the speeds moved, as a share of their size: the root of the mean square.</summary>
    private static double Change(float[] now, float[] before)
    {
        var (moved, size) = (0.0, 0.0);
        for (var at = 0; at < now.Length; at++)
        {
            var it = (double)now[at] - before[at];
            (moved, size) = (moved + (it * it), size + ((double)now[at] * now[at]));
        }
        return size > 0 ? Math.Sqrt(moved / size) : 0;
    }
}
