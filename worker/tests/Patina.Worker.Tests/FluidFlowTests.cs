using Patina.Checks;
using Patina.Checks.Materials;
using Patina.Protocol;
using Xunit;
using Outcome = Patina.Protocol.Outcome;

namespace Patina.Worker.Tests;

/// <summary>What flows through a part, and the checks that need it (#73).</summary>
public sealed class FluidFlowTests
{
    private static readonly Protocol.FluidProperties Oil = new()
    {
        DensityKgPerM3 = 870,
        HeatCapacityJPerKgK = 2000,
        ViscosityPaS = 0.03,
        ConductivityWPerMK = 0.13,
        Source = "a data sheet",
    };

    private static readonly Fluid Hot = new()
    {
        Name = "hot",
        Inlet = "hot_in",
        Outlet = "hot_out",
        Known = KnownFluid.Water,
        VolumeFlowM3PerS = 2e-3 / 60,
        InletCelsius = 60,
    };

    private static readonly Fluid Cold = new()
    {
        Name = "cold",
        Inlet = "cold_in",
        Outlet = "cold_out",
        Properties = Oil,
        MassFlowKgPerS = 0.05,
        InletCelsius = 15,
    };

    private static readonly Requirement Drop = new() { Check = "pressure_drop", Max = [2000], Fluid = "hot" };
    private static readonly Requirement Heat = new() { Check = "heat_transfer", Min = [500] };

    // A block with a round channel for "hot" and a square one for "cold".
    private const string Exchanger = """
        [MaxSize(40, 40, 40)]
        public sealed class Test : IDesign
        {
            public Fluids Fluids { get; } = new();

            public Voxels Build(Library lib)
            {
                var block = new Plate(new(0, 0, 0), new(20, 30, 12)).Build(lib);
                var hot = new BoltHole(new(0, 8, 6), Vector3.UnitX, 6, 20).Build(lib);
                hot.BoolIntersect(block);
                var cold = new Plate(new(0, 17, 3), new(20, 24, 9)).Build(lib);
                var part = block.voxBoolSubtract(hot);
                part.BoolSubtract(cold);
                Fluids.Fill("hot", hot);
                Fluids.Fill("cold", cold);
                Fluids.Open("hot_in", "hot", Slab(lib, 0, 8));
                Fluids.Open("hot_out", "hot", Slab(lib, 20, 8));
                Fluids.Open("cold_in", "cold", Slab(lib, 20, 20));
                Fluids.Open("cold_out", "cold", Slab(lib, 0, 20));
                return part;
            }

            private static Voxels Slab(Library lib, float x, float y) => new Plate(new(x - 1, y - 5, 0), new(x + 1, y + 5, 12)).Build(lib);
        }
        """;

    // The round channel is 6 wide and the square one 7 by 6, both 20 long, with 6 between their middles' nearest sides.
    private static readonly FlowChannels Round = new(ChannelKind.Round, 1, Math.PI * 9, Math.PI * 6 * 20, 6, 20);
    private static readonly FlowChannels Square = new(ChannelKind.Rectangular, 1, 42, 26 * 20, 4 * 42 / 26.0, 20, 6 / 7.0);

    // The formulas get the sizes that were measured on the part. They have to give what they give for the sizes that were drawn.
    [Fact]
    public async Task Both_checks_give_the_number_for_the_drawn_sizes_and_stay_inconclusive()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { Material = "alsi10mg-lpbf-as-built", List = [Drop, new() { Check = "single_body" }, Heat], Fluids = [Hot, Cold] };

        var result = await worker.Build(Exchanger, 0.25);

        Assert.Equal([Outcome.Inconclusive, Outcome.Pass, Outcome.Inconclusive], result.Checks.Select(it => it.Outcome));
        var (drop, heat) = (result.Checks[0], result.Checks[2]);
        Assert.Equal(("hot", "Pa", "W"), (drop.Requirement.Fluid, drop.Unit, heat.Unit));
        Assert.Contains("one round channel of ", drop.Explanation);
        Assert.Contains("counterflow", heat.Method);

        FluidStream Stream(Fluid it, FlowChannels channels) => new(it.Name, FlowingFluids.Of(it)!, FlowingFluids.MassFlowKgPerS(it), it.InletCelsius!.Value, channels);
        var conductivity = MaterialList.Starter.Find("alsi10mg-lpbf-as-built")!.ThermalConductivityWPerMmK!.Value * 1000;
        // Heat goes through all of the metal round the channels, by the same cut through what was drawn. A flat wall of 6 mm that lets as
        // much through stands for it.
        var section = ChannelBlockTests.DrawnSection(new(0, 0, 0), new(20, 30, 12),
            (y, z) => (ChannelBlockTests.Hole(y - 8, z - 6, 6, 6, true), ChannelBlockTests.Hole(y - 20.5, z - 6, 7, 6, false)));
        var conductance = section.Conductance(TestContext.Current.CancellationToken)!.Value;
        var wall = SeparatingWall.Spread(6, conductance, 20, conductivity) with
        {
            Left = (hot, cold) => section.Left(conductance, hot / conductivity / 1000, cold / conductivity / 1000, TestContext.Current.CancellationToken),
        };
        var expected = HeatExchanger.Solve(Stream(Hot, Round), Stream(Cold, Square), wall, FlowDirection.Counterflow);
        Assert.InRange(Assert.Single(drop.Values), expected.First.PressureDropPa * 0.97, expected.First.PressureDropPa * 1.03);
        Assert.InRange(Assert.Single(heat.Values), expected.Watts * 0.97, expected.Watts * 1.03);
    }

    [Fact]
    public async Task Without_a_material_or_with_a_leak_there_is_no_number()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [Drop, Heat], Fluids = [Hot, Cold] };
        var bare = await worker.Build(Exchanger, 0.5);
        Assert.Single(bare.Checks[0].Values);
        Assert.Empty(bare.Checks[1].Values);
        Assert.Contains("names no material", bare.Checks[1].Explanation);

        var leaking = await worker.Build(Exchanger.Replace("Fluids.Fill(\"hot\", hot);",
            "part.BoolSubtract(new BoltHole(new(10, 8, 6), Vector3.UnitY, 2, 12).Build(lib)); Fluids.Fill(\"hot\", hot);"), 0.5);
        Assert.All(leaking.Checks, it => Assert.Equal((Outcome.Inconclusive, 0), (it.Outcome, it.Values.Count)));
        Assert.Contains("whose fluids stay apart and get through", leaking.Checks[0].Explanation);
    }

    [Theory]
    [InlineData(0.15, false)]
    [InlineData(0.25, true)]
    public void A_gyroid_with_few_voxels_across_says_that_its_surface_is_less_exact(double voxel, bool isDoubted)
    {
        var sizes = new Geometry.ChannelSizes("hot", Geometry.ChannelOutline.Lattice, 1, 100, 3000, 3, 40, null, System.Numerics.Vector3.UnitX, 0, Geometry.ChannelDoubt.NotStraight);
        var doubt = FlowingFluids.Channels(sizes, voxel).Doubt!;
        Assert.Contains("averages over all of its space", doubt);
        Assert.Equal(isDoubted, doubt.Contains("less than 18 voxels across"));
    }

    [Fact]
    public void A_volume_flow_is_taken_at_the_inlet()
    {
        // Water at 60 °C weighs 983.2 kg/m³.
        Assert.Equal(2e-3 / 60 * 983.2, FlowingFluids.MassFlowKgPerS(Hot), 1e-6);
        Assert.Equal(0.05, FlowingFluids.MassFlowKgPerS(Cold));
        Assert.Equal(870 * 1e-4, FlowingFluids.MassFlowKgPerS(Cold with { MassFlowKgPerS = null, VolumeFlowM3PerS = 1e-4 }), 12);
        Assert.Null(FlowingFluids.Of(new() { Name = "a", Inlet = "b", Outlet = "c" }));
        Assert.Contains("a data sheet", FlowingFluids.Of(Cold)!.Description);
    }

    public static TheoryData<Fluid> Unusable => new()
    {
        Hot with { Properties = Oil }, // Both water and something else.
        Hot with { MassFlowKgPerS = 1 }, // Two flows.
        Hot with { VolumeFlowM3PerS = 0 },
        Hot with { VolumeFlowM3PerS = -1 },
        Hot with { VolumeFlowM3PerS = double.NaN },
        Hot with { InletCelsius = 101 },
        Hot with { InletCelsius = -1 },
        Cold with { InletCelsius = -274 },
        Cold with { Properties = Oil with { ViscosityPaS = 0 } },
        Cold with { MassFlowKgPerS = double.PositiveInfinity },
    };

    [Theory]
    [MemberData(nameof(Unusable))]
    public void A_flow_that_the_formulas_could_not_use_is_refused(Fluid fluid)
    {
        var error = Assert.Throws<BuildException>(() => RequirementChecks.EnsureValid(new() { List = [], Fluids = [fluid] }));
        Assert.Contains($"What flows through \"{fluid.Name}\" can't be used", error.Message);
    }

    [Fact]
    public void The_checks_need_the_fluids_they_are_about()
    {
        var bare = new Fluid { Name = "cold", Inlet = "cold_in", Outlet = "cold_out" };
        void Fine(Requirement it, params Fluid[] fluids) => RequirementChecks.EnsureValid(new() { List = [it], Fluids = fluids });
        void Refused(Requirement it, params Fluid[] fluids) => Assert.Throws<BuildException>(() => Fine(it, fluids));

        Fine(Drop, Hot);
        Fine(Drop, Hot, bare);
        Fine(Heat, Hot, Cold);
        Refused(Drop);
        Refused(Drop, Cold);
        Refused(Drop, bare with { Name = "hot" });
        Refused(Drop with { Fluid = null }, Hot);
        Refused(Drop with { Max = [0] }, Hot);
        Refused(Drop with { Max = null, Min = [5] }, Hot);
        Refused(Heat);
        Refused(Heat, Hot);
        Refused(Heat, Hot, bare);
        Refused(Heat, Hot, Cold with { InletCelsius = 60 });
        Refused(Heat, Hot, Cold, Cold with { Name = "third", Inlet = "a", Outlet = "b" });
        Refused(Heat with { Fluid = "hot" }, Hot, Cold);
        Refused(new() { Check = "single_body", Fluid = "hot" }, Hot);
    }
}
