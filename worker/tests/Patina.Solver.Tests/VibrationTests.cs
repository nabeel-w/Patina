using System.Globalization;
using System.Numerics;
using System.Runtime.CompilerServices;
using Patina.Checks;
using Xunit;
using static Patina.Solver.Tests.Parts;

namespace Patina.Solver.Tests;

public sealed class VibrationTests
{
    private const double SteelDensity = 7.85e-6; // kg/mm³

    // From docs/decisions.md, rows 57 and 58. Set before the first result, so never raise it to make a test pass.
    private const double Limit = 0.05;

    // The answers are the same on every computer, except for rounding.
    private const double MostDrift = 0.0006;

    private sealed record Case(string Name, double LeastVoxels, Func<int, double> Off);

    private static readonly Case[] Cases =
    [
        new("Beam, 20 times as long as deep", SimulationChecks.LeastVoxelsToShake, it => VibrationCases.Beam(it, 20)),
        new("The same with its own weight at the end", SimulationChecks.LeastVoxelsToShake, it => VibrationCases.Beam(it, 20, 1)),
        new("Beam, 10 times as long as deep, with 10 times its weight beyond the end", SimulationChecks.LeastVoxelsToShake, it => VibrationCases.Beam(it, 10, 10, 0.2)),
        new("Beam, 3 times as long as deep", SimulationChecks.LeastVoxelsToShake, it => VibrationCases.Beam(it, 3)),
        new("Plate held along its edges", SimulationChecks.LeastVoxelsToShake, VibrationCases.Plate),
        new("Column pressed at its end, buckling", SimulationChecks.LeastVoxelsToBuckle, it => BucklingCases.Column(it)),
        new("Plate pressed from two sides, buckling", SimulationChecks.LeastVoxelsToBuckle, BucklingCases.Plate),
    ];

    public static TheoryData<string> Names => [.. Cases.Select(it => it.Name)];

    /// <summary>The table in docs/simulation.md: the case, its voxels, how far off it is and the limit.</summary>
    [Theory]
    [MemberData(nameof(Names))]
    public void The_published_errors_are_true_and_within_the_limit(string name)
    {
        var it = Cases.Single(it => it.Name == name);
        var table = File.ReadAllLines(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(ThisFile())!, "../../../docs/simulation.md")))
            .SkipWhile(line => line != "## How a part shakes and buckles").SkipWhile(line => !line.StartsWith('|')).TakeWhile(line => line.StartsWith('|'))
            .Skip(2).Select(line => line.Trim('|').Split('|', StringSplitOptions.TrimEntries)).ToArray();
        Assert.Equal(Cases.Select(known => known.Name), table.Select(row => row[0]).Distinct());
        var rows = table.Where(row => row[0] == name).ToArray();
        Assert.True(rows.Length >= 2, "One voxel size doesn't show what smaller voxels do.");
        var isJudged = false;
        foreach (var row in rows)
        {
            var voxels = int.Parse(row[1], CultureInfo.InvariantCulture);
            var off = it.Off(voxels);
            Assert.True(Math.Abs(off - (double.Parse(row[2].TrimEnd('%').Replace('−', '-'), CultureInfo.InvariantCulture) / 100)) <= MostDrift,
                $"With {voxels} voxels it is {off * 100:0.00}% off, and docs/simulation.md says {row[2]}.");
            // Below that a frequency doesn't count, and a buckling factor says that it can be too high.
            isJudged = voxels >= it.LeastVoxels;
            Assert.Equal(isJudged ? "5%" : "Too few voxels", row[3]);
            Assert.True(!isJudged || Math.Abs(off) <= Limit, $"With {voxels} voxels it is {off * 100:0.00}% off, which is over the limit.");
        }
        Assert.True(isJudged, "The last row has to have enough voxels.");
    }

    private static string ThisFile([CallerFilePath] string path = "") => path;

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    /// <summary>
    /// The lowest one must never be missed, whatever the part and wherever it is held. These are small enough to work out all of their frequencies in
    /// another way, from the whole matrix.
    /// </summary>
    [Theory]
    [MemberData(nameof(Seeds))]
    public void Finds_the_lowest_of_all_frequencies(int seed)
    {
        var random = new Random(seed);
        var (x, y, z) = (random.Next(2, 7), random.Next(1, 5), random.Next(1, 4));
        var holes = random.NextDouble() * 0.3;
        var part = new VoxelGrid(x, y, z, 1 + random.NextDouble(),
            [.. Places(x, y, z).Select(_ => (byte)(random.NextDouble() < holes ? 0 : random.Next(20, 256)))]);
        part.ClearSpecks(1, Cancel);
        var solid = Nodes(part).Where(it => Around(part, it) > 0).ToList();
        var face = solid.Min(it => it.X);
        var held = solid.Where(it => it.X == face).Select(Fixed).ToList();
        var far = solid.Where(it => it.X == solid.Max(other => other.X)).ToList();
        CarriedMass[] carried = seed % 3 == 0 ? []
            : [CarriedMass.Following(part.SizeMm, random.NextDouble() * 0.01, [.. far.Select(it => (it, 1.0 / far.Count))],
                new Vector3d((x + seed % 2) * part.SizeMm, random.NextDouble() * 3, random.NextDouble() * 3))];
        var problem = new VibrationProblem(part, Steel, SteelDensity, held, carried);

        var all = Directly(problem);
        var found = new VoxelVibrationSolver().Solve(problem, cancel: Cancel);

        Assert.InRange(found.FrequencyHz / all[0], 1 - 1e-6, 1 + 1e-4);
    }

    /// <summary>The same for buckling, where the lowest load must never be missed.</summary>
    [Theory]
    [MemberData(nameof(Seeds))]
    public void Finds_the_lowest_of_all_buckling_loads(int seed)
    {
        var random = new Random(seed);
        var (x, y, z) = (random.Next(3, 7), random.Next(1, 4), random.Next(1, 4));
        var part = new VoxelGrid(x, y, z, 1 + random.NextDouble(), [.. Places(x, y, z).Select(_ => (byte)random.Next(20, 256))]);
        var problem = new StressProblem(part, Steel, [.. Nodes(part).Where(it => it.X == 0).Select(Fixed)],
            [.. Nodes(part).Where(it => it.X == x).Select(it => new NodeForce(it, -5000 * random.NextDouble(), 500 * (random.NextDouble() - 0.5), 500 * (random.NextDouble() - 0.5)))]);
        var loaded = new VoxelStressSolver().Solve(problem, cancel: Cancel);

        var number = Numbers(part, problem.Supports);
        var lowest = Lowest(Stiffness(part, number), Softening(part, loaded, number));
        var found = new VoxelBucklingSolver().Solve(problem, loaded, cancel: Cancel);

        var times = -1 / lowest[0];
        Assert.InRange(found.Times / times, 1 - 1e-6, 1 + 1e-4);

        // Just inside of what is looked for, and just outside.
        foreach (var (at, isFound) in new[] { (900, true), (1100, false) })
        {
            var weaker = new StressProblem(part, Steel, problem.Supports,
                [.. problem.Forces.Select(it => new NodeForce(it.Node, it.XN * times / at, it.YN * times / at, it.ZN * times / at))]);
            var again = BucklingCases.Solve(weaker).Times;
            Assert.InRange(isFound ? again / at : double.IsInfinity(again) ? 1 : 0, 0.99, 1.01);
        }
    }

    /// <summary>What the stress of a load adds to the stiffness, worked out at 8 points in each voxel.</summary>
    private static double[,] Softening(VoxelGrid part, StressSolution loaded, Dictionary<Node, int> number)
    {
        var n = number.Count * 3;
        var matrix = new double[n, n];
        var g = 0.5 / Math.Sqrt(3);
        for (var element = 0; element < loaded.Elements; element++)
        {
            var (x, y, z) = loaded.Voxel(element);
            var it = loaded.StressMPa(element);
            double[,] stress = { { it.XX, it.XY, it.ZX }, { it.XY, it.YY, it.YZ }, { it.ZX, it.YZ, it.ZZ } };
            foreach (var point in Enumerable.Range(0, 8))
            {
                double[] at = [0.5 + (g * ((point & 1) * 2 - 1)), 0.5 + (g * ((point >> 1 & 1) * 2 - 1)), 0.5 + (g * ((point >> 2) * 2 - 1))];
                double Slope(int corner, int along) => Enumerable.Range(0, 3).Aggregate(1.0, (product, axis) =>
                    product * ((corner >> axis & 1) == 1 ? (axis == along ? 1 : at[axis]) : (axis == along ? -1 : 1 - at[axis])));
                for (var a = 0; a < 8; a++)
                    for (var b = 0; b < 8; b++)
                    {
                        if (!number.TryGetValue(new(x + (a & 1), y + (a >> 1 & 1), z + (a >> 2)), out var row)
                            || !number.TryGetValue(new(x + (b & 1), y + (b >> 1 & 1), z + (b >> 2)), out var column))
                            continue;
                        var sum = 0.0;
                        for (var i = 0; i < 3; i++)
                            for (var j = 0; j < 3; j++)
                                sum += Slope(a, i) * stress[i, j] * Slope(b, j);
                        for (var i = 0; i < 3; i++)
                            matrix[row + i, column + i] += sum / 8 * part.SizeMm * part.Fill(x, y, z) / VoxelGrid.Full;
                    }
            }
        }
        return matrix;
    }

    /// <summary>
    /// One weak strut in a strong part hardly shows in the first shapes. With a load for which it buckles just before the most times that are looked for,
    /// "nothing buckles" would be the wrong answer.
    /// </summary>
    [Theory]
    [InlineData(10)]
    [InlineData(300)]
    [InlineData(900)]
    public void One_weak_strut_in_a_strong_part_is_not_missed(double times)
    {
        // Two slabs with a wall between them over the whole length, and thin struts beside it, of which one is thinner still.
        var part = Part(60, 24, 24, 1, (x, y, z) => z < 4 || z >= 20 || y < 8 || (y is >= 14 and < 16 && x % 10 is 4 or 5) && !(y == 14 && x is 34 or 35 && z is > 6 and < 18));
        StressProblem Pressed(double by) => new(part, Steel, [.. Nodes(part).Where(it => it.Z == 0).Select(Fixed)],
            [.. Nodes(part).Where(it => it.Z == part.CountZ).Select(it => new NodeForce(it, 0, 0, -by))]);
        var first = BucklingCases.Solve(Pressed(100)).Times;
        Assert.InRange(first, 0.01, 900);
        Assert.InRange(BucklingCases.Solve(Pressed(100 * first / times)).Times / times, 0.999, 1.001);
    }

    [Fact]
    public void A_part_that_is_only_pulled_does_not_buckle()
    {
        var part = Box(20, 3, 3);
        var problem = new StressProblem(part, Steel, [.. Nodes(part).Where(it => it.X == 0).Select(it => new NodeSupport(it, 0, it.Y == 0 ? 0 : null, it.Z == 0 ? 0 : null))], [.. OnEnd(part, 500, 0, 0)]);
        Assert.Equal(double.PositiveInfinity, BucklingCases.Solve(problem).Times);
        Assert.Equal(SimulationChecks.MostTimes, BucklingRun.MostTimes);
    }

    /// <summary>
    /// Wherever a wall lies between the voxels, with as many through it as docs/decisions.md asks for (rows 57 and 58). With 4 voxels a frequency
    /// was up to 9% too high here, and the load of a column 19%.
    /// </summary>
    [Theory]
    [InlineData(0)]
    [InlineData(0.2)]
    [InlineData(0.4)]
    [InlineData(0.5)]
    [InlineData(0.6)]
    [InlineData(0.8)]
    public void Is_within_its_limit_wherever_a_wall_lies(double aside)
    {
        Assert.InRange(VibrationCases.Beam((int)SimulationChecks.LeastVoxelsToShake, 20, aside: aside), -Limit, Limit);
        Assert.InRange(BucklingCases.Column((int)SimulationChecks.LeastVoxelsToBuckle, aside), -Limit, Limit);
    }

    /// <summary>With the exact numbers of beam theory: the frequency of a bare slender beam, and of one with a mass as heavy as it at its end.</summary>
    [Fact]
    public void The_beam_that_others_are_compared_with_is_right()
    {
        const double length = 5000;
        Assert.Equal(1, VibrationCases.TimoshenkoHz(length, 0, 0) / VibrationCases.EulerHz(length), 1e-4);
        // cos x cosh x + 1 = x (sin x cosh x - cos x sinh x), for a mass as heavy as the beam.
        const double root = 1.2479174;
        Assert.Equal(0, (Math.Cos(root) * Math.Cosh(root)) + 1 - (root * ((Math.Sin(root) * Math.Cosh(root)) - (Math.Cos(root) * Math.Sinh(root)))), 1e-5);
        Assert.Equal(root / 1.8751041, Math.Sqrt(VibrationCases.TimoshenkoHz(length, SteelDensity * 100 * length, 0) / VibrationCases.EulerHz(length)), 1e-4);
    }

    /// <summary>That a heavy block's own size, which is left out, matters little for one of 20 mm at the end of an arm of 100 mm.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void A_carried_mass_acts_like_the_block_it_stands_for(bool onTop) =>
        Assert.InRange(VibrationCases.Block((int)SimulationChecks.LeastVoxelsToShake, onTop), 0, 0.01);

    [Fact]
    public void The_number_of_threads_changes_nothing()
    {
        var part = Part(40, 20, 16, 1, (x, _, z) => x < 6 || z < 6);
        var problem = new VibrationProblem(part, Steel, SteelDensity, [.. Nodes(part).Where(it => it.X == 0).Select(Fixed)], []);
        var solver = new VoxelVibrationSolver();
        var alone = solver.Solve(problem, new SolverOptions(Threads: 1), cancel: Cancel);
        var many = solver.Solve(problem, new SolverOptions(Threads: 8), cancel: Cancel);
        Assert.Equal(alone.FrequenciesHz, many.FrequenciesHz);
        Assert.Equal(alone.MostMovingMm, many.MostMovingMm);
    }

    [Fact]
    public void What_has_no_answer_says_why()
    {
        var part = Box(6, 4, 4);
        var solver = new VoxelVibrationSolver();
        var held = Nodes(part).Where(it => it.X == 0).Select(Fixed).ToArray();
        SolverException Fails(VibrationProblem it, SolverOptions? options = null) =>
            Assert.Throws<SolverException>(() => solver.Solve(it, options, cancel: Cancel));
        Assert.Contains("supports", Fails(new(part, Steel, SteelDensity, [], [])).Message);
        Assert.Contains("density", Fails(new(part, Steel, 0, held, [])).Message);
        Assert.Contains("memory", Fails(new(part, Steel, SteelDensity, held, []), new SolverOptions(MostBytes: 1000)).Message);
        using var stopped = new CancellationTokenSource();
        stopped.Cancel();
        Assert.Throws<OperationCanceledException>(() => solver.Solve(new(part, Steel, SteelDensity, held, []), cancel: stopped.Token));

        // Nothing would shake there.
        var onHeld = Assert.Throws<SolverException>(() => CarriedMass.Create(part, Vector3.Zero, Steel, SteelDensity,
            [Flat("root", Vector3.Zero, new(0, 0, 4), new(0, 4, 0))], [new RegionSupport("root", true, true, true)], [new RegionMass("root", 1, default)]));
        Assert.Contains("a support holds still", onHeld.Message);
    }

    public static TheoryData<int> Seeds => [.. Enumerable.Range(1, 60)];

    private static double Around(VoxelGrid part, Node node) =>
        Places(2, 2, 2).Sum(it => part.Fill(node.X - it.X, node.Y - it.Y, node.Z - it.Z) / (double)VoxelGrid.Full);

    /// <summary>Every frequency in Hz, from low to high.</summary>
    private static double[] Directly(VibrationProblem problem)
    {
        var part = problem.Part;
        var number = Numbers(part, problem.Supports);
        var n = number.Count * 3;
        var mass = new double[n, n];
        foreach (var (node, at) in number)
            for (var i = 0; i < 3; i++)
                mass[at + i, at + i] = -Around(part, node) * problem.DensityKgPerMm3 / 1000 * Math.Pow(part.SizeMm, 3) / 8;
        foreach (var it in problem.Carried)
            foreach (var (a, first) in it.Follows)
                foreach (var (b, second) in it.Follows)
                    if (number.TryGetValue(a, out var row) && number.TryGetValue(b, out var column))
                        for (var i = 0; i < 3; i++)
                            for (var j = 0; j < 3; j++)
                                for (var along = 0; along < 3; along++)
                                    mass[row + i, column + j] -= it.Kg / 1000 * first[along * 3 + i] * second[along * 3 + j];
        return [.. Lowest(Stiffness(part, number), mass).Select(it => Math.Sqrt(-1 / it) / (2 * Math.PI))];
    }

    /// <summary>Where the numbers of each node that can move are in a matrix.</summary>
    private static Dictionary<Node, int> Numbers(VoxelGrid part, IReadOnlyList<NodeSupport> supports)
    {
        var held = supports.Select(it => it.Node).ToHashSet();
        return Nodes(part).Where(it => Around(part, it) > 0 && !held.Contains(it)).Index().ToDictionary(it => it.Item, it => it.Index * 3);
    }

    private static double[,] Stiffness(VoxelGrid part, Dictionary<Node, int> number)
    {
        var stiffness = new double[number.Count * 3, number.Count * 3];
        var brick = new BrickElement(Steel.PoissonsRatio).Stiffness;
        foreach (var (x, y, z) in Places(part.CountX, part.CountY, part.CountZ))
            for (var a = 0; a < 8; a++)
                for (var b = 0; b < 8; b++)
                    if (part.Fill(x, y, z) is > 0 and var fill
                        && number.TryGetValue(new(x + (a & 1), y + (a >> 1 & 1), z + (a >> 2)), out var row)
                        && number.TryGetValue(new(x + (b & 1), y + (b >> 1 & 1), z + (b >> 2)), out var column))
                        for (var i = 0; i < 3; i++)
                            for (var j = 0; j < 3; j++)
                                stiffness[row + i, column + j] += brick[(a * 3 + i) * 24 + b * 3 + j] * Steel.YoungsModulusMPa * part.SizeMm * fill / VoxelGrid.Full;
        return stiffness;
    }

    /// <summary>Every v in S x = v K x, from low to high: S divided by the square roots of K, as one matrix.</summary>
    private static double[] Lowest(double[,] stiffness, double[,] other)
    {
        var n = stiffness.GetLength(0);
        var (sizes, ways) = SmallMatrix.Stretches(stiffness);
        var into = new double[n, n];
        for (var i = 0; i < n; i++)
            for (var j = 0; j < n; j++)
                into[i, j] = ways[i, j] / Math.Sqrt(sizes[j]);
        return SmallMatrix.Stretches(Times(Turned(into), Times(other, into))).Values;
    }

    private static double[,] Turned(double[,] m)
    {
        var (n, turned) = (m.GetLength(0), new double[m.GetLength(0), m.GetLength(0)]);
        for (var i = 0; i < n; i++)
            for (var j = 0; j < n; j++)
                turned[i, j] = m[j, i];
        return turned;
    }

    private static double[,] Times(double[,] a, double[,] b)
    {
        var (n, product) = (a.GetLength(0), new double[a.GetLength(0), a.GetLength(0)]);
        for (var i = 0; i < n; i++)
            for (var k = 0; k < n; k++)
                for (var j = 0; j < n; j++)
                    product[i, j] += a[i, k] * b[k, j];
        return product;
    }
}
