using Patina.Checks.Formulas;
using Xunit;
using static Patina.Checks.Formulas.HeatFormulas;

namespace Patina.Checks.Tests;

/// <summary>
/// The published examples have to be met within 1%, which was fixed before the first result (#73): never raise it. Lienhard is
/// Lienhard and Lienhard, A Heat Transfer Textbook, 6th edition (ahtt.mit.edu). Other tests compare a formula with an independent
/// solution of the same problem, worked out here without it.
/// </summary>
public class HeatFormulasTests(ITestOutputHelper output)
{
    private void Published(string what, double published, double found)
    {
        output.WriteLine(FormattableString.Invariant($"{what} | {published} | {found:G6} | {(found / published - 1) * 100:F2}%"));
        Assert.Equal(1, found / published, 0.01);
    }

    private static double Value(Estimate estimate)
    {
        Assert.Null(estimate.InconclusiveReason);
        return estimate.Value!.Value;
    }

    // Lienhard, example 3.5, page 122: parallel flow, 20,000 W/K at 40 °C and 10,000 W/K at 150 °C, 30 m², 500 W/(m² K).
    [Fact]
    public void Parallel_flow_matches_textbook_example_3_5()
    {
        var units = 500 * 30 / 10_000.0;
        Published("Example 3.5, NTU", 1.5, units);
        var effectiveness = Value(EffectivenessParallelFlow(units, 0.5));
        Published("Example 3.5, effectiveness", 0.596, effectiveness);
        var watts = effectiveness * 10_000 * (150 - 40);
        Published("Example 3.5, heat (W)", 655_600, watts);
        Published("Example 3.5, hot outlet (°C)", 84.44, 150 - watts / 10_000);
        Published("Example 3.5, cold outlet (°C)", 72.78, 40 + watts / 20_000);
    }

    // Lienhard, example 3.6, page 125: the same exchanger, sized so that the hot flow leaves at 90 °C.
    [Fact]
    public void Log_mean_difference_matches_textbook_example_3_6()
    {
        var difference = Value(LogMeanTemperatureDifference(150 - 40, 90 - 70));
        Published("Example 3.6, log mean difference (K)", 52.79, difference);
        Published("Example 3.6, area (m²)", 22.73, 10_000 * (150 - 90) / (500 * difference));
        // The effectiveness gives the same area.
        Assert.Equal(60.0 / 110, Value(EffectivenessParallelFlow(600_000 / difference / 10_000, 0.5)), 9);
        Assert.Equal(20, Value(LogMeanTemperatureDifference(20, 20)), 12);
        Assert.Equal(20.0001, Value(LogMeanTemperatureDifference(20, 20.0002)), 9);
    }

    // Caretto, ME 375 lecture of 18 April 2007, California State University Northridge, slides 35 to 39: oil at 1 kg/s,
    // 2000 J/(kg K) and 100 °C, water at 3 kg/s, 4184 J/(kg K) and 20 °C, 200 W/(m² K), 25 m².
    [Fact]
    public void Counterflow_matches_a_published_lecture()
    {
        const double oil = 1 * 2000, water = 3 * 4184;
        Published("ME 375, capacity ratio", 0.1593, oil / water);
        Published("ME 375, NTU", 2.5, 200 * 25 / oil);
        var effectiveness = Value(EffectivenessCounterflow(200 * 25 / oil, oil / water));
        Published("ME 375, effectiveness", 0.895, effectiveness);
        var watts = effectiveness * oil * (100 - 20);
        Published("ME 375, heat (W)", 143_000, watts);
        Published("ME 375, oil outlet (°C)", 28.4, 100 - watts / oil);
        Published("ME 375, water outlet (°C)", 31.4, 20 + watts / water);
    }

    // Lienhard, example 4.8, page 172: a rod 2 cm thick and 8 cm long, 205 W/(m K), 120 W/(m² K). It prints m L = 0.8656 and, with
    // an insulated tip, 1 / cosh(m L) = 0.7150, from which tanh(m L) follows.
    [Fact]
    public void Fin_efficiency_matches_textbook_example_4_8()
    {
        var expected = Math.Sqrt(1 - 0.7150 * 0.7150) / 0.8656;
        Published("Example 4.8, fin efficiency", expected, Value(FinEfficiencyAnySection(120, 205, Math.PI * 20, Math.PI * 100, 80)));
    }

    // Lienhard, example 7.6, page 381: air at 20 °C and 0.7 m/s goes into 25 cm of a 1 cm pipe at 60 °C. ν = 1.69e-5 m²/s, Pr = 0.709,
    // k = 0.0270 W/(m K), ρ = 1.13 kg/m³ and c = 1007 J/(kg K) are the book's.
    [Fact]
    public void Laminar_entry_matches_textbook_example_7_6()
    {
        var reynolds = Value(ReynoldsNumber(1.13, 0.7, 10, 1.13 * 1.69e-5));
        Published("Example 7.6, Reynolds number", 417, reynolds);
        var nusselt = Value(NusseltRound(reynolds, 0.709, 250, 10));
        Published("Example 7.6, Nusselt number", 4.27, nusselt);
        var coefficient = Value(HeatTransferCoefficient(nusselt, 0.0270, 10));
        Published("Example 7.6, coefficient (W/(m² K))", 11.5, coefficient);
        var share = Value(EffectivenessCounterflow(coefficient * 4 * 0.25 / 0.01 / (1.13 * 1007 * 0.7), 0));
        Published("Example 7.6, share of the way to 60 °C", 0.764, share);
        Published("Example 7.6, outlet (°C)", 50.6, 20 + share * 40);
    }

    // Lienhard, example 7.7, page 384: air at 17 °C and 1 m/s in 15 m of a square duct of 0.3 m, with 5 W/(m² K) outside and 37 °C
    // around it. ν = 1.578e-5 m²/s, Pr = 0.713, k = 0.02623 W/(m K), ρ = 1.217 kg/m³ and c = 1007 J/(kg K) are the book's.
    [Fact]
    public void Square_duct_matches_textbook_example_7_7()
    {
        var diameter = Value(HydraulicDiameter(300 * 300, 4 * 300));
        Published("Example 7.7, hydraulic diameter (mm)", 300, diameter);
        var reynolds = Value(ReynoldsNumber(1.217, 1, diameter, 1.217 * 1.578e-5));
        Published("Example 7.7, Reynolds number", 19_011, reynolds);
        Published("Example 7.7, friction factor", 0.02646, Value(FrictionFactorRectangular(reynolds, 1)));
        var nusselt = Value(NusseltRectangular(reynolds, 0.713, 15_000, diameter, 1));
        Published("Example 7.7, Nusselt number", 49.82, nusselt);
        var coefficient = Value(HeatTransferCoefficient(nusselt, 0.02623, diameter));
        Published("Example 7.7, coefficient (W/(m² K))", 4.371, coefficient);
        var overall = 1 / (1 / coefficient + 1 / 5.0);
        Published("Example 7.7, overall coefficient (W/(m² K))", 2.332, overall);
        var share = Value(EffectivenessParallelFlow(overall * 4 * 15 / 0.3 / (1.217 * 1 * 1007), 0));
        Published("Example 7.7, share of the way to 37 °C", 0.3165, share);
        Published("Example 7.7, outlet (°C)", 23.3, 17 + share * 20);
    }

    // Three more from Lienhard. Page 361: a 1 mm tube with water at 0.6396 W/(m K) and Nu = 4.364. Example 7.2, page 364: air at 2 m/s,
    // ν = 1.63e-5 m²/s and Pr = 0.710, 20 cm into a 1 cm pipe with an even heat flux. Example 7.3, page 372: Re = 412,300 and Pr = 3.61,
    // whose answer also has a factor of 1.75^0.11 for the viscosity at the wall, which Patina leaves out.
    [Fact]
    public void More_textbook_examples_match()
    {
        Published("Page 361, coefficient (W/(m² K))", 2791, Value(HeatTransferCoefficient(4.364, 0.6396, 1)));
        Published("Example 7.2, Nusselt number", 5.06, Value(NusseltRoundHeatFlux(2 * 0.01 / 1.63e-5, 0.710, 200, 10)));
        Published("Example 7.3, friction factor", 0.0136, Value(FrictionFactorRound(412_300)));
        Published(
            "Example 7.3, Nusselt number without its wall factor", 1570 / Math.Pow(1.75, 0.11),
            Value(NusseltTurbulent(412_300, 3.61, 12_000, 120)));
    }

    // Fanning factor × Re. Exact values of Shah and London, in table 1 of Muzychka and Yovanovich (2002), and 16 for a round pipe.
    [Theory]
    [InlineData(0, 24)]
    [InlineData(0.01, 23.68)]
    [InlineData(0.05, 22.48)]
    [InlineData(0.1, 21.17)]
    [InlineData(0.2, 19.07)]
    [InlineData(0.3, 17.51)]
    [InlineData(0.4, 16.37)]
    [InlineData(0.5, 15.55)]
    [InlineData(0.6, 14.98)]
    [InlineData(0.7, 14.61)]
    [InlineData(0.8, 14.38)]
    [InlineData(0.9, 14.26)]
    [InlineData(1, 14.23)]
    public void Laminar_friction_matches_the_published_table(double aspect, double published)
    {
        Published($"f Re, rectangle {aspect}", 4 * published, Value(FrictionFactorRectangular(1000, aspect)) * 1000);
        Assert.Equal(64, Value(FrictionFactorRound(1000)) * 1000, 9);
    }

    /// <summary>The exact series solution of the flow in a rectangular channel, so that the table and what is between its entries are checked by something else.</summary>
    [Fact]
    public void Laminar_friction_between_the_entries_matches_the_exact_solution()
    {
        var worst = 0.0;
        for (var i = 1; i <= 1000; i++)
        {
            var aspect = i / 1000.0;
            var sum = 0.0;
            for (var n = 1; n < 100; n += 2)
                sum += Math.Tanh(n * Math.PI / (2 * aspect)) / Math.Pow(n, 5);
            var exact = 96 / ((1 + aspect) * (1 + aspect) * (1 - 192 * aspect / Math.Pow(Math.PI, 5) * sum));
            worst = Math.Max(worst, Math.Abs(Value(FrictionFactorRectangular(1000, aspect)) * 1000 / exact - 1));
        }
        output.WriteLine(FormattableString.Invariant($"f Re between the entries, at most {worst * 100:F3}% off"));
        Assert.InRange(worst, 0, 0.003);
    }

    // Lienhard, table 7.4, page 387.
    [Theory]
    [InlineData(1, 2.976, 3.608)]
    [InlineData(0.5, 3.391, 4.123)]
    [InlineData(0.25, 4.439, 5.331)]
    [InlineData(0.125, 5.597, 6.490)]
    [InlineData(0, 7.541, 8.235)]
    public void Laminar_Nusselt_numbers_match_the_published_table(double aspect, double atTemperature, double atHeatFlux)
    {
        Published($"Nu, rectangle {aspect}, wall temperature", atTemperature, Value(NusseltRectangular(100, 1, 1e4, 1, aspect)));
        Published($"Nu, rectangle {aspect}, heat flux", atHeatFlux, Value(NusseltRectangularHeatFlux(100, 1, 1e4, 1, aspect)));
        // A long round pipe, from the same table.
        Published("Nu, round, wall temperature", 3.657, Value(NusseltRound(100, 1, 1e5, 1)));
        Published("Nu, round, wall temperature, far along", 3.657, Value(NusseltRoundLocal(100, 1, 1e5, 1)));
        Published("Nu, round, heat flux", 4.364, Value(NusseltRoundHeatFlux(100, 1, 1e5, 1)));
    }

    /// <summary>
    /// Finds the speed and the temperature in a rectangular channel on a grid, and the Nusselt numbers from those. It checks the
    /// table, and the shapes between its entries, without using either.
    /// </summary>
    [Theory]
    [InlineData(1)]
    [InlineData(0.85)]
    [InlineData(0.7)]
    [InlineData(0.35)]
    [InlineData(0.18)]
    public void Laminar_Nusselt_numbers_match_a_numerical_solution(double aspect)
    {
        // The error of the grid goes with the square of its spacing, so two grids give a better answer than either.
        var (coarse, fine) = (RectangularDuct.Nusselt(aspect, 20), RectangularDuct.Nusselt(aspect, 40));
        Published(
            $"Nu, rectangle {aspect}, wall temperature, numerical", (4 * fine.AtTemperature - coarse.AtTemperature) / 3,
            Value(NusseltRectangular(100, 1, 1e4, 1, aspect)));
        Published(
            $"Nu, rectangle {aspect}, heat flux, numerical", (4 * fine.AtHeatFlux - coarse.AtHeatFlux) / 3,
            Value(NusseltRectangularHeatFlux(100, 1, 1e4, 1, aspect)));
    }

    /// <summary>Two curves in the book, each within 1% of the exact solution: the average has to be the average of the local one.</summary>
    [Theory]
    [InlineData(5)]
    [InlineData(50)]
    [InlineData(500)]
    [InlineData(5000)]
    public void Average_along_a_pipe_agrees_with_the_local_numbers(double graetz)
    {
        const int steps = 200_000;
        var length = 1e6 / graetz; // With Re Pr D = 1e6 mm.
        var sum = 0.0;
        for (var i = 0; i < steps; i++)
        {
            // Close steps at the entrance, where it changes fast.
            var (from, to) = (Math.Pow(i / (double)steps, 3), Math.Pow((i + 1) / (double)steps, 3));
            sum += Value(NusseltRoundLocal(1000, 100, length * (from + to) / 2, 10)) * (to - from);
        }
        Assert.Equal(1, sum / Value(NusseltRound(1000, 100, length, 10)), 0.02);
    }

    /// <summary>Follows both fluids along the exchanger in small steps, without the formulas.</summary>
    [Theory]
    [InlineData(0.2, 0.3)]
    [InlineData(1, 0)]
    [InlineData(1, 0.7)]
    [InlineData(1, 1)]
    [InlineData(3, 0.5)]
    [InlineData(3, 0.999)]
    [InlineData(3, 1)]
    [InlineData(6, 0.9)]
    public void Effectiveness_matches_a_numerical_solution(double units, double ratio)
    {
        var counterflow = Followed(units, ratio, direction: -1);
        var parallel = Followed(units, ratio, direction: 1);
        Published($"Counterflow, NTU {units}, Cr {ratio}, numerical", counterflow, Value(EffectivenessCounterflow(units, ratio)));
        Published($"Parallel flow, NTU {units}, Cr {ratio}, numerical", parallel, Value(EffectivenessParallelFlow(units, ratio)));
        Assert.Equal(counterflow, Value(EffectivenessCounterflow(units, ratio)), 9);
        Assert.Equal(parallel, Value(EffectivenessParallelFlow(units, ratio)), 9);
    }

    /// <summary>
    /// The energy balances along the wall, from where the fluid with the smaller capacity rate enters at 1: it loses NTU × the
    /// difference, and the other gains Cr times that. In counterflow the other one's inlet, at 0, is at the far end.
    /// </summary>
    private static double Followed(double units, double ratio, int direction)
    {
        // The equations are linear, so two guesses for the other fluid at the start give the one that ends at 0.
        var (_, endA) = March(0);
        var (_, endB) = March(1);
        var start = direction > 0 ? 0 : endA == endB ? 0 : -endA / (endB - endA);
        return 1 - March(start).Main;

        (double Main, double Other) March(double other)
        {
            const int steps = 4000;
            const double h = 1.0 / steps;
            var main = 1.0;
            for (var i = 0; i < steps; i++)
            {
                double Slope(double a, double b) => -units * (a - b);
                var k1 = Slope(main, other);
                var k2 = Slope(main + h / 2 * k1, other - direction * h / 2 * ratio * k1);
                var k3 = Slope(main + h / 2 * k2, other - direction * h / 2 * ratio * k2);
                var k4 = Slope(main + h * k3, other - direction * h * ratio * k3);
                var change = h / 6 * (k1 + 2 * k2 + 2 * k3 + k4);
                main += change;
                other -= direction * ratio * change;
            }
            return (main, other);
        }
    }

    [Fact]
    public void Effectiveness_is_smooth_where_the_formula_would_divide_nothing_by_nothing()
    {
        foreach (var units in new[] { 0.01, 1, 10, 1000 })
        {
            foreach (var apart in new[] { 1e-15, 1e-9, 0.9e-7, 1.1e-7, 1e-6 })
                Assert.Equal(units / (1 + units), Value(EffectivenessCounterflow(units, 1 - apart)), 1e-3 * (1 + units) * apart * 1000 + 1e-9);
        }
        Assert.Equal(0, Value(EffectivenessCounterflow(0, 0.5)));
        Assert.Equal(1 - Math.Exp(-2), Value(EffectivenessCounterflow(2, 0)), 12);
        Assert.Equal(1 - Math.Exp(-2), Value(EffectivenessParallelFlow(2, 0)), 12);
    }

    /// <summary>Works out the temperature along the fin on a grid, and the heat that goes into its root.</summary>
    [Theory]
    [InlineData(120, 205, 20, 80)]
    [InlineData(3000, 150, 1, 10)]
    [InlineData(3000, 15, 0.8, 6)]
    public void Fin_efficiency_matches_a_numerical_solution(double coefficient, double conductivity, double thicknessMm, double lengthMm)
    {
        const int cells = 4000;
        var h = lengthMm / 1000 / cells;
        var loss = 2 * coefficient / (conductivity * thicknessMm / 1000) * h * h;
        // Each cell's middle: conduction from both neighbours balances what leaves through the faces. The tip lets nothing out.
        var (above, right) = (new double[cells], new double[cells]);
        for (var i = 0; i < cells; i++)
        {
            var root = i == 0 ? 2.0 : 1.0; // The root, at 1, is half a cell away.
            var tip = i == cells - 1 ? 0.0 : 1.0;
            var diagonal = root + tip + loss - (i == 0 ? 0 : above[i - 1]);
            above[i] = tip / diagonal;
            right[i] = ((i == 0 ? 2.0 : 0.0) + (i == 0 ? 0 : right[i - 1])) / diagonal;
        }
        var (sum, next) = (0.0, 0.0);
        for (var i = cells - 1; i >= 0; i--)
        {
            next = right[i] + above[i] * next;
            sum += next;
        }
        Published($"Fin {thicknessMm} × {lengthMm} mm, numerical", sum / cells, Value(FinEfficiency(coefficient, conductivity, thicknessMm, lengthMm)));
        Assert.Equal(sum / cells, Value(FinEfficiency(coefficient, conductivity, thicknessMm, lengthMm)), 6);
        // The same fin, 100 mm wide, as a section. Its two narrow sides add a little edge.
        Assert.Equal(sum / cells, Value(FinEfficiencyAnySection(coefficient, conductivity, 200, 100 * thicknessMm, lengthMm)), 6);
    }

    // Ismail, Ariffin and others, Fluid Mechanics Vol. 2, 2022: examples 2.4, 2.5, 2.8, 2.9 and 2.12, for water of 1,000 kg/m³ and with
    // g = 9.81 m/s². The book gives metres of water. The limit of 1% is the one for every published example.
    [Fact]
    public void Losses_at_openings_and_steps_match_the_published_examples()
    {
        static double Metres(Estimate loss) => Value(loss) / (1000 * 9.81);
        static double Speed(double flowM3PerS, double diameterMm) => flowM3PerS / (Math.PI * diameterMm * diameterMm / 4e6);
        Published("Example 2.4, 75 to 180 mm", 6.42, Metres(PressureLossAtExpansion(1000, Speed(0.06, 75), 75.0 * 75 / (180 * 180))));
        Published("Example 2.5, 200 to 400 mm", 1.816, Metres(PressureLossAtExpansion(1000, Speed(0.25, 200), 0.25)));
        Published("Example 2.8, sharp inlet", 0.1019, Metres(PressureLossAtContraction(1000, 2, 0)));
        Published("Example 2.9, outlet", 0.1147, Metres(PressureLossAtExpansion(1000, 1.5, 0)));
        var (small, large) = (Speed(0.0028, 50), 50.0 * 50 / (75 * 75));
        Published("Example 2.12, inlet", 0.0518, Metres(PressureLossAtContraction(1000, small, 0)));
        Published("Example 2.12, 50 to 75 mm", 0.032, Metres(PressureLossAtExpansion(1000, small, large)));
    }

    // A second table, from lecture 14.7 on fluid mechanics of NPTEL (table 14.1), with the speed in the narrow pipe too. Sources differ by
    // this much, so it isn't held to the 1%. Ours loses more or the same, which is the careful side.
    [Theory]
    [InlineData(0, 0.5)]
    [InlineData(0.04, 0.45)]
    [InlineData(0.16, 0.38)]
    [InlineData(0.36, 0.28)]
    [InlineData(0.64, 0.14)]
    [InlineData(1, 0)]
    public void Another_table_gives_up_to_a_sixth_less_for_a_sudden_contraction(double ratio, double coefficient) =>
        Assert.InRange(Value(PressureLossAtContraction(1000, 1, ratio)) / 500 - coefficient, 0, coefficient / 6);

    // Poiseuille's law, Δp = 32 μ L v / D², is the same thing worked out from the speed across the pipe (equation 7.14 in Lienhard). It is
    // for a pipe so long that its start doesn't matter, here 1 km. SettlingFlowTests has the short ones.
    [Fact]
    public void Laminar_pressure_drop_of_a_long_channel_matches_Poiseuille()
    {
        Assert.Equal(1, Value(PressureDropRound(1000, 1e-3, 0.1, 1e6, 2)) / (32 * 1e-3 * 1000 * 0.1 / (0.002 * 0.002)), 1e-4);
        Assert.Equal(1, Value(PressureDropRectangular(1000, 1e-3, 0.1, 1e6, 2, 1)) / (56.92 / 200 * 500_000 * 1000 * 0.01 / 2), 1e-4);
        // Turbulent, with the friction factor of example 7.7.
        Assert.Equal(1, Value(PressureDropRectangular(1.217, 1.217 * 1.578e-5, 1, 15_000, 300, 1)) / (0.02646 * 50 * 1.217 / 2), 0.01);
    }

    [Theory]
    [InlineData(2300)]
    [InlineData(5000)]
    [InlineData(10_000)]
    public void Between_laminar_and_turbulent_shows_the_turbulent_number_but_is_inconclusive(double reynolds)
    {
        var f = Math.Pow(1.82 * Math.Log10(reynolds) - 1.64, -2);
        var nusselt = f / 8 * (reynolds - 1000) * 5 / (1 + 12.7 * Math.Sqrt(f / 8) * (Math.Pow(5, 2.0 / 3) - 1));
        foreach (var (expected, estimate) in new[]
        {
            (f, FrictionFactorRound(reynolds)), (f, FrictionFactorRectangular(reynolds, 0.3)), (nusselt, NusseltRound(reynolds, 5, 1000, 1)),
            (nusselt, NusseltRoundLocal(reynolds, 5, 1000, 1)), (nusselt, NusseltRoundHeatFlux(reynolds, 5, 1000, 1)),
            (nusselt, NusseltRectangular(reynolds, 5, 1000, 1, 0.3)), (nusselt, NusseltRectangularHeatFlux(reynolds, 5, 1000, 1, 0.3)),
            (nusselt, NusseltTurbulent(reynolds, 5, 1000, 1)),
        })
        {
            Assert.True(estimate.IsInconclusive);
            Assert.Null(estimate.Value);
            Assert.Equal(expected, estimate.OutsideRange!.Value, 9);
            Assert.Contains("Between 2300 and 10000", estimate.InconclusiveReason);
        }
        Assert.False(FrictionFactorRound(2299.9).IsInconclusive);
        Assert.False(FrictionFactorRound(10_000.1).IsInconclusive);
    }

    [Fact]
    public void Outside_its_range_a_formula_is_inconclusive_with_a_reason()
    {
        Outside(FrictionFactorRound(5.1e6), "up to 5000000");
        Outside(NusseltTurbulent(20_000, 0.02, 1000, 10), "Prandtl number is 0.02");
        Outside(NusseltTurbulent(20_000, 2001, 1000, 10), "covers 0.6 to 2000");
        Outside(NusseltTurbulent(20_000, 5, 100, 10), "must be more than 10");
        Outside(PressureDropRound(1000, 1e-3, 10, 20, 2), "must be more than 10");
        // 10 × 0.043 × 200 × 5 × 2 mm. SettlingFlowTests has the formulas that cover a flow that is still settling.
        Outside(NusseltRectangularHeatFlux(200, 5, 859, 2, 1), "must be at least 860 mm long");
        Outside(FinEfficiency(3000, 1, 0.1, 5), "too thick");
        None(NusseltTurbulent(1000, 5, 1000, 10), "laminar");
        None(PressureLossAtContraction(1000, 1, 1.1), "over 1");
        None(PressureLossAtExpansion(1000, 1, -0.1), "0 or more");
        None(PressureLossAtExpansion(1000, double.NaN, 0.5), "velocity");
        None(HydraulicDiameter(100, 35), "too large to fit");
        None(FinEfficiencyAnySection(10, 100, 35, 100, 5), "too large to fit");
        None(EffectivenessCounterflow(1, 1.2), "at most 1");
        None(EffectivenessParallelFlow(1, -0.1), "0 or more");
        None(FrictionFactorRectangular(100, 4), "short side divided by the long side");
        None(NusseltRectangular(100, 1, 1e4, 1, double.NaN), "short side divided by the long side");
        None(PressureDropRectangular(1000, 1e-3, 0.1, 1000, 2, -1), "short side divided by the long side");

        static void Outside(Estimate estimate, string reason)
        {
            None(estimate, reason, shown: true);
        }

        static void None(Estimate estimate, string reason, bool shown = false)
        {
            Assert.True(estimate.IsInconclusive);
            Assert.Null(estimate.Value);
            Assert.Equal(shown, estimate.OutsideRange is not null);
            Assert.Contains(reason, estimate.InconclusiveReason);
        }
    }

    /// <summary>Every formula, with one input after another replaced by something that isn't a size.</summary>
    [Fact]
    public void Nonsense_never_gives_a_number()
    {
        var methods = typeof(HeatFormulas).GetMethods().Where(it => it.ReturnType == typeof(Estimate)).ToList();
        Assert.Equal(All.Count, methods.Count);
        foreach (var method in methods)
        {
            var names = method.GetParameters().Select(it => it.Name!).ToArray();
            var good = names.Select(name => name is "capacityRatio" or "aspectRatio" or "areaRatio" ? 0.5 : name == "wettedPerimeterMm" ? 100.0 : name == "perimeterMm" ? 100.0 : 5.0).ToArray();
            Assert.Null(((Estimate)method.Invoke(null, [.. good.Cast<object>()])!).InconclusiveReason is { } why && why.Contains("Enter") ? why : null);
            for (var i = 0; i < names.Length; i++)
            {
                foreach (var bad in new[] { double.NaN, double.PositiveInfinity, -1 })
                {
                    var inputs = good.Cast<object>().ToArray();
                    inputs[i] = bad;
                    var estimate = (Estimate)method.Invoke(null, inputs)!;
                    Assert.True(estimate.IsInconclusive, $"{method.Name} with {names[i]} = {bad}");
                    Assert.Null(estimate.OutsideRange);
                }
            }
        }
        Assert.Equal(All.Count, All.Select(it => it.Name).Distinct().Count());
        Assert.All(All, it => Assert.All([it.Expression, it.ValidRange, it.Assumptions, it.Source], text => Assert.NotEmpty(text)));
    }

    // Baek, Bradley and Radebaugh (2018), equation 16. The numbers are ours.
    [Fact]
    public void Heat_along_the_wall_is_worked_out_from_its_section()
    {
        Assert.Equal(16 * 1e-4 / (0.1 * 40), Value(AxialConduction(16, 100, 100, 40)), 12);
    }

    /// <summary>The speed and temperature in a rectangular channel, 1 by the aspect ratio, on a grid.</summary>
    private sealed class RectangularDuct
    {
        private readonly int cells;
        private readonly double x, y;

        private RectangularDuct(double aspect, int cells) =>
            (this.cells, x, y) = (cells, (double)cells * cells, cells * cells / (aspect * aspect));

        public static (double AtTemperature, double AtHeatFlux) Nusselt(double aspect, int cells)
        {
            var duct = new RectangularDuct(aspect, cells);
            var size = (cells + 1) * (cells + 1);
            var area = aspect / (cells * (double)cells); // Of one grid point.
            // The speed: ∇²w = −1, then scaled to an average of 1.
            var speed = duct.Solve([.. Enumerable.Repeat(1.0, size)]);
            var average = speed.Sum() * area / aspect;
            speed = [.. speed.Select(it => it / average)];
            var diameter = 2 * aspect / (1 + aspect);
            // An even heat flux along the channel, and one temperature around it: ∇²T = −w. Nu = D² / (4 × the average of w T).
            var temperature = duct.Solve(speed);
            var mixed = temperature.Zip(speed, (t, w) => t * w).Sum() * area / aspect;
            // One temperature everywhere on the wall: ∇²T = −λ² w T, and Nu = λ² D² / 4. Solving again and again leaves the lowest λ².
            var lambda = 0.0;
            for (var i = 0; i < 25; i++)
            {
                var next = duct.Solve([.. temperature.Zip(speed, (t, w) => t * w)]);
                lambda = temperature.Zip(speed, (t, w) => t * t * w).Sum() / next.Zip(temperature, (a, b) => a * b).Zip(speed, (t, w) => t * w).Sum();
                temperature = next;
            }
            return (lambda * diameter * diameter / 4, diameter * diameter / 4 / mixed);
        }

        /// <summary>Solves −∇²u = f with u = 0 on the walls, by conjugate gradients.</summary>
        private double[] Solve(double[] f)
        {
            var u = new double[f.Length];
            var r = Inside(f);
            var p = (double[])r.Clone();
            var rr = Dot(r, r);
            var enough = rr * 1e-24;
            for (var i = 0; i < 2000 && rr > enough; i++)
            {
                var ap = Apply(p);
                var step = rr / Dot(p, ap);
                for (var k = 0; k < u.Length; k++)
                    (u[k], r[k]) = (u[k] + step * p[k], r[k] - step * ap[k]);
                var next = Dot(r, r);
                for (var k = 0; k < p.Length; k++)
                    p[k] = r[k] + next / rr * p[k];
                rr = next;
            }
            return u;
        }

        private static double Dot(double[] a, double[] b) => a.Zip(b, (one, two) => one * two).Sum();

        private double[] Inside(double[] f) => Each((i, j) => f[At(i, j)]);

        private double[] Apply(double[] u) => Each((i, j) =>
            x * (2 * u[At(i, j)] - u[At(i - 1, j)] - u[At(i + 1, j)]) + y * (2 * u[At(i, j)] - u[At(i, j - 1)] - u[At(i, j + 1)]));

        private int At(int i, int j) => i * (cells + 1) + j;

        private double[] Each(Func<int, int, double> value)
        {
            var result = new double[(cells + 1) * (cells + 1)];
            for (var i = 1; i < cells; i++)
            {
                for (var j = 1; j < cells; j++)
                    result[At(i, j)] = value(i, j);
            }
            return result;
        }
    }
}
