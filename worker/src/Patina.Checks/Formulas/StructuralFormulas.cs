using static System.FormattableString;

namespace Patina.Checks.Formulas;

/// <summary>
/// Quick structural estimates from docs/verification.md. Lengths are in mm, forces in N and stresses in MPa.
/// Enter loads as sizes, without a sign. Anything outside a formula's range is inconclusive.
/// </summary>
public static class StructuralFormulas
{
    private const double MinSlenderness = 10;
    private const double MaxDeflectionRatio = 0.1;
    private const double MinRadiusToThickness = 10;

    // Lets through dimensions that were rounded before they were entered.
    private const double Rounding = 0.001;

    private const string Textbook =
        "Lord, Richardson, Davison and Dillard, Strength of Materials, Virginia Tech (LibreTexts)";

    private const string BeamRange =
        "length/depth above 10: Theory of Beams, IIT Delhi, sections 9.1 and 9.3 (web.iitd.ac.in/~ajeetk/smb/TheoryofBeams.html)";

    public static readonly Formula AxialStressFormula = new(
        "Axial stress",
        "σ = F / A",
        "MPa",
        "At least one section width from the nearest load, support, hole or change of shape",
        "The load acts through the centre of the section. Buckling is a separate check.",
        $"{Textbook}, sections 2.1 and 5.2. One width: Timoshenko and Goodier, Theory of Elasticity, 3rd ed., " +
        "where the peak is within 3% of the average at that distance");

    public static readonly Formula BendingStressFormula = new(
        "Bending stress",
        "σ = M c / I",
        "MPa",
        "Length at least 10 × depth, and stress no higher than yield",
        "The beam bends about a main axis of its section, away from holes, loads and supports.",
        $"{Textbook}, equation 9.1; {BeamRange}");

    public static readonly Formula CantileverDeflectionFormula = new(
        "Cantilever deflection",
        "δ = F L³ / (3 E I)",
        "mm",
        "Length at least 10 × depth, deflection no more than length / 10, and stress no higher than yield",
        "One end is held rigidly, and the load acts at the tip and across the beam. The section is constant.",
        $"{Textbook}, chapter 11; {BeamRange}. Deflection limit: at length / 10 the formula is 1% above the exact " +
        "large-deflection solution (Bisshopp and Drucker, Quarterly of Applied Mathematics 3, 1945)");

    public static readonly Formula BoltBearingStressFormula = new(
        "Bolt bearing stress",
        "σ = F / (d t)",
        "MPa",
        "Any positive size",
        "This is the average over the bolt's projected area. The real peak is higher. The load is for one bolt.",
        $"{Textbook}, section 2.3");

    public static readonly Formula ColumnBucklingFormula = new(
        "Column buckling",
        "P = π² E I / (K L)²",
        "N",
        "Critical stress no more than half of yield, and K at least 0.5",
        "The column is straight and loaded through its centre, so a real one buckles at a lower load. " +
        "I is about the weakest axis.",
        $"{Textbook}, equation 15.3. Limit of half of yield: ME 354 notes, University of Washington, " +
        "chapter 10, equation 10.14");

    public static readonly Formula PressureHoopStressFormula = new(
        "Pressure hoop stress",
        "σ = p r / t",
        "MPa",
        "Inner radius more than 10 × wall thickness",
        "The pressure is inside a round cylinder, and is measured above the pressure outside. " +
        "Ends, joints and openings are not covered.",
        $"{Textbook}, chapter 13 and equation 13.2");

    public static readonly Formula LatticeStiffnessFormula = new(
        "Lattice stiffness",
        "E* = E C (ρ*/ρ)ⁿ",
        "MPa",
        "Only with constants calibrated for this lattice, and inside the densities they were calibrated for",
        "The part is many cells wide, and is loaded in the direction that was calibrated.",
        "Gibson and Ashby, Cellular Solids, as given in PLOS ONE 15 (2020) e0238471, equation 5, without its offset");

    public static IReadOnlyList<Formula> All { get; } =
    [
        AxialStressFormula, BendingStressFormula, CantileverDeflectionFormula, BoltBearingStressFormula,
        ColumnBucklingFormula, PressureHoopStressFormula, LatticeStiffnessFormula,
    ];

    /// <param name="forceN">Size of the pull or push along the axis.</param>
    /// <param name="areaMm2">Area of the section.</param>
    /// <param name="widthMm">Largest width of the section.</param>
    /// <param name="distanceMm">Distance to the nearest load, support, hole or change of shape.</param>
    public static Estimate AxialStress(double forceN, double areaMm2, double widthMm, double distanceMm)
    {
        var formula = AxialStressFormula;
        if (Problem(
            Load("force", forceN), Size("area", areaMm2), Size("width", widthMm), Load("distance", distanceMm)
            ) is { } problem) return Estimate.Inconclusive(formula, problem);
        if (areaMm2 > widthMm * widthMm * (1 + Rounding))
        {
            return Estimate.Inconclusive(
                formula, "The area is too large to fit inside the largest width of the section. Check both.");
        }
        if (distanceMm < widthMm)
        {
            return Estimate.Inconclusive(formula, Invariant(
                $"The section is {distanceMm:G4} mm from a load, support, hole or change of shape, where stress is uneven. Choose one at least {widthMm:G4} mm away, or simulate it."));
        }
        return Estimate.Of(formula, forceN / areaMm2);
    }

    /// <param name="momentNmm">Size of the bending moment at the section.</param>
    /// <param name="surfaceDistanceMm">c, from the neutral axis to the furthest surface.</param>
    /// <param name="secondMomentMm4">I, about the bending axis.</param>
    /// <param name="lengthMm">Length of the beam.</param>
    /// <param name="depthMm">Depth of the section in the bending direction.</param>
    /// <param name="yieldStrengthMPa">Yield strength of the material.</param>
    public static Estimate BendingStress(
        double momentNmm, double surfaceDistanceMm, double secondMomentMm4, double lengthMm, double depthMm,
        double yieldStrengthMPa)
    {
        var formula = BendingStressFormula;
        if (Problem(
            Load("moment", momentNmm), Size("distance to the surface", surfaceDistanceMm),
            Size("second moment of area", secondMomentMm4), Size("length", lengthMm), Size("depth", depthMm),
            Size("yield strength", yieldStrengthMPa)) is { } problem) return Estimate.Inconclusive(formula, problem);

        var stress = momentNmm * surfaceDistanceMm / secondMomentMm4;
        return BeamProblem(surfaceDistanceMm, lengthMm, depthMm, stress, yieldStrengthMPa) is { } reason
            ? Estimate.Inconclusive(formula, reason)
            : Estimate.Of(formula, stress);
    }

    /// <param name="forceN">Size of the load at the tip.</param>
    /// <param name="lengthMm">Length from the support to the load.</param>
    /// <param name="youngsModulusMPa">E of the material.</param>
    /// <param name="secondMomentMm4">I, about the bending axis.</param>
    /// <param name="surfaceDistanceMm">c, from the neutral axis to the furthest surface.</param>
    /// <param name="depthMm">Depth of the section in the bending direction.</param>
    /// <param name="yieldStrengthMPa">Yield strength of the material.</param>
    public static Estimate CantileverDeflection(
        double forceN, double lengthMm, double youngsModulusMPa, double secondMomentMm4, double surfaceDistanceMm,
        double depthMm, double yieldStrengthMPa)
    {
        var formula = CantileverDeflectionFormula;
        if (Problem(
            Load("force", forceN), Size("length", lengthMm), Size("Young's modulus", youngsModulusMPa),
            Size("second moment of area", secondMomentMm4), Size("distance to the surface", surfaceDistanceMm),
            Size("depth", depthMm), Size("yield strength", yieldStrengthMPa)
            ) is { } problem) return Estimate.Inconclusive(formula, problem);

        var stress = forceN * lengthMm * surfaceDistanceMm / secondMomentMm4;
        if (BeamProblem(surfaceDistanceMm, lengthMm, depthMm, stress, yieldStrengthMPa) is { } reason)
            return Estimate.Inconclusive(formula, reason);

        var deflection = forceN * lengthMm * lengthMm * lengthMm / (3 * youngsModulusMPa * secondMomentMm4);
        if (deflection > MaxDeflectionRatio * lengthMm)
        {
            return Estimate.Inconclusive(formula, Invariant(
                $"The tip would move about {deflection:G4} mm, more than a tenth of the length. The formula only covers small movement. Make the beam stiffer."));
        }
        return Estimate.Of(formula, deflection);
    }

    /// <param name="forceN">Size of the load on one bolt.</param>
    /// <param name="diameterMm">Bolt diameter.</param>
    /// <param name="thicknessMm">Thickness of the plate the bolt presses on.</param>
    public static Estimate BoltBearingStress(double forceN, double diameterMm, double thicknessMm)
    {
        var formula = BoltBearingStressFormula;
        return Problem(Load("force", forceN), Size("diameter", diameterMm), Size("thickness", thicknessMm)) is { } problem
            ? Estimate.Inconclusive(formula, problem)
            : Estimate.Of(formula, forceN / (diameterMm * thicknessMm));
    }

    /// <summary>The load at which a straight column buckles.</summary>
    /// <param name="youngsModulusMPa">E of the material.</param>
    /// <param name="secondMomentMm4">I, about the weakest axis.</param>
    /// <param name="areaMm2">Area of the section.</param>
    /// <param name="lengthMm">Length between supports.</param>
    /// <param name="effectiveLengthFactor">K: 1 for two pinned ends, 0.5 for two fixed, 2 for one fixed and one free.</param>
    /// <param name="yieldStrengthMPa">Yield strength of the material.</param>
    public static Estimate ColumnBuckling(
        double youngsModulusMPa, double secondMomentMm4, double areaMm2, double lengthMm, double effectiveLengthFactor,
        double yieldStrengthMPa)
    {
        var formula = ColumnBucklingFormula;
        if (Problem(
            Size("Young's modulus", youngsModulusMPa), Size("second moment of area", secondMomentMm4),
            Size("area", areaMm2), Size("length", lengthMm), Size("effective length factor", effectiveLengthFactor),
            Size("yield strength", yieldStrengthMPa)) is { } problem) return Estimate.Inconclusive(formula, problem);
        if (effectiveLengthFactor < 0.5)
        {
            return Estimate.Inconclusive(
                formula, "The effective length factor is below 0.5, which is the value for two perfectly fixed ends.");
        }

        var effectiveLength = effectiveLengthFactor * lengthMm;
        var load = Math.PI * Math.PI * youngsModulusMPa * secondMomentMm4 / (effectiveLength * effectiveLength);
        var stress = load / areaMm2;
        if (stress > yieldStrengthMPa / 2)
        {
            return Estimate.Inconclusive(formula, Invariant(
                $"The column is too short for this formula. It would buckle at {stress:G4} MPa, above half of the yield strength ({yieldStrengthMPa:G4} MPa), so it may yield first."));
        }
        return Estimate.Of(formula, load);
    }

    /// <param name="pressureMPa">Inside pressure minus outside pressure.</param>
    /// <param name="innerRadiusMm">Inner radius of the cylinder.</param>
    /// <param name="thicknessMm">Wall thickness.</param>
    public static Estimate PressureHoopStress(double pressureMPa, double innerRadiusMm, double thicknessMm)
    {
        var formula = PressureHoopStressFormula;
        if (Problem(
            Load("pressure", pressureMPa), Size("inner radius", innerRadiusMm), Size("thickness", thicknessMm)
            ) is { } problem) return Estimate.Inconclusive(formula, problem);
        if (innerRadiusMm <= MinRadiusToThickness * thicknessMm)
        {
            return Estimate.Inconclusive(formula, Invariant(
                $"The wall is too thick for this formula. The inner radius is {innerRadiusMm / thicknessMm:G4} × the thickness, and must be more than {MinRadiusToThickness}. The real stress at the bore is higher."));
        }
        return Estimate.Of(formula, pressureMPa * innerRadiusMm / thicknessMm);
    }

    /// <param name="solidModulusMPa">E of the solid material.</param>
    /// <param name="relativeDensity">Lattice density ÷ solid density.</param>
    /// <param name="calibration">Constants for this lattice, or null if there are none.</param>
    public static Estimate LatticeStiffness(
        double solidModulusMPa, double relativeDensity, LatticeCalibration? calibration)
    {
        var formula = LatticeStiffnessFormula;
        if (calibration is null)
        {
            return Estimate.Inconclusive(
                formula, "This lattice has no calibrated constants. Supply them with their source, or simulate the lattice.");
        }
        if (Problem(
            Size("solid stiffness", solidModulusMPa), Size("relative density", relativeDensity),
            Size("constant C", calibration.C), Size("exponent n", calibration.N),
            Size("lowest calibrated density", calibration.MinRelativeDensity),
            Size("highest calibrated density", calibration.MaxRelativeDensity)
            ) is { } problem) return Estimate.Inconclusive(formula, problem);
        if (string.IsNullOrWhiteSpace(calibration.Source))
            return Estimate.Inconclusive(formula, "The lattice constants have no source. Say where they came from.");
        if (calibration.MaxRelativeDensity >= 1 || calibration.MinRelativeDensity > calibration.MaxRelativeDensity)
        {
            return Estimate.Inconclusive(
                formula, "The calibrated densities must run from low to high, and stay below 1.");
        }
        if (relativeDensity < calibration.MinRelativeDensity || relativeDensity > calibration.MaxRelativeDensity)
        {
            return Estimate.Inconclusive(formula, Invariant(
                $"The relative density {relativeDensity:G4} is outside the calibrated range, {calibration.MinRelativeDensity:G4} to {calibration.MaxRelativeDensity:G4}."));
        }

        var ratio = calibration.C * Math.Pow(relativeDensity, calibration.N);
        if (ratio > relativeDensity)
        {
            // Voigt's upper bound: a lattice can't be stiffer than the same material in straight columns.
            return Estimate.Inconclusive(
                formula, "These constants make the lattice stiffer than is physically possible. Check C and n.");
        }
        return Estimate.Of(formula, solidModulusMPa * ratio);
    }

    private static string? BeamProblem(
        double surfaceDistanceMm, double lengthMm, double depthMm, double stressMPa, double yieldStrengthMPa)
    {
        // The neutral axis is inside the section, so its furthest surface is between half the depth and the depth away.
        if (surfaceDistanceMm < depthMm / 2 * (1 - Rounding) || surfaceDistanceMm >= depthMm)
        {
            return "The distance to the furthest surface must be at least half of the section's depth, and less than all of it. Check both.";
        }
        if (lengthMm < MinSlenderness * depthMm)
        {
            return Invariant(
                $"The beam is too short for this formula. Its length is {lengthMm / depthMm:G4} × its depth, and must be at least {MinSlenderness}. Simulate it instead.");
        }
        if (stressMPa > yieldStrengthMPa)
        {
            return Invariant(
                $"The formula gives {stressMPa:G4} MPa, above the yield strength of {yieldStrengthMPa:G4} MPa. The material would yield, so the formula no longer applies.");
        }
        return null;
    }

    private static (string Name, double Value, bool ZeroAllowed) Load(string name, double value) => (name, value, true);

    private static (string Name, double Value, bool ZeroAllowed) Size(string name, double value) => (name, value, false);

    // A negative load is refused because a negative stress would slip under any upper limit.
    private static string? Problem(params ReadOnlySpan<(string Name, double Value, bool ZeroAllowed)> inputs)
    {
        foreach (var (name, value, zeroAllowed) in inputs)
        {
            if (!double.IsFinite(value) || value < 0 || (value == 0 && !zeroAllowed))
                return Invariant($"The {name} is {value}. Enter a number {(zeroAllowed ? "of 0 or more" : "above 0")}.");
        }
        return null;
    }
}
