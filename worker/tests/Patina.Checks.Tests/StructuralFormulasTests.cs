using Patina.Checks.Formulas;
using Xunit;
using static Patina.Checks.Formulas.StructuralFormulas;

namespace Patina.Checks.Tests;

/// <summary>
/// Expected values are the answers printed in each source, not our own output. Tolerances only cover the rounding
/// of the printed answer, unless a comment says otherwise. Inputs marked "ours" are missing from the source and only
/// affect the range check.
/// </summary>
public class StructuralFormulasTests
{
    private const double Inch = 25.4;
    private const double PoundForce = 4.4482216152605;
    private const double Psi = PoundForce / (Inch * Inch); // MPa
    private const double Ksi = 1000 * Psi;
    private const double Kip = 1000 * PoundForce;
    private const double Inch4 = Inch * Inch * Inch * Inch;

    // A steel column that Euler's formula covers: W10 × 30, 192 in effective length. See textbook example 15.2 below.
    private static Estimate Column(double lengthInches = 96, double k = 2) => ColumnBuckling(
        29_000 * Ksi, 16.7 * Inch4, 8.84 * Inch * Inch, lengthInches * Inch, k, 50 * Ksi);

    // OpenStax, University Physics Volume 1, example 12.8: a 550 kg platform on a 0.30 cm² steel rod.
    // Printed answer 1.8 × 10⁸ Pa. The width and distance are ours.
    [Fact]
    public void Axial_stress_matches_OpenStax_example_12_8()
    {
        Near(180, 5, AxialStress(550 * 9.8, 30, widthMm: 6.2, distanceMm: 1000));
    }

    // Strength of Materials, example 9.1: 30 kN·m on a timber beam, c = 0.15 m, I = 1.8 × 10⁻⁴ m⁴.
    // Printed answer 25 MPa. The depth is 2c, and the length and yield strength are ours.
    [Fact]
    public void Bending_stress_matches_textbook_example_9_1()
    {
        Near(25, 0.5, BendingStress(30e6, 150, 1.8e8, lengthMm: 4000, depthMm: 300, yieldStrengthMPa: 40));
    }

    // Altair MotionSolve verification manual, problem 14, without gravity. Printed answer 9.525 mm.
    // The depth of 100 mm follows from its area and I. The yield strength is ours.
    [Fact]
    public void Cantilever_deflection_matches_Altair_problem_14()
    {
        Near(9.525, 0.0005, CantileverDeflection(
            2000, 5000, 2.1e5, 41.66e6, surfaceDistanceMm: 50, depthMm: 100, yieldStrengthMPa: 235));
    }

    // Strength of Materials, example 2.5: 50 kN on an 80 mm bolt through a 30 mm bar. Printed answer 20.8 MPa.
    [Fact]
    public void Bolt_bearing_stress_matches_textbook_example_2_5()
    {
        Near(20.8, 0.05, BoltBearingStress(50_000, 80, 30));
    }

    // Strength of Materials, example 15.2: a W10 × 30 steel column, 8 ft long. Printed answer 129.7 kips.
    // The book calls the ends fixed-fixed but calculates with K = 2, the value for one fixed and one free end.
    [Fact]
    public void Column_buckling_matches_textbook_example_15_2()
    {
        Near(129.7 * Kip, 0.05 * Kip, Column());
    }

    // The Engineering ToolBox, "Euler's Column Formula": a 5 m aluminium column fixed at both ends.
    // Printed answer 262594 N, using I rounded to 241 × 10⁻⁸ m⁴. The area and yield strength are ours.
    [Fact]
    public void Column_buckling_matches_a_second_example_with_fixed_ends()
    {
        Near(262_594, 5, ColumnBuckling(69_000, 241e4, areaMm2: 3180, 5000, 0.5, yieldStrengthMPa: 240));
    }

    // Strength of Materials, example 13.1: 8 ft outer diameter, 2 in wall, 250 psi. Printed answer 5,750 psi.
    [Fact]
    public void Hoop_stress_matches_textbook_example_13_1()
    {
        Near(5750 * Psi, 0.5 * Psi, PressureHoopStress(250 * Psi, 46 * Inch, 2 * Inch));
    }

    // PLOS ONE 15 (2020) e0238471: diamond lattice in Ti-6Al-4V, E = 110 GPa. C and n are from Table 3, and the
    // expected stiffness is the separate finite element result in Table 2. The 3% covers the paper's fit and the
    // small offset (0.0021) that our formula leaves out. That offset matters more below a density of 0.3, so the
    // paper's third point (0.21) is outside the range used here.
    [Theory]
    [InlineData(0.46, 16_510)]
    [InlineData(0.34, 8_710)]
    public void Lattice_stiffness_matches_a_published_diamond_lattice(double density, double expected)
    {
        Near(expected, 0.03 * expected, LatticeStiffness(110_000, density, Diamond));
    }

    private static readonly LatticeCalibration Diamond =
        new(0.743, 2.081, 0.34, 0.46, "PLOS ONE 15 (2020) e0238471, Table 3");

    [Fact]
    public void Lattice_stiffness_needs_a_calibrated_constant()
    {
        Inconclusive("no calibrated constants", LatticeStiffness(110_000, 0.4, null));
        Inconclusive("no source", LatticeStiffness(110_000, 0.4, Diamond with { Source = " " }));
    }

    [Fact]
    public void Lattice_stiffness_stays_inside_the_calibrated_densities()
    {
        Inconclusive("outside the calibrated range", LatticeStiffness(110_000, 0.339, Diamond));
        Inconclusive("outside the calibrated range", LatticeStiffness(110_000, 0.461, Diamond));
        Inconclusive("below 1", LatticeStiffness(110_000, 0.4, Diamond with { MaxRelativeDensity = 1 }));
        Inconclusive("low to high", LatticeStiffness(110_000, 0.4, Diamond with { MinRelativeDensity = 0.5 }));
    }

    [Fact]
    public void Lattice_stiffness_refuses_impossible_constants()
    {
        Inconclusive("physically possible", LatticeStiffness(110_000, 0.4, Diamond with { C = 3 }));
    }

    [Fact]
    public void Axial_stress_needs_distance_from_ends_and_holes()
    {
        Assert.False(AxialStress(1000, 100, widthMm: 10, distanceMm: 10).IsInconclusive);
        Inconclusive("uneven", AxialStress(1000, 100, widthMm: 10, distanceMm: 9.99));
    }

    [Fact]
    public void Bending_stress_needs_a_slender_beam_that_does_not_yield()
    {
        // 10 mm square bar: I = 833.3 mm⁴, c = 5 mm. At 41,667 N·mm the stress is 250 MPa.
        Assert.False(Bar(moment: 41_000, length: 100).IsInconclusive);
        Inconclusive("too short", Bar(moment: 41_000, length: 99));
        Inconclusive("above the yield strength", Bar(moment: 42_000, length: 100));

        static Estimate Bar(double moment, double length) => BendingStress(moment, 5, 10_000 / 12.0, length, 10, 250);
    }

    // A distance that is too small would give a stress that is too low, and one equal to the depth usually means
    // that half of the depth was entered as the depth.
    [Theory]
    [InlineData(1)]
    [InlineData(4.99)]
    [InlineData(10)]
    [InlineData(11)]
    public void Beam_formulas_refuse_a_surface_distance_that_does_not_fit_the_depth(double distance)
    {
        Inconclusive("half of the section's depth", BendingStress(1000, distance, 833.3, 100, 10, 250));
        Inconclusive("half of the section's depth", CantileverDeflection(1, 100, 200_000, 833.3, distance, 10, 250));
    }

    [Fact]
    public void Axial_stress_refuses_an_area_that_does_not_fit_the_width()
    {
        Inconclusive("too large to fit", AxialStress(1000, 101, widthMm: 10, distanceMm: 50));
    }

    [Fact]
    public void Cantilever_deflection_needs_a_slender_beam_and_small_movement()
    {
        // 1 mm × 10 mm strip, 100 mm long, E = 2000 MPa: I = 0.8333 mm⁴, so 0.05 N moves the tip 10 mm.
        Assert.False(Strip(force: 0.0499, length: 100).IsInconclusive);
        Inconclusive("small movement", Strip(force: 0.0501, length: 100));
        Inconclusive("too short", Strip(force: 0.01, length: 9.9));
        Inconclusive("above the yield strength", Strip(force: 0.04, length: 100, yield: 2));

        static Estimate Strip(double force, double length, double yield = 40) =>
            CantileverDeflection(force, length, 2000, 10 / 12.0, 0.5, 1, yield);
    }

    // Strength of Materials, example 15.1 shortens the same column to an effective length of 96 in. It then yields
    // before it buckles, so Euler's answer must not be used.
    [Fact]
    public void Column_buckling_needs_a_slender_column()
    {
        Inconclusive("too short", Column(lengthInches: 96, k: 1));
        Inconclusive("below 0.5", Column(lengthInches: 960, k: 0.49));
    }

    // Critical stress reaches half of yield when K L / r = π √(2E / σy).
    [Fact]
    public void Column_buckling_changes_to_inconclusive_at_half_of_yield()
    {
        var limit = Math.PI * Math.Sqrt(2 * 200_000 / 250.0) * 5; // r = 5 mm, from I = 2500 mm⁴ and A = 100 mm²

        Assert.False(ColumnBuckling(200_000, 2500, 100, limit * 1.001, 1, 250).IsInconclusive);
        Assert.True(ColumnBuckling(200_000, 2500, 100, limit * 0.999, 1, 250).IsInconclusive);
    }

    [Fact]
    public void Hoop_stress_needs_a_thin_wall()
    {
        Assert.False(PressureHoopStress(1, 100.1, 10).IsInconclusive);
        Inconclusive("too thick", PressureHoopStress(1, 100, 10));
    }

    // Every input of every formula, one at a time. A wrong input must never produce a number.
    [Theory]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    [InlineData(double.NegativeInfinity)]
    [InlineData(-1)]
    public void Unusable_inputs_are_inconclusive(double bad)
    {
        Assert.All(Vary(bad), estimate => Assert.True(estimate.IsInconclusive, estimate.Formula.Name));
    }

    [Fact]
    public void Zero_is_a_load_but_not_a_size()
    {
        Assert.Equal(0, AxialStress(0, 100, 10, 50).Value);
        Assert.Equal(0, BoltBearingStress(0, 8, 5).Value);
        Inconclusive("above 0", BoltBearingStress(100, 0, 5));
        Inconclusive("above 0", PressureHoopStress(1, 100, 0));
        Inconclusive("above 0", LatticeStiffness(110_000, 0, Diamond));
    }

    [Fact]
    public void Results_too_large_to_calculate_are_inconclusive()
    {
        Inconclusive("too large or too small", BoltBearingStress(1e300, 1e-5, 1e-5));
    }

    [Fact]
    public void Every_formula_states_its_unit_range_assumptions_and_source()
    {
        Assert.Equal(7, All.Count);
        Assert.All(All, formula =>
        {
            Assert.NotEmpty(formula.Unit);
            Assert.NotEmpty(formula.ValidRange);
            Assert.NotEmpty(formula.Assumptions);
            Assert.NotEmpty(formula.Source);
        });
    }

    private static IEnumerable<Estimate> Vary(double bad)
    {
        foreach (var x in With(bad, 1000, 100, 10, 50)) yield return AxialStress(x[0], x[1], x[2], x[3]);
        foreach (var x in With(bad, 1000, 5, 833, 200, 10, 250))
            yield return BendingStress(x[0], x[1], x[2], x[3], x[4], x[5]);
        foreach (var x in With(bad, 1, 200, 200_000, 833, 5, 10, 250))
            yield return CantileverDeflection(x[0], x[1], x[2], x[3], x[4], x[5], x[6]);
        foreach (var x in With(bad, 1000, 8, 5)) yield return BoltBearingStress(x[0], x[1], x[2]);
        foreach (var x in With(bad, 200_000, 2500, 100, 1000, 1, 250))
            yield return ColumnBuckling(x[0], x[1], x[2], x[3], x[4], x[5]);
        foreach (var x in With(bad, 1, 200, 10)) yield return PressureHoopStress(x[0], x[1], x[2]);
        foreach (var x in With(bad, 110_000, 0.4, 0.743, 2.081, 0.34, 0.46))
            yield return LatticeStiffness(x[0], x[1], new(x[2], x[3], x[4], x[5], "test"));
    }

    private static IEnumerable<double[]> With(double bad, params double[] good)
    {
        for (var i = 0; i < good.Length; i++) yield return [.. good[..i], bad, .. good[(i + 1)..]];
    }

    private static void Near(double expected, double tolerance, Estimate actual)
    {
        Assert.Null(actual.InconclusiveReason);
        Assert.InRange(actual.Value!.Value, expected - tolerance, expected + tolerance);
    }

    private static void Inconclusive(string reason, Estimate actual)
    {
        Assert.True(actual.IsInconclusive);
        Assert.Contains(reason, actual.InconclusiveReason);
    }
}
