namespace Patina.Checks.Materials;

/// <summary>
/// A material in one stated condition. A property without a trustworthy source is null, and a check
/// that needs it must report inconclusive.
/// </summary>
public sealed record Material(string Id, string Name)
{
    public SourcedValue? Density { get; init; }
    public SourcedValue? YoungsModulus { get; init; }
    public SourcedValue? PoissonsRatio { get; init; }
    public SourcedValue? YieldStrength { get; init; }
    public SourcedValue? ThermalConductivity { get; init; }
    public SourcedValue? ThermalExpansion { get; init; }

    // The same values in the units the checks use.
    public double? DensityKgPerMm3 => Units.Convert(Density, Units.Density);
    public double? YoungsModulusMPa => Units.Convert(YoungsModulus, Units.Stress);
    public double? YieldStrengthMPa => Units.Convert(YieldStrength, Units.Stress);
    public double? ThermalConductivityWPerMmK => Units.Convert(ThermalConductivity, Units.Conductivity);
    public double? ThermalExpansionPerK => Units.Convert(ThermalExpansion, Units.Expansion);
}
