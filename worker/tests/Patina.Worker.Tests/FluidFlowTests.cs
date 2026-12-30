using Patina.Protocol;
using Xunit;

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

    [Fact]
    public async Task Both_checks_are_inconclusive_until_channels_are_measured()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [Drop, new() { Check = "single_body" }, Heat], Fluids = [Hot, Cold] };

        var result = await worker.Build(Exchanger, 0.5);

        Assert.Equal([Outcome.Inconclusive, Outcome.Pass, Outcome.Inconclusive], result.Checks.Select(it => it.Outcome));
        foreach (var check in new[] { result.Checks[0], result.Checks[2] })
        {
            Assert.Empty(check.Values);
            Assert.Null(check.FinerVoxelSizeMm);
            Assert.Contains("Patina can't measure the channels of a part yet", check.Explanation);
        }
        Assert.Equal("hot", result.Checks[0].Requirement.Fluid);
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
