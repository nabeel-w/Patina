namespace Patina.Checks.Formulas;

/// <summary>Measured or simulated constants for one lattice type. They don't carry over to another type.</summary>
/// <param name="C">The constant in E*/E = C (ρ*/ρ)ⁿ.</param>
/// <param name="N">The exponent. About 2 when the lattice bends and about 1 when it stretches.</param>
/// <param name="MinRelativeDensity">Lowest relative density that was calibrated.</param>
/// <param name="MaxRelativeDensity">Highest relative density that was calibrated.</param>
/// <param name="Source">Where the constants come from.</param>
public sealed record LatticeCalibration(
    double C, double N, double MinRelativeDensity, double MaxRelativeDensity, string Source);
