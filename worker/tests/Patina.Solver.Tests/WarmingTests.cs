using System.Numerics;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>Stress from temperature (#75). The cases with a known answer are in <see cref="ValidationTests"/>.</summary>
public sealed class WarmingTests
{
    private const double PerK = 1.572e-5;

    /// <summary>A bar with a slanted top, so that its voxels there are only partly filled.</summary>
    private static readonly VoxelGrid Part = new(16, 6, 6, 0.5,
        [.. Parts.Places(16, 6, 6).Select(it => (byte)Math.Round(Math.Clamp(5.6 - (it.X * 0.1) - it.Z, 0, 1) * VoxelGrid.Full))]);

    private static readonly NodeSupport[] Free = [Parts.Fixed(new(0, 0, 0)), new(new(16, 0, 0), null, 0, 0), new(new(0, 6, 0), null, null, 0)];

    private static readonly NodeSupport[] Clamped = [.. Parts.Nodes(Part).Where(it => it.X == 0).Select(Parts.Fixed)];

    private static HeatSolution Warmth(double from, double to) => new VoxelHeatSolver().Solve(new HeatProblem(Part, 15,
        [.. Parts.Nodes(Part).Where(it => it.X == 0 || (it.X == 16 && it.Z <= 4)).Select(it => new NodeTemperature(it, it.X == 0 ? from : to))], [], []));

    private static StressSolution Solve(NodeSupport[] supports, NodeForce[] forces, Warming? warming, int? threads = null) =>
        new VoxelStressSolver().Solve(new StressProblem(Part, Parts.Steel, supports, forces) { Warming = warming }, new SolverOptions(Threads: threads), cancel: TestContext.Current.CancellationToken);

    private static double Highest(StressSolution it) => Enumerable.Range(0, it.Elements).Max(element => it.StressMPa(element).VonMises);

    [Fact]
    public void A_free_part_grows_by_its_expansion_and_has_no_stress_even_where_voxels_are_partly_filled()
    {
        var warm = Solve(Free, [], new(Warmth(100, 100), PerK, 20));
        Assert.True(Highest(warm) < 1e-4 * Parts.Steel.YoungsModulusMPa * PerK * 80);
        foreach (var node in new[] { new Node(16, 6, 0), new Node(8, 3, 4), new Node(3, 6, 5) })
        {
            var moved = warm.MovementMm(node)!.Value;
            Assert.Equal(PerK * 80 * node.X * 0.5, moved.X, 1e-8);
            Assert.Equal(PerK * 80 * node.Y * 0.5, moved.Y, 1e-8);
            Assert.Equal(PerK * 80 * node.Z * 0.5, moved.Z, 1e-8);
        }
    }

    [Fact]
    public void A_colder_part_is_pulled_as_much_as_a_warmer_one_is_pushed()
    {
        var (warm, cold) = (Solve(Clamped, [], new(Warmth(100, 60), PerK, 20)), Solve(Clamped, [], new(Warmth(-60, -20), PerK, 20)));
        for (var element = 0; element < warm.Elements; element += 7)
            Assert.Equal(warm.StressMPa(element).XX, -cold.StressMPa(element).XX, 1e-3);
        Assert.True(Highest(warm) > 1);
    }

    [Fact]
    public void A_force_and_warmth_together_give_the_sum_of_both()
    {
        NodeForce[] push = [new(new(16, 3, 2), 5, -3, -20)];
        var warming = new Warming(Warmth(100, 30), PerK, 20);
        var (force, warmth, both) = (Solve(Clamped, push, null), Solve(Clamped, [], warming), Solve(Clamped, push, warming));
        for (var element = 0; element < both.Elements; element += 5)
        {
            var (a, b, sum) = (force.StressMPa(element, 0.5, -0.5, 1), warmth.StressMPa(element, 0.5, -0.5, 1), both.StressMPa(element, 0.5, -0.5, 1));
            Assert.Equal(a.XX + b.XX, sum.XX, 1e-3);
            Assert.Equal(a.ZX + b.ZX, sum.ZX, 1e-3);
        }
    }

    [Fact]
    public void The_answer_does_not_depend_on_the_number_of_threads()
    {
        var part = Parts.Box(40, 12, 12, 0.5);
        var cancel = TestContext.Current.CancellationToken;
        var heat = new VoxelHeatSolver().Solve(new HeatProblem(part, 15,
            [.. Parts.Nodes(part).Where(it => it.X == 0 || it.Z == 12).Select(it => new NodeTemperature(it, it.X == 0 ? 90 : 20))], [], []), cancel: cancel);
        var found = new[] { 1, 3 }.Select(threads => new VoxelStressSolver().Solve(new StressProblem(part, Parts.Steel,
            [.. Parts.Nodes(part).Where(it => it.X == 0).Select(Parts.Fixed)], [])
        { Warming = new(heat, PerK, 20) }, new SolverOptions(Threads: threads), cancel: cancel)).ToArray();
        Assert.All(Parts.Nodes(part), node => Assert.Equal(found[0].MovementMm(node), found[1].MovementMm(node)));
    }

    [Fact]
    public void A_part_as_warm_as_when_it_has_no_stress_is_an_answer_and_not_an_error()
    {
        Assert.Equal(0, Highest(Solve(Clamped, [], new(Warmth(20, 20), PerK, 20))), 1e-6);
        // Hardly off, as rounding in the temperatures may leave it.
        Assert.Equal(0, Highest(Solve(Clamped, [], new(Warmth(20, 20 + 1e-11), PerK, 20))), 1e-6);
    }

    [Fact]
    public void Temperatures_of_other_voxels_and_numbers_that_are_none_are_refused()
    {
        var heat = Warmth(100, 20);
        var other = Parts.Box(16, 6, 6, 0.5);
        Assert.Throws<ArgumentException>(() => new VoxelStressSolver().Solve(
            new StressProblem(other, Parts.Steel, Free, []) { Warming = new(heat, PerK, 20) }, cancel: TestContext.Current.CancellationToken));
        Assert.Contains("usable number", Assert.Throws<SolverException>(() => Solve(Free, [], new(heat, double.NaN, 20))).Message);
        Assert.Contains("usable number", Assert.Throws<SolverException>(() => Solve(Free, [], new(heat, PerK, double.PositiveInfinity))).Message);
    }

    [Fact]
    public void A_load_case_can_have_no_force()
    {
        var part = Parts.Box(8, 8, 8);
        var problem = LoadCase.Create(part, Vector3.Zero, Parts.Steel, [Parts.Flat("under", Vector3.Zero, new(0, 8, 0), new(8, 0, 0))], [new("under", true, true, true)], null);
        Assert.Empty(problem.Forces);
        Assert.Equal(81, problem.Supports.Count);
    }
}
