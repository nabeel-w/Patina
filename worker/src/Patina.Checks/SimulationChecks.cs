using System.Globalization;
using System.Numerics;
using Patina.Checks.Materials;

namespace Patina.Checks;

/// <summary>What a simulation of one load found, in the units that checks use.</summary>
/// <param name="Load">Its name in requirements.yaml.</param>
/// <param name="VoxelSizeMm">The size of the voxels it ran on.</param>
/// <param name="Solver">The name and version of the solver, for the report.</param>
public sealed record SimulatedLoad(string Load, double VoxelSizeMm, string Solver);

/// <summary>The highest stress on the surface that a requirement asks about.</summary>
/// <param name="UnreadShare">The share of that surface where there were too few voxels to read a stress.</param>
public sealed record PeakStress(double VonMisesMPa, Vector3 PositionMm, double UnreadShare);

/// <summary>
/// The checks that need a simulation. Their results are always inconclusive for now, whatever the numbers say: nothing has
/// shown yet how far off they can be. See issues #46 and #47.
/// </summary>
public static class SimulationChecks
{
    /// <summary>With fewer voxels through a wall, its stress can't be trusted. From docs/verification.md.</summary>
    public const double LeastVoxelsAcross = 4;

    // An edge or two may be too sharp to read. More than this could hide the peak.
    private const double MostUnread = 0.01;

    private const string NotTrusted =
        " Patina can't say yet whether that is enough, because it hasn't yet shown how far off its simulation can be. Don't rely on this number.";

    public static CheckResult SafetyFactor(SimulatedLoad on, PeakStress peak, Material material, double min)
    {
        const string check = "safety_factor";
        var method = $"Yield strength ÷ highest von Mises stress on the surface. {Method(on)}";
        if (material.YieldStrength is not { } source || material.YieldStrengthMPa is not { } yield)
            return Inconclusive(check, "", $"{material.Name} has no yield strength with a source. Add one to a material file.", method);
        method += $" Yield strength of {material.Name}: {Number(source.Value)} {source.Unit} ({source.Source}).";
        if (Doubt(on, peak) is { } doubt)
            return Inconclusive(check, "", doubt, method);
        var factor = yield / peak.VonMisesMPa;
        return Inconclusive(check, "",
            $"Under the load \"{on.Load}\", the simulation gives a safety factor of {Number(factor)}, with a stress of {Number(peak.VonMisesMPa)} MPa at " +
            $"{At(peak.PositionMm)}. At least {Number(min)} is asked for.{NotTrusted}", method, factor);
    }

    public static CheckResult MaxStress(SimulatedLoad on, PeakStress peak, double maxMPa)
    {
        const string check = "max_stress";
        var method = $"Highest von Mises stress on the surface. {Method(on)}";
        if (Doubt(on, peak) is { } doubt)
            return Inconclusive(check, "MPa", doubt, method);
        return Inconclusive(check, "MPa",
            $"Under the load \"{on.Load}\", the simulation gives a stress of {Number(peak.VonMisesMPa)} MPa at {At(peak.PositionMm)}. " +
            $"At most {Number(maxMPa)} MPa is asked for.{NotTrusted}", method, peak.VonMisesMPa);
    }

    /// <param name="movedMm">The largest movement of what the requirement asks about.</param>
    public static CheckResult Deflection(SimulatedLoad on, double movedMm, Vector3 positionMm, double maxMm)
    {
        const string check = "deflection";
        var method = $"Largest movement, in any direction. {Method(on)}";
        if (Doubt(movedMm) is { } doubt)
            return Inconclusive(check, "mm", doubt, method);
        return Inconclusive(check, "mm",
            $"Under the load \"{on.Load}\", the simulation gives a movement of {Number(movedMm)} mm at {At(positionMm)}. At most " +
            $"{Number(maxMm)} mm is asked for.{NotTrusted}", method, movedMm);
    }

    /// <param name="forceN">The total force of the load.</param>
    /// <param name="pushesN">The sizes of all its forces, added up. Much more than the total if they push against each other.</param>
    /// <param name="movedMm">The largest movement of the loaded region.</param>
    public static CheckResult Stiffness(SimulatedLoad on, double forceN, double pushesN, double movedMm, double minNPerMm)
    {
        const string check = "stiffness";
        var method = $"Total force ÷ largest movement of the loaded region. {Method(on)}";
        if (Doubt(movedMm) is { } doubt)
            return Inconclusive(check, "N/mm", doubt, method);
        if (!(forceN > pushesN / 2) || !(movedMm > 0))
            return Inconclusive(check, "N/mm",
                $"The load \"{on.Load}\" pushes in several directions, so one stiffness says little about it. Ask for a largest deflection instead.", method);
        var stiffness = forceN / movedMm;
        return Inconclusive(check, "N/mm",
            $"Under the load \"{on.Load}\", the simulation gives a stiffness of {Number(stiffness)} N/mm: {Number(forceN)} N moves the loaded region " +
            $"by {Number(movedMm)} mm. At least {Number(minNPerMm)} N/mm is asked for.{NotTrusted}", method, stiffness);
    }

    /// <summary>For a load without an answer, such as a part that isn't held.</summary>
    public static CheckResult NoAnswer(string check, string why) => Inconclusive(check, "", why, "Simulation on voxels");

    private static string? Doubt(SimulatedLoad on, PeakStress peak)
    {
        if (peak.UnreadShare > MostUnread)
            return $"The stress can't be read on {Number(peak.UnreadShare * 100)}% of the surface, because the part is too thin there for {Number(on.VoxelSizeMm)} mm voxels. It needs smaller voxels, or a thicker part.";
        return Doubt(peak.VonMisesMPa);
    }

    private static string? Doubt(double value) =>
        double.IsFinite(value) && value >= 0 ? null : "The simulation gave no usable number. Build the part again.";

    /// <summary>
    /// Why a part is too thin to simulate, or null if it isn't. Ask this first: a simulation can take minutes.
    /// </summary>
    /// <param name="walls">Every wall thinner than <see cref="LeastVoxelsAcross"/> voxels.</param>
    public static string? TooThin(IReadOnlyList<ThinPlace> walls)
    {
        // A sharp edge isn't a wall, but one that can't be measured might be.
        var thin = walls.Where(it => it.IsParallel || !double.IsFinite(it.TypicalMm)).ToList();
        if (thin.Count == 0)
            return null;
        if (thin.FirstOrDefault(it => !(it.TypicalMm > 0) || !double.IsFinite(it.TypicalMm)) is { } unknown)
            return $"The part may have a wall of less than {Number(LeastVoxelsAcross)} voxels at {At(unknown.PositionMm)}, too thin for the simulation. It needs smaller voxels, or a thicker wall.";
        var worst = thin.MinBy(it => it.TypicalMm)!;
        return $"The part has a wall about {Number(worst.TypicalMm)} mm thick at {At(worst.PositionMm)}, which is less than {Number(LeastVoxelsAcross)} voxels. " +
            $"The simulation can't be trusted there. It needs voxels of {Number(worst.TypicalMm / LeastVoxelsAcross)} mm or less, or a thicker wall.";
    }

    private static string Method(SimulatedLoad on) =>
        $"Linear elastic simulation on {Number(on.VoxelSizeMm)} mm voxels ({on.Solver}).";

    private static CheckResult Inconclusive(string check, string unit, string why, string method, params double[] values) =>
        new(check, Outcome.Inconclusive, values, values.Length == 0 ? "" : unit, why, method);

    private static string At(Vector3 it) => string.Create(CultureInfo.InvariantCulture, $"({it.X:0.##}, {it.Y:0.##}, {it.Z:0.##}) mm");

    /// <summary>Three digits that count, without an exponent.</summary>
    private static string Number(double value)
    {
        var digits = value == 0 ? 0 : Math.Clamp(2 - (int)Math.Floor(Math.Log10(Math.Abs(value))), 0, 9);
        return Math.Round(value, digits).ToString("0.#########", CultureInfo.InvariantCulture);
    }
}
