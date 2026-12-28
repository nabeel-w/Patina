using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>The maximum temperature check, from a model to its results, through a real worker (#57).</summary>
public sealed class HeatCheckTests
{
    /// <summary>A bar of 60 × 10 × 10 mm along x.</summary>
    private const string Bar = """
        [MaxSize(80, 60, 60)]
        public sealed class Bar : IDesign
        {
            public Regions Regions { get; } = new();

            public Voxels Build(Library lib)
            {
                var bar = new Plate(new(0, 0, 0), new(60, 10, 10));
                Regions.Mark("root", bar.Face(lib, -Vector3.UnitX));
                Regions.Mark("tip", bar.Face(lib, Vector3.UnitX));
                Regions.Mark("top", bar.Face(lib, Vector3.UnitZ));
                return bar.Build(lib);
            }
        }
        """;

    private const double Watts = 10;
    private const double RootCelsius = 20;

    private static Requirements Asked(string material = "alsi10mg-lpbf-as-built", params Requirement[] list) => new()
    {
        Material = material,
        Heat =
        [
            new HeatEntry { Region = "tip", Watts = Watts },
            new HeatEntry { Region = "root", Celsius = RootCelsius },
        ],
        List = list.Length > 0 ? list : [new() { Check = "max_temperature", Max = [80] }],
    };

    /// <summary>Builds the bar, and reads the temperature file before the worker's folder goes.</summary>
    private static async Task<(BuildResult Built, byte[]? Temperatures)> BuildAndRead(Requirements asked, double voxelSizeMm = 0.5)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = asked;
        var built = await worker.Build(Bar, voxelSizeMm);
        return (built, built.TemperatureField is { } it ? await File.ReadAllBytesAsync(it.Path, TestContext.Current.CancellationToken) : null);
    }

    private static async Task<BuildResult> Build(Requirements asked, double voxelSizeMm = 0.5) => (await BuildAndRead(asked, voxelSizeMm)).Built;

    [Fact]
    public async Task A_bar_heated_at_one_end_is_as_much_hotter_there_as_conduction_says()
    {
        var (built, bytes) = await BuildAndRead(Asked(list: [
            new() { Check = "max_temperature", Max = [80] },
            new() { Check = "max_temperature", Max = [-10], Region = "top" }]));

        // Q L / (k A), with 124 W/(m K) from the material list: 10 W through 0.06 m of 1e-4 m².
        var tip = RootCelsius + (Watts * 0.060 / (124 * 1e-4));
        var (whole, top) = (built.Checks[0], built.Checks[1]);
        Assert.All(built.Checks, it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
        Assert.Equal(tip, whole.Values[0], (tip - RootCelsius) * 0.02);
        Assert.Equal("degC", whole.Unit);
        Assert.Contains("the simulation gives a temperature of", whole.Explanation);
        Assert.Contains("simulation is still being tested", whole.Explanation);
        Assert.Contains("Steady heat conduction on voxels of 0.5 mm, compared with 1 mm (Patina voxel heat solver 1)", whole.Method);
        Assert.True(whole.Places![0].AtMm.X > 59, "The hottest place is at the heated end.");
        // The top's hottest place is its edge at the heated end.
        Assert.Equal(tip, top.Values[0], (tip - RootCelsius) * 0.03);

        // What the window colours, and what the agent reads.
        var field = built.TemperatureField!;
        Assert.Equal(tip, field.HighestCelsius, (tip - RootCelsius) * 0.02);
        Assert.Equal(RootCelsius, field.LowestCelsius, (tip - RootCelsius) * 0.02);
        Assert.Equal(field.Triangles * 5, bytes!.Length);
        var heat = built.Heat!;
        Assert.Null(heat.Error);
        Assert.Equal(1, heat.ComparedWithMm);
        Assert.Equal(tip, heat.HottestCelsius!.Value, (tip - RootCelsius) * 0.02);
        Assert.Equal("tip", heat.HottestCelsius.Region);
    }

    [Fact]
    public async Task What_has_no_answer_says_why()
    {
        var material = Assert.Single((await Build(Asked("ti-6al-4v-lpbf-heat-treated"), 1)).Checks);
        Assert.Contains("has no thermal conductivity with a source", material.Explanation);
        Assert.Empty(material.Values);

        var none = await Build(Asked() with { Heat = [new HeatEntry { Region = "tip", Watts = Watts }] }, 1);
        Assert.Contains("Nothing in requirements.yaml sets the part's temperature", Assert.Single(none.Checks).Explanation);
        Assert.Contains("Nothing in requirements.yaml sets", none.Heat!.Error);
        Assert.Null(none.TemperatureField);
    }

    [Fact]
    public async Task Without_a_heat_check_nothing_is_simulated()
    {
        var built = await Build(Asked(list: [new() { Check = "single_body" }]), 1);
        Assert.Null(built.Heat);
        Assert.Null(built.TemperatureField);
    }

    [Fact]
    public void A_part_cooled_below_every_given_temperature_is_compared_by_its_own_spread()
    {
        // A region kept at 20 degC, and heat taken out elsewhere, so the part is from 10 to 14 degC.
        System.Numerics.Vector3 At(float x) => new(x, 0, 0);
        Solver.SurfacePatch[] patches = [new(At(0), new(0, 0, 1)), new(At(1), new(0, 0, 1)), new(At(2), new(0, 0, 1))];
        var solved = new SolvedHeat(null!, null, null, "Test heat solver 1", 20);
        var same = RequirementChecks.Hottest(patches, [14, 13, 10], [14, 13, 10], solved);
        Assert.Equal(14, same.Celsius);
        Assert.Equal(0, same.RiseK.Difference);
        var apart = RequirementChecks.Hottest(patches, [14, 13, 10], [13.6, 13, 10], solved);
        Assert.Equal(0.1, apart.RiseK.Difference, 1e-9);
    }
}
