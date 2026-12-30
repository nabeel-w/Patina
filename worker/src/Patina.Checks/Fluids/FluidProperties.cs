namespace Patina.Checks.Fluids;

/// <summary>What the formulas need to know about a fluid at one temperature.</summary>
/// <param name="ViscosityPaS">Dynamic viscosity.</param>
/// <param name="ConductivityWPerMK">Thermal conductivity.</param>
public sealed record FluidProperties(
    double DensityKgPerM3, double HeatCapacityJPerKgK, double ViscosityPaS, double ConductivityWPerMK)
{
    public double Prandtl => HeatCapacityJPerKgK * ViscosityPaS / ConductivityWPerMK;

    public bool IsUsable => IsSize(DensityKgPerM3) && IsSize(HeatCapacityJPerKgK) && IsSize(ViscosityPaS) && IsSize(ConductivityWPerMK);

    private static bool IsSize(double value) => double.IsFinite(value) && value > 0;
}
