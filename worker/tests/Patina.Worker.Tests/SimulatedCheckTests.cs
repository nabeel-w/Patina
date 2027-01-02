using Patina.Checks.Materials;
using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Requirements that need a simulation, from a model to its results, through a real worker.</summary>
public sealed class SimulatedCheckTests
{
    /// <summary>A bar of 60 × 10 × 10 mm along x, held at one end.</summary>
    private const string Bar = """
        [MaxSize(80, 60, 60)]
        public sealed class Bar : IDesign
        {
            [Param("Depth", Unit = "mm", Min = 1, Max = 20)] public float Depth = 10f;
            [Param("Slot", Unit = "mm", Min = 0, Max = 3)] public float Slot = 0f;

            public Regions Regions { get; } = new();

            public Voxels Build(Library lib)
            {
                var bar = new Plate(new(0, 0, 0), new(60, 10, Depth));
                Regions.Mark("root", bar.Face(lib, -Vector3.UnitX));
                Regions.Mark("tip", bar.Face(lib, Vector3.UnitX));
                Regions.Mark("top", bar.Face(lib, Vector3.UnitZ));
                if (Slot == 0)
                    return bar.Build(lib);
                // Two prongs, joined where the bar is held.
                var part = new Plate(new(0, 0, 0), new(20, 10, 10)).Build(lib);
                part.BoolAdd(new Plate(new(0, 0, 0), new(60, 10, 4.63f)).Build(lib));
                part.BoolAdd(new Plate(new(0, 0, 4.63f + Slot), new(60, 10, 10)).Build(lib));
                return part;
            }
        }
        """;

    private static Requirement Need(string check, double? min = null, double? max = null, string load = "push", string? region = null) =>
        new() { Check = check, Min = min is null ? null : [min.Value], Max = max is null ? null : [max.Value], Load = load, Region = region };

    private static Requirements Asked(params Requirement[] list) => new()
    {
        Material = "ti-6al-4v-lpbf-as-built",
        Loads =
        [
            new Load { Name = "push", Region = "tip", ForceN = [0, 0, -200] },
            new Load { Name = "pull", Region = "tip", ForceN = [5000, 0, 0] },
        ],
        Supports = [new Support { Region = "root", Fixed = [Axis.X, Axis.Y, Axis.Z] }],
        List = list,
    };

    private static async Task<IReadOnlyList<RequirementResult>> Check(Requirements asked, double voxelSizeMm = 0.5, params (string Name, double Value)[] parameters)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = asked;
        var checks = (await worker.Build(Bar, voxelSizeMm, parameters)).Checks;
        Assert.Equal(asked.List.Select(it => it.Check), checks.Select(it => it.Requirement.Check));
        return checks;
    }

    [Fact]
    public async Task A_cantilever_moves_and_is_stressed_as_beam_theory_says()
    {
        var checks = await Check(Asked(
            Need("deflection", max: 1), Need("deflection", max: 1, region: "tip"), Need("stiffness", min: 1), Need("max_stress", max: 1000, load: "pull", region: "top"),
            Need("safety_factor", min: 2), Need("max_stress", max: 1000)));

        // F L³ / (3 E I), and the part that shear adds: 6 F L / (5 G A).
        var moved = (200 * 216_000 / (3 * 110_000 * (10_000 / 12.0))) + (1.2 * 200 * 60 / (110_000 / 2.622 * 100));
        Assert.Equal(moved, checks[0].Values[0], moved * 0.05);
        Assert.Equal(moved, checks[1].Values[0], moved * 0.05);
        Assert.Equal(200 / moved, checks[2].Values[0], 200 / moved * 0.05);
        // The pull gives 50 MPa, except close to the ends.
        Assert.Equal(50, checks[3].Values[0], 50 * 0.05);
        // Right at the held end the sides can't move, which lowers the von Mises stress. The highest is about 4 mm away from it.
        Assert.Equal(6.0 * 200 * 56 / 1000, checks[5].Values[0], 67 * 0.05);
        Assert.Equal(1120 / checks[5].Values[0], checks[4].Values[0], 1e-9);
        Assert.Contains("Under the load \"push\"", checks[4].Explanation);
        Assert.Contains("on voxels of 0.5 mm, compared with 1 mm (Patina voxel solver 2)", checks[4].Method);
        // Movement hardly depends on the voxels, and the stress of the pull is the same nearly everywhere.
        Assert.All(checks.Take(3), it => Assert.Equal(Outcome.Pass, it.Outcome));
        // The other stresses are highest where the bar is held, where they never settle.
        Assert.All(checks.Skip(4), it => Assert.Contains("at the edge of what a support holds", it.Explanation));
        Assert.All(checks.Skip(4), it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
    }

    // Beam theory says 0.16 mm, so 1256 N/mm.
    [Fact]
    public async Task A_cantilever_passes_and_fails_as_beam_theory_says()
    {
        var moved = (200 * 216_000 / (3 * 110_000 * (10_000 / 12.0))) + (1.2 * 200 * 60 / (110_000 / 2.622 * 100));
        var checks = await Check(Asked(
            Need("deflection", max: moved * 1.17), Need("deflection", max: moved * 0.85), Need("deflection", max: moved),
            Need("stiffness", min: 200 / moved * 0.85), Need("stiffness", min: 200 / moved * 1.17), Need("stiffness", min: 200 / moved)));
        Assert.Equal(
            [Outcome.Pass, Outcome.Fail, Outcome.Inconclusive, Outcome.Pass, Outcome.Fail, Outcome.Inconclusive], checks.Select(it => it.Outcome));
    }

    [Fact]
    public async Task A_bar_that_would_bend_for_good_or_very_far_does_not_pass()
    {
        Requirements Pushed(double newtons, params Requirement[] list) =>
            Asked(list) with { Loads = [new Load { Name = "push", Region = "tip", ForceN = [0, 0, -newtons] }] };
        // Titanium yields at 1120 MPa. The held end reaches 6 × 60 × 2800 / 1000 = 1008 MPa, which is over 80% of that, while the
        // tip moves by 2.2 mm.
        var bent = await Check(Pushed(2800, Need("deflection", max: 5), Need("deflection", max: 1)));
        Assert.Equal([Outcome.Inconclusive, Outcome.Fail], bent.Select(it => it.Outcome));
        Assert.Contains("the material may bend for good from 1120 MPa", bent[0].Explanation);
        Assert.Equal([OpenBecause.Bends, null], bent.Select(it => it.Because));
        // At 3.3 mm it moves by over a quarter of its thickness of 10 mm, as a plate that gets stiffer would.
        var thin = Assert.Single(await Check(Pushed(4200, Need("deflection", max: 1))));
        Assert.Equal(Outcome.Inconclusive, thin.Outcome);
        Assert.Contains("more than 25% of its wall of about", thin.Explanation);
        // The tip moves by 8 mm, of a bar of 60 mm.
        var far = Assert.Single(await Check(Pushed(10_000, Need("deflection", max: 1))));
        Assert.Equal(Outcome.Inconclusive, far.Outcome);
        Assert.Contains("more than 10% of its longest side of 6", far.Explanation);
    }

    private static double BarHz(double carriedKg)
    {
        // Rayleigh's method, for a bar held at one end: 33/140 of its mass counts as if it were at the tip, with a mass there. The force that moves the
        // tip by 1 mm is from beam theory, with shear.
        var material = MaterialList.Starter.Find("ti-6al-4v-lpbf-as-built")!;
        var (stiff, poisson) = (material.YoungsModulusMPa!.Value, material.PoissonsRatio!.Value);
        const double length = 60, side = 10, area = side * side, second = side * side * side * side / 12;
        var perNewton = (length * length * length / (3 * stiff * second)) + (length * 2 * (1 + poisson) / (stiff * area * 5 / 6));
        var tonnes = ((material.DensityKgPerMm3!.Value * area * length * 33 / 140) + carriedKg) / 1000;
        return Math.Sqrt(1 / (perNewton * tonnes)) / (2 * Math.PI);
    }

    [Fact]
    public async Task A_bar_shakes_as_beam_theory_says_and_passes_only_if_the_file_says_what_it_carries()
    {
        static CarriedMass Motor(double out_) => new() { Region = "tip", Kg = 0.5, OffsetMm = new() { X = out_, Y = 0, Z = 0 } };
        async Task<RequirementResult> Of(double min, params CarriedMass[]? carries) =>
            Assert.Single(await Check(Asked(new Requirement { Check = "min_frequency", Min = [min] }) with { Carries = carries, Loads = null }));

        var (bare, heavy) = (BarHz(0), BarHz(0.5));
        var passes = await Of(bare / 1.2);
        Assert.True(passes.Outcome == Outcome.Pass, passes.Explanation);
        Assert.InRange(passes.Values[0] / bare, 0.95, 1.05);
        Assert.Contains("carries nothing", passes.Method);
        Assert.Equal(Outcome.Fail, (await Of(bare * 1.2)).Outcome);

        var carrying = await Of(heavy / 1.2, Motor(0));
        Assert.True(carrying.Outcome == Outcome.Pass, carrying.Explanation);
        Assert.InRange(carrying.Values[0] / heavy, 0.95, 1.05);
        Assert.True((await Of(1, Motor(20))).Values[0] < carrying.Values[0] * 0.85);

        var unknown = await Of(1, null);
        Assert.Equal((Outcome.Inconclusive, (Protocol.OpenBecause?)null), (unknown.Outcome, unknown.Because));
        Assert.InRange(unknown.Values[0] / bare, 0.95, 1.05);
        Assert.Contains("doesn't say what the part carries", unknown.Explanation);
    }

    [Fact]
    public async Task A_pressed_bar_buckles_as_Euler_says_and_a_load_that_repeats_has_a_factor()
    {
        var asked = Asked(Need("buckling_factor", min: 20, load: "press"), Need("buckling_factor", min: 2, load: "press"),
            Need("fatigue_factor", min: 1, load: "pull") with { Repeats = Repeats.Released }, Need("max_stress", max: 1000, load: "pull"));
        asked = asked with
        {
            Loads = [.. asked.Loads!, new Load { Name = "press", Region = "tip", ForceN = [-1000, 0, 0] }],
            Fatigue = new() { StrengthMpa = 200, Cycles = 1e7, Source = "our example" },
        };
        var checks = await Check(asked, 0.5, ("Depth", 5));
        var material = MaterialList.Starter.Find("ti-6al-4v-lpbf-as-built")!;
        var expected = Math.PI * Math.PI * material.YoungsModulusMPa!.Value * (10 * 5 * 5 * 5 / 12.0) / (4 * 60 * 60) / 1000;
        Assert.True(checks[0].Outcome == Outcome.Fail, checks[0].Explanation);
        Assert.InRange(checks[0].Values[0] / expected, 0.95, 1.05);
        Assert.True(checks[1].Outcome == Outcome.Inconclusive, checks[1].Explanation);
        Assert.Contains("can't pass this check yet", checks[1].Explanation);

        Assert.Equal(Outcome.Inconclusive, checks[2].Outcome);
        var half = checks[3].Values[0] / 2;
        Assert.Equal(1 / ((half / 200) + (half / material.YieldStrengthMPa!.Value)), checks[2].Values[0], 1e-6);
        Assert.Contains("10,000,000 times", checks[2].Method);
    }

    [Fact]
    public async Task What_has_no_answer_says_why()
    {
        var need = Need("deflection", max: 1);
        var loose = Assert.Single(await Check(Asked(need) with { Supports = [new Support { Region = "root", Fixed = [Axis.X] }] }, 1));
        Assert.StartsWith("The supports don't hold the part still", loose.Explanation);
        Assert.Empty(loose.Values);

        var thin = Assert.Single(await Check(Asked(need), 0.8, ("Depth", 3)));
        Assert.Contains("which is less than 4 voxels", thin.Explanation);
        Assert.Empty(thin.Values);
        // Exactly four voxels is enough.
        var enough = Assert.Single(await Check(Asked(need), 0.5, ("Depth", 2)));
        Assert.True(enough.Values.Count == 1, enough.Explanation);

        var slotted = Assert.Single(await Check(Asked(need), 0.5, ("Slot", 0.75)));
        Assert.Contains("which is less than 3 voxels", slotted.Explanation);
        Assert.Empty(slotted.Values);
    }

    [Fact]
    public async Task A_result_says_how_the_stiffness_was_measured_and_how_much_it_varied()
    {
        var result = Assert.Single(await Check(Asked(Need("deflection", max: 1)) with { Material = "petg-fdm" }, 1));

        Assert.Contains("Young's modulus 1.4 GPa (Printed upright", result.Method);
        Assert.Matches(@"Poisson's ratio 0\.33 \(.*samples from 0\.23 to 0\.42", result.Method);
    }

    [Fact]
    public void A_material_value_without_a_source_is_never_guessed()
    {
        var known = Checks.Materials.MaterialList.Starter.Find("petg-fdm")!;
        Assert.Equal((new Solver.ElasticMaterial(1400, 0.33), null), RequirementChecks.Elastic(known));
        var (none, problem) = RequirementChecks.Elastic(known with { PoissonsRatio = null });
        Assert.Null(none);
        Assert.Contains("has no Poisson's ratio with a source", problem);
        (none, problem) = RequirementChecks.Elastic(known with { YoungsModulus = null });
        Assert.Null(none);
        Assert.Contains("has no Young's modulus with a source", problem);
    }

    [Fact]
    public void Buckling_never_takes_the_time_of_a_check_that_can_pass()
    {
        var asked = Asked(Need("buckling_factor", min: 3, load: "pull"), Need("deflection", max: 1), new() { Check = "min_frequency", Min = [1] },
            Need("max_stress", max: 1, load: "pull"), Need("buckling_factor", min: 3), new() { Check = "mass", Max = [1] });
        Assert.Equal(["mass", "min_frequency", "max_stress", "deflection", "buckling_factor", "buckling_factor"], RequirementChecks.InOrder(asked).Select(it => it.Item.Check));
        Assert.Equal([5, 2, 3, 1, 0, 4], RequirementChecks.InOrder(asked).Select(it => it.Index));
    }

    [Fact]
    public async Task A_load_that_buckling_needs_again_keeps_what_was_saved_for_it()
    {
        await using var worker = await WorkerProcess.Start();
        worker.KeepFields = true;
        worker.Requirements = Asked(Need("deflection", max: 1), Need("deflection", max: 1, load: "pull"), Need("buckling_factor", min: 3), Need("buckling_factor", min: 3, load: "pull"));
        var result = await worker.Build(Bar, 1);
        Assert.All(result.Checks, it => Assert.Single(it.Values));
        Assert.Equal(["pull", "push"], result.Simulations!.Select(it => it.Load));
        Assert.All(result.Simulations!, it => Assert.NotNull(it.MovementMm));
        Assert.Equal(2, result.Simulations!.Select(it => it.VdbPath).OfType<string>().Distinct().Count());
    }

    [Fact]
    public async Task The_regions_that_hold_and_carry_get_an_area_to_propose_without_any_load()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = Asked(new Requirement { Check = "min_frequency", Min = [1] }) with
        {
            Loads = null,
            Carries = [new() { Region = "tip", Kg = 0.1, OffsetMm = new() { X = 0, Y = 0, Z = 0 } }],
        };
        var regions = (await worker.Build(Bar, 1)).Regions.ToDictionary(it => it.Name, it => it.WholeAreaMm2);
        Assert.InRange(regions["root"] ?? 0, 95, 105);
        Assert.InRange(regions["tip"] ?? 0, 95, 105);
    }

    [Fact]
    public async Task Another_check_that_needs_smaller_voxels_goes_first()
    {
        // 9.9 mm is too close to 10 mm to be sure, so the part is built again anyway.
        var checks = await Check(Asked(Need("deflection", max: 1), new() { Check = "min_wall", Min = [9.9] }), 1);
        Assert.NotNull(checks[1].FinerVoxelSizeMm);
        Assert.Equal("Not simulated, because min_wall needs smaller voxels first.", checks[0].Explanation);
    }

    [Fact]
    public async Task A_part_that_will_not_be_built_again_is_simulated_anyway_and_nothing_else_changes()
    {
        var asked = Asked(Need("deflection", max: 1), new() { Check = "min_wall", Min = [9.9] });
        var alone = await Check(asked with { List = [asked.List[0]] }, 1);
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = asked;
        worker.AlwaysSimulate = true;
        var checks = (await worker.Build(Bar, 1)).Checks;
        Assert.NotEmpty(checks[0].Values);
        Assert.Equal((alone[0].Outcome, alone[0].Explanation), (checks[0].Outcome, checks[0].Explanation));
        Assert.Equal(alone[0].Values, checks[0].Values);
        Assert.Equal(Outcome.Inconclusive, checks[1].Outcome);
        Assert.NotNull(checks[1].FinerVoxelSizeMm);
    }

    [Theory]
    [InlineData(0.5, 0.5)]
    [InlineData(0.3, 0.25)]  // Two of its voxels would be 0.5 mm.
    [InlineData(0.1, 0.25)]  // Never smaller than the part was built with.
    [InlineData(null, 0.25)] // As it was asked for.
    public async Task A_part_that_was_built_again_is_simulated_on_larger_voxels_made_from_it(double? largestMm, double simulatedMm)
    {
        Requirement[] list = [Need("deflection", max: 1), Need("deflection", max: 1, load: "pull"), new() { Check = "min_wall", Min = [3] }];
        var (checks, run) = await Simulate(largestMm, list);
        Assert.Equal([simulatedMm, simulatedMm, 0.25], checks.Select(it => it.VoxelSizeMm));
        Assert.Equal((simulatedMm, simulatedMm * 2), (run.VoxelSizeMm, run.ComparedWithMm));
        Assert.Equal((int)Math.Round(60 * 10 * 10 / Math.Pow(simulatedMm, 3)), run.Elements);
        Assert.Contains($"on voxels of {simulatedMm} mm, compared with {simulatedMm * 2} mm", checks[0].Method);
        // Beam theory and Hooke's law, with the 5% of decision 32. Smaller voxels follow the bar's sides more closely, so it moves up to 2.5%
        // less than one that was built with the larger ones, and is closer to the theory.
        const double moves = (200 * 216_000 / (3 * 110_000 * (10_000 / 12.0))) + (1.2 * 200 * 60 / (110_000 / 2.622 * 100));
        Assert.Equal(moves, checks[0].Values[0], moves * 0.05);
        const double stretches = 5000.0 * 60 / (110_000 * 100);
        Assert.Equal(stretches, checks[1].Values[0], stretches * 0.05);
        // What is decided is the same as for a part that was built with those voxels.
        var straight = await Check(Asked(list[..2]), simulatedMm);
        foreach (var i in new[] { 0, 1 })
        {
            Assert.Equal(straight[i].Outcome, checks[i].Outcome);
        }
    }

    [Theory]
    [InlineData("Depth", 2, 0.5)]    // 4 voxels of 0.5 mm.
    [InlineData("Depth", 1.8, 0.25)] // 3.6, which the surface could measure as well if it had voxels of 0.5 mm.
    [InlineData("Slot", 1.6, 0.5)]
    [InlineData("Slot", 1.3, 0.25)]  // Less than 3 voxels of 0.5 mm.
    public async Task Larger_voxels_need_as_many_through_a_wall_and_a_gap_as_any_others(string name, double mm, double simulatedMm)
    {
        var (checks, run) = await Simulate(0.5, [Need("deflection", max: 1000)], (name, mm));
        Assert.Equal(simulatedMm, checks[0].VoxelSizeMm);
        Assert.Equal(simulatedMm, run.VoxelSizeMm);
        Assert.Single(checks[0].Values);
    }

    [Fact]
    public async Task How_a_part_shakes_keeps_the_voxels_that_its_walls_need_for_that()
    {
        // 2.5 mm is 5 voxels of 0.5 mm, which are enough for a load but not for a frequency.
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = Asked(Need("deflection", max: 1000), new() { Check = "min_frequency", Min = [10] }) with { Carries = [] };
        worker.LargestSimulationVoxelMm = 0.5;
        var checks = (await worker.Build(Bar, 0.25, ("Depth", 2.5))).Checks;
        Assert.Equal([0.5, 0.25], checks.Select(it => it.VoxelSizeMm));
        Assert.Equal([Outcome.Inconclusive, Outcome.Pass], checks.Select(it => it.Outcome));
        Assert.Contains("on voxels of 0.25 mm, compared with 0.5 mm", checks[1].Method);
    }

    private static async Task<(IReadOnlyList<RequirementResult> Checks, SimulationRun Run)> Simulate(double? largestMm, Requirement[] list, params (string, double)[] parameters)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = Asked(list);
        worker.LargestSimulationVoxelMm = largestMm;
        var result = await worker.Build(Bar, 0.25, parameters);
        return (result.Checks, result.Simulations!.Single(it => it.Load == "push"));
    }

    [Fact]
    public void Nobody_is_told_to_use_larger_voxels_where_Patina_chose_them()
    {
        string Said(SimulationLimits limits, double? largestMm) => Assert.Single(RequirementChecks.Run(
            new Cube(), new(1000, default, new(10)), Asked(Need("deflection", max: 1)), new Simulation(new Cube(), "regions", limits, null, largestMm))).Explanation;
        foreach (var limits in new SimulationLimits[] { new(TimeSpan.Zero, 4096), new(TimeSpan.FromMinutes(1), 1) })
        {
            Assert.Contains("Use larger voxels", Said(limits, null));
            Assert.DoesNotContain("arger voxels", Said(limits, 1));
            Assert.Contains("make the part smaller", Said(limits, 1));
            // Somebody asked for these, and would get larger ones by asking for 0.25 mm.
            Assert.Contains("or start with 0.25 mm voxels", Said(limits, 0.125));
        }
    }

    [Fact]
    public void A_simulation_stays_within_its_time_and_memory_and_a_failed_one_is_not_repeated()
    {
        var part = new Cube();
        var asked = Asked(Need("deflection", max: 1));
        var slow = RequirementChecks.Run(part, new(1000, default, new(10)), asked, new Simulation(part, null, new SimulationLimits(TimeSpan.Zero, 4096)));
        Assert.Contains("stopped to stay within the time limit", Assert.Single(slow).Explanation);
        // Reading the regions only then could use up the time that is left for saving the part.
        Assert.Null(new Simulation(part, "regions", new SimulationLimits(TimeSpan.Zero, 4096)).WholeAreaMm2("tip"));
        Assert.Equal(0, part.RegionsRead);

        var large = RequirementChecks.Run(part, new(1000, default, new(10)), asked with { List = [Need("deflection", max: 1), Need("max_stress", max: 1)] },
            new Simulation(part, "regions", new SimulationLimits(TimeSpan.FromMinutes(1), 1)));
        Assert.All(large, it => Assert.Contains("GB is allowed", it.Explanation));
        // So that the benchmark tries a size in between to confirm a pass, which it mustn't for any other reason.
        Assert.All([.. slow, .. large], it => Assert.Equal((Outcome.Inconclusive, true), (it.Outcome, it.RanOut)));
        Assert.Equal(1, part.Cut);
    }

    [Fact]
    public void A_load_that_only_the_larger_voxels_can_not_place_still_has_a_number()
    {
        // At 2 mm voxels, too much of this load lands on what the support holds.
        var part = new Cube();
        var asked = Asked(Need("deflection", max: 1, load: "press")) with { Loads = [new Load { Name = "press", Region = "side", ForceN = [0, 0, -100] }] };
        var it = Assert.Single(RequirementChecks.Run(part, new(1000, default, new(10)), asked, new Simulation(part, "regions")));
        Assert.Single(it.Values);
        Assert.Equal(Outcome.Inconclusive, it.Outcome);
        Assert.Contains("couldn't be compared with 2 mm voxels", it.Explanation);
        Assert.Contains("a support holds still", it.Explanation);
    }

    [Fact]
    public void A_region_that_only_the_larger_voxels_can_not_find_still_has_a_number()
    {
        var part = new Cube(hasPin: true);
        var it = Assert.Single(RequirementChecks.Run(
            part, new(1040, default, new(10)), Asked(Need("deflection", max: 1, region: "pin")), new Simulation(part, "regions")));
        Assert.Single(it.Values);
        Assert.Equal(Outcome.Inconclusive, it.Outcome);
        Assert.Contains("couldn't be compared with 2 mm voxels", it.Explanation);
        Assert.Contains("the region pin", it.Explanation);
    }

    /// <summary>10 voxels of 1 mm wide, without PicoGK. It can have a pin on top that is one voxel thick and 4 mm high.</summary>
    /// <param name="save">Stands in for writing the file of a load.</param>
    internal sealed class Cube(bool hasPin = false, Action<IEnumerable<Geometry.FieldValue>>? save = null) : Geometry.IPrintablePart, Geometry.ISolidPart
    {
        public int Cut { get; private set; }
        public int RegionsRead { get; private set; }

        public float VoxelSizeMm => 1;

        public Geometry.SolidCubes FindSolid(long mostBytes = long.MaxValue, CancellationToken cancel = default, int voxelsAlong = 1)
        {
            Cut++;
            byte[] cube = [.. Enumerable.Repeat(byte.MaxValue, 1000)];
            if (!hasPin)
                return new(10, 10, 10, default, cube);
            var fill = new byte[1400];
            cube.CopyTo(fill, 0);
            for (var z = 10; z < 14; z++)
                fill[5 + (10 * (5 + (10 * z)))] = byte.MaxValue;
            return new(10, 10, 14, default, fill);
        }

        public IReadOnlyList<Geometry.RegionSurface> FindRegionSurfaces(string vdbPath)
        {
            RegionsRead++;
            return [Face("root", 0, -1), Face("tip", 10, 1), Side(), Region("pin", [(new(5.5f, 5.5f, 14), System.Numerics.Vector3.UnitZ)])];
        }

        public IReadOnlyList<System.Numerics.Vector3> FindWholeAreas(
            Geometry.RegionSurface region, IReadOnlyList<(System.Numerics.Vector3 MiddleMm, System.Numerics.Vector3 AreaMm2)> surface, CancellationToken cancel = default) => throw new NotSupportedException();

        public IReadOnlyList<Geometry.PartPiece> FindPieces() => [new(1000, default, new(10))];
        public Geometry.PartSize Measure() => throw new NotSupportedException();
        public IReadOnlyList<(System.Numerics.Vector3 MiddleMm, System.Numerics.Vector3 AreaMm2)> FindSurface() => [.. FindRegionSurfaces("").SelectMany(it => it.Patches)];
        public IReadOnlyList<Geometry.ThinPlace> FindThinWalls(double limitMm, CancellationToken cancel = default, Geometry.MarkedSurface? region = null) => limitMm is > 3.7 and < 4 ? [] : throw new NotSupportedException();
        public IReadOnlyList<Geometry.ThinPlace> FindNarrowGaps(double limitMm, CancellationToken cancel = default, Geometry.MarkedSurface? region = null) => limitMm == 3 ? [] : throw new NotSupportedException();
        public Geometry.MarkedSurface FindMarked(string vdbPath, string name) => throw new NotSupportedException();
        public IReadOnlyList<Geometry.RoundHole> FindRoundHoles(double fromMm, double toMm) => throw new NotSupportedException();
        public IReadOnlyList<Geometry.Overhang> FindOverhangs(double limitDegrees, System.Numerics.Vector3 up, double bridgeMm = 0) => throw new NotSupportedException();
        public IReadOnlyList<Geometry.PartPiece> FindSealedVoids() => throw new NotSupportedException();
        public void SaveStl(string path) => throw new NotSupportedException();
        public void SaveWithFields(string path, IEnumerable<Geometry.FieldValue> values) => (save ?? throw new NotSupportedException())(values);
        public void Dispose() { }

        private static Geometry.RegionSurface Region(string name, (System.Numerics.Vector3, System.Numerics.Vector3 AreaMm2)[] patches) =>
            new(name, patches);

        // The top, with only half of the strip beside the root.
        private static Geometry.RegionSurface Side() => Region("side",
            [.. from x in Enumerable.Range(0, 10) from y in Enumerable.Range(0, 10) where x > 0 || y < 5 select (new System.Numerics.Vector3(x + 0.5f, y + 0.5f, 10), System.Numerics.Vector3.UnitZ)]);

        private static Geometry.RegionSurface Face(string name, float x, int side) => Region(name,
            [.. from y in Enumerable.Range(0, 10) from z in Enumerable.Range(0, 10) select (new System.Numerics.Vector3(x, y + 0.5f, z + 0.5f), new System.Numerics.Vector3(side, 0, 0))]);
    }
}
