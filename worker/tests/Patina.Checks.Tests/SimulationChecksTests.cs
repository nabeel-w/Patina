using System.Numerics;
using Patina.Checks.Materials;
using Xunit;

namespace Patina.Checks.Tests;

public sealed class SimulationChecksTests
{
    private static readonly Material Easy = new("easy", "Easy metal") { YieldStrength = new SourcedValue(200, "MPa", "none", "our example") };

    private static readonly PeakStress Peak = new(Same(50, new Vector3(5, 20, 5.5f)), 0);

    private static TwoSizes Same(double value, Vector3 at = default) => new(value, value, at, 0);

    private static SimulatedLoad On() => new("shelf load", 0.5, "Test solver 1");

    [Fact]
    public void A_number_shown_without_a_requirement_has_the_doubts_of_the_checks()
    {
        var agrees = new TwoSizes(100, 95, default, 0.05);
        Assert.Null(SimulationChecks.StressDoubt(On(), new PeakStress(agrees, 0), out var usable));
        Assert.True(usable);
        Assert.Null(SimulationChecks.MovementDoubt(On(), agrees, out _));

        PeakStress[] doubtful = [
            new(agrees, 0, CornerMm: new(1, 2, 3)), new(agrees, 0, SupportMm: new(1, 2, 3)),
            new(new TwoSizes(100, 80, default, 0.2), 0), new(new TwoSizes(100, null, default, 0, "Too thin."), 0)];
        foreach (var peak in doubtful)
        {
            var doubt = SimulationChecks.StressDoubt(On(), peak, out usable);
            Assert.True(usable);
            Assert.Contains($" {doubt} ", SimulationChecks.MaxStress(On(), peak, 1000).Explanation);
        }

        // Too much unread, or no number at all. Then the check has no value either.
        foreach (var peak in new PeakStress[] { new(agrees, 0.05), new(new TwoSizes(double.NaN, 95, default, 0), 0) })
        {
            Assert.Equal(SimulationChecks.MaxStress(On(), peak, 1000).Explanation, SimulationChecks.StressDoubt(On(), peak, out usable));
            Assert.False(usable);
        }
    }

    private static ThinPlace Wall(double mm, bool isParallel = true) =>
        new(mm, mm, mm, new Vector3(1, 2, 3), Vector3.Zero, Vector3.One, 100, isParallel);

    [Fact]
    public void A_simulation_names_its_highest_stress_and_any_sharp_corner_beside_it()
    {
        var plain = SimulationChecks.MaxStress(On(), Peak, 100);
        Assert.Equal([new CheckPlace(new Vector3(5, 20, 5.5f), 1.5)], plain.Places);
        var corner = SimulationChecks.SafetyFactor(On(), Peak with { CornerMm = new Vector3(6, 20, 5) }, Easy, 2);
        Assert.Equal([new Vector3(5, 20, 5.5f), new Vector3(6, 20, 5)], corner.Places.Select(it => it.PositionMm));
        var moved = SimulationChecks.Deflection(On(), Same(0.2, new Vector3(1, 2, 3)), 0.5);
        Assert.Equal(new Vector3(1, 2, 3), Assert.Single(moved.Places).PositionMm);
        Assert.Empty(SimulationChecks.NoAnswer("max_stress", "No.").Places);
    }

    [Fact]
    public void A_stress_field_marks_what_could_be_highest_and_can_not_be_trusted()
    {
        // Highest 100: 60 is below 70% of it, so it is never marked. 90 is close to the highest, and is marked if the two sizes
        // differ by more than 10 MPa there, or it is beside something sharp.
        double[] fine = [100, 60, 90, 90, 90, double.NaN];
        double[] coarse = [95, 20, 85, 70, double.NaN, 1];
        var field = StressField.Of(fine, coarse, i => i == 0);
        Assert.Equal(100, field.HighestMPa);
        Assert.Equal([true, false, false, true, true, true], field.Unsure);
        Assert.True(float.IsNaN(field.VonMisesMPa[5]));
        Assert.Equal(90f, field.VonMisesMPa[2]);

        // Without the larger voxels, everything that could be highest is unsure.
        Assert.Equal([true, false, true, true, true, true], StressField.Of(fine, null, _ => false).Unsure);
        Assert.Throws<ArgumentException>(() => StressField.Of(fine, [1, 2], _ => false));
    }

    [Fact]
    public void A_stress_field_is_written_as_floats_then_one_byte_each()
    {
        var bytes = StressField.Of([2.5, double.NaN], [2.5, 1], _ => false).ToBytes();
        Assert.Equal(10, bytes.Length);
        Assert.Equal(2.5f, BitConverter.ToSingle(bytes, 0));
        Assert.True(float.IsNaN(BitConverter.ToSingle(bytes, 4)));
        Assert.Equal([0, 1], bytes[8..]);
        Assert.Equal(0, StressField.Of([], null, _ => false).HighestMPa);
    }

    // The simulation has not been compared with known answers, so a number never decides anything, however good or bad it is.
    [Theory]
    [InlineData(1e-6)]
    [InlineData(1)]
    [InlineData(1e6)]
    public void Nothing_passes_or_fails_yet(double value)
    {
        CheckResult[] results =
        [
            SimulationChecks.SafetyFactor(On(), Peak with { MPa = Same(value) }, Easy, 2),
            SimulationChecks.MaxStress(On(), Peak with { MPa = Same(value) }, 100),
            SimulationChecks.Deflection(On(), Same(value), 1),
            SimulationChecks.Stiffness(On(), 100, 100, Same(value), 100),
        ];
        Assert.All(results, it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
        Assert.All(results, it => Assert.Contains("Don't rely on this number", it.Explanation));
        Assert.All(results, it => Assert.Single(it.Values));
        Assert.All(results, it => Assert.Contains("Test solver 1", it.Method));
        Assert.All(results, it => Assert.Null(it.FinerVoxelSizeMm)); // Smaller voxels wouldn't change it.
    }

    [Fact]
    public void Says_what_it_found_and_where()
    {
        var factor = SimulationChecks.SafetyFactor(On(), Peak, Easy, 2);
        Assert.Equal([4.0], factor.Values);
        Assert.StartsWith("Under the load \"shelf load\", the simulation gives a safety factor of 4, with a stress of 50 MPa at (5, 20, 5.5) mm. At least 2 is asked for.", factor.Explanation);
        Assert.Contains("200 MPa (our example)", factor.Method);

        var stress = SimulationChecks.MaxStress(On(), Peak, 123.456);
        Assert.Equal(("MPa", 50.0), (stress.Unit, stress.Values[0]));
        Assert.Contains("At most 123 MPa", stress.Explanation);

        var moved = SimulationChecks.Deflection(On(), Same(0.012345, new Vector3(60, 5, 10)), 0.2);
        Assert.Equal(("mm", 0.012345), (moved.Unit, moved.Values[0]));
        Assert.Contains("a movement of 0.0123 mm at (60, 5, 10) mm. At most 0.2 mm", moved.Explanation);

        var stiffness = SimulationChecks.Stiffness(On(), 500, 510, Same(0.25), 1000);
        Assert.Equal(("N/mm", 2000.0), (stiffness.Unit, stiffness.Values[0]));
        Assert.Contains("500 N moves the loaded region by 0.25 mm", stiffness.Explanation);
    }

    [Fact]
    public void Gives_no_number_where_there_is_none_to_trust()
    {
        CheckResult[] results =
        [
            SimulationChecks.SafetyFactor(On(), Peak, new Material("bare", "Bare metal"), 2),
            SimulationChecks.SafetyFactor(On(), Peak with { UnreadShare = 0.02 }, Easy, 2),
            SimulationChecks.MaxStress(On(), Peak with { MPa = Same(double.NaN) }, 100),
            SimulationChecks.Deflection(On(), new TwoSizes(1, double.PositiveInfinity, default, 0), 1),
            SimulationChecks.Stiffness(On(), 10, 500, Same(0.1), 100), // A pressure all around.
            SimulationChecks.Stiffness(On(), 100, 100, Same(0), 100),
            SimulationChecks.NoAnswer("max_stress", "The supports don't hold the part still."),
        ];
        Assert.All(results, it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
        Assert.All(results, it => Assert.Empty(it.Values));
        Assert.Contains("Bare metal has no yield strength with a source", results[0].Explanation);
        Assert.Contains("can't be read on 2% of the surface", results[1].Explanation);
        Assert.Contains("pushes in several directions", results[4].Explanation);
        Assert.Equal("The supports don't hold the part still.", results[6].Explanation);
    }

    [Theory]
    [InlineData(100, 90, true)] // Exactly 10%.
    [InlineData(100, 110, true)]
    [InlineData(100, 89.9, false)]
    [InlineData(100, 110.1, false)]
    [InlineData(0, 0, true)]
    [InlineData(0, 1, false)]
    public void Two_voxel_sizes_may_differ_by_a_tenth(double fine, double coarse, bool agree)
    {
        var found = new TwoSizes(fine, coarse, default, fine == coarse ? 0 : fine == 0 ? 1 : Math.Abs(fine - coarse) / fine);
        CheckResult[] results =
        [
            SimulationChecks.MaxStress(On(), Peak with { MPa = found }, 200),
            SimulationChecks.SafetyFactor(On(), Peak with { MPa = found }, Easy, 2),
            SimulationChecks.Deflection(On(), found, 1),
        ];
        Assert.All(results, it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
        Assert.All(results, it => Assert.Contains("simulation is still being tested", it.Explanation));
        Assert.All(results, it => Assert.Equal(!agree, it.Explanation.Contains("Use 0.25 mm voxels or smaller")));
        Assert.All(results, it => Assert.Equal(!agree, it.Explanation.Contains("with 1 mm voxels it is")));
    }

    [Fact]
    public void Two_voxel_sizes_are_compared_at_every_place_close_to_the_highest()
    {
        // About the same highest, but at the first place the stress went from 65 to 100.
        double[] fine = [100, 92, 50, double.NaN];
        Assert.Equal(0.35, TwoSizes.Compare(100, 92, default, fine, [65, 92, 50, 1]).Difference, 1e-12);
        // Lower stresses may differ, and so may places that couldn't be read.
        Assert.Equal(0.02, TwoSizes.Compare(100, 98, default, fine, [98, 92, 5, 1]).Difference, 1e-12);
        // The highest of the larger voxels is somewhere else.
        Assert.Equal(0.3, TwoSizes.Compare(100, 130, default, fine, [98, 92, 130, 1]).Difference, 1e-12);
        Assert.Equal(1, TwoSizes.Compare(0, 1, default, [0], [1]).Difference);
        Assert.Equal(0, TwoSizes.Compare(0, 0, default, [0], [0]).Difference);

        var unread = TwoSizes.Compare(100, 92, default, fine, [double.NaN, 92, 50, 1]);
        Assert.Null(unread.Coarse);
        Assert.Contains("too thin", unread.NotCompared);
    }

    [Fact]
    public void Says_so_if_there_is_nothing_to_compare_with_or_only_the_places_differ()
    {
        var alone = SimulationChecks.MaxStress(On(), Peak with { MPa = new TwoSizes(50, null, default, 0, "The region tip is too small.") }, 100);
        Assert.Equal([50.0], alone.Values);
        Assert.Contains("couldn't be compared with 1 mm voxels, to see how much it depends on them: The region tip is too small.", alone.Explanation);
        var places = SimulationChecks.MaxStress(On(), Peak with { MPa = new TwoSizes(100, 92, default, 0.35) }, 200);
        Assert.Contains("with 1 mm voxels it is 92 MPa, and they differ by up to 35%", places.Explanation);
        Assert.All([alone, places], it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
    }

    [Fact]
    public void A_stress_that_keeps_growing_is_never_trusted_even_if_both_sizes_agree()
    {
        var corner = SimulationChecks.SafetyFactor(On(), Peak with { CornerMm = new Vector3(1, 2, 3) }, Easy, 2);
        Assert.Contains("at (1, 2, 3) mm it is beside an inside corner that is sharp, or has a radius under about 1.5 mm", corner.Explanation);
        Assert.Contains("Add a fillet", corner.Explanation);
        var support = SimulationChecks.MaxStress(On(), Peak with { SupportMm = new Vector3(1, 2, 3) }, 100);
        Assert.Contains("at (1, 2, 3) mm it is at the edge of what a support holds", support.Explanation);
        Assert.All([corner, support], it => Assert.Contains("Don't rely on this number", it.Explanation));
        Assert.All([corner, support], it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
    }

    [Fact]
    public void A_part_too_fine_for_the_voxels_is_not_simulated()
    {
        Assert.Equal(4, SimulationChecks.LeastVoxelsAcross); // From docs/verification.md.
        var wall = SimulationChecks.TooFine([Wall(1.5), Wall(1)], []);
        Assert.Contains("a wall about 1 mm thick at (1, 2, 3) mm, which is less than 4 voxels", wall);
        Assert.Contains("It needs voxels of 0.25 mm or less", wall);
        var gap = SimulationChecks.TooFine([], [Wall(0.6)]);
        Assert.Contains("a gap or hole about 0.6 mm wide at (1, 2, 3) mm, which is less than 3 voxels", gap);
        Assert.Contains("It needs voxels of 0.2 mm or less", gap);
        Assert.Contains("could not be measured", SimulationChecks.TooFine([Wall(double.NaN, isParallel: false)], []));

        Assert.Null(SimulationChecks.TooFine([], []));
        Assert.Null(SimulationChecks.TooFine([Wall(1, isParallel: false)], [Wall(1, isParallel: false)])); // An edge and a corner.
        Assert.Null(SimulationChecks.TooFine([Wall(11)], [])); // 100 mm², so a sliver.
        // A plate of 2 mm measures 1.92 mm at this size.
        Assert.InRange(SimulationChecks.WallsToFind(0.5), 1.85, 1.91);
        Assert.Equal(1.5, SimulationChecks.GapsToFind(0.5));
    }

    [Fact]
    public void A_temperature_field_counts_doubts_from_the_coldest_given_temperature()
    {
        // 20 degC is given. The hottest is 70, so anything from 55 up could become the hottest.
        double[] fine = [70, 60, 50, double.NaN, 21];
        double[] coarse = [69, 50, 40, 30, 21];
        var field = TemperatureField.Of(fine, coarse, 20);
        Assert.Equal([false, true, false, true, false], field.Unsure);
        Assert.Equal(21, field.LowestCelsius);
        Assert.Equal(70, field.HighestCelsius);
        Assert.True(float.IsNaN(field.Celsius[3]));
        Assert.Equal([true, true, false, true, false], TemperatureField.Of(fine, null, 20).Unsure);
        Assert.Equal(10, TemperatureField.Of([2.5, double.NaN], null, 0).ToBytes().Length);
        Assert.Throws<ArgumentException>(() => TemperatureField.Of(fine, [1, 2], 20));
        Assert.Equal((0, 0), (TemperatureField.Of([], null, 20).LowestCelsius, TemperatureField.Of([], null, 20).HighestCelsius));
        // Cooled below every given temperature, it counts from its own coldest place: 10 to 14, so 12.8 and up could be hottest.
        Assert.Equal([true, false, false], TemperatureField.Of([14, 13, 10], [12, 13, 10], 20).Unsure);
    }

    [Fact]
    public void A_maximum_temperature_is_never_passed_or_failed_yet()
    {
        var on = new SimulatedHeat(0.5, "Test heat solver 1");
        var hottest = new HottestTemperature(new TwoSizes(50, 49, new Vector3(60, 5, 5), 0.02), 20, 0);
        foreach (var limit in new[] { 10.0, 1000 })
        {
            var result = SimulationChecks.MaxTemperature(on, hottest, limit);
            Assert.Equal(Outcome.Inconclusive, result.Outcome);
            Assert.Equal([70.0], result.Values);
            Assert.Equal("degC", result.Unit);
            Assert.Contains("a temperature of 70 degC at (60, 5, 5) mm", result.Explanation);
            Assert.Contains("simulation is still being tested", result.Explanation);
            Assert.StartsWith("Highest temperature on the surface", result.Method);
            Assert.Equal(new Vector3(60, 5, 5), Assert.Single(result.Places).PositionMm);
        }

        // How much they rise is compared, so 20 degC more or less doesn't hide a difference.
        var rough = SimulationChecks.MaxTemperature(on, hottest with { RiseK = new TwoSizes(50, 40, default, 0.2) }, 100);
        Assert.Contains("with 1 mm voxels it is 60 degC", rough.Explanation);
        Assert.Contains("differs by up to 20%", rough.Explanation);
        var alone = SimulationChecks.MaxTemperature(on, hottest with { RiseK = new TwoSizes(50, null, default, 0, "Too small.") }, 100);
        Assert.Contains("couldn't be compared with 1 mm voxels", alone.Explanation);

        var thin = SimulationChecks.MaxTemperature(on, hottest with { UnreadShare = 0.2 }, 100);
        Assert.Empty(thin.Values);
        Assert.Contains("can't be read on 20% of the surface", thin.Explanation);
        Assert.Null(SimulationChecks.TemperatureDoubt(on, hottest, out var usable));
        Assert.True(usable);
    }
}
