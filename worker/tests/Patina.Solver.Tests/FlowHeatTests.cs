using System.Globalization;
using System.Runtime.CompilerServices;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>Compares the temperatures of a solved flow with known answers, and docs/simulation.md with what it finds.</summary>
public sealed class FlowHeatTests
{
    // The answers are the same on every computer, except for rounding.
    private const double MostDrift = 0.0006;

    // The limits are from docs/decisions.md, row 67. Never raise one.
    private const double LimitAt8 = 0.05, LimitFrom16 = 0.02, MostImbalance = 0.001;

    // How fast the flow carries heat, against how fast it spreads, over the hydraulic diameter. Slow enough for the answer not to depend on it.
    private const double Peclet = 100;

    // Shah and London, Laminar Flow Forced Convection in Ducts (1978): the Nusselt number with the hydraulic diameter, far from the inlet.
    private static readonly (string Name, Func<int, FlowPiece> Piece, Func<int, double> WallPerVoxel, Func<int, double> Diameter, double SameTemperature, double SameHeat)[] Cases =
    [
        ("Between plates", Plates, _ => 2, it => 2.0 * it, 7.5407, 8.2353),
        ("Square channel", FlowCases.Square, it => 4.0 * it, it => it, 2.976, 3.608),
        ("Round pipe", FlowCases.Round, it => Math.PI * it, it => it, 3.6568, 4.3636),
    ];

    private static readonly string[] Walls = ["One temperature", "The same heat along it"];

    public static TheoryData<string, string> Names => [.. Cases.SelectMany(it => Walls.Select(wall => (it.Name, wall)))];

    private static string[][] Known =>
    [
        .. File.ReadAllLines(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(ThisFile())!, "../../../docs/simulation.md")))
            .SkipWhile(it => it != "### Heat with a known answer").SkipWhile(it => !it.StartsWith('|')).TakeWhile(it => it.StartsWith('|'))
            .Skip(2).Select(it => it.Trim('|').Split('|', StringSplitOptions.TrimEntries)),
    ];

    [Fact]
    public void The_table_has_every_case_with_its_limit()
    {
        Assert.Equal(Cases.SelectMany(it => Walls.Select(wall => it.Name + ", " + wall)), Known.Select(it => it[0] + ", " + it[1]).Distinct());
        Assert.All(Known, it => Assert.Equal(Count(it[2]) < 16 ? LimitAt8 : LimitFrom16, Share(it[4]), 1e-9));
    }

    [Theory]
    [MemberData(nameof(Names))]
    public void The_published_errors_are_true_and_within_their_limits(string name, string wall)
    {
        var rows = Known.Where(row => row[0] == name && row[1] == wall).Select(row => (Across: Count(row[2]), Off: row[3])).ToArray();
        Assert.Contains(rows, row => row.Across == 8);
        Assert.Contains(rows, row => row.Across == 16);
        foreach (var (across, off) in rows)
        {
            var (found, balance) = Off(name, wall, across);
            if (off.StartsWith("Under ", StringComparison.Ordinal))
                Assert.True(Math.Abs(found) < Share(off["Under ".Length..]), $"With {across} voxels it is {found:P3} off, and docs/simulation.md says {off}.");
            else
                Assert.True(Math.Abs(found - Share(off)) <= MostDrift, $"With {across} voxels it is {found:P2} off, and docs/simulation.md says {off}.");
            Assert.True(Math.Abs(found) <= (across < 16 ? LimitAt8 : LimitFrom16), $"With {across} voxels it is {found:P2} off, which is over the limit.");
            Assert.True(balance <= MostImbalance, $"With {across} voxels the heat in and out differ by {balance:P3}.");
        }
    }

    [Fact]
    public void The_answer_is_the_same_for_any_number_of_threads()
    {
        var piece = FlowCases.Round(12);
        var shape = Flow(piece).Velocities!();
        FlowHeatSolution With(int threads) => FlowHeat.Solve(piece, shape, Peclet / 12, 12, WallHeat.SameTemperature, new SolverOptions(Threads: threads), TestContext.Current.CancellationToken);
        var alone = With(1);
        Assert.Equal(alone.ConductanceMm, With(5).ConductanceMm);
        Assert.Equal(alone.Steps, With(5).Steps);
    }

    [Fact]
    public void Where_answers_settle_is_predicted_only_from_changes_that_shrink_evenly()
    {
        // 10, 10 + 0.5, 10 + 0.5 + 0.25: each change half the one before, so they settle at 11.
        Assert.Equal(11, FlowHeat.Predicted([10, 10.5, 10.75])!.Value, 12);
        Assert.Null(FlowHeat.Predicted([10, 10.5]));
        Assert.Null(FlowHeat.Predicted([10, 10.5, 10.25])); // Turning back.
        Assert.Null(FlowHeat.Predicted([10, 10.1, 10.2])); // Not shrinking.
        Assert.Null(FlowHeat.Predicted([10, 10.1, 10.199])); // So slowly that the prediction would move it by much more than 5%.
    }

    [Fact]
    public void A_check_stops_sooner_and_lands_close_to_the_strict_answer()
    {
        const int across = 16;
        var piece = FlowCases.Round(across);
        var shape = Flow(piece).Velocities!();
        var cancel = TestContext.Current.CancellationToken;
        var strict = FlowHeat.Solve(piece, shape, Peclet / across, across, WallHeat.SameTemperature, cancel: cancel);
        var quick = FlowHeat.Solve(piece, shape, Peclet / across, across, WallHeat.SameTemperature, cancel: cancel, settled: FlowHeat.SettledInChecks, predict: true);
        Assert.True(quick.Steps < strict.Steps, $"{quick.Steps} steps against {strict.Steps}.");
        Assert.Equal(strict.ConductanceMm, quick.ConductanceMm, 0.005 * strict.ConductanceMm);
    }

    [Fact]
    public void A_flow_too_fast_for_its_voxels_has_no_answer()
    {
        var piece = FlowCases.Round(8);
        var shape = Flow(piece).Velocities!();
        var trouble = Assert.Throws<SolverException>(() => FlowHeat.Solve(piece, shape, 1000.0 / 8, 8, WallHeat.SameHeat, cancel: TestContext.Current.CancellationToken));
        Assert.Equal(SolverTrouble.TooFast, trouble.Trouble);
    }

    [Fact]
    public void A_temperature_falls_along_a_pipe_as_fast_as_the_heat_it_loses()
    {
        // The fluid loses h × P × T per length and carries ρ c U A × T, so T falls as e^(−λx) with λ = h P / (ρ c U A) = 4 Nu / (Pe D). Heat that spreads along
        // the flow adds about λ D / Pe, under 0.2%.
        const int across = 16;
        var piece = FlowCases.Round(across);
        var found = FlowHeat.Solve(piece, Flow(piece).Velocities!(), Peclet / across, across, WallHeat.SameTemperature, cancel: TestContext.Current.CancellationToken);
        var nusselt = found.Nusselt(Math.PI * across, across);
        Assert.Equal(4 * nusselt / (Peclet * across), found.FallPerMm * piece.SizeMm, 0.01 * found.FallPerMm * piece.SizeMm);
    }

    [Fact]
    public void Far_from_an_inlet_plates_take_the_heat_of_a_repeat()
    {
        // The mixed temperature falls by e^(−4 Nu x ÷ (Pe D)), so a slice takes Nu × its wall × the log mean of the temperatures at its ends.
        const int across = 8, diameter = 2 * across, length = 10 * diameter;
        var cell = Plates(across);
        var shape = Flow(cell).Velocities!();
        var cancel = TestContext.Current.CancellationToken;
        var repeat = FlowHeat.Solve(cell, shape, Peclet / diameter, diameter, WallHeat.SameTemperature, cancel: cancel).Nusselt(2, diameter);
        var whole = HeatEntryTests.Repeat(cell, length);
        var found = FlowHeat.Entry(whole, HeatEntryTests.Repeat(cell, shape, whole), Peclet / diameter, diameter, cancel: cancel);
        var (from, to) = (length - (2 * diameter), length - diameter);
        var (first, last) = (found.Mixed[from], found.Mixed[to]);
        var nusselt = (found.Heat[from] - found.Heat[to]) / (2.0 * diameter * (first - last) / Math.Log(first / last)) * diameter;
        Assert.Equal(repeat, nusselt, 0.005 * repeat);
        Assert.True(found.Balance <= MostImbalance, $"The heat in and out differ by {found.Balance:P3}.");
    }

    private static (double Off, double Balance) Off(string name, string wall, int across)
    {
        var it = Cases.Single(it => it.Name == name);
        var piece = it.Piece(across);
        var diameter = it.Diameter(across);
        var same = wall == Walls[0];
        var found = FlowHeat.Solve(
            piece, Flow(piece).Velocities!(), Peclet / diameter, diameter, same ? WallHeat.SameTemperature : WallHeat.SameHeat, cancel: TestContext.Current.CancellationToken);
        return ((found.Nusselt(it.WallPerVoxel(across), diameter) / (same ? it.SameTemperature : it.SameHeat)) - 1, found.Balance);
    }

    private static FlowSolution Flow(FlowPiece piece) =>
        new VoxelFlowSolver().Solve(new FlowProblem(piece, 1e-9, 1000, 0.001) { IsCreeping = true }, cancel: TestContext.Current.CancellationToken);

    /// <summary>Two plates with <paramref name="across"/> voxels between them, which go on to each side.</summary>
    private static FlowPiece Plates(int across) => FlowCases.Piece(1, 1, across + 2, (_, _, z) => (across / 2.0) - Math.Abs(z - ((across + 2) / 2.0)), repeatsAcross: true);

    private static int Count(string cell) => int.Parse(cell.Split(' ')[0], CultureInfo.InvariantCulture);

    private static double Share(string percent) => double.Parse(percent.TrimEnd('%').Replace('−', '-'), CultureInfo.InvariantCulture) / 100;

    private static string ThisFile([CallerFilePath] string path = "") => path;
}
