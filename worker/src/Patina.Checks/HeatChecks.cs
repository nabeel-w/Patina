using System.Globalization;
using Patina.Checks.Formulas;

namespace Patina.Checks;

/// <summary>The flow through a lattice, solved on the finished part (#80).</summary>
/// <param name="PressureDropPa">Over all of the length that repeats.</param>
/// <param name="LengthMm">How long that is.</param>
/// <param name="PeriodMm">How long one repeat is.</param>
/// <param name="ComparedWithMm">The size of the larger voxels that it was solved with too.</param>
/// <param name="Difference">How far apart the two answers are, as a share. Null if only the larger voxels gave one, and <see cref="VoxelMm"/> is theirs.</param>
/// <param name="NotFiner">Why the smaller voxels gave none then, as a sentence.</param>
/// <param name="IsSteady">Whether the flow settled. If not, the number is an average over time.</param>
/// <param name="IsExactAtWalls">Whether the speed allowed the most exact way to treat walls.</param>
public sealed record LatticeFlow(
    double PressureDropPa, double LengthMm, double PeriodMm, double VoxelMm, double ComparedWithMm, double? Difference, bool IsSteady, bool IsExactAtWalls, double Reynolds, string Solver, string? NotFiner = null);

/// <summary>The heat that the walls of a lattice take from its flow, from a simulated temperature in one repeat of the finished part (#267).</summary>
/// <param name="Nusselt">With the hydraulic diameter of the fluid's channels as they were measured: the average heat transfer coefficient times that, divided by the fluid's conductivity.</param>
/// <param name="Reynolds">Of the simulated flow that carried the heat.</param>
/// <param name="Peclet">How much faster that flow carries heat than it spreads, over the hydraulic diameter.</param>
/// <param name="VoxelMm">Of the simulation.</param>
/// <param name="IsSteady">Whether the flow settled. If not, the heat was carried by the flow of one moment.</param>
/// <param name="IsExactAtWalls">Whether the flow's speed allowed the most exact way to treat walls.</param>
/// <param name="Solver">The names and versions of the flow and heat solvers.</param>
/// <param name="Balance">How much the heat into and out of the repeat differed, as a share. It is only shown.</param>
public sealed record SimulatedFilm(
    double Nusselt, double Reynolds, double Peclet, double VoxelMm, bool IsSteady, bool IsExactAtWalls, string Solver, double Balance = 0);

/// <summary>
/// Holds the numbers of <see cref="HeatExchanger"/> against the limits in requirements.yaml (#73). For now every result is
/// inconclusive: it shows the number and the limit, and the maintainer decides what may pass or fail once the formulas have been
/// compared with measurements (#76). That is row 48 in docs/decisions.md.
/// </summary>
public static class HeatChecks
{
    private const string NotDecidedYet =
        " Patina can't say yet whether that is enough, because these formulas haven't been compared with measurements of printed parts. Don't rely on this number.";

    private const string RoughGuide =
        " That is only a rough guide, because the formulas are for pipes and rectangular channels, and Patina has none for this shape. It can never pass or fail a requirement.";

    private const string OnlySimulated =
        " It can never pass or fail a requirement: printed gyroids that were 55 to 70% open lost up to three times more pressure than Patina calculated.";

    private const string OnlySimulatedHeat =
        " It can never pass or fail a requirement: for a gyroid, the simulated Nusselt number was 13 to 26% lower than that of another simulation (Iyer and others, 2022), and no printed part has been compared yet.";

    private const string NoNumber = "The formulas gave no usable number. Check the sizes, the flow and the fluid's properties.";

    private const string LeavesOut =
        " It leaves out heat that is lost to the outside, heat that runs along covers, ribs and sides, dirt, and a flow that doesn't share evenly between the channels.";

    private const string TakenAsWarm =
        " It also takes all of a channel's surface to be as warm as the wall between the fluids, which alone can give twice too much heat, with thin walls and fast flow.";

    private const string OnlyStraight =
        "Of the wall, only the metal straight between the channels counts, which can give too little heat when a thick wall also spreads heat sideways.";

    /// <summary>
    /// Whether a result for this kind of channel could ever pass or fail. There are no formulas here for a lattice, only the
    /// pipe's with its hydraulic diameter, so it never can, whatever is decided about the others.
    /// </summary>
    public static bool HasFormulas(ChannelKind kind) => kind is ChannelKind.Round or ChannelKind.Rectangular;

    /// <param name="meanCelsius">The fluid's average temperature, from <see cref="HeatExchanger.Solve"/>, or its temperature at the inlet if nothing else is known.</param>
    /// <param name="solved">For a lattice, the flow that was solved on it. Then the pipe's formula isn't used.</param>
    /// <param name="notSolved">Why there is none, as a sentence, or null if nothing tried.</param>
    public static CheckResult PressureDrop(FluidStream stream, double meanCelsius, double maxPa, LatticeFlow? solved = null, string? notSolved = null)
    {
        const string check = "pressure_drop";
        if (HeatExchanger.Problem(stream) is { } problem)
            return NoAnswer(check, problem);
        if (!double.IsFinite(meanCelsius))
            return NoAnswer(check, NoNumber);
        var flow = HeatExchanger.Flow(stream, meanCelsius);
        var channels = stream.Channels;
        var inChannels = solved is not null && channels.Kind == ChannelKind.Lattice ? solved.PressureDropPa : flow.PressureDropPa;
        var (ports, overLimit, widen) = Ports(stream, flow, inChannels, maxPa);
        if (solved is not null && channels.Kind == ChannelKind.Lattice)
        {
            return Decided(
                check, "Pa", solved.PressureDropPa, [channels.Kind], Join(Doubt(solved), Narrow(channels), overLimit, HeatExchanger.Range(stream, meanCelsius, "is at")),
                $"The simulated flow of \"{stream.Name}\" loses {Number(solved.PressureDropPa)} Pa in the lattice, over {Number(solved.LengthMm)} mm that repeat every {Number(solved.PeriodMm)} mm, of about {Number(channels.LengthMm)} mm in all. " +
                $"At most {Number(maxPa)} Pa is asked for. This takes the fluid to go straight along the lattice, spread over all of it. Ports, headers and the rest of the way come on top of it, and can lose more than the lattice does.{ports}",
                $"{solved.Solver}, through one repeat of the finished part, on voxels of {Number(solved.VoxelMm)} mm{(solved.Difference is null ? "" : $", compared with {Number(solved.ComparedWithMm)} mm")}. " +
                $"Reynolds number {Number(solved.Reynolds)}, at {Number(meanCelsius)} degC, for {stream.Fluid.Description}." + (solved.IsSteady ? "" : " The flow doesn't settle, so this is its average over time."),
                OnlySimulated) with
            { Widen = widen };
        }
        return Decided(
            check, "Pa", flow.PressureDropPa, [channels.Kind], Join(notSolved, channels.Doubt, Narrow(channels), overLimit, flow.FlowDoubt),
            $"The formulas give a pressure drop of {Number(flow.PressureDropPa)} Pa for \"{stream.Name}\", through {Channels(channels)}. " +
            $"At most {Number(maxPa)} Pa is asked for. Bends, openings and headers come on top of it{Elsewhere(channels)}.{ports}",
            $"Friction in straight, smooth channels{(flow.Reynolds < HeatFormulas.MostLaminar ? ", with what the flow loses on top until it has settled" : "")}. Reynolds number {Number(flow.Reynolds)}, at {Number(meanCelsius)} degC, for {stream.Fluid.Description}.") with
        { Widen = widen };
    }

    /// <summary>What ports and headers cost by a rough estimate, whether that takes the fluid over its limit, and what to widen then.</summary>
    private static (string Said, string? OverLimit, IReadOnlyList<string> Widen) Ports(FluidStream stream, StreamResult flow, double inChannels, double maxPa)
    {
        var channels = stream.Channels;
        var density = stream.MassFlowKgPerS / (flow.VelocityMPerS * channels.Count * channels.FlowAreaMm2 * 1e-6);
        var places = PortLosses.Of(stream, density);
        if (places.Count == 0)
            return ("", null, []);
        var all = places.Sum(it => it.Pascal);
        var said = $" By a rough estimate that is another {Number(all)} Pa: {string.Join(", ", places.Select(it => $"{Number(it.Pascal)} Pa at {it.Name} ({Number(it.AreaMm2)} mm², {Number(it.VelocityMPerS)} m/s)"))}. " +
            "It counts half of ρv²/2 where the fluid squeezes into a narrow place and all of it where it comes out, for sharp edges and much wider spaces around it, also outside the part. " +
            "With a hose as wide as the port it's less. Bends, and friction on the way, aren't in it.";
        // Written so that a number that isn't one is never under its limit.
        if (!(inChannels + all > maxPa))
            return (said, null, []);
        // The channels are over by themselves, which their number shows. Wider ports wouldn't settle that.
        if (inChannels > maxPa && !(all > maxPa))
            return (said, null, []);
        var most = places.Max(it => it.Pascal);
        var widen = places.Where(it => it.Pascal >= most / 2).Select(it => it.Name).ToList();
        var why = $"{(all > maxPa ? "That estimate alone" : "Together with that estimate it")} is more than the {Number(maxPa)} Pa asked for, so make {string.Join(" and ", widen)} wider.";
        return inChannels > maxPa ? ($"{said} {why}", null, widen) : (said, why, widen);
    }

    /// <summary>The heat that goes from one fluid to the other, for the whole part.</summary>
    /// <param name="notSimulated">Why a lattice has no simulated Nusselt number, as sentences, or null if nothing tried.</param>
    public static CheckResult HeatTransfer(
        FluidStream first, FluidStream second, SeparatingWall wall, FlowDirection direction, double minWatts, string? notSimulated = null)
    {
        const string check = "heat_transfer";
        if (HeatExchanger.Problem(first, second, wall) is { } problem)
            return NoAnswer(check, problem);
        var found = HeatExchanger.Solve(first, second, wall, direction);
        var (warm, cold) = first.InletCelsius >= second.InletCelsius ? (found.First, found.Second) : (found.Second, found.First);
        // Written so that a number that isn't one is named too.
        var along = found.AxialConduction < HeatFormulas.SmallAxialConduction
            ? ""
            : $" Heat that runs along the wall between the fluids can matter here: k A / (L C) is {Number(found.AxialConduction)}, and is usually left out only below {Number(HeatFormulas.SmallAxialConduction)}. {AlongWall(found.LostAlongWall)}";
        var simulated = found.First.IsSimulated || found.Second.IsSimulated;
        return Decided(
            check, "W", found.Watts, [first.Channels.Kind, second.Channels.Kind],
            Join(notSimulated, wall.CountsSpread ? null : OnlyStraight, Doubt(first), Doubt(second), FilmDoubt(first, found.First), FilmDoubt(second, found.Second), found.Doubt),
            $"The formulas{(simulated ? ", with a simulated Nusselt number for the lattice," : "")} give {Number(found.Watts)} W from \"{warm.Name}\" to \"{cold.Name}\", which leave at {Number(warm.OutletCelsius)} and {Number(cold.OutletCelsius)} degC. " +
            $"At least {Number(minWatts)} W is asked for.{LeavesOut}{Cooler(found.CoolerWalls)}{Uncounted(first)}{Uncounted(second)}{along}",
            $"\"{first.Name}\" flows through {Channels(first.Channels)}, and \"{second.Name}\" through {Channels(second.Channels)}, with a wall of {Number(wall.ThicknessMm)} mm between them. " +
            $"Effectiveness {Number(found.Effectiveness)} from {Number(found.TransferUnits)} transfer units, in {(direction == FlowDirection.Counterflow ? "counterflow" : "parallel flow")}, with the heat along that wall counted by Kroeger's energy balances. " +
            $"{Film(found.First)} {Film(found.Second)} Properties at the average temperatures, for {first.Fluid.Description} and {second.Fluid.Description}." +
            Simulated(first) + Simulated(second),
            simulated ? OnlySimulatedHeat : RoughGuide);

        // In parallel flow the wall has nearly one temperature from end to end, so it can also cost nothing, or even help a little.
        static string AlongWall(double lost) => lost switch
        {
            >= 0.0005 => $"The {Number(100 * lost)}% that it costs is already taken off.",
            <= -0.0005 => $"The {Number(-100 * lost)}% that it adds is already counted.",
            _ => "It is counted, and changes this number by less than 0.05%.",
        };

        // What the cut finds also has the heat in it that goes round through other metal, so it can come out a little better than without it.
        static string Cooler(double? lost) => lost switch
        {
            null => TakenAsWarm,
            >= 0.0005 => $" The sides of a channel that are further from the other fluid are cooler or warmer than the wall between them. The {Number(100 * lost.Value)}% that this costs of what the walls let through is already taken off.",
            _ => " That the sides of a channel further from the other fluid can be cooler or warmer is counted, and costs nothing here.",
        };

        static string Film(StreamResult it) =>
            $"\"{it.Name}\" has a Reynolds number of {Number(it.Reynolds)}, a{(it.IsSimulated ? " simulated" : "")} Nusselt number of {Number(it.Nusselt)} and {Number(it.CoefficientWPerM2K)} W/(m² K).";

        // Shown only: the check stops before the temperatures have fully settled, so the heat in and out of the repeat can differ a little.
        static string Balanced(SimulatedFilm film) => film.Balance > 0.001
            ? $" The heat into and out of the repeat differed by {Number(100 * film.Balance)}%, because it stops before the temperatures have fully settled."
            : "";

        static string Simulated(FluidStream it) => it.Channels.Kind == ChannelKind.Lattice && it.Film is { } film
            ? $" The Nusselt number of \"{it.Name}\" is from {film.Solver}, through one repeat of the finished part whose walls all have one temperature, on voxels of {Number(film.VoxelMm)} mm, at a Reynolds number of {Number(film.Reynolds)}. It is kept when the average temperature moves.{Balanced(film)}"
            : "";
    }

    /// <summary>For a requirement without a number, such as one whose channels aren't measured.</summary>
    /// <param name="ranOut">Whether only time or memory ran out.</param>
    public static CheckResult NoAnswer(string check, string why, bool ranOut = false) => new(check, Outcome.Inconclusive, [], "", why, "") { RanOut = ranOut };

    /// <summary>
    /// The only place where one of these numbers could become a pass or a fail, and for now none does. A kind of channel without
    /// formulas has to stay the first question here.
    /// </summary>
    /// <param name="rough">Why a number for a shape without formulas decides nothing.</param>
    private static CheckResult Decided(
        string check, string unit, double value, IReadOnlyList<ChannelKind> kinds, string? doubt, string found, string method, string rough = RoughGuide)
    {
        if (!double.IsFinite(value))
            return NoAnswer(check, NoNumber);
        var hasFormulas = kinds.All(HasFormulas);
        var why = (doubt is null ? "" : $" {doubt}") + (hasFormulas ? NotDecidedYet : rough);
        return new(check, Outcome.Inconclusive, [value], unit, found + why, method) { Because = hasFormulas && doubt is null ? OpenBecause.Undecided : null };
    }

    private static string? Join(params string?[] doubts) => doubts.Any(it => it is not null) ? string.Join(' ', doubts.Where(it => it is not null).Distinct()) : null;

    // Two sizes further apart than this are a doubt, as for a stress.
    private const double MostDifference = 0.1;

    private static string? Doubt(LatticeFlow it) => Join(
        it.Difference is not { } difference ? $"It was only solved with voxels of {Number(it.VoxelMm)} mm, so nothing says how much the voxels matter.{(it.NotFiner is null ? "" : $" {it.NotFiner}")}"
            : difference > MostDifference || !double.IsFinite(difference) ? $"The number changes by {Number(100 * difference)}% between voxels of {Number(it.ComparedWithMm)} and {Number(it.VoxelMm)} mm, so it isn't exact." : null,
        it.IsExactAtWalls ? null : "The flow is fast for these voxels, which usually gives too high a number.");

    // Below this, heat that spreads along the flow raises the number, and no known answer was compared (docs/simulation.md).
    private const double SlowestCompared = 10;

    // From here on, the number for Iyer's gyroid was more than 20% too low.
    private const double FastestCompared = 100;

    private static string? FilmDoubt(FluidStream stream, StreamResult found) => found.IsSimulated && stream.Film is { } it
        ? Join(
            it.Peclet < SlowestCompared ? $"The flow of \"{stream.Name}\" is so slow that heat spreading along it counts too, and the simulation wasn't compared with known answers for that." : null,
            it.Reynolds >= FastestCompared ? $"The flow of \"{stream.Name}\" is fast, and at a Reynolds number of 100 the simulated number for a gyroid was 22 to 26% too low." : null,
            it.IsSteady ? null : $"The flow of \"{stream.Name}\" doesn't settle, so the heat was carried by the flow of one moment.",
            it.IsExactAtWalls ? null : $"The flow of \"{stream.Name}\" is fast for the voxels of its simulation.")
        : null;

    private static string? Doubt(FluidStream it) => it.Channels.Doubt is { } doubt ? $"For \"{it.Name}\": {doubt}" : null;

    /// <summary>Where the pressure drop could be as high as in the channels, or higher.</summary>
    private static string? Narrow(FlowChannels channels)
    {
        var room = channels.Count * channels.FlowAreaMm2;
        var least = channels.NarrowestMm2 is { } it && it < 0.9 * room
            ? $"Outside these channels there is a place with {Number(it)} mm² of room or less, against {Number(room)} mm² in all of them, and a narrow place can lose more pressure than the channels do." : null;
        var length = channels.NarrowMm > 0.1 * channels.LengthMm
            ? $"About {Number(channels.NarrowMm)} mm of the way outside them is as narrow or not much wider, and isn't counted." : null;
        return Join(least, length);
    }

    private static string Uncounted(FluidStream it) => it.Channels.Elsewhere < 0.1
        ? "" : $" {Number(100 * it.Channels.Elsewhere)}% of the surface that \"{it.Name}\" touches isn't in these channels and isn't counted.";

    private static string Elsewhere(FlowChannels channels) => channels.Elsewhere < 0.01
        ? "" : $", which here have {Number(100 * channels.Elsewhere)}% of the surface that the fluid touches";

    /// <summary>What was measured, so that it can be compared with the drawing.</summary>
    private static string Channels(FlowChannels channels)
    {
        var kind = channels.Kind switch
        {
            ChannelKind.Round => "round channel",
            ChannelKind.Rectangular => "rectangular channel",
            ChannelKind.Lattice => "lattice channel",
            _ => "channel",
        };
        var many = channels.Count == 1 ? $"one {kind}" : $"{channels.Count} equal {kind}s";
        return $"{many} of {Number(channels.LengthMm)} mm, {(channels.Count == 1 ? "" : "each ")}with a section of {Number(channels.FlowAreaMm2)} mm² and a hydraulic diameter of {Number(channels.HydraulicDiameterMm)} mm";
    }

    // Three digits, and never fewer than the whole number has.
    private static string Number(double value)
    {
        var digits = value == 0 || !double.IsFinite(value) ? 0 : Math.Clamp(2 - (int)Math.Floor(Math.Log10(Math.Abs(value))), 0, 9);
        return Math.Round(value, digits).ToString("0.#########", CultureInfo.InvariantCulture);
    }
}
