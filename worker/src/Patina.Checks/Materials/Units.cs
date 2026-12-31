namespace Patina.Checks.Materials;

/// <summary>Units a material file may use, each with the factor that converts it to mm, N, MPa, kg, K and W.</summary>
internal static class Units
{
    public static readonly IReadOnlyDictionary<string, double> Density =
        new Dictionary<string, double> { ["g/cm3"] = 1e-6, ["kg/m3"] = 1e-9 };

    public static readonly IReadOnlyDictionary<string, double> Stress =
        new Dictionary<string, double> { ["MPa"] = 1, ["GPa"] = 1000 };

    public static readonly IReadOnlyDictionary<string, double> Conductivity =
        new Dictionary<string, double> { ["W/(m K)"] = 1e-3 };

    /// <summary>How much longer something gets for each kelvin, as a share of its length.</summary>
    public static readonly IReadOnlyDictionary<string, double> Expansion =
        new Dictionary<string, double> { ["10^-6/K"] = 1e-6 };

    public static readonly IReadOnlyDictionary<string, double> Ratio =
        new Dictionary<string, double> { ["none"] = 1 };

    public static double? Convert(SourcedValue? value, IReadOnlyDictionary<string, double> units) =>
        value is null ? null : value.Value * units[value.Unit];
}
