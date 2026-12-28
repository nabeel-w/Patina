using Xunit;
using static Patina.Solver.Tests.Parts;

namespace Patina.Solver.Tests;

public class VoxelStressSolverTests
{
    private static readonly VoxelStressSolver Solver = new();

    [Theory]
    [InlineData(0.0)]
    [InlineData(0.3)]
    [InlineData(0.45)]
    public void The_patch_test_gives_uniform_stress(double poissonsRatio)
    {
        // The surface of a block with a hole and a notch in it is moved as if the whole block were strained evenly, in all six
        // ways at once. The stress then has to be the same everywhere, and follows from Hooke's law. Worked out here with the
        // Lamé constants, which the solver doesn't use. The limit was set before the first run: 0.01%.
        const double limit = 1e-4, modulus = 70_000;
        var part = Part(6, 5, 7, 0.4, (x, y, z) => (x, y, z) is not ((2, 2, 3) or (5, 4, _)));
        double[] strain = [1e-3, -2e-3, 0.5e-3, 0.7e-3, -0.4e-3, 1.1e-3]; // xx, yy, zz, and shear xy, yz, zx.
        Triple Moved(Node node)
        {
            var (x, y, z) = (node.X * 0.4, node.Y * 0.4, node.Z * 0.4);
            return new Triple(
                strain[0] * x + strain[3] * y + 0.2 * strain[5] * z,
                strain[1] * y + strain[4] * z,
                strain[2] * z + 0.8 * strain[5] * x);
        }
        var held = Nodes(part).Where(it => Around(part, it) is > 0 and < 8).Select(it =>
        {
            var (x, y, z) = Moved(it);
            return new NodeSupport(it, x, y, z);
        });

        var solution = Solve(new StressProblem(part, new ElasticMaterial(modulus, poissonsRatio), [.. held], []));

        var shear = modulus / (2 * (1 + poissonsRatio));
        var lame = modulus * poissonsRatio / ((1 + poissonsRatio) * (1 - 2 * poissonsRatio));
        var all = lame * (strain[0] + strain[1] + strain[2]);
        double[] expected =
        [
            all + 2 * shear * strain[0], all + 2 * shear * strain[1], all + 2 * shear * strain[2],
            shear * strain[3], shear * strain[4], shear * strain[5],
        ];
        var largest = expected.Max(Math.Abs);
        for (var element = 0; element < solution.Elements; element++)
            foreach (var (x, y, z) in new[] { (0.0, 0.0, 0.0), (-1, 1, 1), (1, -1, 0.5) })
            {
                var it = solution.StressMPa(element, x, y, z);
                Assert.All(new[] { it.XX, it.YY, it.ZZ, it.XY, it.YZ, it.ZX }.Zip(expected),
                    pair => Assert.Equal(pair.Second, pair.First, largest * limit));
            }
        Assert.Contains(Nodes(part), it => Around(part, it) == 8); // So something was left to solve.
        Assert.All(Nodes(part).Where(it => Around(part, it) == 8), node =>
            Assert.Equal(Moved(node).X, solution.MovementMm(node)!.Value.X, 1e-7));
    }

    [Fact]
    public void A_pulled_bar_has_the_force_over_its_section_everywhere()
    {
        // Held only against sliding and turning, so that it can get thinner. σ = F / A = 1200 / (4 × 3) = 100 MPa.
        var part = Box(8, 4, 3);
        var supports = Nodes(part).Where(it => it.X == 0).Select(it =>
            new NodeSupport(it, 0, it is { Y: 0, Z: 0 } ? 0 : null, it is { Z: 0 } ? 0 : null));
        var solution = Solve(new StressProblem(part, Steel, [.. supports], [.. OnEnd(part, 1200, 0, 0)]));

        for (var element = 0; element < solution.Elements; element++)
        {
            Assert.Equal(100, solution.StressMPa(element).XX, 0.01);
            Assert.Equal(100, solution.StressMPa(element, 1, 1, 1).VonMises, 0.01);
        }
        var corner = solution.MovementMm(new Node(8, 4, 3))!.Value;
        Assert.Equal(100.0 / 200_000 * 8, corner.X, 1e-6);
        Assert.Equal(-0.3 * 100 / 200_000 * 4, corner.Y, 1e-6);
        Assert.Equal(-0.3 * 100 / 200_000 * 3, corner.Z, 1e-6);
        Assert.Equal(-1200, solution.SupportForceN.X, 0.01);
    }

    [Theory]
    [InlineData(2)]
    [InlineData(4)]
    public void A_cantilever_bends_as_beam_theory_says(int voxelsDeep)
    {
        // 40 × 4 × 4 mm steel with 100 N at the tip. δ = F L³ / (3 E I), with I = 4⁴ / 12, plus the small part from shear.
        // The limit was set before the first run: 5%.
        var size = 4.0 / voxelsDeep;
        var part = Box(10 * voxelsDeep, voxelsDeep, voxelsDeep, size);
        var solution = Solve(new StressProblem(
            part, Steel, [.. Nodes(part).Where(it => it.X == 0).Select(Fixed)], [.. OnEnd(part, 0, 0, -100)]));

        const double inertia = 256.0 / 12, shearModulus = 200_000 / 2.6;
        var expected = 100 * Math.Pow(40, 3) / (3 * 200_000 * inertia) + 1.2 * 100 * 40 / (shearModulus * 16);
        var moved = solution.MovementMm(new Node(part.CountX, voxelsDeep / 2, voxelsDeep / 2))!.Value;
        Assert.Equal(expected, -moved.Z, expected * 0.05);
        Assert.Equal(100, solution.SupportForceN.Z, 0.001);
    }

    [Fact]
    public void An_irregular_part_gets_the_same_answer_as_solving_every_equation_directly()
    {
        var random = new Random(42);
        var part = Part(4, 3, 4, 0.5, (x, y, z) => z == 0 || (x > 0 && y > 0) || random.Next(3) > 0);
        var problem = new StressProblem(
            part, new ElasticMaterial(2_000, 0.35), [.. Nodes(part).Where(it => it.Z == 0).Select(Fixed)],
            [new(new Node(2, 2, 4), 3, -5, -20), new(new Node(4, 3, 2), 0, 7, 1), new(new Node(2, 2, 4), 1, 0, 0)]);

        var solution = Solve(problem);

        var expected = SolveDirectly(problem);
        var largest = expected.Values.Max(it => Math.Abs(it.Z));
        Assert.All(expected, it =>
        {
            var moved = solution.MovementMm(it.Key)!.Value;
            Assert.Equal(it.Value.X, moved.X, largest * 1e-6);
            Assert.Equal(it.Value.Y, moved.Y, largest * 1e-6);
            Assert.Equal(it.Value.Z, moved.Z, largest * 1e-6);
        });
        Assert.Equal(-4, solution.SupportForceN.X, 1e-5);
        Assert.Equal(-2, solution.SupportForceN.Y, 1e-5);
        Assert.Equal(19, solution.SupportForceN.Z, 1e-5);
    }

    [Fact]
    public void The_answer_is_the_same_for_any_number_of_threads()
    {
        var part = Part(30, 14, 14, 1, (x, y, z) => (x + y + z) % 7 != 0 || x == 0);
        var problem = new StressProblem(
            part, Steel, [.. Nodes(part).Where(it => it.X == 0).Select(Fixed)], [new(new Node(29, 7, 7), 0, 0, -10)]);
        var one = Solve(problem, new SolverOptions(Threads: 1));
        var many = Solve(problem, new SolverOptions(Threads: 8));
        Assert.True(one.Elements > 4096); // Fewer always run on one thread.
        Assert.Equal(one.Iterations, many.Iterations);
        Assert.All(Nodes(part), it => Assert.Equal(one.MovementMm(it), many.MovementMm(it)));
    }

    [Fact]
    public void It_says_so_when_it_does_not_reach_an_answer()
    {
        var error = Assert.Throws<SolverException>(() => Solve(Cantilever(), new SolverOptions(MostIterations: 5)));
        Assert.Contains("didn't reach an answer. It was stopped after 5 steps", error.Message);
        Assert.Contains("supports", error.Message);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void A_part_that_is_not_held_has_no_answer(bool hinged)
    {
        // Nothing holds the first. The second is held along one edge, so it can swing.
        var part = Box(6, 3, 3);
        NodeSupport[] supports = hinged ? [.. Nodes(part).Where(it => it is { X: 0, Z: 0 }).Select(Fixed)] : [];
        var error = Assert.Throws<SolverException>(() =>
            Solve(new StressProblem(part, Steel, supports, [.. OnEnd(part, 0, 0, -1)])));
        Assert.Contains("didn't reach an answer", error.Message);
    }

    [Fact]
    public void It_reports_progress_and_can_be_cancelled()
    {
        var seen = new List<SolverProgress>();
        Solve(Cantilever(), progress: new Report(seen.Add));
        Assert.True(seen.Count > 2);
        Assert.All(seen, it => Assert.InRange(it.Share, 0, 1));
        Assert.Equal(1, seen[^1].Share);

        using var cancel = new CancellationTokenSource();
        var steps = 0;
        Assert.Throws<OperationCanceledException>(() =>
            Solve(Cantilever(), null, new Report(it => { steps = it.Iteration; cancel.Cancel(); }), cancel.Token));
        Assert.Equal(20, steps); // The first report. Nothing ran after it.
    }

    [Fact]
    public void Memory_is_estimated_before_starting()
    {
        var part = Part(60, 50, 40, 1, (x, y, z) => x < 20 || (x + y) % 5 != 0);
        var estimate = Solver.Estimate(part);
        Assert.Equal(Places(60, 50, 40).Count(it => part[it.X, it.Y, it.Z]), estimate.Elements);
        Assert.Equal(Nodes(part).Count(it => Around(part, it) > 0), estimate.Nodes);

        var problem = new StressProblem(part, Steel, [.. Nodes(part).Where(it => it.X == 0).Select(Fixed)], []);
        var before = GC.GetTotalAllocatedBytes(true);
        Solve(problem, new SolverOptions(Threads: 1));
        var used = GC.GetTotalAllocatedBytes(true) - before;
        Assert.InRange(used, estimate.Bytes * 0.95, estimate.Bytes * 1.1);

        var error = Assert.Throws<SolverException>(() => Solve(problem, new SolverOptions(MostBytes: 1_000_000)));
        Assert.Contains("and 0.001 GB is allowed", error.Message);
    }

    [Fact]
    public void A_bad_problem_is_refused_with_the_reason()
    {
        string Refused(Func<StressProblem, StressProblem> change) =>
            Assert.Throws<SolverException>(() => Solve(change(Cantilever()))).Message;

        Assert.Contains("no solid voxels", Refused(it => it with { Part = new VoxelGrid(2, 2, 2, 1) }));
        Assert.Contains("Young's modulus is 0", Refused(it => it with { Material = new ElasticMaterial(0, 0.3) }));
        Assert.Contains("Poisson's ratio is 0.5", Refused(it => it with { Material = new ElasticMaterial(1, 0.5) }));
        Assert.Contains("Poisson's ratio is NaN", Refused(it => it with { Material = new ElasticMaterial(1, double.NaN) }));
        Assert.Contains("A force is at node", Refused(it => it with { Forces = [new(new Node(99, 0, 0), 1, 0, 0)] }));
        Assert.Contains("A support is at node", Refused(it => it with { Supports = [Fixed(new Node(-1, 0, 0))] }));
        Assert.Contains("isn't a usable number", Refused(it => it with { Forces = [new(new Node(5, 0, 0), double.NaN, 0, 0)] }));
        Assert.Contains("in different ways", Refused(it => it with
        {
            Supports = [Fixed(new Node(0, 0, 0)), new(new Node(0, 0, 0), 1, null, null)],
        }));
        Assert.Contains("too large", Assert.Throws<SolverException>(() => new VoxelGrid(2000, 2000, 2000, 0.1)).Message);
    }

    [Fact]
    public void Without_a_load_nothing_moves()
    {
        var solution = Solve(Cantilever() with { Forces = [] });
        Assert.Equal(new Triple(0, 0, 0), solution.MovementMm(new Node(20, 3, 3)));
        Assert.Null(solution.MovementMm(new Node(21, 0, 0)));
    }

    private static StressSolution Solve(
        StressProblem problem, SolverOptions? options = null, IProgress<SolverProgress>? progress = null, CancellationToken? cancel = null) =>
        Solver.Solve(problem, options, progress, cancel ?? TestContext.Current.CancellationToken);

    private static StressProblem Cantilever()
    {
        var part = Box(20, 3, 3);
        return new(part, Steel, [.. Nodes(part).Where(it => it.X == 0).Select(Fixed)], [.. OnEnd(part, 0, 0, -10)]);
    }

    private static int Around(VoxelGrid part, Node node) =>
        Places(2, 2, 2).Count(it => part[node.X - it.X, node.Y - it.Y, node.Z - it.Z]);

    /// <summary>Writes out the whole matrix and eliminates. Slow and simple, to compare with.</summary>
    private static Dictionary<Node, Triple> SolveDirectly(StressProblem problem)
    {
        var (part, material) = (problem.Part, problem.Material);
        var brick = new BrickElement(material.PoissonsRatio).Stiffness;
        var nodes = Nodes(part).Where(it => Around(part, it) > 0).ToList();
        var number = nodes.Select((node, i) => (node, i)).ToDictionary(it => it.node, it => it.i);
        var n = nodes.Count * 3;
        var a = new double[n, n + 1];
        foreach (var (x, y, z) in Places(part.CountX, part.CountY, part.CountZ).Where(it => part[it.X, it.Y, it.Z]))
        {
            var corners = Places(2, 2, 2).Select(it => number[new Node(x + it.X, y + it.Y, z + it.Z)]).ToArray();
            for (var i = 0; i < 24; i++)
                for (var j = 0; j < 24; j++)
                    a[corners[i / 3] * 3 + i % 3, corners[j / 3] * 3 + j % 3] +=
                        brick[i * 24 + j] * material.YoungsModulusMPa * part.SizeMm;
        }
        foreach (var force in problem.Forces)
        {
            a[number[force.Node] * 3, n] += force.XN;
            a[number[force.Node] * 3 + 1, n] += force.YN;
            a[number[force.Node] * 3 + 2, n] += force.ZN;
        }
        foreach (var row in problem.Supports.SelectMany(it => Enumerable.Range(number[it.Node] * 3, 3)))
        {
            for (var i = 0; i <= n; i++)
                a[row, i] = 0;
            a[row, row] = 1;
        }
        for (var pivot = 0; pivot < n; pivot++)
            for (var row = pivot + 1; row < n; row++)
            {
                var factor = a[row, pivot] / a[pivot, pivot];
                for (var i = pivot; factor != 0 && i <= n; i++)
                    a[row, i] -= factor * a[pivot, i];
            }
        var x0 = new double[n];
        for (var row = n - 1; row >= 0; row--)
            x0[row] = (a[row, n] - Enumerable.Range(row + 1, n - row - 1).Sum(i => a[row, i] * x0[i])) / a[row, row];
        return nodes.ToDictionary(it => it, it => new Triple(x0[number[it] * 3], x0[number[it] * 3 + 1], x0[number[it] * 3 + 2]));
    }
}
