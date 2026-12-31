using Patina.Geometry;
using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>The regions that carry loads and supports can't shrink or move without the user's approval (#89).</summary>
public sealed class RegionLockTests
{
    /// <summary>A bar of 60 × 10 × 10 mm along x, held at one end, whose loaded face an agent could shrink or move.</summary>
    private const string Bar = """
        [MaxSize(80, 60, 60)]
        public sealed class Bar : IDesign
        {
            [Param("Length", Unit = "mm", Min = 10, Max = 60)] public float Length = 60f;
            [Param("Root", Unit = "mm", Min = 1, Max = 10)] public float Root = 10f;

            public Regions Regions { get; } = new();

            public Voxels Build(Library lib)
            {
                var bar = new Plate(new(0, 0, 0), new(60, 10, 10));
                Regions.Mark("root", new Plate(new(0, 0, 0), new(60, 10, Root)).Face(lib, -Vector3.UnitX));
                Regions.Mark("tip", new Plate(new(Length - 20, 0, 0), new(Length, 10, 10)).Face(lib, Vector3.UnitZ));
                return bar.Build(lib);
            }
        }
        """;

    private static readonly RegionLock Tip = Lock("tip", 180, (40, 0, 10), (60, 10, 10));
    private static readonly RegionLock Root = Lock("root", 90, (0, 0, 0), (0, 10, 10));

    private static RegionLock Lock(string region, double area, (double X, double Y, double Z) min, (double X, double Y, double Z) max) => new()
    {
        Region = region,
        MinAreaMm2 = area,
        MinMm = new Point { X = min.X, Y = min.Y, Z = min.Z },
        MaxMm = new Point { X = max.X, Y = max.Y, Z = max.Z },
    };

    private static Requirements Asked(params RegionLock[] locks) => new()
    {
        Material = "ti-6al-4v-lpbf-as-built",
        Loads = [new Load { Name = "push", Region = "tip", ForceN = [0, 0, -200] }],
        Supports = [new Support { Region = "root", Fixed = [Axis.X, Axis.Y, Axis.Z] }],
        List = [new Requirement { Check = "size", Max = [70, 20, 20] }, new Requirement { Check = "deflection", Max = [1], Load = "push" }],
        Regions = ["root", "tip"],
        Locks = locks,
    };

    private static async Task<IReadOnlyList<RequirementResult>> Check(Requirements asked, double voxelSizeMm = 1, params (string Name, double Value)[] parameters)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = asked;
        return (await worker.Build(Bar, voxelSizeMm, parameters)).Checks;
    }

    [Fact]
    public async Task The_area_up_to_the_edges_is_reported_for_the_regions_that_carry_something()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = Asked();
        var root = (await worker.Build(Bar, 0.5)).Regions.Single(it => it.Name == "root");
        // The mark itself stays clear of the edges, so it is much smaller than the end of the bar.
        Assert.InRange(root.AreaMm2, 60, 80);
        Assert.Equal(100, root.WholeAreaMm2!.Value, 2.0);
        worker.Requirements = Asked() with { List = [new Requirement { Check = "size", Max = [70, 20, 20] }] };
        Assert.All((await worker.Build(Bar, 0.5)).Regions, it => Assert.Null(it.WholeAreaMm2));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(0.5)]
    public async Task A_part_that_keeps_its_regions_gets_its_results(double voxelSizeMm)
    {
        var checks = await Check(Asked(Tip, Root), voxelSizeMm);
        Assert.Equal([Outcome.Pass, Outcome.Pass], checks.Select(it => it.Outcome));
    }

    // Bringing the load closer to the support bends the bar far less, so without the limit this would look like a better part.
    [Fact]
    public async Task A_load_that_was_moved_gives_no_result()
    {
        var free = await Check(Asked(), 0.5, ("Length", 30));
        var held = await Check(Asked(Tip, Root), 0.5, ("Length", 30));
        Assert.True(free[1].Outcome == Outcome.Pass, free[1].Explanation);
        Assert.Equal([Outcome.Pass, Outcome.Inconclusive], held.Select(it => it.Outcome));
        Assert.Empty(held[1].Values);
        Assert.Null(held[1].FinerVoxelSizeMm);
        Assert.Contains("The region \"tip\" reaches from (10.75, 0.75, 10) to (29.25, 9.25, 10) mm, and the requirements keep it between (40, 0, 10) and (60, 10, 10) mm.", held[1].Explanation);
        Assert.Contains("ask the user to approve other limits", held[1].Explanation);
    }

    [Fact]
    public async Task A_support_that_shrank_gives_no_result_for_any_load()
    {
        var checks = await Check(Asked(Root), 1, ("Root", 5));
        Assert.Equal([Outcome.Pass, Outcome.Inconclusive], checks.Select(it => it.Outcome));
        Assert.Matches("The region \"root\" has [345][0-9.]* mm² of surface, and the requirements ask for at least 90 mm²", checks[1].Explanation);
    }

    [Fact]
    public async Task Limits_that_cannot_be_used_stop_the_build()
    {
        var error = await Assert.ThrowsAnyAsync<Exception>(() => Check(Asked(Lock("tip", 0, (0, 0, 0), (1, 1, 1)))));
        Assert.Contains("The limits on the region \"tip\" can't be used", error.Message);
    }

    [Fact]
    public void Only_the_regions_that_a_result_depends_on_count()
    {
        var asked = Asked(Lock("tip", 100, (0, 0, 0), (1, 1, 1)), Lock("root", 1, (0, 0, 0), (9, 9, 9)), Lock("web", 100, (0, 0, 0), (9, 9, 9)), Lock("hot", 100, (0, 0, 0), (9, 9, 9))) with
        {
            Loads = [new Load { Name = "push", Region = "tip", ForceN = [1, 0, 0] }, new Load { Name = "pull", Region = "root", ForceN = [1, 0, 0] }, new Load { Name = "warm", StressFreeCelsius = 20 }],
            Heat = [new HeatEntry { Region = "hot", Watts = 5 }],
        };
        string? Problem(string check, string? load = null, string? region = null, bool heat = false) =>
            RegionLocks.Problem(new Requirement { Check = check, Load = load, Region = region }, asked, heat, check == "min_frequency", [.. new[] { "tip", "root", "web", "hot" }.Select(name => new PartRegion(name, 50, new(1), new(1)))], _ => 50, 0.5f);
        Assert.Null(Problem("mass"));
        Assert.Null(Problem("deflection", "pull"));
        Assert.Contains("\"tip\"", Problem("deflection", "push"));
        Assert.Contains("\"web\"", Problem("max_stress", "pull", "web"));
        Assert.Contains("\"web\"", Problem("min_wall", region: "web"));
        Assert.DoesNotContain("\"tip\"", Problem("max_stress", "pull", "web"));
        Assert.Contains("\"hot\"", Problem("max_temperature", heat: true));
        Assert.Contains("\"hot\"", Problem("max_stress", "warm"));
        Assert.DoesNotContain("\"tip\"", Problem("max_stress", "warm"));

        // How the part shakes depends on what holds it and on what it carries, and on no load.
        Assert.Null(Problem("min_frequency"));
        asked = asked with { Carries = [new CarriedMass { Region = "web", Kg = 1, OffsetMm = new() { X = 0, Y = 0, Z = 0 } }] };
        Assert.Contains("\"web\"", Problem("min_frequency"));
        Assert.Null(Problem("deflection", "pull"));
    }

    [Fact]
    public void An_edge_can_be_up_to_a_voxel_out_but_an_area_cannot_be_smaller()
    {
        string? Problem(double area, float x, float voxel = 0.5f) =>
            RegionLocks.Problem(new Requirement { Check = "deflection", Load = "push" }, Asked(Lock("tip", 100, (0, 0, 5), (10, 10, 5))), false, false, [new PartRegion("tip", area, new(0, 0, 5), new(x, 10, 5))], _ => area, voxel);
        Assert.Null(Problem(100, 10));
        Assert.Null(Problem(100, 10.5f));
        Assert.NotNull(Problem(100, 10.6f));
        Assert.Null(Problem(100, 10.6f, voxel: 1));
        Assert.NotNull(Problem(99.9, 10));
        // Not marked at all, or without any of the surface, is never "kept".
        Assert.NotNull(RegionLocks.Problem(new Requirement { Check = "deflection", Load = "push" }, Asked(Tip), false, false, [], _ => 200, 0.5f));
        Assert.Contains("no time left", RegionLocks.Problem(
            new Requirement { Check = "deflection", Load = "push" }, Asked(Tip), false, false, [new PartRegion("tip", 200, new(40, 0, 10), new(60, 10, 10))], _ => null, 0.5f));
    }
}
