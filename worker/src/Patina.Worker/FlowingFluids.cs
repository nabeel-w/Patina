using System.Diagnostics;
using System.Numerics;
using Patina.Checks;
using Patina.Checks.Fluids;
using Patina.Checks.Materials;
using Patina.Geometry;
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

    // Two fluids flow along each other if their ways are within about 25° of it.
    private const float Along = 0.9f;

    /// <summary>The pressure drop of one fluid or the heat between two, for channels as they were measured on the part (#72).</summary>
    /// <param name="cuts">Of the fluids that were found.</param>
    /// <param name="solve">Solves the flow through a lattice. Without it, a lattice gets the rough guide.</param>
    /// <param name="heat">Solves the heat that the walls of a lattice take from its flow. Without it, the pipe's formula is used.</param>
    public static CheckResult Check(
        Requirement it, Requirements requirements, Geometry.FluidPaths found, WallCuts cuts, double voxelSizeMm, Func<FlowInLattice, (LatticeFlow? Solved, string? Why)>? solve = null,
        Func<FlowInLattice, (SimulatedFilm? Film, string? Why)>? heat = null)
    {
        if (FluidChecks.SeparateFluids(RequirementChecks.Paths(found), voxelSizeMm) is { Outcome: not Checks.Outcome.Pass } leaks)
            return HeatChecks.NoAnswer(it.Check, $"Patina measures channels only in a part whose fluids stay apart and get through. {leaks.Explanation}");
        FluidStream? Stream(Fluid fluid) => found.Channels?.FirstOrDefault(channel => channel.Fluid == fluid.Name) is { } sizes
            ? new(fluid.Name, Of(fluid)!, MassFlowKgPerS(fluid), fluid.InletCelsius!.Value, Channels(sizes, voxelSizeMm) with { Openings = Openings(found, fluid) })
            : null;
        var fluids = requirements.Fluids!;
        var asked = it.Fluid is null ? null : fluids.First(fluid => fluid.Name == it.Fluid);
        if (asked is null && fluids.Select(Stream).Any(stream => stream is null) || asked is not null && Stream(asked) is null)
            return HeatChecks.NoAnswer(it.Check, "Measuring the channels of this part took too long, so there is no number. Use larger voxels, or a smaller part.", ranOut: true);
        var exchanger = fluids.Count == 2 && fluids.All(IsComplete) ? Exchanger(requirements, found, cuts, Stream(fluids[0]), Stream(fluids[1])) : (null, null, null);
        if (asked is not null)
        {
            var stream = Stream(asked)!;
            // The heat that it takes up or gives off changes its average temperature, if that can be known.
            var solved = exchanger is ({ } wall, { } way, _) && HeatExchanger.Problem(Stream(fluids[0])!, Stream(fluids[1])!, wall) is null
                ? HeatExchanger.Solve(Stream(fluids[0])!, Stream(fluids[1])!, wall, way) : null;
            var mean = solved is null ? stream.InletCelsius : asked == fluids[0] ? solved.First.MeanCelsius : solved.Second.MeanCelsius;
            mean = double.IsFinite(mean) ? mean : stream.InletCelsius;
            var (flow, why) = solve is not null && IsLattice(it, found) && HeatExchanger.Problem(stream) is null
                ? solve(new(found.Channels!.First(channel => channel.Fluid == asked.Name), stream.MassFlowKgPerS, stream.Fluid.At(Math.Clamp(mean, stream.Fluid.LowestCelsius, stream.Fluid.HighestCelsius)))) : default;
            return HeatChecks.PressureDrop(stream, mean, it.Max![0], flow, why);
        }
        if (exchanger is not ({ } between, { } direction, _))
            return HeatChecks.NoAnswer(it.Check, exchanger.Problem!);
        var (first, second) = (Stream(fluids[0])!, Stream(fluids[1])!);
        if (heat is null || HeatExchanger.Problem(first, second, between) is not null)
            return HeatChecks.HeatTransfer(first, second, between, direction, it.Min![0]);
        // The formulas give the average temperatures, at which the flow and its heat are simulated.
        var formulas = HeatExchanger.Solve(first, second, between, direction);
        var reasons = new List<string>();
        FluidStream Simulated(FluidStream stream, double mean)
        {
            if (stream.Channels.Kind != ChannelKind.Lattice)
                return stream;
            mean = double.IsFinite(mean) ? mean : stream.InletCelsius;
            var channels = found.Channels!.First(channel => channel.Fluid == stream.Name);
            var (film, why) = heat(new(channels, stream.MassFlowKgPerS, stream.Fluid.At(Math.Clamp(mean, stream.Fluid.LowestCelsius, stream.Fluid.HighestCelsius))));
            if (why is not null)
                reasons.Add($"For \"{stream.Name}\": {why}");
            return stream with { Film = film };
        }
        (first, second) = (Simulated(first, formulas.First.MeanCelsius), Simulated(second, formulas.Second.MeanCelsius));
        return HeatChecks.HeatTransfer(first, second, between, direction, it.Min![0], reasons.Count == 0 ? null : string.Join(' ', reasons));
    }

    /// <summary>Where the fluid enters and leaves. An opening can cover the ends of several channels.</summary>
    internal static IReadOnlyList<ChannelOpening> Openings(Geometry.FluidPaths found, Fluid fluid) =>
        [.. new[] { fluid.Inlet, fluid.Outlet }.Select(name => new ChannelOpening(name, found.Mouths.Where(it => it.Opening == name).Sum(it => it.AreaMm2)))];

    /// <summary>A fluid on its way through a lattice, at its average temperature.</summary>
    public sealed record FlowInLattice(ChannelSizes Channels, double MassFlowKgPerS, Checks.Fluids.FluidProperties Fluid);

    /// <summary>Whether a requirement asks for the pressure drop in a lattice, or the heat between fluids of which one flows through a lattice, which take a simulation.</summary>
    public static bool IsLattice(Requirement it, Geometry.FluidPaths found) => it.Check switch
    {
        "pressure_drop" => found.Channels?.Any(channel => channel.Fluid == it.Fluid && channel.Outline == ChannelOutline.Lattice) == true,
        "heat_transfer" => found.Channels?.Any(channel => channel.Outline == ChannelOutline.Lattice) == true,
        _ => false,
    };

    /// <summary>What is between the two fluids and how they flow past each other, or why that can't be used.</summary>
    private static (SeparatingWall? Wall, FlowDirection? Way, string? Problem) Exchanger(Requirements requirements, Geometry.FluidPaths found, WallCuts cuts, FluidStream? first, FluidStream? second)
    {
        if (first is null || second is null || found.Contact is not { } contact || (cuts.Spread is null && contact.AreaMm2 <= 0))
            return (null, null, "No wall between the two fluids could be measured. Either no surface of one faces the other straight through solid, or it took too long.");
        if (requirements.Material is null || MaterialList.Starter.Find(requirements.Material) is not { } material)
            return (null, null, "requirements.yaml names no material that Patina knows, so its thermal conductivity isn't known. Add one, such as \"material: alsi10mg-lpbf-as-built\".");
        if (material.ThermalConductivityWPerMmK is not { } conductivity)
            return (null, null, $"{material.Name} has no thermal conductivity with a source. Add one to a material file.");
        var ways = found.Channels!.ToDictionary(it => it.Fluid, it => it.Along);
        var along = Vector3.Dot(ways[first.Name], ways[second.Name]);
        return MathF.Abs(along) < Along
            ? (null, null, "The two fluids flow across each other. Patina has formulas for counterflow and parallel flow only.")
            : (Wall(contact, cuts, conductivity * 1000), along < 0 ? FlowDirection.Counterflow : FlowDirection.Parallel, null);
    }

    /// <summary>
    /// How well the solid lets heat through between the channels of two fluids, from cuts across them. It keeps its answers, because
    /// several requirements ask for the same ones. The metal alone takes at most <see cref="PicoGKPart.MostTimeToMeasure"/>, and so do all the films together.
    /// </summary>
    internal sealed class WallCuts
    {
        private readonly IReadOnlyList<WallSection>? _sections;
        private readonly IReadOnlyList<double>? _conductances;
        private (IReadOnlyList<WallSection> Sections, IReadOnlyList<double>? Conductances)? _films;
        private readonly CancellationToken _cancel;
        private readonly Dictionary<(double, double), double?> _known = [];
        private readonly Stopwatch _onFilms = new();

        // With more samples, the films are solved on every second one. That changed the share by 0.4% at most (docs/verification.md), and an
        // ordinary computer then stays far from the time limit. The time itself never chooses it, so every computer finds the same number.
        private const int MostSamplesForFilms = 200_000;

        public WallCuts(FluidContact? contact, CancellationToken cancel)
        {
            (_sections, _cancel) = (contact?.Cuts?.Cuts.Select(Section).ToList(), cancel);
            _conductances = Each(_sections, new(), (section, _, time) => section.Conductance(time));
        }

        /// <summary>
        /// For each mm along the channels, ÷ the conductivity, with all of a fluid's surface at one temperature: the average of the cuts.
        /// Null if there are none, or it took too long. Only the metal straight between the channels can then be counted.
        /// </summary>
        public double? Spread => _conductances?.Average();

        /// <summary>
        /// The share of the heat that is left because the surface further from the other fluid is cooler or warmer, for the heat transfer
        /// coefficients of both in W/(m² K): the average of the cuts. Null as for <see cref="Spread"/>.
        /// </summary>
        public double? Left(double first, double second, double conductivityWPerMK)
        {
            if (_conductances is null)
                return null;
            if (_films is null)
            {
                var isLarge = _sections!.Any(it => it.Places.Length > MostSamplesForFilms);
                var sections = isLarge ? [.. _sections!.Select(it => it.Coarser())] : _sections!;
                _films = (sections, isLarge ? Each(sections, _onFilms, (section, _, time) => section.Conductance(time)) : _conductances);
            }
            if (_films is not ({ } each, { } bare))
                return null;
            var films = (first / conductivityWPerMK / 1000, second / conductivityWPerMK / 1000);
            if (!_known.TryGetValue(films, out var left))
                _known[films] = left = Each(each, _onFilms, (section, number, time) => section.Left(bare[number], films.Item1, films.Item2, time))?.Average();
            return left;
        }

        private List<double>? Each(IReadOnlyList<WallSection>? sections, Stopwatch spent, Func<WallSection, int, CancellationToken, double?> solve)
        {
            if (sections is null)
                return null;
            var left = PicoGKPart.MostTimeToMeasure - spent.Elapsed;
            using var time = CancellationTokenSource.CreateLinkedTokenSource(_cancel);
            time.CancelAfter(left > TimeSpan.Zero ? left : TimeSpan.Zero);
            spent.Start();
            try
            {
                var found = sections.Select((section, number) => (section, number)).AsParallel().AsOrdered().Select(it => solve(it.section, it.number, time.Token)).ToList();
                return found.Contains(null) ? null : [.. found.Select(it => it!.Value)];
            }
            catch (Exception error) when (time.IsCancellationRequested && error is OperationCanceledException or AggregateException)
            {
                return null; // The other checks keep their answers.
            }
            finally
            {
                spent.Stop();
            }
        }
    }

    internal static SeparatingWall Wall(FluidContact contact, WallCuts cuts, double conductivityWPerMK) => cuts.Spread is { } conductance
        ? SeparatingWall.Spread(contact.ThicknessMm, conductance, contact.Cuts!.LengthMm, conductivityWPerMK) with
        { Left = (first, second) => cuts.Left(first, second, conductivityWPerMK) }
        : new(contact.ThicknessMm, contact.AreaMm2, conductivityWPerMK);

    private static WallSection Section(ChannelCut it) => new(it.Width, it.Height, it.SpacingMm, it.DistanceMm, Array.ConvertAll(it.Places, place => place switch
    {
        CutPlace.Solid => SectionPlace.Solid,
        CutPlace.First => SectionPlace.First,
        CutPlace.Second => SectionPlace.Second,
        _ => SectionPlace.Outside,
    }));

    // From here on, the surface of a gyroid was measured within 3% in the trials. Voxels round off the edges where its walls end.
    private const double FewestVoxelsForSurface = 18;

    internal static FlowChannels Channels(ChannelSizes it, double voxelSizeMm) => new(
        it.Outline switch
        {
            ChannelOutline.Round => ChannelKind.Round,
            ChannelOutline.Rectangular => ChannelKind.Rectangular,
            ChannelOutline.Lattice => ChannelKind.Lattice,
            _ => ChannelKind.Other,
        },
        it.Count, it.FlowAreaMm2, it.WettedAreaMm2, it.HydraulicDiameterMm, it.LengthMm, it.ShortSide, it.Elsewhere,
        it.Doubt switch
        {
            ChannelDoubt.None => null,
            ChannelDoubt.NotStraight => "Most of its way isn't straight channels of one size, so the sizes are averages over all of its space."
                + (it.HydraulicDiameterMm < FewestVoxelsForSurface * voxelSizeMm ? " Its channels are less than 18 voxels across, so the surface can be about 5% too low." : ""),
            ChannelDoubt.Unequal => "Channels of different sizes lie side by side, so the flow doesn't share evenly, and only the equal ones are counted.",
            ChannelDoubt.OneAfterAnother => "It goes through some of these channels one after another, which Patina can't work out yet.",
            _ => "Its channels are less than 8 voxels across, too few to measure them well. Use smaller voxels.",
        }, it.NarrowMm, it.NarrowestMm2);

    private static Checks.Fluids.FluidProperties Properties(Protocol.FluidProperties it) =>
        new(it.DensityKgPerM3, it.HeatCapacityJPerKgK, it.ViscosityPaS, it.ConductivityWPerMK);
}
