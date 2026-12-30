using Patina.Checks.Fluids;
using Patina.Protocol;

namespace Patina.Worker;

/// <summary>
/// Turns the fluids of requirements.yaml into what the heat formulas take (#73). The core has already read the file, so a problem
/// here only happens if the two disagree about what a fluid needs.
/// </summary>
internal static class FlowingFluids
{
    /// <summary>Whether it says what the fluid is, how much of it flows and how warm it enters.</summary>
    public static bool IsComplete(Fluid it) =>
        (it.Known is not null || it.Properties is not null) && (it.MassFlowKgPerS is not null || it.VolumeFlowM3PerS is not null) && it.InletCelsius is not null;

    /// <summary>What it is, or null if the file doesn't say.</summary>
    public static WorkingFluid? Of(Fluid it) => (it.Known, it.Properties) switch
    {
        (KnownFluid.Water, _) => WorkingFluid.Water,
        (_, { } own) => WorkingFluid.Own(Properties(own), own.Source),
        _ => null,
    };

    /// <summary>
    /// How much flows through, for a complete one. A volume flow is taken at the temperature of the inlet, where a pump or a meter
    /// usually is.
    /// </summary>
    public static double MassFlowKgPerS(Fluid it) =>
        it.MassFlowKgPerS ?? Of(it)!.MassFlowKgPerS(it.VolumeFlowM3PerS!.Value, it.InletCelsius!.Value);

    /// <summary>Whether what the file does say can be used.</summary>
    public static bool IsUsable(Fluid it)
    {
        if ((it.Known is not null && it.Properties is not null) || (it.MassFlowKgPerS is not null && it.VolumeFlowM3PerS is not null))
            return false;
        if (it.Properties is { } own && !Properties(own).IsUsable)
            return false;
        if (it.InletCelsius is { } inlet && !(double.IsFinite(inlet) && inlet > -273.15 && Of(it)?.Covers(inlet) != false))
            return false;
        return (it.MassFlowKgPerS ?? it.VolumeFlowM3PerS) is not { } flow
            || (double.IsFinite(flow) && flow > 0 && (!IsComplete(it) || double.IsFinite(MassFlowKgPerS(it))));
    }

    private static Checks.Fluids.FluidProperties Properties(Protocol.FluidProperties it) =>
        new(it.DensityKgPerM3, it.HeatCapacityJPerKgK, it.ViscosityPaS, it.ConductivityWPerMK);
}
