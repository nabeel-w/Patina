using Patina.Checks.Fluids;
using Patina.Checks.Formulas;
using static System.FormattableString;

namespace Patina.Checks;

public enum ChannelKind
{
    Round,
    Rectangular,

    /// <summary>The space in a lattice, such as one side of a gyroid.</summary>
    Lattice,

    /// <summary>Anything else, or a shape that isn't known.</summary>
    Other,
}

public enum FlowDirection
{
    Counterflow,
    Parallel,
}

/// <summary>The equal channels that one fluid flows through, side by side. Sizes are of one channel.</summary>
/// <param name="Count">How many share the flow.</param>
/// <param name="FlowAreaMm2">Section of one channel, across the flow.</param>
/// <param name="WettedAreaMm2">Surface of one channel that the fluid touches, along all of its length.</param>
/// <param name="HydraulicDiameterMm">4 × section ÷ edge.</param>
/// <param name="AspectRatio">Short side ÷ long side. Only for a rectangular channel, which needs it.</param>
/// <param name="Elsewhere">The share of the surface that the fluid touches that isn't in these channels, but in ports and headers, from 0 to 1.</param>
/// <param name="NarrowMm">How much of the way outside these channels has less than about 1.4 times their room, taken together.</param>
/// <param name="NarrowestMm2">The least room found anywhere outside them, where there can be less, or null if it isn't known.</param>
/// <param name="Doubt">Why these sizes don't describe the fluid's way well, or null.</param>
/// <param name="Openings">Where the fluid enters and leaves the part, or null if that isn't known.</param>
public sealed record FlowChannels(
    ChannelKind Kind, int Count, double FlowAreaMm2, double WettedAreaMm2, double HydraulicDiameterMm, double LengthMm, double? AspectRatio = null,
    double Elsewhere = 0, string? Doubt = null, double NarrowMm = 0, double? NarrowestMm2 = null, IReadOnlyList<ChannelOpening>? Openings = null);

/// <summary>One fluid on its way through the part.</summary>
/// <param name="Name">Its name in requirements.yaml.</param>
/// <param name="MassFlowKgPerS">Through all of its channels together.</param>
/// <param name="Film">For a lattice, what a simulated temperature gave in place of the pipe's formula, or null.</param>
public sealed record FluidStream(string Name, WorkingFluid Fluid, double MassFlowKgPerS, double InletCelsius, FlowChannels Channels, SimulatedFilm? Film = null);

/// <summary>What keeps the two fluids apart.</summary>
/// <param name="AreaMm2">Area that heat goes through, from one fluid to the other.</param>
/// <param name="ConductivityWPerMK">Thermal conductivity of its material.</param>
/// <param name="CountsSpread">Whether the area has the metal between neighbouring channels in it, as far as heat spreads there. Otherwise it is only the metal straight between the channels.</param>
public sealed record SeparatingWall(double ThicknessMm, double AreaMm2, double ConductivityWPerMK, bool CountsSpread = false)
{
    /// <summary>
    /// What is left of U A, as a share, because a channel's surface is cooler or warmer the further it is from the other fluid, from cuts
    /// of the part (#295). It takes the heat transfer coefficients of the first and the second in W/(m² K), and gives null if there is no
    /// answer in time. Without it, all of the surface is taken to be as warm as the wall between the fluids.
    /// </summary>
    public Func<double, double, double?>? Left { get; init; }

    /// <summary>
    /// The flat wall that lets as much heat through as the part does, from cuts across its channels (#247). Heat also runs back along this
    /// wall, and it is never smaller than what lies straight between the channels. Metal further away that carries some too, such as the
    /// sides of a block, is left out, as covers are. docs/verification.md says how much that can be.
    /// </summary>
    /// <param name="conductance">Of the cuts, from <see cref="WallSection.Conductance"/>.</param>
    /// <param name="lengthMm">For how long the channels of both fluids lie beside each other.</param>
    public static SeparatingWall Spread(double thicknessMm, double conductance, double lengthMm, double conductivityWPerMK) =>
        new(thicknessMm, conductance * thicknessMm * lengthMm, conductivityWPerMK, true);
}

/// <summary>What the formulas say about one fluid, with its properties at its average temperature.</summary>
/// <param name="CoefficientWPerM2K">The heat transfer coefficient between the fluid and the wall.</param>
/// <param name="FlowDoubt">Why the pressure drop can't be trusted, or null.</param>
/// <param name="HeatDoubt">Why the heat transfer coefficient can't, or null.</param>
/// <param name="IsSimulated">Whether the Nusselt number is the simulated one of <see cref="FluidStream.Film"/>.</param>
public sealed record StreamResult(
    string Name, double MeanCelsius, double OutletCelsius, double VelocityMPerS, double Reynolds, double Prandtl, double Nusselt,
    double CoefficientWPerM2K, double PressureDropPa, string? FlowDoubt, string? HeatDoubt, bool IsSimulated = false);

/// <summary>What the formulas say about two fluids that exchange heat.</summary>
/// <param name="Watts">The heat that goes from the warmer fluid to the colder one.</param>
/// <param name="ConductanceWPerK">U A, of both fluids and the wall together.</param>
/// <param name="TransferUnits">NTU.</param>
/// <param name="CapacityRatio">Cr.</param>
/// <param name="AxialConduction">How much heat runs along the wall. See <see cref="HeatFormulas.AxialConductionFormula"/>.</param>
/// <param name="LostAlongWall">The share of the heat that is gone because of it, already taken off. It can be under zero in parallel flow.</param>
/// <param name="First">The fluid that was given first.</param>
/// <param name="Doubt">Why the heat can't be trusted, or null if nothing speaks against it.</param>
/// <param name="CoolerWalls">
/// The share of U A that is gone because the surface further from the other fluid is cooler or warmer, already taken off. Null if it
/// isn't counted.
/// </param>
public sealed record ExchangerResult(
    double Watts, double ConductanceWPerK, double TransferUnits, double CapacityRatio, double Effectiveness, double AxialConduction, double LostAlongWall,
    StreamResult First, StreamResult Second, string? Doubt, double? CoolerWalls = null);

/// <summary>
/// Two fluids that exchange heat through a wall, from the formulas in <see cref="HeatFormulas"/> (#73). It finds the properties
/// of each fluid at its average temperature, then the heat that goes from one to the other, and does both again until the
/// temperatures no longer change. It only gives numbers: <see cref="HeatChecks"/> decides what they are worth.
/// </summary>
/// <remarks>
/// Of the heat that runs back along the metal, it counts what the wall between the fluids carries, and not what covers and ribs do. It
/// leaves out dirt on the walls, and a flow that doesn't share evenly between the channels. A real part transfers less heat for both. Without <see cref="SeparatingWall.Left"/>
/// it also takes the whole surface of a channel to be as warm as the wall between the two fluids. With thin walls, a poor conductor and fast
/// flow, the answer can then be twice too high. Heat that is lost to the outside is left out too, and can go either way.
/// </remarks>
public static class HeatExchanger
{
    private const int MostRounds = 100;
    private const double SettledCelsius = 1e-6;

    // The cuts are solved again until the share of U A that is left changes by less than this. It hardly depends on the temperatures.
    private const int MostCuts = 5;
    private const double SettledShare = 1e-3;

    /// <summary>What makes this impossible to calculate, or null.</summary>
    public static string? Problem(FluidStream stream)
    {
        var channels = stream.Channels;
        if (channels.Count < 1)
            return $"The fluid \"{stream.Name}\" has no channels.";
        foreach (var (what, value) in new[]
        {
            ("mass flow", stream.MassFlowKgPerS), ("section of a channel", channels.FlowAreaMm2), ("wetted area", channels.WettedAreaMm2),
            ("hydraulic diameter", channels.HydraulicDiameterMm), ("length", channels.LengthMm),
        })
        {
            if (!double.IsFinite(value) || value <= 0)
                return $"The {what} of the fluid \"{stream.Name}\" has to be over zero.";
        }
        if (stream.Film is { } film && !(double.IsFinite(film.Nusselt) && film.Nusselt > 0))
            return $"The simulated Nusselt number of the fluid \"{stream.Name}\" has to be over zero.";
        if (channels.Kind == ChannelKind.Rectangular && channels.AspectRatio is not (>= 0 and <= 1))
            return $"The fluid \"{stream.Name}\" flows in rectangular channels, which need the short side divided by the long side, from 0 to 1.";
        return stream.Fluid.Covers(stream.InletCelsius)
            ? null
            : Invariant($"The fluid \"{stream.Name}\" enters at {stream.InletCelsius} degC, and its properties are only known from {stream.Fluid.LowestCelsius} to {stream.Fluid.HighestCelsius} degC.");
    }

    /// <inheritdoc cref="Problem(FluidStream)"/>
    public static string? Problem(FluidStream first, FluidStream second, SeparatingWall wall)
    {
        if ((Problem(first) ?? Problem(second)) is { } problem)
            return problem;
        return new[] { wall.ThicknessMm, wall.AreaMm2, wall.ConductivityWPerMK }.All(it => double.IsFinite(it) && it > 0)
            ? null
            : "The wall between the fluids needs a thickness, an area and a thermal conductivity over zero.";
    }

    /// <summary>One fluid at a given average temperature, without any other.</summary>
    /// <exception cref="ArgumentException"><see cref="Problem(FluidStream)"/> says why.</exception>
    public static StreamResult Flow(FluidStream stream, double meanCelsius)
    {
        if (Problem(stream) is { } problem)
            throw new ArgumentException(problem, nameof(stream));
        var fluid = At(stream, meanCelsius);
        var channels = stream.Channels;
        var velocity = stream.MassFlowKgPerS / (fluid.DensityKgPerM3 * channels.Count * channels.FlowAreaMm2 * 1e-6);
        var reynolds = fluid.DensityKgPerM3 * velocity * channels.HydraulicDiameterMm / 1000 / fluid.ViscosityPaS;
        // A lattice has no formula of its own here, so it gets the pipe's. HeatChecks never lets that decide anything.
        var isRectangular = channels.Kind == ChannelKind.Rectangular;
        var drop = isRectangular
            ? HeatFormulas.PressureDropRectangular(
                fluid.DensityKgPerM3, fluid.ViscosityPaS, velocity, channels.LengthMm, channels.HydraulicDiameterMm, channels.AspectRatio!.Value)
            : HeatFormulas.PressureDropRound(
                fluid.DensityKgPerM3, fluid.ViscosityPaS, velocity, channels.LengthMm, channels.HydraulicDiameterMm);
        // The walls of an exchanger have neither one temperature nor an even heat flux. One temperature gives the lower number.
        var nusselt = isRectangular
            ? HeatFormulas.NusseltRectangular(
                reynolds, fluid.Prandtl, channels.LengthMm, channels.HydraulicDiameterMm, channels.AspectRatio!.Value)
            : HeatFormulas.NusseltRound(reynolds, fluid.Prandtl, channels.LengthMm, channels.HydraulicDiameterMm);
        // A simulated number was found at one average temperature, and is kept when that moves. HeatChecks says what it is worth.
        var film = channels.Kind == ChannelKind.Lattice ? stream.Film : null;
        var nu = film?.Nusselt ?? Number(nusselt);
        return new StreamResult(
            stream.Name, meanCelsius, double.NaN, velocity, reynolds, fluid.Prandtl, nu,
            nu * fluid.ConductivityWPerMK / (channels.HydraulicDiameterMm / 1000), Number(drop),
            Join(drop.InconclusiveReason, Range(stream, meanCelsius, "is at")), film is null ? nusselt.InconclusiveReason : null, film is not null);
    }

    /// <exception cref="ArgumentException"><see cref="Problem(FluidStream, FluidStream, SeparatingWall)"/> says why.</exception>
    public static ExchangerResult Solve(FluidStream first, FluidStream second, SeparatingWall wall, FlowDirection direction)
    {
        if (Problem(first, second, wall) is { } problem)
            throw new ArgumentException(problem);

        var found = Settle(first, second, wall, direction, 1);
        if (wall.Left is null)
            return found;
        var left = 1.0;
        for (var round = 0; round < MostCuts && double.IsFinite(found.Watts); round++)
        {
            if (wall.Left(found.First.CoefficientWPerM2K, found.Second.CoefficientWPerM2K) is not { } next)
                return Settle(first, second, wall, direction, 1); // Nobody can tell how much of it to take off.
            var isSettled = Math.Abs(next - left) <= SettledShare * left;
            (left, found) = (next, Settle(first, second, wall, direction, next) with { CoolerWalls = 1 - next });
            if (isSettled)
                break;
        }
        return found;
    }

    /// <param name="left">U A ÷ what it would be if all of the surface were as warm as the wall between the fluids.</param>
    private static ExchangerResult Settle(FluidStream first, FluidStream second, SeparatingWall wall, FlowDirection direction, double left)
    {
        var (firstMean, secondMean) = (first.InletCelsius, second.InletCelsius);
        for (var round = 1; ; round++)
        {
            var found = Once(first, second, wall, direction, firstMean, secondMean, left);
            var (nextFirst, nextSecond) = ((first.InletCelsius + found.First.OutletCelsius) / 2, (second.InletCelsius + found.Second.OutletCelsius) / 2);
            // Only a flow far beyond anything real gets here. There is no temperature to go on with.
            if (!double.IsFinite(nextFirst) || !double.IsFinite(nextSecond))
                return found with { Watts = double.NaN };
            if (Math.Abs(nextFirst - firstMean) <= SettledCelsius && Math.Abs(nextSecond - secondMean) <= SettledCelsius)
                return found;
            if (round == MostRounds)
                return found with { Doubt = Join(found.Doubt, "The temperatures don't settle, because a small change in them changes the kind of flow.") };
            (firstMean, secondMean) = (nextFirst, nextSecond);
        }
    }

    private static ExchangerResult Once(
        FluidStream first, FluidStream second, SeparatingWall wall, FlowDirection direction, double firstMean, double secondMean, double left)
    {
        var (one, two) = (Flow(first, firstMean), Flow(second, secondMean));
        var (firstRate, secondRate) = (CapacityRate(first, firstMean), CapacityRate(second, secondMean));
        var (least, most) = (Math.Min(firstRate, secondRate), Math.Max(firstRate, secondRate));
        var across = wall.ThicknessMm / 1000 / (wall.ConductivityWPerMK * wall.AreaMm2 * 1e-6);
        var resistance = (1 / (one.CoefficientWPerM2K * Wetted(first))
            + across
            + 1 / (two.CoefficientWPerM2K * Wetted(second))) / left;
        var units = 1 / (resistance * least);
        var ratio = least / most;
        // The section of a flat wall is its area × its thickness ÷ its length. The shorter channel lets the most heat run back.
        var length = Math.Min(first.Channels.LengthMm, second.Channels.LengthMm);
        var along = Number(HeatFormulas.AxialConduction(
            wall.ConductivityWPerMK, wall.AreaMm2 * wall.ThicknessMm / length, length, least));
        // Half of the wall is on each side of its middle. What the cooler walls cost is shared out as the rest is.
        double Units(StreamResult it, FluidStream stream, double rate) => left / (((1 / (it.CoefficientWPerM2K * Wetted(stream))) + (across / 2)) * rate);
        var share = WallConduction.Share(
            Units(one, first, firstRate), Units(two, second, secondRate), secondRate / firstRate, along * least / firstRate, direction);
        var effectiveness = share * Number(direction == FlowDirection.Counterflow
            ? HeatFormulas.EffectivenessCounterflow(units, ratio)
            : HeatFormulas.EffectivenessParallelFlow(units, ratio));
        // Over zero when the first fluid is the warmer one.
        var fromFirst = effectiveness * least * (first.InletCelsius - second.InletCelsius);
        one = one with { OutletCelsius = first.InletCelsius - fromFirst / firstRate };
        two = two with { OutletCelsius = second.InletCelsius + fromFirst / secondRate };

        return new ExchangerResult(
            Math.Abs(fromFirst), 1 / resistance, units, ratio, effectiveness, along, 1 - share, one, two,
            Join(Named(one), Named(two), Range(first, one.OutletCelsius, "would leave at"), Range(second, two.OutletCelsius, "would leave at")));
    }

    private static string? Named(StreamResult stream) => stream.HeatDoubt is null ? null : $"For \"{stream.Name}\": {stream.HeatDoubt}";

    internal static string? Range(FluidStream stream, double celsius, string what) => stream.Fluid.Covers(celsius)
        ? null
        : Invariant($"\"{stream.Name}\" {what} {celsius:G4} degC, and its properties are only known from {stream.Fluid.LowestCelsius} to {stream.Fluid.HighestCelsius} degC.");

    private static string? Join(params string?[] doubts) => doubts.Any(it => it is not null) ? string.Join(" ", doubts.OfType<string>()) : null;

    private static double Wetted(FluidStream stream) => stream.Channels.Count * stream.Channels.WettedAreaMm2 * 1e-6;

    private static double CapacityRate(FluidStream stream, double meanCelsius) => stream.MassFlowKgPerS * At(stream, meanCelsius).HeatCapacityJPerKgK;

    // Past the end of what is known, the nearest known temperature. Range() then says that the answer can't be trusted.
    private static FluidProperties At(FluidStream stream, double celsius) =>
        stream.Fluid.At(Math.Clamp(celsius, stream.Fluid.LowestCelsius, stream.Fluid.HighestCelsius));

    private static double Number(Estimate estimate) => estimate.Value ?? estimate.OutsideRange ?? double.NaN;
}
