namespace Patina.Checks.Fluids;

/// <summary>What flows through a channel: water, or a fluid whose properties the user gave.</summary>
public sealed class WorkingFluid
{
    private readonly Func<double, FluidProperties> at;

    private WorkingFluid(string description, double lowestCelsius, double highestCelsius, Func<double, FluidProperties> at) =>
        (Description, LowestCelsius, HighestCelsius, this.at) = (description, lowestCelsius, highestCelsius, at);

    public static WorkingFluid Water { get; } = new(
        $"water ({LiquidWater.Source})", LiquidWater.LowestCelsius, LiquidWater.HighestCelsius, LiquidWater.At);

    /// <summary>A fluid with the same properties at every temperature.</summary>
    /// <param name="source">Where they come from.</param>
    public static WorkingFluid Own(FluidProperties properties, string source)
    {
        if (!properties.IsUsable)
            throw new ArgumentException("Every property has to be over zero.", nameof(properties));
        return new($"a fluid with properties from {source}, the same at every temperature", -273.15, double.MaxValue, _ => properties);
    }

    /// <summary>What it is and where its properties come from, for the report.</summary>
    public string Description { get; }

    /// <summary>The coldest that its properties are known for.</summary>
    public double LowestCelsius { get; }

    /// <summary>The hottest.</summary>
    public double HighestCelsius { get; }

    public bool Covers(double celsius) => celsius >= LowestCelsius && celsius <= HighestCelsius;

    /// <exception cref="ArgumentOutOfRangeException">Its properties aren't known at that temperature.</exception>
    public FluidProperties At(double celsius) => Covers(celsius)
        ? at(celsius)
        : throw new ArgumentOutOfRangeException(nameof(celsius), celsius, "The fluid's properties aren't known at this temperature.");

    /// <summary>
    /// Mass flow from a volume flow. A fluid takes up more room as it warms, so a volume flow only means something at one
    /// temperature. Patina takes the one at the inlet.
    /// </summary>
    public double MassFlowKgPerS(double volumeFlowM3PerS, double inletCelsius) => volumeFlowM3PerS * At(inletCelsius).DensityKgPerM3;
}
