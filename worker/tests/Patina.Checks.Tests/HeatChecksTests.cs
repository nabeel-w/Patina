using System.Reflection;
using Patina.Checks.Fluids;
using Patina.Checks.Formulas;
using Xunit;

namespace Patina.Checks.Tests;

public class HeatChecksTests(ITestOutputHelper output)
{
    // Twenty round channels of 2 mm and 500 mm long.
    private static readonly FlowChannels Pipes = new(ChannelKind.Round, 20, Math.PI, Math.PI * 2 * 500, 2, 500);
    private static readonly SeparatingWall Wall = new(1, 60_000, 130);

    private static FluidStream Water(string name, double kgPerS, double celsius, FlowChannels? channels = null) =>
        new(name, WorkingFluid.Water, kgPerS, celsius, channels ?? Pipes);

    /// <summary>
    /// The same exchanger, with every step written out here: a fluid a little like water whose properties never change, so that
    /// nothing has to be repeated, laminar on both sides. The numbers are ours.
    /// </summary>
    [Theory]
    [InlineData(FlowDirection.Counterflow)]
    [InlineData(FlowDirection.Parallel)]
    public void Puts_the_films_and_the_wall_together(FlowDirection direction)
    {
        var fluid = WorkingFluid.Own(new(1000, 4000, 1e-3, 0.6), "this test");
        var hot = new FluidStream("hot", fluid, 0.02, 80, Pipes);
        var cold = new FluidStream("cold", fluid, 0.04, 20, Pipes);
        var found = HeatExchanger.Solve(cold, hot, Wall, direction);

        // 0.02 kg/s through 20 channels of π mm²: 0.3183 m/s, and Re = 1000 × 0.3183 × 0.002 / 0.001.
        var speed = 0.02 / 1000 / (20 * Math.PI * 1e-6);
        Assert.Equal(speed, found.Second.VelocityMPerS, 12);
        Assert.Equal(speed * 2000, found.Second.Reynolds, 9);
        Assert.Equal(4000 * 1e-3 / 0.6, found.Second.Prandtl, 12);
        double Film(double reynolds)
        {
            var gz = reynolds * (4000 * 1e-3 / 0.6) * 2 / 500;
            var nu = 3.657 / Math.Tanh(2.264 * Math.Pow(gz, -1 / 3.0) + 1.7 * Math.Pow(gz, -2 / 3.0)) + 0.0499 * gz * Math.Tanh(1 / gz);
            return nu * 0.6 / 0.002;
        }
        var wetted = 20 * Math.PI * 0.002 * 0.5;
        var resistance = 1 / (Film(speed * 2000) * wetted) + 0.001 / (130 * 0.06) + 1 / (Film(speed * 4000) * wetted);
        Assert.Equal(1 / resistance, found.ConductanceWPerK, 9);
        var units = 1 / resistance / 80;
        Assert.Equal(units, found.TransferUnits, 12);
        Assert.Equal(0.5, found.CapacityRatio, 12);
        var effectiveness = direction == FlowDirection.Counterflow
            ? (1 - Math.Exp(-units / 2)) / (1 - Math.Exp(-units / 2) / 2)
            : (1 - Math.Exp(-units * 1.5)) / 1.5;
        // 130 W/(m K) × 0.06 m² × 1 mm ÷ (0.5 m)² ÷ 80 W/K, so little that it hardly counts. WallConductionTests has larger ones.
        const double along = 130 * 0.06 * 0.001 / 0.25 / 80;
        Assert.Equal(along, found.AxialConduction, 12);
        Assert.InRange(Math.Abs(found.LostAlongWall), 1e-9, along);
        effectiveness *= 1 - found.LostAlongWall;
        Assert.Equal(effectiveness, found.Effectiveness, 12);
        Assert.Equal(effectiveness * 80 * 60, found.Watts, 8);
        // What one loses the other gains.
        Assert.Equal(80 - found.Watts / 80, found.Second.OutletCelsius, 9);
        Assert.Equal(20 + found.Watts / 160, found.First.OutletCelsius, 9);
        Assert.Equal((80 + found.Second.OutletCelsius) / 2, found.Second.MeanCelsius, 1e-5);
        // Re = 637 and 1273 are still settling for much of the 500 mm, which the formulas cover.
        Assert.Null(found.First.FlowDoubt);
        Assert.Contains("until it has settled", HeatChecks.PressureDrop(cold, found.First.MeanCelsius, 1000).Method);
        Assert.Null(found.First.HeatDoubt);
        Assert.Null(found.Doubt);
    }

    /// <summary>
    /// Water changes a lot between 20 and 80 °C. The same exchanger, followed along its length in 2,000 slices with the
    /// properties of each, but with the coefficients of the average temperature, has to give nearly the same heat.
    /// </summary>
    [Fact]
    public void Properties_at_the_average_temperature_are_close_to_following_the_water()
    {
        var (hot, cold) = (Water("hot", 0.03, 80), Water("cold", 0.03, 20));
        var found = HeatExchanger.Solve(hot, cold, Wall, FlowDirection.Counterflow);
        const int slices = 2000;
        var (low, high) = (20.0, 80.0); // The cold outlet, found by halving.
        var (lost, coldStart) = (0.0, 0.0);
        for (var i = 0; i < 60; i++)
        {
            coldStart = (low + high) / 2;
            var (h, c) = (80.0, coldStart);
            lost = 0;
            for (var s = 0; s < slices; s++)
            {
                var watts = found.ConductanceWPerK / slices * (h - c);
                h -= watts / (0.03 * LiquidWater.At(Math.Clamp(h, 0, 100)).HeatCapacityJPerKgK);
                c -= watts / (0.03 * LiquidWater.At(Math.Clamp(c, 0, 100)).HeatCapacityJPerKgK);
                lost += watts;
            }
            (low, high) = c > 20 ? (low, coldStart) : (coldStart, high);
        }
        output.WriteLine(FormattableString.Invariant($"Followed {lost:F1} W, Patina {found.Watts:F1} W"));
        Assert.Equal(1, found.Watts / lost, 0.005);
        Assert.InRange(found.Second.OutletCelsius, 20, 80);
    }

    // The cuts say what is left of U A, for the films that go with the temperatures it leads to (#295).
    [Fact]
    public void Cooler_walls_take_their_share_of_the_heat()
    {
        var (hot, cold) = (Water("hot", 0.02, 80), Water("cold", 0.03, 20));
        var measured = Wall with { CountsSpread = true };
        var asked = new List<(double, double)>();
        var counted = measured with
        {
            Left = (first, second) =>
            {
                asked.Add((first, second));
                return 1 / (1 + (first / 2000));
            },
        };
        var found = HeatExchanger.Solve(hot, cold, counted, FlowDirection.Counterflow);
        Assert.Equal(1 / (1 + (found.First.CoefficientWPerM2K / 2000)), 1 - found.CoolerWalls!.Value, 1e-3);
        var wetted = Pipes.Count * Pipes.WettedAreaMm2 * 1e-6;
        var warm = 1 / ((1 / (found.First.CoefficientWPerM2K * wetted)) + (0.001 / (130 * 0.06)) + (1 / (found.Second.CoefficientWPerM2K * wetted)));
        Assert.Equal(warm * (1 - found.CoolerWalls!.Value), found.ConductanceWPerK, 9);
        Assert.InRange(asked.Count, 2, 5);

        // It leaves no doubt of its own, and decides nothing.
        var said = HeatChecks.HeatTransfer(hot, cold, counted, FlowDirection.Counterflow, 1);
        Assert.Equal((Outcome.Inconclusive, OpenBecause.Undecided), (said.Outcome, said.Because));
        Assert.Matches(@"The [\d.]+% that this costs of what the walls let through is already taken off", said.Explanation);
        Assert.DoesNotContain("as warm as the wall", said.Explanation);
        Assert.Contains("costs nothing here", HeatChecks.HeatTransfer(hot, cold, measured with { Left = (_, _) => 1 }, FlowDirection.Counterflow, 1).Explanation);

        // Without cuts, or an answer from them, it says what it leaves out, and is the number from before.
        foreach (var without in new[] { measured, measured with { Left = (_, _) => null } })
        {
            var before = HeatChecks.HeatTransfer(hot, cold, without, FlowDirection.Counterflow, 1);
            Assert.Contains("takes all of a channel's surface to be as warm as the wall", before.Explanation);
            Assert.True(before.Values[0] > said.Values[0]);
            Assert.Null(HeatExchanger.Solve(hot, cold, without, FlowDirection.Counterflow).CoolerWalls);
        }
    }

    // What was measured on a part, and why it may not fit, has to be in the words (#72).
    [Fact]
    public void Results_say_what_was_measured_and_what_is_doubtful()
    {
        var channels = Pipes with { LengthMm = 3000, WettedAreaMm2 = Math.PI * 2 * 3000, Elsewhere = 0.25, Doubt = "They bend." };
        var (hot, cold) = (Water("hot", 0.02, 80, channels), Water("cold", 0.02, 20, Pipes));

        var drop = HeatChecks.PressureDrop(hot, 50, 1000);
        Assert.Contains("20 equal round channels of 3000 mm", drop.Explanation);
        Assert.Contains("have 25% of the surface that the fluid touches. They bend.", drop.Explanation);
        Assert.Contains("For \"hot\": They bend.", HeatChecks.HeatTransfer(hot, cold, Wall, FlowDirection.Counterflow, 1).Explanation);
        Assert.DoesNotContain("the surface that the fluid touches", HeatChecks.PressureDrop(cold, 50, 1000).Explanation);
        Assert.Contains("25% of the surface that \"hot\" touches isn't in these channels", HeatChecks.HeatTransfer(hot, cold, Wall, FlowDirection.Counterflow, 1).Explanation);
    }

    // A port can lose more pressure than all the channels.
    [Theory]
    [InlineData(10, 20, true, false)]
    [InlineData(100, 400, false, true)]
    [InlineData(100, 100, false, false)]
    public void A_narrow_place_outside_the_channels_is_named(double narrowest, double length, bool isNarrow, bool isLong)
    {
        // 20 channels of π mm² have 62.8 mm² together.
        var channels = Pipes with { LengthMm = 3000, WettedAreaMm2 = Math.PI * 2 * 3000, NarrowestMm2 = narrowest, NarrowMm = length };
        var said = HeatChecks.PressureDrop(Water("hot", 0.02, 80, channels), 50, 1000).Explanation;
        Assert.Equal(isNarrow, said.Contains("a place with 10 mm² of room or less, against 62.8 mm²"));
        Assert.Equal(isLong, said.Contains("About 400 mm of the way outside them"));
    }

    // Problem 12 of the benchmark, as an agent solved it: 54 Pa in the channels, and ports of 5 mm that take far more than the 500 Pa allowed (#294).
    [Fact]
    public void Ports_that_take_too_much_are_named_with_a_number()
    {
        static ChannelOpening Port(string name, double diameterMm) => new(name, Math.PI * diameterMm * diameterMm / 4);
        FluidStream Cold(double diameterMm) => Water("cold", 1.0 / 60, 20, new(
            ChannelKind.Rectangular, 6, 15, 2 * (6 + 2.5) * 90, 4 * 15 / (2 * (6 + 2.5)), 90, 2.5 / 6, Elsewhere: 0.3, NarrowestMm2: 1000, Openings: [Port("cold_in", diameterMm), Port("cold_out", diameterMm)]));

        // By hand: 1 l/min of 998.2 kg/m³ through 5 mm is 0.85 m/s, and three halves of ρv²/2 at both ports are 1,084 Pa. Six channels of
        // 15 mm² add 1.5 × ½ρv² at 0.186 m/s, 26 Pa.
        var places = PortLosses.Of(Cold(5), 998.2);
        Assert.Equal(["\"cold_in\"", "\"cold_out\"", "the channels"], places.Select(it => it.Name));
        Assert.Equal(1084, places[0].Pascal + places[1].Pascal, 5.0);
        Assert.Equal(26, places[2].Pascal, 0.5);

        var narrow = HeatChecks.PressureDrop(Cold(5), 20, 500);
        Assert.True(Assert.Single(narrow.Values) < 100);
        Assert.Contains("By a rough estimate that is another 11", narrow.Explanation);
        Assert.Contains("That estimate alone is more than the 500 Pa asked for, so make \"cold_in\" and \"cold_out\" wider.", narrow.Explanation);
        Assert.Equal(["\"cold_in\"", "\"cold_out\""], narrow.Widen);
        // It decides nothing, and isn't a number without a doubt (docs/decisions.md, row 54).
        Assert.Equal((Outcome.Inconclusive, null), (narrow.Outcome, narrow.Because));

        // With ports of 7 mm it fits, and then the estimate is only said.
        var wide = HeatChecks.PressureDrop(Cold(7), 20, 500);
        Assert.Equal(narrow.Values, wide.Values);
        Assert.Contains("By a rough estimate that is another", wide.Explanation);
        Assert.Equal((Outcome.Inconclusive, OpenBecause.Undecided), (wide.Outcome, wide.Because));
        Assert.Empty(wide.Widen);
        Assert.Contains("Together with that estimate it is more than the 360 Pa", HeatChecks.PressureDrop(Cold(7), 20, 360).Explanation);

        // Channels that are over the limit by themselves aren't the fault of the ports, and their number has no doubt.
        var limit = wide.Values[0] * 0.99;
        var channels = HeatChecks.PressureDrop(Cold(30), 20, limit);
        Assert.Equal((Outcome.Inconclusive, OpenBecause.Undecided), (channels.Outcome, channels.Because));
        Assert.Empty(channels.Widen);
        Assert.Contains("By a rough estimate that is another", channels.Explanation);
        Assert.DoesNotContain("wider.", channels.Explanation);
        // Unless the ports are over it by themselves too.
        var both = HeatChecks.PressureDrop(Cold(5), 20, limit);
        Assert.Equal((Outcome.Inconclusive, OpenBecause.Undecided), (both.Outcome, both.Because));
        Assert.Equal(["\"cold_in\"", "\"cold_out\""], both.Widen);
    }

    [Fact]
    public void Only_real_narrow_places_count_as_ports()
    {
        IEnumerable<string> Names(FlowChannels channels) => PortLosses.Of(Water("hot", 0.02, 80, channels), 1000).Select(it => it.Name);
        IReadOnlyList<ChannelOpening> ends = [new("in", 62.8), new("out", 62.8)], wide = [new("in", 90), new("out", 90)], ports = [new("in", 30), new("out", 30)];
        const string channelEnds = "the channels";
        // Channels that end in the faces of the part have no ports, and nor do ones that only join just before.
        Assert.Equal([channelEnds], Names(Pipes with { Openings = ends }));
        Assert.Equal([channelEnds], Names(Pipes with { Openings = wide, NarrowestMm2 = 90, Elsewhere = 0.02 }));
        Assert.Equal(["\"in\"", "\"out\"", channelEnds], Names(Pipes with { Openings = wide, NarrowestMm2 = 90, Elsewhere = 0.3 }));
        Assert.Equal(["\"in\"", "\"out\"", channelEnds], Names(Pipes with { Openings = ports, NarrowestMm2 = 29, Elsewhere = 0.02 }));
        // A hole in a plate behind the ports.
        Assert.Equal(["\"in\"", "\"out\"", "the narrowest place outside the channels", channelEnds], Names(Pipes with { Openings = ports, NarrowestMm2 = 10 }));
        // The pores of a lattice are in what was simulated.
        Assert.Equal(["\"in\"", "\"out\""], Names(Pipes with { Kind = ChannelKind.Lattice, Openings = ports }));
        // A bent tube is one way in and one way out, and not a port at each end.
        Assert.Equal(["the way through"], Names(Pipes with { Kind = ChannelKind.Other, Openings = ends }));
        Assert.Equal(["\"in\""], Names(Pipes with { Kind = ChannelKind.Other, Openings = [new("in", 30), new("out", 62.8)] }));
        Assert.Empty(Names(Pipes));
        Assert.Empty(Names(Pipes with { Openings = [new("in", 0), new("out", 30)] }));
        Assert.Empty(Names(Pipes with { Openings = [new("in", double.NaN), new("out", 30)] }));
    }

    public static TheoryData<ChannelKind> Kinds => [.. Enum.GetValues<ChannelKind>()];

    [Theory]
    [MemberData(nameof(Kinds))]
    public void Nothing_passes_or_fails_for_now(ChannelKind kind)
    {
        var channels = Pipes with { Kind = kind, AspectRatio = kind == ChannelKind.Rectangular ? 0.5 : null, LengthMm = 3000, WettedAreaMm2 = Math.PI * 2 * 3000 };
        var measured = Wall with { CountsSpread = true };
        var (hot, cold) = (Water("hot", 0.02, 80, channels), Water("cold", 0.02, 20, channels));
        foreach (var limit in new[] { 1e-6, 1e3, 1e9 })
        {
            var drop = HeatChecks.PressureDrop(hot, 50, limit);
            var heat = HeatChecks.HeatTransfer(hot, cold, measured, FlowDirection.Counterflow, limit);
            foreach (var result in new[] { drop, heat })
            {
                Assert.Equal(Outcome.Inconclusive, result.Outcome);
                Assert.True(Assert.Single(result.Values) > 0);
                Assert.Contains("is asked for", result.Explanation);
                Assert.NotEmpty(result.Method);
                Assert.Null(result.FinerVoxelSizeMm);
                // Only says that there is no doubt about the number.
                Assert.Equal(HeatChecks.HasFormulas(kind) ? OpenBecause.Undecided : null, result.Because);
            }
            // Only the metal straight between the channels can be far too little, so that is a doubt.
            var straight = HeatChecks.HeatTransfer(hot, cold, Wall, FlowDirection.Counterflow, limit);
            Assert.Equal((Outcome.Inconclusive, null), (straight.Outcome, straight.Because));
            Assert.Contains("only the metal straight between the channels counts", straight.Explanation);
            var doubted = hot with { Channels = channels with { Doubt = "They are too narrow." } };
            Assert.Null(HeatChecks.PressureDrop(doubted, 50, limit).Because);
            Assert.Null(HeatChecks.HeatTransfer(doubted, cold, measured, FlowDirection.Counterflow, limit).Because);
            Assert.Equal(("pressure_drop", "Pa"), (drop.Check, drop.Unit));
            Assert.Equal(("heat_transfer", "W"), (heat.Check, heat.Unit));
        }
    }

    [Theory]
    [InlineData(ChannelKind.Lattice)]
    [InlineData(ChannelKind.Other)]
    public void A_lattice_can_never_pass_or_fail(ChannelKind kind)
    {
        Assert.False(HeatChecks.HasFormulas(kind));
        Assert.True(HeatChecks.HasFormulas(ChannelKind.Round) && HeatChecks.HasFormulas(ChannelKind.Rectangular));
        var lattice = Water("cold", 0.02, 20, Pipes with { Kind = kind });
        const string rough = "It can never pass or fail a requirement";
        Assert.Contains(rough, HeatChecks.PressureDrop(lattice, 20, 1e9).Explanation);
        // One side is enough, whichever it is.
        Assert.Contains(rough, HeatChecks.HeatTransfer(Water("hot", 0.02, 80), lattice, Wall, FlowDirection.Counterflow, 1).Explanation);
        Assert.Contains(rough, HeatChecks.HeatTransfer(lattice, Water("hot", 0.02, 80), Wall, FlowDirection.Counterflow, 1).Explanation);
        Assert.DoesNotContain(rough, HeatChecks.HeatTransfer(Water("a", 0.02, 80), Water("b", 0.02, 20), Wall, FlowDirection.Counterflow, 1).Explanation);
        // It gets the pipe's number, with its hydraulic diameter.
        Assert.Equal(HeatChecks.PressureDrop(lattice with { Channels = Pipes }, 20, 1).Values, HeatChecks.PressureDrop(lattice, 20, 1).Values);
    }

    [Fact]
    public void A_simulated_flow_through_a_lattice_decides_nothing_either()
    {
        var lattice = Water("cold", 0.02, 20, Pipes with { Kind = ChannelKind.Lattice });
        var flow = new LatticeFlow(123, 30, 8, 0.2, 0.3, 0.04, true, true, 150, "Test flow solver 1");
        // Far below the limit and far above it.
        foreach (var max in new[] { 1e9, 1e-3 })
        {
            var it = HeatChecks.PressureDrop(lattice, 20, max, flow);
            // Without a reason, or an agent would take it as coming closer (docs/decisions.md, rows 54 and 61).
            Assert.Equal((Outcome.Inconclusive, null), (it.Outcome, it.Because));
            Assert.Equal([123], it.Values);
            Assert.Contains("can never pass or fail a requirement", it.Explanation);
            Assert.Contains("compared with 0.3 mm", it.Method);
            Assert.DoesNotContain("changes by", it.Explanation);
        }
        string Said(LatticeFlow it) => HeatChecks.PressureDrop(lattice, 20, 1, it) is var found ? found.Explanation + found.Method : "";
        Assert.Contains("changes by 11%", Said(flow with { Difference = 0.11 }));
        Assert.Contains("only solved with voxels of 0.2 mm, so nothing says how much the voxels matter. No time.", Said(flow with { Difference = null, NotFiner = "No time." }));
        Assert.Contains("fast for these voxels", Said(flow with { IsExactAtWalls = false }));
        Assert.Contains("average over time", Said(flow with { IsSteady = false }));

        // Why there is none comes with the rough guide, and a pipe never uses such a number.
        var rough = HeatChecks.PressureDrop(lattice, 20, 1, notSolved: "It took too long.");
        Assert.Contains("It took too long.", rough.Explanation);
        Assert.Contains("only a rough guide", rough.Explanation);
        Assert.NotEqual([123], HeatChecks.PressureDrop(Water("cold", 0.02, 20), 20, 1, flow).Values);
        Assert.Empty(HeatChecks.PressureDrop(lattice, 20, 1, flow with { PressureDropPa = double.NaN }).Values);
    }

    [Fact]
    public void A_simulated_temperature_in_a_lattice_decides_nothing_either()
    {
        var lattice = Water("cold", 0.02, 20, Pipes with { Kind = ChannelKind.Lattice });
        var film = new SimulatedFilm(25, 150, 1000, 0.2, true, true, "Test flow solver 1 and test heat solver 1", Balance: 0.012);
        var (hot, simulated) = (Water("hot", 0.02, 80), lattice with { Film = film });

        // Far below the limit and far above it, on either side.
        foreach (var min in new[] { 1e-3, 1e9 })
        {
            foreach (var it in new[] { HeatChecks.HeatTransfer(hot, simulated, Wall, FlowDirection.Counterflow, min), HeatChecks.HeatTransfer(simulated, hot, Wall, FlowDirection.Counterflow, min) })
            {
                // Without a reason, or an agent would take it as coming closer (docs/decisions.md, rows 54 and 68).
                Assert.Equal((Outcome.Inconclusive, null), (it.Outcome, it.Because));
                Assert.Contains("can never pass or fail a requirement", it.Explanation);
                Assert.Contains("Iyer and others", it.Explanation);
                Assert.Contains("with a simulated Nusselt number for the lattice, give", it.Explanation);
                Assert.Contains("a simulated Nusselt number of 25 ", it.Method);
                Assert.Contains("is from Test flow solver 1 and test heat solver 1", it.Method);
                Assert.Contains("The heat into and out of the repeat differed by 1.2%", it.Method);
                Assert.DoesNotContain("only a rough guide", it.Explanation);
                Assert.DoesNotContain("For \"cold\":", it.Explanation);
            }
        }

        // The number takes the simulated film, and its film coefficient goes with the channels' hydraulic diameter.
        var found = HeatExchanger.Solve(hot, simulated, Wall, FlowDirection.Counterflow);
        var formula = HeatExchanger.Solve(hot, lattice, Wall, FlowDirection.Counterflow);
        Assert.Equal((25, true), (found.Second.Nusselt, found.Second.IsSimulated));
        Assert.Equal(25 * WorkingFluid.Water.At(found.Second.MeanCelsius).ConductivityWPerMK / 0.002, found.Second.CoefficientWPerM2K, 9);
        // The other side keeps its formula, at its own average temperature.
        Assert.Equal(HeatExchanger.Flow(hot, found.First.MeanCelsius).Nusselt, found.First.Nusselt, 12);
        Assert.False(found.First.IsSimulated);
        Assert.NotEqual(formula.Watts, found.Watts);
        Assert.Equal([found.Watts], HeatChecks.HeatTransfer(hot, simulated, Wall, FlowDirection.Counterflow, 1).Values);

        // A pipe never uses such a number.
        Assert.Equal(
            HeatChecks.HeatTransfer(hot, Water("cold", 0.02, 20), Wall, FlowDirection.Counterflow, 1).Values,
            HeatChecks.HeatTransfer(hot, Water("cold", 0.02, 20) with { Film = film }, Wall, FlowDirection.Counterflow, 1).Values);

        string Said(SimulatedFilm it) => HeatChecks.HeatTransfer(hot, lattice with { Film = it }, Wall, FlowDirection.Counterflow, 1).Explanation;
        Assert.DoesNotContain("The flow of", Said(film with { Reynolds = 99 }));
        Assert.Contains("so slow that heat spreading along it counts too", Said(film with { Peclet = 9 }));
        Assert.Contains("22 to 26% too low", Said(film with { Reynolds = 100 }));
        Assert.Contains("the flow of one moment", Said(film with { IsSteady = false }));
        Assert.Contains("fast for the voxels of its simulation", Said(film with { IsExactAtWalls = false }));
        Assert.Contains("simulated Nusselt number of the fluid \"cold\" has to be over zero", Said(film with { Nusselt = double.NaN }));

        // Why there is none comes with the rough guide.
        var rough = HeatChecks.HeatTransfer(hot, lattice, Wall, FlowDirection.Counterflow, 1, "For \"cold\": It took too long.");
        Assert.Contains("For \"cold\": It took too long.", rough.Explanation);
        Assert.Contains("only a rough guide", rough.Explanation);
        Assert.Null(rough.Because);
    }

    [Fact]
    public void Says_what_speaks_against_the_number()
    {
        // 0.2 kg/s in 20 pipes of 2 mm at 20 °C: Re is about 6,400.
        var fast = Water("cold", 0.2, 20);
        Assert.Contains("Between 2300 and 10000", HeatChecks.PressureDrop(fast, 20, 1e5).Explanation);
        var heat = HeatChecks.HeatTransfer(Water("hot", 0.02, 80), fast, Wall, FlowDirection.Counterflow, 500);
        Assert.Contains("For \"cold\": The Reynolds number is", heat.Explanation);
        Assert.Contains("from \"hot\" to \"cold\"", heat.Explanation);
        // A thick wall of copper, and hardly any water: heat along the wall matters.
        var copper = HeatChecks.HeatTransfer(Water("hot", 0.002, 80), Water("cold", 0.002, 20), new(5, 60_000, 400), FlowDirection.Counterflow, 100);
        Assert.Contains("k A / (L C) is 0.057", copper.Explanation);
        Assert.Matches(@"The [\d.]+% that it costs is already taken off", copper.Explanation);
        // Side by side, the wall is equally warm from end to end, so there is nothing to take off.
        var beside = HeatChecks.HeatTransfer(Water("hot", 0.002, 80), Water("cold", 0.002, 20), new(5, 60_000, 400), FlowDirection.Parallel, 100);
        Assert.Contains("k A / (L C) is 0.057", beside.Explanation);
        Assert.DoesNotContain("that it costs", beside.Explanation);
        Assert.DoesNotContain("-", beside.Explanation[beside.Explanation.IndexOf("k A /", StringComparison.Ordinal)..]);
        Assert.All(new[] { copper, beside, heat }, it => Assert.Contains("along covers, ribs and sides", it.Explanation));
        Assert.DoesNotContain("k A / (L C)", heat.Explanation);
        Assert.DoesNotContain("NaN", copper.Explanation + heat.Explanation + copper.Method + heat.Method);
    }

    [Fact]
    public void Water_that_would_boil_is_named()
    {
        var oil = WorkingFluid.Own(new(850, 2200, 0.002, 0.13), "this test");
        var hot = new FluidStream("oil", oil, 0.5, 250, Pipes);
        var found = HeatExchanger.Solve(hot, Water("water", 0.001, 90), Wall, FlowDirection.Counterflow);
        Assert.True(found.Second.OutletCelsius > 100);
        Assert.Contains("\"water\" would leave at", found.Doubt);
        Assert.Contains("only known from 0 to 100", found.Doubt);
    }

    [Fact]
    public void Refuses_what_it_cannot_calculate()
    {
        var good = Water("hot", 0.02, 80);
        No("has no channels", good with { Channels = Pipes with { Count = 0 } });
        No("mass flow", good with { MassFlowKgPerS = 0 });
        No("mass flow", good with { MassFlowKgPerS = double.NaN });
        No("hydraulic diameter", good with { Channels = Pipes with { HydraulicDiameterMm = -1 } });
        No("wetted area", good with { Channels = Pipes with { WettedAreaMm2 = double.PositiveInfinity } });
        No("short side divided by the long side", good with { Channels = Pipes with { Kind = ChannelKind.Rectangular } });
        No("short side divided by the long side", good with { Channels = Pipes with { Kind = ChannelKind.Rectangular, AspectRatio = 2 } });
        No("enters at 120 degC", good with { InletCelsius = 120 });
        var wall = HeatChecks.HeatTransfer(good, Water("cold", 0.02, 20), Wall with { AreaMm2 = 0 }, FlowDirection.Counterflow, 1);
        Assert.Contains("The wall between the fluids needs", wall.Explanation);
        Assert.Equal((Outcome.Inconclusive, 0), (wall.Outcome, wall.Values.Count));

        static void No(string why, FluidStream stream)
        {
            foreach (var result in new[]
            {
                HeatChecks.PressureDrop(stream, 50, 1), HeatChecks.HeatTransfer(Water("cold", 0.02, 20), stream, Wall, FlowDirection.Counterflow, 1),
            })
            {
                Assert.Contains(why, result.Explanation);
                Assert.Equal((Outcome.Inconclusive, 0), (result.Outcome, result.Values.Count));
            }
            Assert.Throws<ArgumentException>(() => HeatExchanger.Flow(stream, 50));
        }
    }

    /// <summary>Near the edge between laminar and turbulent the kind of flow can change with the temperature it causes. It always ends.</summary>
    [Fact]
    public void Always_comes_to_an_end()
    {
        for (var flow = 0.02; flow < 0.2; flow *= 1.01)
        {
            var found = HeatExchanger.Solve(Water("hot", flow, 90), Water("cold", flow * 1.3, 10), Wall, FlowDirection.Counterflow);
            Assert.InRange(found.Watts, 1, 0.2 * 4300 * 80);
            Assert.InRange(found.First.OutletCelsius, 10, 90);
            Assert.InRange(found.Second.OutletCelsius, 10, 90);
        }
    }

    /// <summary>Hot water that changes its kind of flow with the temperature, so that there is no answer to settle on.</summary>
    [Fact]
    public void Says_when_the_temperatures_dont_settle()
    {
        var found = HeatExchanger.Solve(Water("hot", 0.0246, 95), Water("cold", 0.0123, 5), Wall, FlowDirection.Counterflow);

        Assert.Contains("don't settle", found.Doubt);
    }

    [Theory]
    [InlineData(1e-320)]
    [InlineData(1e308)]
    public void An_impossible_flow_gives_no_number_instead_of_an_error(double flow)
    {
        foreach (var direction in Enum.GetValues<FlowDirection>())
        {
            var result = HeatChecks.HeatTransfer(Water("hot", flow, 90), Water("cold", 0.1, 10), Wall, direction, 100);

            Assert.Equal(Outcome.Inconclusive, result.Outcome);
            Assert.Empty(result.Values);
        }
        Assert.Contains("no usable number", HeatChecks.PressureDrop(Water("hot", 0.1, 90), double.NaN, 100).Explanation);
    }

    [Fact]
    public void Water_that_would_boil_or_freeze_is_never_shown_without_a_warning()
    {
        Assert.Contains("only known from 0 to 100 degC", HeatChecks.PressureDrop(Water("hot", 0.1, 90), 150, 100).Explanation);
        Assert.DoesNotContain("only known", HeatChecks.PressureDrop(Water("hot", 0.1, 90), 80, 100).Explanation);

        var stream = Water("hot", 0.1, 90);
        var lattice = stream with { Channels = stream.Channels with { Kind = ChannelKind.Lattice } };
        var explanation = HeatChecks.PressureDrop(lattice, 150, 100).Explanation;
        Assert.Contains("only known from 0 to 100 degC", explanation);
        Assert.Contains("can never pass or fail", explanation);
    }

    /// <summary>The number only leaves <see cref="HeatChecks"/> as an inconclusive result, however it is asked for.</summary>
    [Fact]
    public void Only_heat_checks_makes_results()
    {
        var makers = typeof(HeatExchanger).Assembly.GetTypes()
            .Where(it => it.Name.StartsWith("Heat", StringComparison.Ordinal))
            .SelectMany(it => it.GetMethods(BindingFlags.Public | BindingFlags.Static))
            .Where(it => it.ReturnType == typeof(CheckResult))
            .Select(it => it.DeclaringType!.Name + "." + it.Name);
        Assert.Equal(["HeatChecks.HeatTransfer", "HeatChecks.NoAnswer", "HeatChecks.PressureDrop"], makers.Order());
        Assert.Equal(0.01, HeatFormulas.SmallAxialConduction);
    }
}
