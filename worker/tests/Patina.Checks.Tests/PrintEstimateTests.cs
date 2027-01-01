using Xunit;

namespace Patina.Checks.Tests;

/// <summary>
/// The print estimate against jobs that other people timed (row 63 in docs/decisions.md). The 10% and the 1% must never be raised, and
/// docs/verification.md has to match these numbers.
/// </summary>
public class PrintEstimateTests
{
    // M. Baumers and others, "Combined build-time, energy consumption and cost estimation for direct metal laser sintering", Solid Freeform
    // Fabrication Symposium, 2012. EOSINT M270, 17-4 PH. Page 940 and Table 1 give 10.82 s for each layer, 0.0125 s for each mm² scanned,
    // layers of 0.02 mm and 63 s for each job. The plate holds 225 × 225 × 52 mm, of which parts and supports fill 19.78% (page 938).
    private static readonly PrinterSpeed Baumers = new(0.02, 10.82, 0.02 / 0.0125, 63);
    private const double PlateMm3 = 0.1978 * 225 * 225 * 52;

    // The parts alone, from Figures 2 and 5: 2 bearing blocks, 5 turbine wheels, 8 belt links, 1 end cap and 69 venturis.
    private const double PartsMm3 = 2 * 96645 + 5 * 20618 + 8 * 16595 + 1766 + 69 * 960;

    // The paper doesn't say how much support its two single parts had. They get the share of the full plate, 4.7%. Without it, the turbine
    // wheel is 10.01% too low. The maintainer chose this after seeing that (row 63).
    private const double Supports = PlateMm3 / PartsMm3 - 1;

    [Theory]
    [InlineData("full plate", PartsMm3, 52, 388031, -8.9)]
    [InlineData("bearing block", 96645, 52, 93302, -2.0)]
    [InlineData("turbine wheel", 20618, 28, 31224, -8.1)]
    public void Comes_within_10_percent_of_the_jobs_that_Baumers_timed(string job, double partsMm3, double heightMm, double measuredSeconds, double publishedPercent)
    {
        var error = PrintEstimate.Time(new PrintJob(partsMm3, partsMm3 * Supports, heightMm, 1), Baumers).Total / measuredSeconds - 1;

        Assert.True(Math.Abs(error) <= 0.10, $"{job}: {error:P1}");
        Assert.Equal(publishedPercent, Math.Round(error * 100, 1));
    }

    [Fact]
    public void Gives_what_the_paper_itself_estimates_for_the_full_plate()
    {
        var seconds = PrintEstimate.Time(new PrintJob(PlateMm3, 0, 52, 1), Baumers).Total;

        Assert.InRange(seconds / 354806, 0.99, 1.01);
    }

    // The turbine wheel without supports, which is why they are counted above. Here so that nobody takes the 10% for a wide margin.
    [Fact]
    public void Would_miss_the_turbine_wheel_without_its_supports()
    {
        var error = PrintEstimate.Time(new PrintJob(20618, 0, 28, 1), Baumers).Total / 31224 - 1;

        Assert.Equal(-10.01, Math.Round(error * 100, 2));
    }

    // H. Mohammadzadeh Qamat, Politecnico di Torino, 2024/25, https://webthesis.biblio.polito.it/35024. Print Sharp 250, AlSi10Mg. 27 blocks
    // of 12 × 12 × 10 mm in each job, each scan rate used for three of them. The 12 s between layers are only an example in the thesis.
    // These are misses, published without a limit.
    [Theory]
    [InlineData(0.04, 1, 3 * 3600 + 22 * 60, -27)]
    [InlineData(0.06, 1.5, 2 * 3600 + 15 * 60, -27)]
    public void Is_far_too_low_for_the_jobs_from_Turin(double layerMm, double faster, double measuredSeconds, double publishedPercent)
    {
        double[] rates = [5.28, 5.76, 6.24, 6.16, 6.72, 7.28, 7.04, 7.68, 8.32];
        const double block = 12 * 12 * 10;
        var mean = rates.Length / rates.Sum(it => 1 / (it * faster));
        var seconds = PrintEstimate.Time(new PrintJob(block, 0, 10, 27), new PrinterSpeed(layerMm, 12, mean, 0)).Total;

        Assert.Equal(publishedPercent, Math.Round((seconds / measuredSeconds - 1) * 100));
    }

    // The paper's £3,218.87 for its full plate (page 939) uses the time and the energy that it measured: £26.64 per hour, £78.81 per kg for
    // 4.167 kg, and £0.018 per MJ for 1059.56 MJ, which goes in as a fixed cost here. It ignores powder that is lost.
    [Fact]
    public void Gives_the_cost_of_Baumers_full_plate()
    {
        var cost = PrintEstimate.Cost(388031, 4.167, new PrintPrices(26.64, 78.81, 0, 0.018 * 1059.56));

        Assert.InRange(cost.Total / 3218.87, 0.99, 1.01);
        Assert.Equal(3218.90, cost.Total, 0.01);
    }

    [Fact]
    public void Adds_up_as_worked_out_by_hand()
    {
        // 10.01 mm is 250.25 layers of 0.04 mm, so 251. Two copies of 1000 mm³ with 100 mm³ of supports, at 5 mm³/s.
        var time = PrintEstimate.Time(new PrintJob(1000, 100, 10.01, 2), new PrinterSpeed(0.04, 10, 5, 600));
        Assert.Equal(new PrintTime(251, 600, 2510, 400, 40), time);
        Assert.Equal(3550, time.Total);

        // Half an hour at 60, and 2 kg with a tenth lost at 50 per kg.
        var cost = PrintEstimate.Cost(1800, 2, new PrintPrices(60, 50, 0.1, 25));
        Assert.Equal([30, 110, 25, 165], new[] { cost.Machine, cost.Powder, cost.Fixed, cost.Total }.Select(it => Math.Round(it, 9)));
    }

    [Fact]
    public void A_whole_number_of_layers_stays_whole()
    {
        foreach (var (height, layer, layers) in new[] { (52, 0.02, 2600), (28, 0.02, 1400), (0.3, 0.1, 3), (10, 0.06, 167), (0.01, 0.04, 1) })
            Assert.Equal(layers, PrintEstimate.Time(new PrintJob(1, 0, height, 1), new PrinterSpeed(layer, 0, 1, 0)).Layers);
    }

    [Theory]
    [InlineData(0, 0, 10, 1, 0.04, 5)]
    [InlineData(1, -1, 10, 1, 0.04, 5)]
    [InlineData(1, 0, double.NaN, 1, 0.04, 5)]
    [InlineData(1, 0, 10, 0, 0.04, 5)]
    [InlineData(1, 0, 10, 1, 0, 5)]
    [InlineData(1, 0, 10, 1, 1e-9, 5)]
    [InlineData(1, 0, 10, 1, 0.04, 0)]
    [InlineData(1, 0, 10, 1, 0.04, double.PositiveInfinity)]
    public void Refuses_what_can_not_be_printed(double solid, double support, double height, int copies, double layer, double rate)
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => PrintEstimate.Time(new PrintJob(solid, support, height, copies), new PrinterSpeed(layer, 10, rate, 0)));
        Assert.Throws<ArgumentOutOfRangeException>(() => PrintEstimate.Cost(-1, 1, new PrintPrices(1, 1, 0, 0)));
        Assert.Throws<ArgumentOutOfRangeException>(() => PrintEstimate.Cost(1, 1, new PrintPrices(1, 1, -0.1, 0)));
    }
}
