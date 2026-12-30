namespace Patina.Checks.Fluids;

/// <summary>
/// Liquid water at 0.1 MPa, from the equations of the International Association for the Properties of Water and Steam (#73). The
/// coefficients are copied from the release, and tests compare every property with its table 8. Up to 0.3 MPa, it allows the
/// viscosity and the conductivity as they are, and the density changes by less than 0.01%.
/// </summary>
public static class LiquidWater
{
    public const string Source = "IAPWS SR6-08(2011), Revised Supplementary Release on Properties of Liquid Water at 0.1 MPa";

    // The equations go from -20 to 110 °C, for water that hasn't frozen or boiled yet. Patina keeps to where it is normally liquid.
    public const double LowestCelsius = 0;
    public const double HighestCelsius = 100;

    private const double GasConstant = 461.51805; // J/(kg K)
    private const double ReferenceKelvin = 10;
    private const double UpperKelvin = 593;
    private const double LowerKelvin = 232;
    private const double PressurePa = 1e5;

    // Table 1 of the release, equation 1: the Gibbs energy, from which the heat capacity follows.
    private const double C3 = -8.983025854;

    private static readonly (int N, double A)[] GibbsA = [(4, -1.661470539e5), (5, 2.708781640e6), (7, -1.557191544e8)];

    private static readonly (int M, double B)[] GibbsB =
        [(2, -8.237426256e-1), (3, 1.908956353), (4, -2.017597384), (5, 8.546361348e-1)];

    // Table 1, equation 2: the volume of a kilogram.
    private const double A5 = 1.93763157e-2;

    private static readonly (int N, double A)[] VolumeA =
        [(4, 6.74458446e3), (5, -2.22521604e5), (7, 1.00231247e8), (8, -1.63552118e9), (9, 8.32299658e9)];

    private static readonly (int M, double B)[] VolumeB =
    [
        (1, 5.78545292e-3), (2, -1.53195665e-2), (3, 3.11337859e-2), (4, -4.23546241e-2), (5, 3.38713507e-2), (6, -1.19946761e-2),
    ];

    // Tables 5 and 6, equations 7 and 8, in µPa s and W/(m K).
    private static readonly (double Factor, double Power)[] Viscosity = [(280.68, -1.9), (511.45, -7.7), (61.131, -19.6), (0.45903, -40.0)];

    private static readonly (double Factor, double Power)[] Conductivity =
        [(1.6630, -1.15), (-1.7781, -3.4), (1.1567, -6.0), (-0.432115, -7.6)];

    /// <param name="celsius">From 0 to 100.</param>
    public static FluidProperties At(double celsius)
    {
        if (!(celsius is >= LowestCelsius and <= HighestCelsius))
            throw new ArgumentOutOfRangeException(nameof(celsius), celsius, "Patina knows liquid water from 0 to 100 °C.");
        return AtKelvin(celsius + 273.15);
    }

    /// <summary>The equations as they are in the release, so that a test can compare them outside Patina's own range too.</summary>
    internal static FluidProperties AtKelvin(double kelvin)
    {
        var tau = kelvin / ReferenceKelvin;
        var alpha = ReferenceKelvin / (UpperKelvin - kelvin);
        var beta = ReferenceKelvin / (kelvin - LowerKelvin);
        var volume = GasConstant * ReferenceKelvin / PressurePa * (
            A5 + VolumeA.Sum(it => it.A * Math.Pow(alpha, it.N)) + VolumeB.Sum(it => it.B * Math.Pow(beta, it.M)));
        // Table 2 of the release: c = -T d²g/dT².
        var heatCapacity = -GasConstant * (
            C3
            + tau * GibbsA.Sum(it => it.N * (it.N + 1) * it.A * Math.Pow(alpha, it.N + 2))
            + tau * GibbsB.Sum(it => it.M * (it.M + 1) * it.B * Math.Pow(beta, it.M + 2)));
        var warmth = kelvin / 300;
        return new FluidProperties(
            1 / volume, heatCapacity,
            Viscosity.Sum(it => it.Factor * Math.Pow(warmth, it.Power)) * 1e-6,
            Conductivity.Sum(it => it.Factor * Math.Pow(warmth, it.Power)));
    }
}
