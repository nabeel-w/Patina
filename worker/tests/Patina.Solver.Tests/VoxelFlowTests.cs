using System.Globalization;
using System.Runtime.CompilerServices;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>Compares the flow solver with known answers, and docs/simulation.md with what it finds.</summary>
public sealed class VoxelFlowTests
{
    // The answers are the same on every computer, except for rounding.
    private const double MostDrift = 0.0006;

    // The limits are from docs/decisions.md, row 61. Never raise one. They hold from the given number of voxels.
    private static readonly (string Name, double Limit, int From, Func<int, double> Off)[] Cases =
    [
        ("Square channel", 0.02, 16, it => FlowCases.OffSquare(FlowCases.Square(it), it)),
        ("Square channel, turned by 45°", 0.05, 16, it => FlowCases.OffSquare(FlowCases.Turned(it), it)),
        ("Round pipe", 0.05, 16, FlowCases.OffRound),
        .. FlowCases.Spheres.Select(sphere => ((string, double, int, Func<int, double>))(
            FormattableString.Invariant($"Spheres, {sphere.Diameter} of their distance wide"), 0.05, 32, it => (FlowCases.Permeability(FlowCases.Sphere(it, sphere.Diameter)) / sphere.Permeability) - 1)),
        ("One channel of a gyroid", 0.05, 32, it => (FlowCases.Permeability(FlowCases.GyroidChannel(it)) / FlowCases.GyroidPermeability) - 1),
        ("Moving lid, strongest backflow", 0.03, 64, FlowCases.OffLid),
    ];

    private const double PrintedLimit = 0.25;

    /// <summary>A table under a heading, without its two header rows.</summary>
    private static string[][] Table(string heading) =>
    [
        .. File.ReadAllLines(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(ThisFile())!, "../../../docs/simulation.md")))
            .SkipWhile(it => it != heading).SkipWhile(it => !it.StartsWith('|')).TakeWhile(it => it.StartsWith('|'))
            .Skip(2).Select(it => it.Trim('|').Split('|', StringSplitOptions.TrimEntries)),
    ];

    private static string[][] Known => Table("### Flow with a known answer");

    private static string[][] Measured => Table("### Compared with printed gyroids");

    public static TheoryData<string> Names => [.. Cases.Select(it => it.Name)];

    public static TheoryData<string> Samples => [.. FlowCases.Printed.Select(it => it.Name)];

    [Fact]
    public void The_tables_have_every_case()
    {
        Assert.Equal(Cases.Select(it => it.Name), Known.Select(it => it[0]).Distinct());
        Assert.Equal(FlowCases.Printed.Select(it => it.Name), Measured.Select(it => it[0]));
        Assert.All(Known, it => Assert.Equal(Cases.Single(known => known.Name == it[0]).Limit, Share(it[3]), 1e-9));
    }

    [Theory]
    [MemberData(nameof(Names))]
    public void The_published_errors_are_true_and_within_their_limits(string name)
    {
        var it = Cases.Single(it => it.Name == name);
        var rows = Known.Where(row => row[0] == name).Select(row => (Across: Count(row[1]), Off: row[2])).ToArray();
        Assert.Contains(rows, row => row.Across == it.From);
        foreach (var (across, off) in rows)
        {
            var found = it.Off(across);
            if (off.StartsWith("Under ", StringComparison.Ordinal))
                Assert.True(Math.Abs(found) < Share(off["Under ".Length..]), $"With {across} voxels it is {found:P3} off, and docs/simulation.md says {off}.");
            else
                Assert.True(Math.Abs(found - Share(off)) <= MostDrift, $"With {across} voxels it is {found:P2} off, and docs/simulation.md says {off}.");
            Assert.True(across < it.From || Math.Abs(found) <= it.Limit, $"With {across} voxels it is {found:P2} off, which is over the limit.");
        }
    }

    [Fact]
    public void A_round_pipe_with_8_voxels_across_is_within_10_percent() => Assert.InRange(FlowCases.OffRound(8), -0.1, 0.1);

    /// <summary>
    /// The two denser ones are misses. The limit stays, and docs/simulation.md says so. If one is ever within it, that is news.
    /// </summary>
    [Theory]
    [MemberData(nameof(Samples))]
    public void The_flow_in_printed_gyroids_is_as_far_off_as_published(string name)
    {
        var row = Measured.Single(it => it[0] == name);
        var (found, measured) = FlowCases.InPrinted(FlowCases.Printed.Single(it => it.Name == name), 100, Count(row[1]));
        var off = (found.PressurePaPerM / measured) - 1;
        // Rounded to whole percents there.
        Assert.True(Math.Abs(off - Share(row[2])) <= 0.007, $"It is {off:P1} off, and docs/simulation.md says {row[2]}.");
        Assert.Equal(Math.Abs(off) <= PrintedLimit ? "Within the limit" : "**Misses it**", row[3]);
        Assert.Equal(name is "70% open" or "55% open", Math.Abs(off) > PrintedLimit);
    }

    [Fact]
    public void The_profile_under_a_moving_lid_follows_the_published_one()
    {
        const int across = 64;
        var box = new FlowPiece(across, 1, across, 1, [.. Enumerable.Repeat(1f, across * across)]) { HasLid = true, RepeatsAcross = true };
        var found = Solve(new FlowProblem(box, 100 * 1e-6 / (across * 1e-3) * across * 1e-6, 1000, 0.001));
        Assert.All(FlowCases.Lid, it =>
        {
            var at = (it.Height * across) - 0.5;
            var low = (int)at;
            Assert.Equal(it.Speed, At(low) + ((at - low) * (At(Math.Min(across - 1, low + 1)) - At(low))), 0.01);
        });

        double At(int z) => (found.Speed!((across / 2) - 1, 0, z) + found.Speed(across / 2, 0, z)) / 2;
    }

    [Fact]
    public void The_answer_is_the_same_for_any_number_of_threads()
    {
        var problem = new FlowProblem(FlowCases.GyroidChannel(24), 1e-8, 1000, 0.001);
        var alone = Solve(problem, new SolverOptions(Threads: 1));
        Assert.Equal(alone.PressurePaPerM, Solve(problem, new SolverOptions(Threads: 7)).PressurePaPerM);
        Assert.Equal(alone.Steps, Solve(problem).Steps);
    }

    [Fact]
    public void A_piece_that_is_twice_as_large_loses_a_quarter_at_the_same_speed()
    {
        // As long as inertia doesn't matter. The speed is the same if four times as much goes through.
        var piece = FlowCases.Round(12);
        var large = new FlowPiece(piece.CountX, piece.CountY, piece.CountZ, 2, piece.Depths.ToArray());
        var small = Solve(new FlowProblem(piece, 1e-9, 1000, 0.01)).PressurePaPerM;
        Assert.Equal(small / 4, Solve(new FlowProblem(large, 4e-9, 1000, 0.01)).PressurePaPerM, small * 1e-3);
    }

    [Fact]
    public void A_fast_flow_goes_on_changing_and_loses_more_than_in_step()
    {
        var piece = FlowCases.Cell(24, (x, y, z) => -0.35 - FlowCases.Gyroid(x, y, z));
        FlowSolution At(double flow) => Solve(new FlowProblem(piece, flow, 1000, 0.001));
        var (slow, fast) = (At(2e-7), At(1e-5));
        Assert.True(slow.IsSteady);
        Assert.False(fast.IsSteady);
        Assert.InRange(fast.Swing, 0, 0.02);
        Assert.False(fast.IsExactAtWalls);
        Assert.True(fast.PressurePaPerM > 4 * 50 * slow.PressurePaPerM, $"{fast} against {slow}");
    }

    /// <summary>
    /// In one cell of a gyroid at a Reynolds number of 100, the force settles while the speeds go on changing to another pattern, which costs
    /// 1% more pressure (#282). The answer is compared with the same run continued, not with another solve, because the flow can settle in
    /// two ways there.
    /// </summary>
    [Fact]
    public void A_flow_that_changes_its_pattern_is_solved_until_its_speeds_have_settled()
    {
        const int across = 24;
        var cell = FlowCases.Cell(across, (x, y, z) => -FlowCases.Gyroid(x, y, z));
        var speed = 100 * 1e-6 / (0.65 * across * 0.001);
        var solved = Solve(new FlowProblem(cell, speed * cell.OpenVoxels / (double)cell.CountX * 1e-6, 1000, 0.001));
        Assert.True(solved.IsSteady);

        // It settles by about 15,000 steps, and then stays the same.
        var run = new FlowRun(cell, false, null, TestContext.Current.CancellationToken);
        var thick = VoxelFlowSolver.Speed * solved.AcrossVoxels / solved.Reynolds;
        run.Start(VoxelFlowSolver.Speed, thick, 0);
        for (var i = 0; i < 20_000; i++)
            run.Step();
        var force = Enumerable.Range(0, 2_000).Average(_ => run.Step());
        var settled = force * 1000 * 1e-6 * 1e-6 / (thick * thick * Math.Pow(cell.SizeMm / 1000, 3));
        Assert.Equal(1, solved.PressurePaPerM / settled, 0.001);

        var (found, continued) = (solved.Velocities!(), run.Velocities(VoxelFlowSolver.Speed));
        var moved = Math.Sqrt(found.Zip(continued, (a, b) => (double)(a - b) * (a - b)).Sum() / continued.Sum(it => (double)it * it));
        Assert.True(moved <= 0.01, $"The speeds are {moved:P2} from where they settle.");
    }

    /// <summary>
    /// Some of what the numbers hold swings back and forth at every step. With an odd number of steps in each part that the solver compares,
    /// the speeds of single steps would never look settled.
    /// </summary>
    [Fact]
    public void A_steady_flow_compared_over_an_odd_number_of_steps_is_steady()
    {
        const int across = 16;
        var speed = 50 * 0.001 / 1000 / (across / 1000.0);
        var found = Solve(new FlowProblem(FlowCases.Square(across), speed * across * across * 1e-6, 1000, 0.001));
        Assert.True(found.IsSteady);
        Assert.InRange(found.Steps, 1, 5_000);
    }

    [Fact]
    public void A_piece_that_is_closed_has_no_answer()
    {
        var piece = FlowCases.Piece(12, 8, 8, (x, _, _) => Math.Abs(x - 6.5) - 1);
        Assert.Contains("Nothing gets from one end", Assert.Throws<SolverException>(() => Solve(new FlowProblem(piece, 1e-9, 1000, 0.001))).Message, StringComparison.Ordinal);
        var solid = FlowCases.Piece(4, 4, 4, (_, _, _) => -1);
        Assert.Throws<SolverException>(() => Solve(new FlowProblem(solid, 1e-9, 1000, 0.001)));
    }

    [Theory]
    [InlineData(0, 1000, 0.001)]
    [InlineData(1e-9, double.NaN, 0.001)]
    [InlineData(1e-9, 1000, -1)]
    public void Numbers_that_cant_be_are_refused(double flow, double density, double viscosity) =>
        Assert.Throws<SolverException>(() => Solve(new FlowProblem(FlowCases.Square(8), flow, density, viscosity)));

    [Fact]
    public void It_stops_when_it_is_told_to_and_when_memory_is_short()
    {
        var problem = new FlowProblem(FlowCases.GyroidChannel(32), 1e-8, 1000, 0.001);
        using var stopped = new CancellationTokenSource();
        stopped.Cancel();
        Assert.Throws<OperationCanceledException>(() => new VoxelFlowSolver().Solve(problem, cancel: stopped.Token));
        Assert.Throws<SolverException>(() => Solve(problem, new SolverOptions(MostBytes: 1000)));
    }

    private static FlowSolution Solve(FlowProblem problem, SolverOptions? options = null) =>
        new VoxelFlowSolver().Solve(problem, options, cancel: TestContext.Current.CancellationToken);

    private static int Count(string cell) => int.Parse(cell.Split(' ')[0], CultureInfo.InvariantCulture);

    private static double Share(string percent) => double.Parse(percent.TrimEnd('%').Replace('−', '-'), CultureInfo.InvariantCulture) / 100;

    private static string ThisFile([CallerFilePath] string path = "") => path;
}
