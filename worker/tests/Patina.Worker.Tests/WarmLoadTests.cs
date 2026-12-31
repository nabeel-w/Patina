using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Loads that count what the heat list does (#75), from a model to their results, through a real worker.</summary>
public sealed class WarmLoadTests
{
    private const double Length = 60, Width = 10, Modulus = 180_000, PerK = 1.572e-5, StressFree = 20, Warm = 100;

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
                Regions.Mark("side", bar.Face(lib, -Vector3.UnitY));
                Regions.Mark("under", bar.Face(lib, -Vector3.UnitZ));
                Regions.Mark("top", bar.Face(lib, Vector3.UnitZ));
                return bar.Build(lib);
            }
        }
        """;

    private static readonly Load Warmth = new() { Name = "warm", StressFreeCelsius = StressFree };

    private static Requirement Need(string check, double? min = null, double? max = null, string load = "warm", string? region = null) =>
        new() { Check = check, Min = min is null ? null : [min.Value], Max = max is null ? null : [max.Value], Load = load, Region = region, Heated = load == "pull" ? null : true };

    /// <param name="held">Whether the bar can't get longer. It can always get thicker, because nothing holds two opposite sides.</param>
    private static Requirements Asked(bool held, params Requirement[] list) => new()
    {
        Material = "316l-lpbf-as-built",
        Loads = [Warmth, new Load { Name = "pull", Region = "tip", ForceN = [5000, 0, 0] }, new Load { Name = "both", Region = "tip", ForceN = [5000, 0, 0], StressFreeCelsius = StressFree }],
        Supports =
        [
            new Support { Region = "root", Fixed = [Axis.X] }, new Support { Region = "side", Fixed = [Axis.Y] }, new Support { Region = "under", Fixed = [Axis.Z] },
            .. held ? new[] { new Support { Region = "tip", Fixed = [Axis.X] } } : [],
        ],
        Heat = [new HeatEntry { Region = "root", Celsius = Warm }, new HeatEntry { Region = "tip", Celsius = Warm }],
        List = list,
    };

    private static async Task<BuildResult> Build(Requirements asked, double voxelSizeMm = 0.5)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = asked;
        return await worker.Build(Bar, voxelSizeMm);
    }

    [Fact]
    public async Task A_bar_that_cannot_get_longer_has_the_stress_of_its_expansion_and_no_result_passes()
    {
        var built = await Build(Asked(held: true, Need("max_stress", max: 100_000, region: "top"), Need("safety_factor", min: 1), Need("deflection", max: 1000)));
        var stress = Modulus * PerK * (Warm - StressFree);
        Assert.Equal(stress, built.Checks[0].Values[0], stress * 0.005);
        // On the whole surface, it is a little higher at the ends. A marked face stops short of its edges, so the ends aren't held all over.
        Assert.Equal(480 / stress, built.Checks[1].Values[0], 480 / stress * 0.02);
        Assert.All(built.Checks, it =>
        {
            Assert.Equal(Outcome.Inconclusive, it.Outcome);
            Assert.Contains("Thermal expansion of 316L stainless steel, laser powder bed fusion, as built: 15.7 × 10^-6/K", it.Method);
            Assert.Contains("ASTM E228", it.Method);
        });
        Assert.Contains(built.Material!.Properties, it => it.Name == "thermal_expansion");
        // The temperatures are worth showing too, although no requirement asks about them.
        Assert.Equal(Warm, built.Heat!.HottestCelsius!.Value, 0.01);
        Assert.Contains(Checks.SimulationChecks.HeatDoubt, built.Heat.Doubts!);
        var run = Assert.Single(built.Simulations!);
        Assert.Equal(stress, run.StressMpa!.Value, stress * 0.02);
    }

    [Fact]
    public async Task A_free_bar_gets_longer_without_stress_and_other_loads_are_answered_as_before()
    {
        var built = await Build(Asked(held: false,
            Need("deflection", max: 1000), Need("max_stress", max: 100), Need("max_stress", max: 100, load: "pull"), Need("max_stress", max: 100, load: "both"),
            Need("deflection", max: 1, load: "pull"), Need("deflection", max: 1, load: "both"), Need("safety_factor", min: 1)));
        var grown = PerK * (Warm - StressFree) * Math.Sqrt((Length * Length) + (2 * Width * Width));
        Assert.Equal(grown, built.Checks[0].Values[0], grown * 0.01);
        Assert.InRange(built.Checks[1].Values[0], 0, 0.02);
        // Warmth that nothing holds back changes nothing about a pull.
        Assert.Equal(built.Checks[2].Values[0], built.Checks[3].Values[0], 1e-3);
        // The same question with and without warmth.
        Assert.Equal([Outcome.Pass, Outcome.Inconclusive], built.Checks.Skip(4).Take(2).Select(it => it.Outcome));
        Assert.All(built.Checks.Where(it => it.Requirement.Load != "pull"), it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
        Assert.DoesNotContain("expansion", built.Checks[4].Method);
        // What the solver leaves of no stress is no safety factor.
        Assert.Empty(built.Checks[6].Values);
        Assert.Contains("almost no stress", built.Checks[6].Explanation);
        Assert.Equal(["both", "pull", "warm"], built.Simulations!.Select(it => it.Load));
        // An agent sees these numbers too, whatever the requirements ask.
        Assert.All(built.Simulations!, it => Assert.Equal(it.Load != "pull", it.Doubts?.Contains(Checks.SimulationChecks.WarmthDoubt) ?? false));
    }

    [Fact]
    public async Task What_has_no_answer_says_why()
    {
        async Task<string> Why(Requirements asked)
        {
            var found = Assert.Single((await Build(asked, 1)).Checks);
            Assert.Equal(Outcome.Inconclusive, found.Outcome);
            Assert.Empty(found.Values);
            return found.Explanation;
        }
        var asked = Asked(held: true, Need("max_stress", max: 100));
        Assert.Contains("has no thermal expansion with a source", await Why(asked with { Material = "alsi10mg-lpbf-as-built" }));
        // Two temperatures for one place.
        Assert.Contains("The part's temperatures have no answer, and this load needs them.", await Why(asked with
        {
            Heat = [new HeatEntry { Region = "root", Celsius = 20 }, new HeatEntry { Region = "root", Celsius = 90 }],
        }));
        // As warm everywhere as when it has no stress.
        Assert.Contains("almost no stress", await Why(asked with
        {
            Loads = [Warmth with { StressFreeCelsius = Warm }],
            Heat = [new HeatEntry { Region = "root", Celsius = Warm }],
            List = [Need("safety_factor", min: 2)],
        }));
    }

    [Fact]
    public async Task A_load_that_cannot_be_used_stops_the_build()
    {
        async Task<string> Refused(Requirements asked) => (await Assert.ThrowsAnyAsync<Exception>(() => Build(asked, 1))).Message;
        var asked = Asked(held: true, Need("max_stress", max: 100));
        Assert.Contains("needs a heat list", await Refused(asked with { Heat = null }));
        Assert.Contains("above absolute zero", await Refused(asked with { Loads = [Warmth with { StressFreeCelsius = -300 }] }));
        Assert.Contains("can't use the load \"warm\"", await Refused(Asked(held: true, Need("stiffness", min: 1))));
    }
}
