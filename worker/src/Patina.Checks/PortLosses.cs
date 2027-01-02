using Patina.Checks.Formulas;

namespace Patina.Checks;

/// <summary>An opening of the part that all of a fluid goes through, as it was measured.</summary>
/// <param name="Name">Its name in requirements.yaml.</param>
public sealed record ChannelOpening(string Name, double AreaMm2);

/// <summary>A narrow place that a fluid squeezes into and comes out of again.</summary>
/// <param name="Name">What to call it in a sentence.</param>
/// <param name="Pascal">What it costs.</param>
public sealed record NarrowPlace(string Name, double AreaMm2, double VelocityMPerS, double Pascal);

/// <summary>
/// An estimate of the pressure that a fluid loses in ports and headers, on top of the friction in its channels (#294). It is for showing,
/// so that a port that is far too narrow doesn't go unnoticed, and never for a result: nothing was measured for printed ports.
/// </summary>
/// <remarks>
/// At each narrow place the fluid loses ½ρv² × 0.5 on its way in and × 1 on its way out. Those are the largest values of
/// <see cref="HeatFormulas.PressureLossAtContraction"/> and <see cref="HeatFormulas.PressureLossAtExpansion"/>, for sharp edges and much
/// wider spaces before and after it, because nobody measures how wide the headers are, and only the user knows what is connected.
/// </remarks>
public static class PortLosses
{
    // A place inside has to be this much narrower than the openings to be another one, and not the same port.
    private const double Narrower = 0.9;

    // With less of its surface outside the channels, a fluid has no headers to speak of.
    private const double LeastHeaders = 0.1;

    /// <summary>Every narrow place on the way, or none if the openings aren't known or a number can't be used.</summary>
    /// <param name="densityKgPerM3">Of the fluid, at its average temperature.</param>
    public static IReadOnlyList<NarrowPlace> Of(FluidStream stream, double densityKgPerM3)
    {
        var channels = stream.Channels;
        if (channels.Openings is not { Count: > 0 } openings || !openings.All(it => double.IsFinite(it.AreaMm2) && it.AreaMm2 > 0))
            return [];
        var places = new List<(string Name, double Area)>();
        var room = channels.Count * channels.FlowAreaMm2;
        var isStraight = HeatChecks.HasFormulas(channels.Kind);
        // Channels that end in the faces of the part are their own openings. Ones that only join just before have no headers either.
        // Nor does a bent tube or an open lattice whose openings are as wide as the rest of it.
        places.AddRange(openings
            .Where(it => isStraight ? channels.NarrowestMm2 is not null && (it.AreaMm2 < room || channels.Elsewhere >= LeastHeaders) : it.AreaMm2 < Narrower * room)
            .Select(it => ($"\"{it.Name}\"", it.AreaMm2)));
        // The fluid then goes in and comes out only once.
        if (!isStraight && places.Count == 0)
            places.Add(("the way through", openings.Min(it => it.AreaMm2)));
        if (channels.NarrowestMm2 is { } narrowest && narrowest > 0 && narrowest < Narrower * openings.Min(it => it.AreaMm2) && narrowest < Narrower * room)
            places.Add(("the narrowest place outside the channels", narrowest));
        if (isStraight)
            places.Add(("the channels", room));

        var found = places.Select(it => Loss(it.Name, it.Area)).ToList();
        return found.TrueForAll(it => double.IsFinite(it.Pascal)) ? found : [];

        NarrowPlace Loss(string name, double areaMm2)
        {
            var velocity = stream.MassFlowKgPerS / densityKgPerM3 / (areaMm2 * 1e-6);
            var both = HeatFormulas.PressureLossAtContraction(densityKgPerM3, velocity, 0).Value + HeatFormulas.PressureLossAtExpansion(densityKgPerM3, velocity, 0).Value;
            return new(name, areaMm2, velocity, both ?? double.NaN);
        }
    }
}
