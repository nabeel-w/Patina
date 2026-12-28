using System.Numerics;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>Compares with formulas for heat conduction, as in Incropera and DeWitt, Fundamentals of Heat and Mass Transfer, chapter 3.</summary>
public sealed class VoxelHeatSolverTests
{
    [Theory]
    [InlineData(1, 100, 20)]
    [InlineData(0.5, 100, 20)]
    [InlineData(2, -40, 300)]
    public void A_flat_wall_has_a_straight_line_of_temperatures(double size, double left, double right)
    {
        // 20 mm thick, 8 × 4 mm. The limit for this case is 1%, and it is met by far.
        var solution = Solve(Wall(size, 15, new RegionHeat("left", Celsius: left), new RegionHeat("right", Celsius: right)));

        var part = Parts.Box((int)(20 / size), (int)(8 / size), (int)(4 / size), size);
        Assert.All(Parts.Nodes(part), node =>
            Assert.Equal(left + ((right - left) * node.X * size / 20), solution.Celsius(node)!.Value, 1e-5));
        var flux = 15 * (left - right) / 0.020;
        Assert.All(Enumerable.Range(0, solution.Elements), it => Assert.Equal(flux, solution.FluxWPerM2(it).X, Math.Abs(flux) * 1e-6));
        Assert.All(Enumerable.Range(0, solution.Elements), it => Assert.Equal(0, solution.FluxWPerM2(it).Y, Math.Abs(flux) * 1e-6));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(0.5)]
    public void Heat_through_a_wall_into_moving_air_passes_two_resistances(double size)
    {
        // 3 W into 8 × 4 mm. The air side is that much hotter than the air, and the wall adds its own difference.
        const double area = 32e-6;
        var solution = Solve(Wall(size, 15, new RegionHeat("left", Watts: 3), new RegionHeat("right", Convection: new Convection(500, 25))));
        var right = 25 + (3 / (500 * area));
        Near(right, solution.Celsius(new Node((int)(20 / size), 0, 0)), 1e-6);
        Near(right + (3 * 0.020 / (15 * area)), solution.Celsius(new Node(0, 1, 1)), 1e-6);
        Assert.Equal(-3, solution.FluidW, 1e-6);
        Assert.Equal(0, solution.FixedW);
    }

    [Fact]
    public void A_wall_between_two_fluids_carries_the_heat_that_three_resistances_let_through()
    {
        const double area = 32e-6;
        var solution = Solve(Wall(1, 0.2,
            new RegionHeat("left", Convection: new Convection(1000, 90)), new RegionHeat("right", Convection: new Convection(10, 15))));
        var watts = 75 / ((1 / (1000 * area)) + (0.020 / (0.2 * area)) + (1 / (10 * area)));
        Near(90 - (watts / (1000 * area)), solution.Celsius(new Node(0, 0, 0)), 1e-5);
        Near(15 + (watts / (10 * area)), solution.Celsius(new Node(20, 8, 4)), 1e-5);
        Assert.Equal(0, solution.FluidW, watts * 1e-6);
    }

    [Theory]
    [InlineData(1, 0.01)]
    [InlineData(0.5, 0.01)]
    [InlineData(0.25, 0.005)]
    public void A_thick_pipe_loses_heat_as_the_logarithm_of_its_radii(double size, double limit)
    {
        // Radii 5 and 10 mm, 2 mm long. A quarter of it, so that a cut face has to let no heat through.
        const double watts = 5;
        const double coefficient = 2000;
        const double conductivity = 16;
        var count = (int)(10 / size);
        var part = Parts.Part(count, count, (int)(2 / size), size, (x, y, _) =>
            Math.Sqrt(Math.Pow((x + 0.5) * size, 2) + Math.Pow((y + 0.5) * size, 2)) is > 5 and < 10);
        var solution = Solve(HeatCase.Create(part, Vector3.Zero, conductivity, [Pipe("inside", 5, -1), Pipe("outside", 10, 1)],
            [new RegionHeat("inside", Watts: watts), new RegionHeat("outside", Convection: new Convection(coefficient, 20))]));

        var outside = watts / (coefficient * Math.PI / 2 * 0.010 * 0.002);
        var inside = outside + (watts * Math.Log(2) / (Math.PI / 2 * conductivity * 0.002));
        Near(inside, solution.Celsius(new Node((int)(5 / size), 0, 0)) - 20, limit);
        Near(outside, solution.Celsius(new Node(count, 0, 0)) - 20, limit);
        Assert.Equal(-watts, solution.FluidW, watts * 1e-6);
    }

    [Fact]
    public void A_cooling_fin_gets_cooler_along_its_length_as_a_hyperbolic_cosine()
    {
        // 30 mm long and 1 mm thick, with air on both sides and none at the tip.
        const double conductivity = 50;
        const double coefficient = 200;
        var part = Parts.Box(120, 8, 4, 0.25);
        var solution = Solve(HeatCase.Create(part, Vector3.Zero, conductivity,
            [Parts.Flat("root", new(0, 0, 0), new(0, 0, 1), new(0, 2, 0)), Parts.Flat("top", new(0, 0, 1), new(30, 0, 0), new(0, 2, 0)),
                Parts.Flat("bottom", new(0, 0, 0), new(0, 2, 0), new(30, 0, 0))],
            [new RegionHeat("root", Celsius: 120), new RegionHeat("top", Convection: new Convection(coefficient, 20)),
                new RegionHeat("bottom", Convection: new Convection(coefficient, 20))]));

        var m = Math.Sqrt(2 * coefficient / (conductivity * 0.001));
        foreach (var x in new[] { 40, 80, 120 })
            Near(100 * Math.Cosh(m * (0.030 - (x * 0.25e-3))) / Math.Cosh(m * 0.030), solution.Celsius(new Node(x, 4, 2)) - 20, 0.005);
        Near(100 * conductivity * 0.001 * 0.002 * m * Math.Tanh(m * 0.030), solution.FixedW, 0.005);
        Assert.Equal(0, solution.FixedW + solution.FluidW, solution.FixedW * 1e-6);
    }

    [Fact]
    public void An_even_slope_of_temperature_stays_even_in_a_part_with_holes_and_notches()
    {
        // The patch test: the outside follows a slope in all three directions, and so must every place inside.
        static double Slope(Node at) => 20 + (3.0 * at.X) - (2.0 * at.Y) + (0.5 * at.Z);
        var part = Parts.Part(9, 8, 7, 0.5, (x, y, z) => !(x is 3 or 4 && y is 3 && z is > 1 and < 5) && !(x > 6 && y > 5));
        var isInside = (Node it) => Parts.Places(2, 2, 2).All(near => part[it.X - near.X, it.Y - near.Y, it.Z - near.Z]);
        var nodes = Parts.Nodes(part).Where(it => Parts.Places(2, 2, 2).Any(near => part[it.X - near.X, it.Y - near.Y, it.Z - near.Z])).ToList();
        var solution = Solve(new HeatProblem(part, 15, [.. nodes.Where(it => !isInside(it)).Select(it => new NodeTemperature(it, Slope(it)))], [], []));
        Assert.Contains(nodes, it => isInside(it));
        Assert.All(nodes, it => Assert.Equal(Slope(it), solution.Celsius(it)!.Value, 1e-5));
    }

    [Fact]
    public void The_answer_does_not_depend_on_the_number_of_threads_or_on_where_the_scale_starts()
    {
        HeatProblem Hot(double from) => Wall(0.5, 15, new RegionHeat("left", Watts: 2), new RegionHeat("right", Convection: new Convection(500, from)));
        var one = Solve(Hot(0), new SolverOptions(Threads: 1));
        var many = Solve(Hot(0), new SolverOptions(Threads: 8));
        var kelvin = Solve(Hot(273.15));
        Assert.All(Parts.Nodes(Hot(0).Part), it =>
        {
            Assert.Equal(one.Celsius(it), many.Celsius(it));
            Assert.Equal(one.Celsius(it)!.Value + 273.15, kelvin.Celsius(it)!.Value, 1e-9);
        });
        Assert.Equal(one.Iterations, kelvin.Iterations);
    }

    [Theory]
    [InlineData(1e5)]
    [InlineData(1e11)]
    public void A_very_strong_fluid_does_not_hide_that_the_inside_is_still_wrong(double coefficient)
    {
        // The fluid all but sets the temperature of the right side.
        var solution = Solve(Wall(1, 0.2, new RegionHeat("left", Celsius: 20), new RegionHeat("right", Convection: new Convection(coefficient, 100))));
        var watts = 80 / ((0.020 / (0.2 * 32e-6)) + (1 / (coefficient * 32e-6)));
        Near(20 + (watts * 0.010 / (0.2 * 32e-6)), solution.Celsius(new Node(10, 4, 2)), 1e-5);
        Near(-watts, solution.FixedW, 1e-5);
    }

    [Fact]
    public void A_part_at_one_temperature_needs_no_steps()
    {
        var solution = Solve(Wall(1, 15, new RegionHeat("left", Celsius: 60), new RegionHeat("right", Convection: new Convection(100, 60))));
        Assert.Equal((0, 60.0), (solution.Iterations, solution.Celsius(new Node(10, 4, 2))!.Value));
    }

    [Fact]
    public void Says_why_there_is_no_answer()
    {
        var left = new RegionHeat("left", Celsius: 60);
        Assert.Contains("Nothing sets the temperature of the part", Refused(() => Solve(Wall(1, 15, new RegionHeat("left", Watts: 3)))));
        Assert.Contains("Nothing sets the temperature of the part", Refused(() =>
            Solve(Wall(1, 15, new RegionHeat("left", Watts: 3), new RegionHeat("right", Convection: new Convection(0, 20))))));
        Assert.Contains("has to be above 0", Refused(() => Solve(Wall(1, 0, left))));
        Assert.Contains("0 or more", Refused(() => Solve(Wall(1, 15, new RegionHeat("left", Convection: new Convection(-5, 20))))));
        Assert.Contains("doesn't mark the region middle", Refused(() => Wall(1, 15, new RegionHeat("middle", Celsius: 60))));
        Assert.Contains("exactly one", Refused(() => Wall(1, 15, new RegionHeat("left"))));
        Assert.Contains("exactly one", Refused(() => Wall(1, 15, new RegionHeat("left", Celsius: 60, Watts: 3))));
        Assert.Contains("where the temperature is given", Refused(() => Wall(1, 15, left, new RegionHeat("left", Watts: 3))));
        Assert.Contains("The regions left and top meet", Refused(() => Wall(1, 15, left, new RegionHeat("top", Celsius: 20))));
        Assert.Contains("GB of memory", Refused(() => Solve(Wall(1, 15, left), new SolverOptions(MostBytes: 100))));
        Assert.Contains("of the heat not balanced", Refused(() =>
            Solve(Wall(0.5, 15, left, new RegionHeat("right", Convection: new Convection(500, 20))), new SolverOptions(MostIterations: 2))));
        // Two blocks that touch only along an edge, each with a temperature of its own.
        var touching = Parts.Part(8, 8, 4, 1, (x, y, _) => x < 4 == y < 4);
        Assert.Contains("touch only along an edge", Refused(() => Solve(new HeatProblem(
            touching, 15, [new NodeTemperature(new Node(0, 0, 0), 20), new NodeTemperature(new Node(8, 8, 4), 90)], [], []))));
        var apart = Parts.Part(9, 8, 4, 1, (x, _, _) => x != 4);
        Assert.Contains("1 of the 2 pieces", Refused(() => Solve(new HeatProblem(apart, 15, [new NodeTemperature(new Node(0, 0, 0), 20)], [], []))));
        Assert.Equal(90, Solve(new HeatProblem(
            apart, 15, [new NodeTemperature(new Node(0, 0, 0), 20), new NodeTemperature(new Node(9, 8, 4), 90)], [], [])).Celsius(new Node(5, 0, 0))!.Value, 1e-6);
    }

    [Fact]
    public void Can_be_cancelled()
    {
        using var cancel = new CancellationTokenSource();
        var report = new Report(_ => cancel.Cancel());
        Assert.Throws<OperationCanceledException>(() => new VoxelHeatSolver().Solve(
            Wall(0.25, 15, new RegionHeat("left", Celsius: 60), new RegionHeat("right", Convection: new Convection(500, 20))), null, report, cancel.Token));
    }

    [Fact]
    public void Needs_far_less_memory_than_a_stress_run()
    {
        var part = Parts.Box(40, 40, 40);
        Assert.InRange(new VoxelHeatSolver().Estimate(part).Bytes, 1, new VoxelStressSolver().Estimate(new StressProblem(part, Parts.Steel, [], [])).Bytes / 1.5);
    }

    private static HeatSolution Solve(HeatProblem problem, SolverOptions? options = null) =>
        new VoxelHeatSolver().Solve(problem, options, cancel: TestContext.Current.CancellationToken);

    private static string Refused(Action act) => Assert.Throws<SolverException>(act).Message;

    /// <param name="share">Of the expected value.</param>
    private static void Near(double expected, double? actual, double share) => Assert.Equal(expected, actual!.Value, Math.Abs(expected * share));

    /// <summary>A block of 20 × 8 × 4 mm, away from the origin.</summary>
    private static HeatProblem Wall(double size, double conductivity, params RegionHeat[] heat)
    {
        var origin = new Vector3(-7, 3, 12);
        return HeatCase.Create(
            Parts.Box((int)(20 / size), (int)(8 / size), (int)(4 / size), size), origin, conductivity,
            [
                Parts.Flat("left", origin, new(0, 0, 4), new(0, 8, 0)),
                Parts.Flat("right", origin + new Vector3(20, 0, 0), new(0, 8, 0), new(0, 0, 4)),
                Parts.Flat("top", origin + new Vector3(0, 0, 4), new(20, 0, 0), new(0, 8, 0)),
            ], heat);
    }

    /// <summary>A quarter of a pipe's wall, 2 mm long. It faces away from the axis for a side of 1, and towards it for −1.</summary>
    private static SurfaceRegion Pipe(string name, double radius, int side)
    {
        const int strips = 200;
        return new SurfaceRegion(name,
        [
            .. from i in Enumerable.Range(0, strips)
               from j in Enumerable.Range(0, 20)
               let angle = Math.PI / 2 * (i + 0.5) / strips
               let outwards = new Vector3((float)Math.Cos(angle), (float)Math.Sin(angle), 0)
               select new SurfacePatch(
                   (outwards * (float)radius) + new Vector3(0, 0, (j + 0.5f) / 10),
                   outwards * (side * (float)(radius * Math.PI / 2 / strips * 0.1))),
        ]);
    }
}
