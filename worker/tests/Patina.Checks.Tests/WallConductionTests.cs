using Patina.Checks.Formulas;
using Xunit;

namespace Patina.Checks.Tests;

/// <summary>Heat along the wall between two fluids (#76), against the three cases that have an exact answer. The limit of 0.1% was fixed before the first result.</summary>
public sealed class WallConductionTests(ITestOutputHelper output)
{
    private const double MostOff = 0.001;

    /// <summary>
    /// Kroeger's formula for two equal flows with equal films, as equations 6 and 7 of arXiv 2504.03372 give it. With
    /// NTU = U A / C, each film has twice that.
    /// </summary>
    [Theory]
    [InlineData(0.3, 0.02)]
    [InlineData(1, 0.05)]
    [InlineData(1, 0.5)]
    [InlineData(3, 0.01)]
    [InlineData(3, 0.2)]
    [InlineData(10, 0.05)]
    [InlineData(30, 0.4)]
    public void Equal_flows_match_the_formula_of_Kroeger(double units, double along)
    {
        var root = Math.Sqrt(along * units / (1 + (along * units)));
        var published = 1 - (1 / (1 + (units * (1 + (along * root * Math.Tanh(units / root))) / (1 + (along * units)))));

        var without = HeatFormulas.EffectivenessCounterflow(units, 1).Value!.Value;
        Close($"NTU {units}, λ {along}", published, without * WallConduction.Share(2 * units, 2 * units, 1, along, FlowDirection.Counterflow));
    }

    /// <summary>A wall that conducts perfectly has one temperature, and each fluid nears it by itself. That is exact for any two flows.</summary>
    [Theory]
    [InlineData(1, 1, 1)]
    [InlineData(3, 0.5, 0.4)]
    [InlineData(0.6, 5, 1.8)]
    [InlineData(8, 6, 0.55)]
    public void A_perfect_conductor_gives_both_fluids_one_wall_temperature(double firstUnits, double secondUnits, double secondRate)
    {
        var (gives, takes) = (1 - Math.Exp(-firstUnits), secondRate * (1 - Math.Exp(-secondUnits)));
        var exact = gives * takes / (gives + takes);
        foreach (var direction in Enum.GetValues<FlowDirection>())
        {
            var found = Without(firstUnits, secondUnits, secondRate, direction) * WallConduction.Share(firstUnits, secondUnits, secondRate, 1e6, direction);
            Close($"{direction}, {firstUnits} and {secondUnits} units, rate {secondRate}", exact, found);
        }
    }

    [Theory]
    [InlineData(FlowDirection.Counterflow)]
    [InlineData(FlowDirection.Parallel)]
    public void A_wall_that_hardly_conducts_changes_nothing_and_a_better_one_never_helps_counterflow(FlowDirection direction)
    {
        Assert.Equal(1, WallConduction.Share(2, 5, 0.6, 0, direction), 12);
        Assert.Equal(1, WallConduction.Share(2, 5, 0.6, 1e-9, direction), 1e-6);
        // It doesn't matter which fluid is called the first.
        Assert.Equal(WallConduction.Share(2, 5, 0.6, 0.1, direction), WallConduction.Share(5, 2, 1 / 0.6, 0.1 / 0.6, direction), 1e-9);
        if (direction == FlowDirection.Parallel)
            return;
        var shares = new[] { 0, 0.001, 0.01, 0.1, 1, 10 }.Select(it => WallConduction.Share(2, 5, 0.6, it, direction)).ToList();
        Assert.Equal(shares.OrderDescending(), shares);
    }

    [Fact]
    public void Extreme_exchangers_still_give_a_number()
    {
        // Rounding may show where one fluid takes hardly any heat at all, far below any real exchanger.
        foreach (var units in new[] { 1e-5, 1e-2, 1e3, 1e5 })
        {
            foreach (var along in new[] { 1e-8, 1, 1e8 })
                Assert.InRange(WallConduction.Share(units, 1, 0.01, along, FlowDirection.Counterflow), 0.3, 1 + MostOff);
        }
    }

    /// <summary>What the first fluid gives without conduction, as a part of the way to the other's inlet, from the usual formulas.</summary>
    private static double Without(double firstUnits, double secondUnits, double secondRate, FlowDirection direction)
    {
        var conductance = 1 / ((1 / firstUnits) + (1 / (secondUnits * secondRate)));
        var least = Math.Min(1, secondRate);
        var (units, ratio) = (conductance / least, least / Math.Max(1, secondRate));
        return least * (direction == FlowDirection.Counterflow
            ? HeatFormulas.EffectivenessCounterflow(units, ratio) : HeatFormulas.EffectivenessParallelFlow(units, ratio)).Value!.Value;
    }

    private void Close(string what, double expected, double found)
    {
        output.WriteLine(FormattableString.Invariant($"{what}: {expected:G6} exact, {found:G6} found, {100 * (found / expected - 1):F4}%"));
        Assert.InRange(found / expected, 1 - MostOff, 1 + MostOff);
    }
}
