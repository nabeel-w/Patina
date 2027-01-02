using System.Globalization;
using System.Numerics;
using Patina.Checks.Materials;

namespace Patina.Checks;

/// <summary>What a simulation of one load found, in the units that checks use.</summary>
/// <param name="Load">Its name in requirements.yaml.</param>
/// <param name="VoxelSizeMm">The size of the smaller voxels it ran on. It also ran on voxels twice that size.</param>
/// <param name="Solver">The name and version of the solver, for the report.</param>
public sealed record SimulatedLoad(string Load, double VoxelSizeMm, string Solver)
{
    /// <summary>What the temperatures of the part add, or null if the load leaves them out. No result with this passes or fails.</summary>
    public SimulatedWarmth? Warmth { get; init; }

    /// <summary>The material, so that a result says how its stiffness was measured and how much that varied.</summary>
    public Material? Material { get; init; }
}

/// <summary>What a load took into account of the part's temperatures.</summary>
/// <param name="StressFreeCelsius">The temperature at which the part has no stress, from requirements.yaml.</param>
/// <param name="Material">The name of the material.</param>
/// <param name="HeatSolver">The name and version of what found the temperatures.</param>
/// <param name="HeldMPa">The stress of a bar that can't get longer, where the part is furthest from the temperature without stress.</param>
public sealed record SimulatedWarmth(double StressFreeCelsius, string Material, SourcedValue Expansion, string HeatSolver, double HeldMPa);

/// <summary>A number from both runs.</summary>
/// <param name="Fine">With the smaller voxels. This is the answer.</param>
/// <param name="Coarse">With voxels twice the size, or null if they gave no answer.</param>
/// <param name="PositionMm">Where the answer is.</param>
/// <param name="Difference">
/// The most that the two differ, as a share of the highest: between the highest of each, and at every place where the finer one
/// is close to its highest. Two places can have about the same number by chance.
/// </param>
/// <param name="NotCompared">Why the larger voxels gave no answer.</param>
public sealed record TwoSizes(double Fine, double? Coarse, Vector3 PositionMm, double Difference, string? NotCompared = null)
{
    // Where the finer answer is within this share of its highest, both have to agree.
    private const double CloseToHighest = 0.9;

    /// <summary>Compares the highest of each, and every place where the finer one is close to its highest.</summary>
    /// <param name="fine">The answer at each place.</param>
    /// <param name="coarse">At the same places. Not a number where the larger voxels can't give one.</param>
    public static TwoSizes Compare(double highestFine, double highestCoarse, Vector3 positionMm, IReadOnlyList<double> fine, IReadOnlyList<double> coarse)
    {
        var most = Apart(highestFine, highestCoarse);
        for (var i = 0; i < fine.Count; i++)
        {
            if (!(fine[i] >= highestFine * CloseToHighest))
                continue;
            if (double.IsNaN(coarse[i]))
                return new TwoSizes(highestFine, null, positionMm, 0, "The part is too thin for them where the answer is highest.");
            most = Math.Max(most, Apart(fine[i], coarse[i]));
        }
        return new TwoSizes(highestFine, highestCoarse, positionMm, most);

        double Apart(double a, double b) => a == b ? 0 : highestFine > 0 ? Math.Abs(a - b) / highestFine : 1;
    }
}

/// <summary>
/// The stress on every triangle of the part's surface under one load, for an interface to colour (#57). Only for showing:
/// no result is decided by it.
/// </summary>
/// <param name="VonMisesMPa">For each triangle, in the order of the exported STL. Not a number where it can't be read.</param>
/// <param name="Unsure">For each triangle, whether its stress can't be trusted. See <see cref="Of"/>.</param>
/// <param name="HighestMPa">The highest that could be read, or 0 if none could.</param>
public sealed record StressField(float[] VonMisesMPa, bool[] Unsure, double HighestMPa)
{
    /// <summary>A stress at least this share of the highest could become the highest with smaller voxels. As in the solver.</summary>
    public const double CouldBeHighest = 0.7;

    /// <summary>
    /// Marks as unsure every triangle where the stress can't be read, and every one with a stress that could become the
    /// highest, where the larger voxels gave none, they differ by more than <see cref="SimulationChecks.MostDifference"/> of
    /// the highest, or it is beside something sharp. Those are the places that keep a result inconclusive.
    /// </summary>
    /// <param name="fine">On the voxels the part was built with.</param>
    /// <param name="coarse">On voxels twice the size, or null if they gave no answer.</param>
    /// <param name="isSharp">Whether a triangle is beside a sharp inside corner or the edge of a support.</param>
    public static StressField Of(IReadOnlyList<double> fine, IReadOnlyList<double>? coarse, Func<int, bool> isSharp)
    {
        if (coarse is not null && coarse.Count != fine.Count)
            throw new ArgumentException("Both voxel sizes must be read on the same triangles.", nameof(coarse));
        var highest = fine.Where(double.IsFinite).DefaultIfEmpty(0).Max();
        var values = new float[fine.Count];
        var unsure = new bool[fine.Count];
        for (var i = 0; i < fine.Count; i++)
        {
            var value = fine[i];
            values[i] = double.IsFinite(value) ? (float)value : float.NaN;
            unsure[i] = !double.IsFinite(value) || (value >= highest * CouldBeHighest && (
                coarse is null || !double.IsFinite(coarse[i]) || Math.Abs(value - coarse[i]) > highest * SimulationChecks.MostDifference || isSharp(i)));
        }
        return new StressField(values, unsure, highest);
    }

    /// <summary>
    /// The file an interface reads: for each triangle a 32-bit float, then for each a byte that is 1 where it is unsure, all
    /// little-endian.
    /// </summary>
    public byte[] ToBytes() => FieldBytes.Of(VonMisesMPa, Unsure);
}

/// <summary>
/// The temperature on every triangle of the part's surface, from the heat in requirements.yaml, for an interface to colour
/// (#57). Only for showing: no result is decided by it.
/// </summary>
/// <param name="Celsius">For each triangle, in the order of the exported STL. Not a number where it can't be read.</param>
/// <param name="Unsure">For each triangle, whether its temperature can't be trusted. See <see cref="Of"/>.</param>
/// <param name="LowestCelsius">The lowest that could be read, or 0 if none could.</param>
/// <param name="HighestCelsius">The highest that could be read, or 0 if none could.</param>
public sealed record TemperatureField(float[] Celsius, bool[] Unsure, double LowestCelsius, double HighestCelsius)
{
    /// <summary>
    /// Marks as unsure every triangle where the temperature can't be read, and every one that could become the hottest, where
    /// the larger voxels gave none or they differ by more than <see cref="SimulationChecks.MostDifference"/> of the rise. A
    /// temperature has no zero of its own, so the rise counts from <paramref name="referenceCelsius"/>.
    /// </summary>
    /// <param name="fine">On the voxels the part was built with.</param>
    /// <param name="coarse">On voxels twice the size, or null if they gave no answer.</param>
    /// <param name="referenceCelsius">The coldest temperature that requirements.yaml gives, of a region or a fluid.</param>
    public static TemperatureField Of(IReadOnlyList<double> fine, IReadOnlyList<double>? coarse, double referenceCelsius)
    {
        if (coarse is not null && coarse.Count != fine.Count)
            throw new ArgumentException("Both voxel sizes must be read on the same triangles.", nameof(coarse));
        var read = fine.Where(double.IsFinite).ToList();
        var (lowest, highest) = read.Count == 0 ? (0, 0) : (read.Min(), read.Max());
        // As for the check: a part cooled below every given temperature counts from its coldest place.
        referenceCelsius = read.Count == 0 ? referenceCelsius : Math.Min(referenceCelsius, lowest);
        var rise = Math.Max(0, highest - referenceCelsius);
        var values = new float[fine.Count];
        var unsure = new bool[fine.Count];
        for (var i = 0; i < fine.Count; i++)
        {
            var value = fine[i];
            values[i] = double.IsFinite(value) ? (float)value : float.NaN;
            unsure[i] = !double.IsFinite(value) || (value - referenceCelsius >= rise * StressField.CouldBeHighest && (
                coarse is null || !double.IsFinite(coarse[i]) || Math.Abs(value - coarse[i]) > rise * SimulationChecks.MostDifference));
        }
        return new TemperatureField(values, unsure, lowest, highest);
    }

    /// <inheritdoc cref="StressField.ToBytes"/>
    public byte[] ToBytes() => FieldBytes.Of(Celsius, Unsure);
}

internal static class FieldBytes
{
    public static byte[] Of(float[] values, bool[] unsure)
    {
        var bytes = new byte[values.Length * 5];
        for (var i = 0; i < values.Length; i++)
        {
            System.Buffers.Binary.BinaryPrimitives.WriteSingleLittleEndian(bytes.AsSpan(i * 4), values[i]);
            bytes[values.Length * 4 + i] = unsure[i] ? (byte)1 : (byte)0;
        }
        return bytes;
    }
}

/// <summary>What the heat simulation found, in the units that checks use.</summary>
/// <param name="VoxelSizeMm">The size of the smaller voxels it ran on. It also ran on voxels twice that size.</param>
/// <param name="Solver">The name and version of the solver, for the report.</param>
public sealed record SimulatedHeat(double VoxelSizeMm, string Solver);

/// <summary>The highest temperature on the surface that a requirement asks about.</summary>
/// <param name="RiseK">
/// How much hotter than <paramref name="ReferenceCelsius"/> it is, from both voxel sizes. A temperature has no zero of its own, so
/// the two are compared by how far they rise above the coldest temperature that requirements.yaml gives.
/// </param>
/// <param name="ReferenceCelsius">The coldest temperature that requirements.yaml gives, of a region or a fluid.</param>
/// <param name="UnreadShare">The share of that surface that no solid voxel stands for.</param>
public sealed record HottestTemperature(TwoSizes RiseK, double ReferenceCelsius, double UnreadShare)
{
    public double Celsius => ReferenceCelsius + RiseK.Fine;
}

/// <summary>The highest stress on the surface that a requirement asks about.</summary>
/// <param name="UnreadShare">The share of that surface where there were too few voxels to read a stress.</param>
/// <param name="CornerMm">Where a stress near the highest is beside an inside corner that is sharp, or too tight for the voxels.</param>
/// <param name="SupportMm">Where one is at the edge of what a support holds.</param>
public sealed record PeakStress(TwoSizes MPa, double UnreadShare, Vector3? CornerMm = null, Vector3? SupportMm = null)
{
    /// <summary>
    /// The highest stress away from every sharp place, if there is one near the highest and both voxel sizes agree here. The
    /// part's real highest stress is at least this much. It is only for showing, and never decides a result (#297).
    /// </summary>
    public TwoSizes? Away { get; init; }
}

/// <summary>
/// The whole part under a load, whatever the requirement asks about. The simulation assumes that the part springs back and hardly
/// moves, so a result holds only if both are true everywhere.
/// </summary>
/// <param name="HighestMPa">The highest stress anywhere on the surface, sharp places included.</param>
/// <param name="UnreadShare">The share of the surface where there were too few voxels to read a stress.</param>
/// <param name="MovedMm">The largest movement anywhere.</param>
/// <param name="LongestSideMm">Of the box around the part.</param>
/// <param name="YieldMPa">Of the material, or null if it has none with a source.</param>
/// <param name="WallsThinnerThan">Finds every wall thinner than this many mm. Only asked before something fails, because it takes a while.</param>
public sealed record WholePart(
    double HighestMPa, Vector3 HighestAtMm, double UnreadShare, double MovedMm, double LongestSideMm, double? YieldMPa,
    Func<double, IReadOnlyList<ThinPlace>> WallsThinnerThan);

/// <summary>Why a result with a number that can be trusted is open. Smaller voxels wouldn't settle it.</summary>
public enum OpenBecause
{
    /// <summary>The number is too close to its limit.</summary>
    Close,

    /// <summary>The part may bend for good, or moves further than the simulation can follow.</summary>
    Bends,

    /// <summary>
    /// Patina found nothing wrong with the number, but may not pass or fail any part by it until the maintainer decides that. It only
    /// lets an agent see that a design comes closer (decision 54).
    /// </summary>
    Undecided,
}

/// <summary>
/// The checks that need a simulation. <see cref="MinFrequency"/> follows decision 57, <see cref="Buckling"/> 58 and <see cref="Fatigue"/> 59. For the others, a number passes or fails only where it can be trusted, and only with
/// <see cref="Spare"/>: see decision 40. A temperature, and any stress or movement that it causes, is always inconclusive for now:
/// see decision 53. docs/simulation.md shows how far off they
/// can be.
/// </summary>
public static class SimulationChecks
{
    /// <summary>The most that the answers of two voxel sizes may differ, as a share of the finer one. From docs/verification.md.</summary>
    public const double MostDifference = 0.1;

    /// <summary>With fewer voxels through a wall, its stress can't be trusted. From docs/verification.md.</summary>
    public const double LeastVoxelsAcross = 4;

    /// <summary>
    /// With fewer voxels through a wall that lies between them, a frequency can be more than 5% too high (decision 57). In
    /// docs/simulation.md it was 9% with 4 voxels, and 5% at most with 6.
    /// </summary>
    public const double LeastVoxelsToShake = 6;

    /// <summary>The same for when a part buckles (decision 58). It was up to 19% too high with 4 voxels, and 3% with 10.</summary>
    public const double LeastVoxelsToBuckle = 10;

    /// <summary>
    /// Two sides of a gap with fewer voxels between them could share a node, or be read together: a fit for the stress reaches 2.5
    /// voxels, and to the middle of a voxel is another half.
    /// </summary>
    public const double LeastVoxelsApart = 3;

    /// <summary>An inside corner with a smaller radius than this many voxels counts as sharp. The solver uses the same number.</summary>
    public const double LeastRadiusVoxels = 3;

    /// <summary>
    /// From this radius, in voxels, the stress in a fillet changed by less than <see cref="MostDifference"/> between the two voxel
    /// sizes in every case of docs/simulation.md. Only for advice: a smaller one can settle too.
    /// </summary>
    public const double SettledRadiusVoxels = 20;

    /// <summary>
    /// A number passes only if one this many times worse would still meet the limit, and fails only if one this many times better
    /// would still miss it. Chosen by the maintainer (#218). Trusted stresses were at most 6% off in docs/simulation.md.
    /// </summary>
    public const double Spare = 1.1;

    /// <summary>
    /// The largest movement that counts as small, as a share of the part's longest side. The exact theory of a bent strip (Bisshopp
    /// and Drucker, Large deflection of cantilever beams, 1945) moves 1% less there than the simulation assumes.
    /// </summary>
    public const double MostMovement = 0.1;

    /// <summary>
    /// The highest stress anywhere, as a share of the yield strength, with which the part still counts as springing back. Beside a
    /// held hole it read up to 20% too low in docs/simulation.md.
    /// </summary>
    public const double MostOfYield = 0.8;

    /// <summary>
    /// How far a part may move for a fail to be sure, as a share of its thinnest wall. A plate held all round gets stiffer as it
    /// moves. By von Kármán's equations it then moves 3% less than the simulation says, or 9% less if its edge can turn.
    /// </summary>
    public const double MostOfWall = 0.25;

    // PicoGK's surface lies a little inside the shape: a plate of 2 mm measures 1.92 mm at 0.5 mm voxels. A gap measures a little
    // wider for the same reason, so it gets no allowance.
    private const double WallErrorVoxels = 0.25;

    /// <summary>
    /// Less stress than this share of <see cref="SimulatedWarmth.HeldMPa"/> can't be told from none. It is the limit for a free bar
    /// in decision 53.
    /// </summary>
    public const double LeastOfHeld = 0.0001;

    /// <summary>The most of the surface that may be left unread. An edge or two can be too sharp, but more could hide the peak.</summary>
    public const double MostUnread = 0.01;

    private const string NotDecidedYet =
        " Patina can't say yet whether that is enough, because its simulation is still being tested. Don't rely on this number.";

    private const string WarmthNotDecidedYet =
        "Patina can't say yet whether that is enough, because how it simulates stress from temperature is still being tested. Don't rely on this number.";

    /// <summary>For numbers of such a load that are shown without a requirement.</summary>
    public const string WarmthDoubt = "How Patina simulates stress from temperature is still being tested, so don't rely on these numbers.";

    /// <summary>For a highest temperature that is shown without a requirement.</summary>
    public const string HeatDoubt = "How Patina simulates temperatures is still being tested, so don't rely on this number.";

    /// <param name="voxelSizeMm">Of the simulation.</param>
    /// <param name="across">How many voxels a wall needs.</param>
    /// <param name="builtMm">The voxels that the part was built with, if they are smaller. How thin a wall measures comes from these.</param>
    public static double WallsToFind(double voxelSizeMm, double across = LeastVoxelsAcross, double? builtMm = null) =>
        (across * voxelSizeMm) - (WallErrorVoxels * (builtMm ?? voxelSizeMm));

    public static double GapsToFind(double voxelSizeMm) => LeastVoxelsApart * voxelSizeMm;

    public static CheckResult SafetyFactor(SimulatedLoad on, PeakStress peak, WholePart whole, Material material, double min)
    {
        const string check = "safety_factor";
        var method = $"Yield strength ÷ highest von Mises stress on the surface. {Method(on)}";
        if (material.YieldStrength is not { } source || material.YieldStrengthMPa is not { } yield)
            return Inconclusive(check, "", $"{material.Name} has no yield strength with a source. Add one to a material file.", method);
        method += $" Yield strength of {material.Name}: {Number(source.Value)} {source.Unit} ({source.Source}).";
        if (Doubt(on, peak) is { } doubt)
            return Inconclusive(check, "", doubt, method);
        var factor = yield / peak.MPa.Fine;
        if (HasNoStress(on, peak.MPa))
            return Inconclusive(check, "", $"Under the load \"{on.Load}\", the simulation gives almost no stress, so there is no safety factor. The part can grow freely, or it is as warm as when it has no stress. Check the supports and the heat in requirements.yaml if you expected some.", method);
        return Decided(on, check, "", factor, min, isMost: false, whole, Reason(on, peak),
            $"Under the load \"{on.Load}\", the simulation gives a safety factor of {Number(factor)}, with a stress of {Number(peak.MPa.Fine)} MPa at " +
            $"{At(peak.MPa.PositionMm)}. At least {Number(min)} is asked for.", method, Away(on, peak, mpa => yield / mpa < min, mpa => $", a safety factor of {Number(yield / mpa)}")) with
        { Places = PlacesOf(on, peak), DependsOnVoxels = OnlyVoxels(on, peak) };
    }

    /// <summary>What the stress is away from the sharp place that keeps a result open, in words. It changes no result.</summary>
    private static string Away(SimulatedLoad on, PeakStress peak, Func<double, bool> misses, Func<double, string>? also = null) =>
        on.Warmth is not null || (peak.CornerMm ?? peak.SupportMm) is null || peak.Away is not { Fine: > 0 } away
            ? ""
            : $" Away from such places the highest stress is {Number(away.Fine)} MPa at {At(away.PositionMm)}{also?.Invoke(away.Fine)}, and both voxel sizes agree on that. " +
                (misses(away.Fine)
                    ? "That misses what is asked for too, so make the part stronger there as well."
                    : "That meets what is asked for, but the stress beside a sharp place can still grow past it, so it is no pass.");

    public static CheckResult MaxStress(SimulatedLoad on, PeakStress peak, WholePart whole, double maxMPa)
    {
        const string check = "max_stress";
        var method = $"Highest von Mises stress on the surface. {Method(on)}";
        if (Doubt(on, peak) is { } doubt)
            return Inconclusive(check, "MPa", doubt, method);
        return Decided(on, check, "MPa", peak.MPa.Fine, maxMPa, isMost: true, whole, Reason(on, peak),
            $"Under the load \"{on.Load}\", the simulation gives a stress of {Number(peak.MPa.Fine)} MPa at {At(peak.MPa.PositionMm)}. " +
            $"At most {Number(maxMPa)} MPa is asked for.", method, Away(on, peak, mpa => mpa > maxMPa)) with
        { Places = PlacesOf(on, peak), DependsOnVoxels = OnlyVoxels(on, peak) };
    }

    /// <param name="movedMm">The largest movement of what the requirement asks about.</param>
    public static CheckResult Deflection(SimulatedLoad on, TwoSizes movedMm, WholePart whole, double maxMm)
    {
        const string check = "deflection";
        var method = $"Largest movement, in any direction. {Method(on)}";
        if (Doubt(movedMm) is { } doubt)
            return Inconclusive(check, "mm", doubt, method);
        return Decided(on, check, "mm", movedMm.Fine, maxMm, isMost: true, whole, Reason(on, movedMm, "mm"),
            $"Under the load \"{on.Load}\", the simulation gives a movement of {Number(movedMm.Fine)} mm at {At(movedMm.PositionMm)}. At most " +
            $"{Number(maxMm)} mm is asked for.", method) with
        { Places = PlacesOf(on, movedMm.PositionMm), DependsOnVoxels = Differs(movedMm) };
    }

    /// <param name="forceN">The total force of the load.</param>
    /// <param name="pushesN">The sizes of all its forces, added up. Much more than the total if they push against each other.</param>
    /// <param name="movedMm">The largest movement of the loaded region.</param>
    public static CheckResult Stiffness(SimulatedLoad on, double forceN, double pushesN, TwoSizes movedMm, WholePart whole, double minNPerMm)
    {
        const string check = "stiffness";
        var method = $"Total force ÷ largest movement of the loaded region. {Method(on)}";
        if (Doubt(movedMm) is { } doubt)
            return Inconclusive(check, "N/mm", doubt, method);
        if (!(forceN > pushesN / 2) || !(movedMm.Fine > 0))
            return Inconclusive(check, "N/mm",
                $"The load \"{on.Load}\" pushes in several directions, so one stiffness says little about it. Ask for a largest deflection instead.", method);
        var stiffness = forceN / movedMm.Fine;
        return Decided(on, check, "N/mm", stiffness, minNPerMm, isMost: false, whole, Reason(on, movedMm, "mm"),
            $"Under the load \"{on.Load}\", the simulation gives a stiffness of {Number(stiffness)} N/mm: {Number(forceN)} N moves the loaded region " +
            $"by {Number(movedMm.Fine)} mm. At least {Number(minNPerMm)} N/mm is asked for.", method) with
        { Places = PlacesOf(on, movedMm.PositionMm), DependsOnVoxels = Differs(movedMm) };
    }

    /// <summary>The lowest frequency at which the held part shakes by itself.</summary>
    /// <param name="hz">With the position where the part moves most.</param>
    /// <param name="carries">What the part carries, in words, or null if requirements.yaml doesn't say.</param>
    /// <param name="walls">Every wall thinner than <see cref="WallsToFind"/> with <see cref="LeastVoxelsToShake"/>.</param>
    public static CheckResult MinFrequency(double voxelSizeMm, string solver, Material material, TwoSizes hz, string? carries, IReadOnlyList<ThinPlace> walls, double minHz)
    {
        const string check = "min_frequency";
        var method = $"Lowest frequency at which the held part shakes by itself, on voxels of {Number(voxelSizeMm)} mm, compared with {Number(voxelSizeMm * 2)} mm ({solver}). " +
            $"{(carries is null ? "What the part carries isn't known, so it was left out." : $"The part carries {carries}.")}" +
            $"{(material.Density is { } density ? $" Density of {material.Name}: {Number(density.Value)} {density.Unit} ({density.Source})." : "")}{Stiffness(material)}";
        if (Doubt(hz) is not null || !(hz.Fine > 0))
            return Inconclusive(check, "Hz", "The simulation gave no usable number. Build the part again.", method);
        var found = $"The simulation gives a lowest frequency of {Number(hz.Fine)} Hz. The part then moves most at {At(hz.PositionMm)}. At least {Number(minHz)} Hz is asked for.";
        var onlyVoxels = false;
        var (outcome, why, because) = Decide();
        return new(check, outcome, [hz.Fine], "Hz", $"{found} {why}", method)
        {
            Because = because,
            Places = CheckResult.Listed([new CheckPlace(hz.PositionMm, PlaceVoxels * voxelSizeMm)], voxelSizeMm),
            DependsOnVoxels = onlyVoxels,
        };

        // The only place where a frequency becomes a pass or a fail (decision 57).
        (Outcome, string, OpenBecause?) Decide()
        {
            const string rigid = " This takes what holds the part as rigid. Screws and a wall that give a little make the real frequency lower, and so does a load that presses on the part.";
            if (carries is null)
                return (Outcome.Inconclusive,
                    "But requirements.yaml doesn't say what the part carries, and anything heavy on it, such as a motor, makes it lower. Add \"carries\" with the mass and where its middle is, or \"carries: none\". Only the user knows which.", null);
            if (walls.Any(it => !double.IsFinite(it.TypicalMm + it.AreaMm2)))
                return (Outcome.Inconclusive, "But a wall of the part could not be measured, so this number can't be trusted. Build the part again.", null);
            onlyVoxels = Finest(walls) is not null || Differs(hz);
            if (Finest(walls) is { } wall)
                return (Outcome.Inconclusive,
                    $"But the part has a wall about {Number(wall.TypicalMm)} mm thick at {At(wall.PositionMm)}, which is less than {Number(LeastVoxelsToShake)} voxels, so the real frequency can be lower. " +
                    $"It needs voxels of {Number(wall.TypicalMm / LeastVoxelsToShake)} mm or less, or a thicker wall.", null);
            if (Reason(voxelSizeMm, hz, "Hz") is { } reason)
                return (Outcome.Inconclusive, $"{reason} Don't rely on this number.", null);
            // Written so that a number that isn't one never passes or fails.
            if (hz.Fine >= minHz * Spare)
                return (Outcome.Pass, $"It meets that with over {Number((Spare - 1) * 100)}% to spare, which Patina asks for because the simulation can be off.{rigid}", null);
            return hz.Fine * Spare <= minHz
                ? (Outcome.Fail, $"It misses that by more than the {Number((Spare - 1) * 100)}% that Patina allows for the simulation being off.{rigid}", null)
                : (Outcome.Inconclusive, $"That is too close to call: the simulation can be off, so Patina wants {Number((Spare - 1) * 100)}% to spare. Change the part so that it clearly meets the limit.", OpenBecause.Close);
        }
    }

    /// <summary>The most times that a load can grow that is looked for. The solver uses the same number.</summary>
    public const double MostTimes = 1000;

    /// <summary>How many times a load can grow before the part bends away sideways. For now it can fail and never pass.</summary>
    /// <param name="times">With the position where the part moves most. At most <see cref="MostTimes"/>.</param>
    /// <param name="walls">Every wall thinner than <see cref="WallsToFind"/> with <see cref="LeastVoxelsToBuckle"/>.</param>
    /// <param name="movedMm">The largest movement anywhere under the load itself.</param>
    public static CheckResult Buckling(SimulatedLoad on, TwoSizes times, IReadOnlyList<ThinPlace> walls, double movedMm, double longestSideMm, double min)
    {
        const string check = "buckling_factor";
        var method = $"How many times the load can grow before the part has a way to bend that nothing holds back. {Method(on)}";
        if (Doubt(times) is not null || !(times.Fine > 0))
            return Inconclusive(check, "", "The simulation gave no usable number. Build the part again.", method);
        var isMost = times.Fine >= MostTimes;
        var found = isMost
            ? $"Under the load \"{on.Load}\", the simulation finds no buckling before {Number(MostTimes)} times the load."
            : $"Under the load \"{on.Load}\", the simulation gives a buckling factor of {Number(times.Fine)}. The part then moves most at {At(times.PositionMm)}.";
        var thin = walls.Any(it => !double.IsFinite(it.TypicalMm + it.AreaMm2))
            ? " A wall of the part could not be measured, so the number can be too high."
            : Finest(walls) is { } wall
                ? $" The number can be up to a fifth too high, because the part has a wall about {Number(wall.TypicalMm)} mm thick at {At(wall.PositionMm)}, which is less than {Number(LeastVoxelsToBuckle)} voxels."
                : "";
        var (outcome, why, because) = Decide();
        return new(check, outcome, [Math.Min(times.Fine, MostTimes)], "", $"{found} At least {Number(min)} is asked for. {why}{thin}", method)
        {
            Because = because,
            Places = isMost ? [] : PlacesOf(on, times.PositionMm),
            DependsOnVoxels = Differs(times) || (outcome == Outcome.Inconclusive && because is null && thin.Length > 0),
        };

        // The only place where it becomes a fail (decision 58). It never becomes a pass.
        (Outcome, string, OpenBecause?) Decide()
        {
            // It may be any number above that, so it can't miss a limit there either.
            if (isMost && min > MostTimes)
                return (Outcome.Inconclusive, $"Patina doesn't look further than {Number(MostTimes)} times the load, so it can't tell. Ask for less.", null);
            if (Reason(on.VoxelSizeMm, times, "") is { } reason)
                return (Outcome.Inconclusive, $"{reason} Don't rely on this number.", null);
            if (!(movedMm <= longestSideMm * MostMovement))
                return (Outcome.Inconclusive,
                    $"But under the load itself the part already moves by {Number(movedMm)} mm, more than {Number(MostMovement * 100)}% of its longest side. The simulation assumes small movements, so this number can't be trusted. Make the part stiffer.", OpenBecause.Bends);
            if (times.Fine * Spare <= min)
                return (Outcome.Fail, "It misses that by more than the 10% that Patina allows for the simulation being off. A real part is never perfectly straight, so it gives way even earlier. Make the part thicker or shorter where it bends.", null);
            if (times.Fine < min)
                return (Outcome.Inconclusive, "That is too low, and only too close to call a fail. Make the part thicker or shorter where it bends.", OpenBecause.Close);
            const string open = "Patina can't pass this check yet, because it takes the part as perfectly straight. A real part buckles earlier, and thin shells and lattices much earlier.";
            return thin.Length > 0 ? (Outcome.Inconclusive, open, null) : (Outcome.Inconclusive, open, OpenBecause.Undecided);
        }
    }

    /// <summary>How far a load that comes and goes is from the fatigue strength of requirements.yaml. Always inconclusive for now (decision 59).</summary>
    /// <param name="reverses">Whether it goes as far the other way too, or only back to nothing.</param>
    /// <param name="strengthMPa">What the material takes again and again, as far one way as the other.</param>
    /// <param name="strength">Where that comes from, in words.</param>
    public static CheckResult Fatigue(SimulatedLoad on, PeakStress peak, Material material, bool reverses, double strengthMPa, string strength, double min)
    {
        const string check = "fatigue_factor";
        var method = $"Highest von Mises stress on the surface, {(reverses ? "all of it going up and down around 0" : "half of it going up and down, around the other half")}, held against the " +
            $"fatigue strength of {Number(strengthMPa)} MPa ({strength}) and the yield strength together, by Soderberg's line. {Method(on)}";
        if (material.YieldStrength is not { } source || material.YieldStrengthMPa is not { } yield)
            return Inconclusive(check, "", $"{material.Name} has no yield strength with a source. Add one to a material file.", method);
        method += $" Yield strength of {material.Name}: {Number(source.Value)} {source.Unit} ({source.Source}).";
        if (Doubt(on, peak) is { } doubt)
            return Inconclusive(check, "", doubt, method);
        var stress = peak.MPa.Fine;
        var factor = reverses
            ? Formulas.FatigueFormulas.Factor(stress, 0, strengthMPa, yield)
            : Formulas.FatigueFormulas.Factor(stress / 2, stress / 2, strengthMPa, yield);
        if (!double.IsFinite(factor))
            return Inconclusive(check, "", $"Under the load \"{on.Load}\", the simulation gives no stress, so there is no factor. Check the load in requirements.yaml.", method);
        var reason = Reason(on, peak);
        return new(check, Outcome.Inconclusive, [factor], "",
            $"If the load \"{on.Load}\" {(reverses ? "goes as far one way as the other" : "comes and goes")}, the simulation gives a factor of {Number(factor)} to the fatigue strength, with a stress of {Number(stress)} MPa at " +
            $"{At(peak.MPa.PositionMm)}. At least {Number(min)} is asked for. {(reason is null ? "" : $"{reason} ")}Patina can't pass or fail this check yet, because printed metal varies too much with its surface and heat treatment. " +
            "The number says nothing about how long the part lasts.", method)
        {
            Because = reason is null ? OpenBecause.Undecided : null,
            Places = PlacesOf(on, peak),
            DependsOnVoxels = OnlyVoxels(on, peak),
        };
    }

    /// <summary>The only place where the stress or the movement of a load becomes a pass or a fail.</summary>
    /// <param name="isMost">True if the limit is the most allowed, false if it is the least.</param>
    /// <param name="doubt">Why the number can't be trusted, or null.</param>
    /// <param name="found">What was found and what is asked for, in words.</param>
    /// <param name="alsoShown">More to show after the reason. It decides nothing.</param>
    private static CheckResult Decided(
        SimulatedLoad on, string check, string unit, double value, double limit, bool isMost, WholePart whole, string? doubt, string found, string method, string alsoShown = "")
    {
        var (outcome, why, because) = Decide();
        return new(check, outcome, [value], unit, $"{found} {why}{alsoShown}", method) { Because = because };

        (Outcome, string, OpenBecause?) Decide()
        {
            if (doubt is not null)
                return (Outcome.Inconclusive, on.Warmth is null ? $"{doubt} Don't rely on this number." : doubt + NotYet, null);
            if (!double.IsFinite(whole.MovedMm) || !(whole.LongestSideMm > 0))
                return (Outcome.Inconclusive, "How far the whole part moves isn't known. Build the part again.", null);
            if (whole.MovedMm > whole.LongestSideMm * MostMovement)
            {
                var bends = $"The part moves by {Number(whole.MovedMm)} mm, more than {Number(MostMovement * 100)}% of its longest side of {Number(whole.LongestSideMm)} mm. The simulation " +
                    "assumes small movements, so this number can't be trusted. Make the part stiffer.";
                // With its temperatures, a stiffer part wouldn't settle it.
                return on.Warmth is null ? (Outcome.Inconclusive, bends, OpenBecause.Bends) : (Outcome.Inconclusive, bends + NotYet, null);
            }
            // Written so that a number that isn't one never passes or fails.
            var passes = isMost ? value * Spare <= limit : value >= limit * Spare;
            var fails = isMost ? value >= limit * Spare : value * Spare <= limit;
            // Before anything can pass or fail, until the maintainer decides that (decision 53). The same doubts are named.
            if (on.Warmth is not null)
                return (fails ? Stiffens() : Unknown() ?? Bends()) is { } open
                    ? (Outcome.Inconclusive, open + NotYet, null)
                    : (Outcome.Inconclusive, WarmthNotDecidedYet, OpenBecause.Undecided);
            if (fails)
                return Stiffens() is { } stiffens
                    ? (Outcome.Inconclusive, stiffens, OpenBecause.Bends)
                    : (Outcome.Fail, $"It misses that by more than the {Number((Spare - 1) * 100)}% that Patina allows for the simulation being off.", null);
            if (!passes)
                return (Outcome.Inconclusive,
                    $"That is too close to call: the simulation can be off, so Patina wants {Number((Spare - 1) * 100)}% to spare. Change the part so that it clearly meets the limit.", OpenBecause.Close);
            if (Unknown() is { } unknown)
                return (Outcome.Inconclusive, unknown, null);
            return Bends() is { } bent ? (Outcome.Inconclusive, bent, OpenBecause.Bends) : (Outcome.Pass, Passed, null);
        }

        string? Bends() => whole.HighestMPa <= whole.YieldMPa * MostOfYield
            ? null
            : $"It can't pass, because the stress reaches {Number(whole.HighestMPa)} MPa at {At(whole.HighestAtMm)}, and the material may bend for good from {Number(whole.YieldMPa ?? 0)} MPa. " +
                $"The simulation assumes that the part springs back, and can read too low beside a support or a sharp corner, so Patina wants at most {Number(MostOfYield * 100)}% of that. " +
                "Make the part stronger there, or add a fillet if the corner is sharp.";

        string? Stiffens()
        {
            var walls = whole.WallsThinnerThan(whole.MovedMm / MostOfWall);
            if (walls.Any(it => !double.IsFinite(it.TypicalMm + it.AreaMm2)))
                return "It misses that, but a wall of the part could not be measured, so Patina can't tell whether the part gets stiffer as it moves. Build the part again.";
            return Finest(walls) is { } wall
                ? $"It misses that, but the part moves by {Number(whole.MovedMm)} mm, more than {Number(MostOfWall * 100)}% of its wall of about {Number(wall.TypicalMm)} mm at {At(wall.PositionMm)}. " +
                    "A wall that is held on several sides gets stiffer as it moves that far, which the simulation leaves out, so this isn't a sure fail. Make the part stiffer."
                : null;
        }

        string? Unknown()
        {
            if (whole.YieldMPa is null)
                return "It can't pass, because the material has no yield strength with a source. Without one, Patina can't tell whether the part springs back, which the simulation assumes. Add one to a material file.";
            return whole.UnreadShare <= MostUnread
                ? null
                : $"It can't pass, because the stress can't be read on {Number(whole.UnreadShare * 100)}% of the whole surface, so Patina can't tell whether the part springs back. Use {Number(on.VoxelSizeMm / 2)} mm voxels, or make the part thicker.";
        }
    }

    private const string Passed =
        "It meets that with over 10% to spare, which Patina asks for because the simulation can be off. Printed material varies more than that, and buckling, repeated loads and impact aren't included.";

    // How far round a place of the simulation to show: the reach of a stress fit and the voxel it is in.
    private const double PlaceVoxels = 3;

    /// <summary>The highest stress first, then a sharp corner or a support edge beside it, if there is one.</summary>
    private static IReadOnlyList<CheckPlace> PlacesOf(SimulatedLoad on, PeakStress peak) => CheckResult.Listed(
        new[] { peak.MPa.PositionMm, peak.CornerMm, peak.SupportMm }.OfType<Vector3>().Distinct()
            .Select(it => new CheckPlace(it, PlaceVoxels * on.VoxelSizeMm)), on.VoxelSizeMm);

    private static IReadOnlyList<CheckPlace> PlacesOf(SimulatedLoad on, Vector3 at) =>
        CheckResult.Listed([new CheckPlace(at, PlaceVoxels * on.VoxelSizeMm)], on.VoxelSizeMm);

    public static CheckResult MaxTemperature(SimulatedHeat on, HottestTemperature hottest, double maxCelsius)
    {
        const string check = "max_temperature";
        var method = $"Highest temperature on the surface, once it no longer changes. {Method(on)}";
        if (TemperatureNone(on, hottest) is { } doubt)
            return Inconclusive(check, "degC", doubt, method);
        return Inconclusive(check, "degC",
            $"With the heat in requirements.yaml, the simulation gives a temperature of {Number(hottest.Celsius)} degC at {At(hottest.RiseK.PositionMm)}. " +
            $"At most {Number(maxCelsius)} degC is asked for.{Why(on, hottest)}", method, hottest.Celsius) with
        {
            Places = CheckResult.Listed([new CheckPlace(hottest.RiseK.PositionMm, PlaceVoxels * on.VoxelSizeMm)], on.VoxelSizeMm),
            Because = Reason(on, hottest) is null ? OpenBecause.Undecided : null,
            DependsOnVoxels = Reason(on, hottest) is not null,
        };
    }

    /// <inheritdoc cref="StressDoubt"/>
    public static string? TemperatureDoubt(SimulatedHeat on, HottestTemperature hottest, out bool usable)
    {
        var none = TemperatureNone(on, hottest);
        usable = none is null;
        return none ?? Reason(on, hottest);
    }

    private static string? TemperatureNone(SimulatedHeat on, HottestTemperature hottest) =>
        hottest.UnreadShare > MostUnread
            ? $"The temperature can't be read on {Number(hottest.UnreadShare * 100)}% of the surface, because the part is too thin there for {Number(on.VoxelSizeMm)} mm voxels. It needs smaller voxels, or a thicker part."
            : double.IsFinite(hottest.Celsius + (hottest.RiseK.Coarse ?? 0) + hottest.RiseK.Difference) ? null : "The simulation gave no usable number. Build the part again.";

    private static string Why(SimulatedHeat on, HottestTemperature hottest) => Reason(on, hottest) is { } reason ? $" {reason}{NotYet}" : NotDecidedYet;

    private static string? Reason(SimulatedHeat on, HottestTemperature hottest) =>
        hottest.RiseK.Coarse is not { } coarse
            ? $"It couldn't be compared with {Number(on.VoxelSizeMm * 2)} mm voxels, to see how much it depends on them: {hottest.RiseK.NotCompared} Use {Number(on.VoxelSizeMm / 2)} mm voxels or smaller, so that the comparison uses these."
            : hottest.RiseK.Difference <= MostDifference
                ? null
                : $"It depends too much on the voxels: with {Number(on.VoxelSizeMm * 2)} mm voxels it is {Number(hottest.ReferenceCelsius + coarse)} degC, and how much they " +
                    $"rise above {Number(hottest.ReferenceCelsius)} degC differs by up to {Number(hottest.RiseK.Difference * 100)}%. At most {Number(MostDifference * 100)}% is allowed. Use {Number(on.VoxelSizeMm / 2)} mm voxels or smaller.";

    private static string Method(SimulatedHeat on) =>
        $"Steady heat conduction on voxels of {Number(on.VoxelSizeMm)} mm, compared with {Number(on.VoxelSizeMm * 2)} mm ({on.Solver}).";

    /// <summary>For a load without an answer, such as a part that isn't held.</summary>
    /// <param name="ranOut">Whether only time or memory ran out.</param>
    public static CheckResult NoAnswer(string check, string why, bool ranOut = false) => Inconclusive(check, "", why, "Simulation on voxels") with { RanOut = ranOut };

    private static string? Doubt(SimulatedLoad on, PeakStress peak)
    {
        if (peak.UnreadShare > MostUnread)
            return $"The stress can't be read on {Number(peak.UnreadShare * 100)}% of the surface, because the part is too thin there for {Number(on.VoxelSizeMm)} mm voxels. Use {Number(on.VoxelSizeMm / 2)} mm voxels, or make the part thicker.";
        return Doubt(peak.MPa);
    }

    private static string? Doubt(TwoSizes found) =>
        double.IsFinite(found.Fine + (found.Coarse ?? 0) + found.Difference) && Math.Min(found.Fine, found.Coarse ?? 0) >= 0 ? null : "The simulation gave no usable number. Build the part again.";

    private const string NotYet = " Even then the result stays inconclusive for now, because Patina's simulation is still being tested. Don't rely on this number.";

    /// <summary>
    /// Why the highest stress can't be trusted, or null if nothing speaks against it. <paramref name="usable"/> is false if there
    /// is no number to show at all.
    /// </summary>
    public static string? StressDoubt(SimulatedLoad on, PeakStress peak, out bool usable)
    {
        var none = Doubt(on, peak);
        usable = none is null;
        return none ?? Reason(on, peak);
    }

    /// <inheritdoc cref="StressDoubt"/>
    public static string? MovementDoubt(SimulatedLoad on, TwoSizes movedMm, out bool usable)
    {
        var none = Doubt(movedMm);
        usable = none is null;
        return none ?? Reason(on, movedMm, "mm");
    }

    // Zero too, for a part that is as warm everywhere as when it has no stress.
    private static bool HasNoStress(SimulatedLoad on, TwoSizes mpa) => on.Warmth is { } warmth && mpa.Fine <= warmth.HeldMPa * LeastOfHeld;

    // What to do is said for the corner first: with smaller voxels alone, its stress would only grow. What is left of no stress
    // differs between the voxel sizes, and no change to the part or the voxels would settle that.
    private static string? Reason(SimulatedLoad on, PeakStress peak) =>
        HasNoStress(on, peak.MPa)
            ? null
            : peak.CornerMm is { } corner
            ? $"The stress can't be trusted: at {At(corner)} it is beside an inside corner that is sharp, or has a radius under about " +
                $"{Number(LeastRadiusVoxels * on.VoxelSizeMm)} mm. There it keeps growing as voxels get smaller. Add a fillet there. With these voxels its stress settles from a radius of about {Number(SettledRadiusVoxels * on.VoxelSizeMm)} mm. If there is one already, use {Number(on.VoxelSizeMm / 2)} mm voxels, which halves that."
            : peak.SupportMm is { } support
                ? $"The stress can't be trusted: at {At(support)} it is at the edge of what a support holds. There it keeps growing as voxels get smaller, " +
                    $"which a real screw or clamp wouldn't cause. Make the part thicker there, so that the stress at this edge stays below {Number(StressField.CouldBeHighest * 100)}% of the highest somewhere else. Beside a screw that often can't be done, and then this stays open."
                : Reason(on, peak.MPa, "MPa");

    /// <summary>Beside a corner or a support, smaller voxels wouldn't settle a stress.</summary>
    private static bool OnlyVoxels(SimulatedLoad on, PeakStress peak) =>
        !HasNoStress(on, peak.MPa) && peak.CornerMm is null && peak.SupportMm is null && Differs(peak.MPa);

    private static bool Differs(TwoSizes found) => found.Coarse is null || !(found.Difference <= MostDifference);

    private static string? Reason(SimulatedLoad on, TwoSizes found, string unit) => Reason(on.VoxelSizeMm, found, unit);

    private static string? Reason(double voxelSizeMm, TwoSizes found, string unit) =>
        found.Coarse is not { } coarse
            ? $"It couldn't be compared with {Number(voxelSizeMm * 2)} mm voxels, to see how much it depends on them: {found.NotCompared} Use {Number(voxelSizeMm / 2)} mm voxels or smaller, so that the comparison uses these."
            : found.Difference <= MostDifference
                ? null
                : $"It depends too much on the voxels: with {Number(voxelSizeMm * 2)} mm voxels it is {Number(coarse)}{(unit.Length == 0 ? "" : $" {unit}")}, and they differ by up to " +
                    $"{Number(found.Difference * 100)}%. At most {Number(MostDifference * 100)}% is allowed. Use {Number(voxelSizeMm / 2)} mm voxels or smaller.";

    /// <summary>
    /// Why the voxels are too large to simulate a part, or null if they aren't. Ask this first: a simulation can take minutes.
    /// </summary>
    /// <param name="walls">Every wall thinner than <see cref="WallsToFind"/>.</param>
    /// <param name="gaps">Every gap narrower than <see cref="GapsToFind"/>.</param>
    public static string? TooFine(IReadOnlyList<ThinPlace> walls, IReadOnlyList<ThinPlace> gaps) =>
        walls.Concat(gaps).Any(it => !double.IsFinite(it.TypicalMm + it.AreaMm2))
            ? "A wall or a gap of the part could not be measured. Build the part again."
            : Finest(walls) is { } wall
            ? $"The part has a wall about {Number(wall.TypicalMm)} mm thick at {At(wall.PositionMm)}, which is less than {Number(LeastVoxelsAcross)} voxels. " +
                $"The simulation can't be trusted there. It needs voxels of {Number(wall.TypicalMm / LeastVoxelsAcross)} mm or less, or a thicker wall."
            : Finest(gaps) is { } gap
                ? $"The part has a gap or hole about {Number(gap.TypicalMm)} mm wide at {At(gap.PositionMm)}, which is less than {Number(LeastVoxelsApart)} voxels. " +
                    $"The simulation could join its two sides. It needs voxels of {Number(gap.TypicalMm / LeastVoxelsApart)} mm or less, or a wider gap."
                : null;

    // Two faces that aren't parallel are an edge or a corner. A place smaller than it is wide is a sliver that the surface left.
    private static ThinPlace? Finest(IReadOnlyList<ThinPlace> places) =>
        places.Where(it => it.IsParallel && it.AreaMm2 >= it.TypicalMm * it.TypicalMm).MinBy(it => it.TypicalMm);

    private static string Method(SimulatedLoad on) =>
        $"Linear elastic simulation on voxels of {Number(on.VoxelSizeMm)} mm, compared with {Number(on.VoxelSizeMm * 2)} mm ({on.Solver}).{(on.Material is { } material ? Stiffness(material) : "")}{(on.Warmth is { } warmth ? Method(warmth) : "")}";

    private static string Stiffness(Material it) => it is { YoungsModulus: { } modulus, PoissonsRatio: { } ratio }
        ? $" Stiffness of {it.Name}: Young's modulus {Number(modulus.Value)} {modulus.Unit} ({modulus.Condition}), Poisson's ratio {Number(ratio.Value)} ({ratio.Condition})."
        : "";

    private static string Method(SimulatedWarmth it) =>
        $" With what the heat in requirements.yaml does, by steady heat conduction on the same voxels ({it.HeatSolver}), and no stress at {Number(it.StressFreeCelsius)} degC. " +
        $"Thermal expansion of {it.Material}: {Number(it.Expansion.Value)} × {it.Expansion.Unit}, the same at every temperature and in every direction ({it.Expansion.Condition}. {it.Expansion.Source}).";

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
