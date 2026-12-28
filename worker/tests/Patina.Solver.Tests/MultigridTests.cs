using Xunit;
using static Patina.Solver.Tests.Parts;

namespace Patina.Solver.Tests;

/// <summary>Multigrid only saves steps, so every answer has to be the one that conjugate gradients find without it.</summary>
public sealed class MultigridTests
{
    private static readonly SolverOptions Without = new() { MostGuesses = 0 };

    public static TheoryData<string, int> Problems => new()
    {
        { "bracket", 25 },
        { "lattice", 45 },
        { "nearly incompressible", 60 },
        { "sliding supports", 40 },
        { "thin plate", 40 },
        { "two pieces", 25 },
        { "odd sizes", 45 },
        { "supports that move", 40 },
    };

    [Theory]
    [MemberData(nameof(Problems))]
    public void It_gives_the_same_answer_in_few_steps(string name, int mostSteps)
    {
        var problem = Create(name);
        var solution = Solve(problem);
        var expected = Solve(problem, Without);

        Assert.True(solution.Size.Nodes > 1000); // Smaller parts don't use it.
        AssertSame(problem.Part, expected, solution);
        Assert.InRange(solution.Iterations, 2, mostSteps);
        Assert.True(solution.Iterations * 5 < expected.Iterations, $"{solution.Iterations} steps, and {expected.Iterations} without it.");
        TestContext.Current.TestOutputHelper?.WriteLine($"{solution.Iterations} steps, and {expected.Iterations} without it.");
    }

    [Fact]
    public void The_steps_hardly_grow_when_the_voxels_are_halved()
    {
        var steps = new[] { 1, 2, 4 }.Select(it => Solve(Bracket(it)).Iterations).ToArray();
        Assert.InRange(steps[2], 1, steps[0] + 5);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(4)]
    public void It_goes_on_without_guesses_if_they_do_not_help(int mostGuesses)
    {
        var problem = Bracket(1);
        var solution = Solve(problem, new SolverOptions { MostGuesses = mostGuesses });
        Assert.True(solution.Iterations > 100);
        AssertSame(problem.Part, Solve(problem, Without), solution);
    }

    [Fact]
    public void The_answer_is_the_same_for_any_number_of_threads()
    {
        var problem = Create("lattice");
        var one = Solve(problem, new SolverOptions(Threads: 1));
        var many = Solve(problem, new SolverOptions(Threads: 8));
        Assert.True(one.Elements > 4096); // Fewer always run on one thread.
        Assert.Equal(one.Iterations, many.Iterations);
        Assert.All(Nodes(problem.Part), it => Assert.Equal(one.MovementMm(it), many.MovementMm(it)));
    }

    [Fact]
    public void It_reports_every_step_and_can_be_cancelled()
    {
        var seen = new List<SolverProgress>();
        var solution = new VoxelStressSolver().Solve(Bracket(1), null, new Report(seen.Add), TestContext.Current.CancellationToken);
        Assert.Equal(solution.Iterations, seen.Count);
        Assert.Equal(1, seen[^1].Share);

        using var cancel = new CancellationTokenSource();
        var steps = 0;
        Assert.Throws<OperationCanceledException>(() => new VoxelStressSolver().Solve(
            Bracket(1), null, new Report(it => { steps = it.Iteration; cancel.Cancel(); }), cancel.Token));
        Assert.Equal(1, steps);
    }

    [Fact]
    public void Cancelling_at_any_time_says_so_and_nothing_else()
    {
        var problem = Bracket(4);
        for (var time = 0.0; ; time += 3)
        {
            using var cancel = new CancellationTokenSource(TimeSpan.FromMilliseconds(time));
            try
            {
                new VoxelStressSolver().Solve(problem, null, new Report(_ => throw new TimeoutException()), cancel.Token);
            }
            catch (OperationCanceledException)
            {
                continue;
            }
            catch (TimeoutException)
            {
                return; // The first step is done, so the time was long enough to set everything up.
            }
        }
    }

    [Fact]
    public void A_part_that_only_fits_without_it_is_solved_without_it()
    {
        var problem = Bracket(1);
        var bytes = Solve(problem, Without).Size.Bytes;
        Assert.True(new VoxelStressSolver().Estimate(problem).Bytes > bytes * 1.5);

        var solution = Solve(problem, new SolverOptions(MostBytes: bytes));
        Assert.Equal(bytes, solution.Size.Bytes);
        Assert.True(solution.Iterations > 100);
        Assert.Throws<SolverException>(() => Solve(problem, new SolverOptions(MostBytes: bytes - 1)));
    }

    private static StressProblem Create(string name)
    {
        switch (name)
        {
            case "bracket":
                return Bracket(2);
            case "lattice":
                // Walls about as thick as a voxel and a half, so most elements are only partly full.
                var lattice = new VoxelGrid(30, 30, 30, 1, [.. Places(30, 30, 30).Select(it => Fill(Math.Min(
                    Math.Min(it.Z, 29 - it.Z) - 1.5,
                    (Math.Abs(Wave(it.X, it.Y) + Wave(it.Y, it.Z) + Wave(it.Z, it.X)) / 0.9) - 0.8)))]);
                lattice.ClearSpecks(0.01);
                return new(lattice, Steel, Held(lattice, it => it.Z == 0), Pushed(lattice, it => it.Z == 30));
            case "nearly incompressible":
                return Bracket(1) with { Material = new ElasticMaterial(2_000, 0.49) };
            case "sliding supports":
                var box = Box(24, 16, 12);
                return new(box, Steel, [.. Nodes(box).Where(it => it.X == 0 || it.Y == 0 || it.Z == 0)
                    .Select(it => new NodeSupport(it, it.X == 0 ? 0 : null, it.Y == 0 ? 0 : null, it.Z == 0 ? 0 : null))], [.. OnEnd(box, 100, 20, 0)]);
            case "thin plate":
                var plate = Box(60, 60, 2);
                return new(plate, Steel, Held(plate, it => it.X == 0), Pushed(plate, it => it.X == 60));
            case "two pieces":
                // One voxel apart, so they become one on the next level.
                var pieces = Part(41, 12, 12, 1, (x, _, _) => x != 20);
                return new(pieces, Steel, Held(pieces, it => it.X is 0 or 41), Pushed(pieces, it => it.X is 20 or 21));
            case "odd sizes":
                var odd = Part(37, 19, 13, 0.3, (x, y, z) => (x + (2 * y) + (3 * z)) % 11 != 0 || x == 0);
                return new(odd, Steel, Held(odd, it => it.X == 0), Pushed(odd, it => it.X == 37));
            case "supports that move":
                var moved = Box(40, 10, 10);
                return new(moved, Steel, [.. Held(moved, it => it.X == 0), .. Held(moved, it => it.X == 40).Select(it => it with { ZMm = 0.1 })], []);
            default:
                throw new ArgumentOutOfRangeException(nameof(name));
        }
    }

    /// <summary>Two plates 6 mm thick.</summary>
    private static StressProblem Bracket(int voxelsInTwoMm)
    {
        var (long_, wide, thick) = (15 * voxelsInTwoMm, 8 * voxelsInTwoMm, 3 * voxelsInTwoMm);
        var part = Part(long_, wide, long_, 2.0 / voxelsInTwoMm, (x, _, z) => x < thick || z < thick);
        return new(part, Steel, Held(part, it => it.X == 0), Pushed(part, it => it.X == long_));
    }

    private static double Wave(int a, int b) => Math.Sin((a + 0.5) * Math.PI / 5) * Math.Cos((b + 0.5) * Math.PI / 5);

    private static byte Fill(double distance) => (byte)Math.Round(VoxelGrid.Full * Math.Clamp(0.5 - distance, 0, 1));

    private static NodeSupport[] Held(VoxelGrid part, Func<Node, bool> isHeld) => [.. Touched(part, isHeld).Select(Fixed)];

    private static NodeForce[] Pushed(VoxelGrid part, Func<Node, bool> isPushed)
    {
        var nodes = Touched(part, isPushed).ToArray();
        return [.. nodes.Select(it => new NodeForce(it, 10.0 / nodes.Length, 0, -100.0 / nodes.Length))];
    }

    private static IEnumerable<Node> Touched(VoxelGrid part, Func<Node, bool> isWanted) =>
        Nodes(part).Where(it => isWanted(it) && Places(2, 2, 2).Any(by => part[it.X - by.X, it.Y - by.Y, it.Z - by.Z]));

    private static StressSolution Solve(StressProblem problem, SolverOptions? options = null) =>
        new VoxelStressSolver().Solve(problem, options, cancel: TestContext.Current.CancellationToken);

    private static void AssertSame(VoxelGrid part, StressSolution expected, StressSolution solution)
    {
        var largest = Nodes(part).Max(it => expected.MovementMm(it) is { } moved ? Math.Max(Math.Abs(moved.X), Math.Max(Math.Abs(moved.Y), Math.Abs(moved.Z))) : 0);
        foreach (var node in Nodes(part))
        {
            if (expected.MovementMm(node) is not { } moved)
                continue;
            var found = solution.MovementMm(node)!.Value;
            Assert.Equal(moved.X, found.X, largest * 1e-5);
            Assert.Equal(moved.Y, found.Y, largest * 1e-5);
            Assert.Equal(moved.Z, found.Z, largest * 1e-5);
        }
        var most = Enumerable.Range(0, expected.Elements).Max(it => expected.StressMPa(it).VonMises);
        for (var element = 0; element < expected.Elements; element++)
            Assert.Equal(expected.StressMPa(element).VonMises, solution.StressMPa(element).VonMises, most * 1e-4);
    }
}
