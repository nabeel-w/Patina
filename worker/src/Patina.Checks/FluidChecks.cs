using System.Globalization;
using System.Numerics;

namespace Patina.Checks;

/// <summary>What can be wrong with where a fluid goes. The same as in Patina.Geometry, in the same order, which says what each means.</summary>
public enum FluidTrouble
{
    ReachesFluid,
    ReachesOutside,
    ReachesUnmarked,
    Blocked,
    DeadEnd,
    Closed,
    SecondHole,
    HoleBeside,
    SameMouth,
    MeetInFront,
    NoChannel,
}

/// <param name="Other">The other fluid, or the opening.</param>
/// <param name="IsCertain">False if the way there, or the way that is missing, goes only over edges and corners of voxels.</param>
/// <param name="WidthMm">Of a leak at its narrowest, roughly, of the entrance of a dead end, or of a piece that is cut off.</param>
/// <param name="LengthMm">Of a dead end or a piece that is cut off.</param>
/// <param name="ThroughMm">The narrowest place on the fluid's widest way through, as if it were round. 0 if there is no way.</param>
public sealed record FluidFinding(
    FluidTrouble Trouble, string Fluid, string? Other, bool IsCertain, Vector3 AtMm, double? WidthMm = null, double? LengthMm = null, double? AreaMm2 = null, double? VolumeMm3 = null, double? ThroughMm = null);

/// <summary>A hole in the outside of the part that an opening covers.</summary>
public sealed record FluidMouth(string Opening, double AreaMm2, Vector3 AtMm);

/// <summary>The thinnest wall between two fluids, straight through the solid.</summary>
public sealed record FluidWall(string First, string Second, double ThicknessMm, Vector3 AtMm);

/// <param name="Thinnest">Null if there is only one fluid, one gets out, or no straight line through solid joins two.</param>
/// <param name="ThinnestAtMouth">The same for walls 1 to 3 voxels behind the outside at a mouth.</param>
/// <param name="ThinnestAtEdge">The same right at the outside, where voxels round the edge.</param>
/// <param name="ThinnestHollow">The least solid in all between two fluids and sealed space, and where the thinner part of it is.</param>
/// <param name="GetsThinner">Whether the walls behind the mouths get thinner towards the outside, as between countersunk ones.</param>
public sealed record FluidPaths(
    IReadOnlyList<FluidFinding> Findings, IReadOnlyList<FluidMouth> Mouths, FluidWall? Thinnest, FluidWall? ThinnestAtMouth = null,
    FluidWall? ThinnestAtEdge = null, FluidWall? ThinnestHollow = null, bool GetsThinner = false);

/// <summary>
/// Whether the fluids in a part stay apart and get through, and how thick the walls between them are. See "Leaks between fluids" in
/// docs/verification.md for the trials behind each number.
/// </summary>
public static class FluidChecks
{
    /// <summary>
    /// Every round hole at least this wide has points of the voxel grid that share faces all the way through, whichever way it goes:
    /// no place is further than 0.87 voxels from a point.
    /// </summary>
    public const double WidestMissedVoxels = 1.75;

    /// <summary>
    /// A bridge of solid between a hole and a mouth that is at least this thick was always noticed in the trials. A thinner one can have
    /// gaps in it, so that the two are one opening in the exported part.
    /// </summary>
    public const double ThinnestBridgeVoxels = 2;

    /// <summary>Right at the edge of a mouth, voxels leave a wall up to about this much thinner than it is further in. In the trials, it was 2 on average.</summary>
    public const double EdgeVoxels = 3.5;

    /// <summary>
    /// Between two ports that get wider towards the face, the last voxel isn't seen, so there it reads up to this much too thick. For
    /// sides that lie flatter than 45° it can be more.
    /// </summary>
    public const double SlopeVoxels = 1;

    /// <summary>In the trials with walls of 1.5 to 12 voxels, the wall read from 0.11 voxels too thin, between ports, to 0.12 too thick.</summary>
    public const double WallErrorVoxels = 0.15;

    // A dead end this many times as long as its entrance is wide is no accident of the shape. Good parts with a gyroid had pockets of up to
    // 2.4, and those of headers and channels of up to 0.9. The length counts from where the fluid beside it has gone past, so a blind channel reads about 1 width short.
    private const double ClearlyDead = 3;
    private const double MaybeDead = 1.75;

    /// <summary>How long a blocked piece can be, as a multiple of its width, without being seen.</summary>
    public const double LongestMissedWidths = 3.5;

    // Of the narrowest place on the way through. Pockets narrower than this are left between a lattice and a wall that cuts it.
    private const double NarrowPocket = 0.5;

    // Of that place's width cubed. Smaller sealed pockets are left where a wall cuts a lattice too.
    private const double SmallPiece = 0.1;

    private const int MostListed = 5;

    private const string Printed = "This says nothing about printed metal, where walls of about 0.2 mm were often not gas-tight, so test the printed part for leaks.";

    /// <summary>Whether every fluid stays apart from the others and from the outside, and gets from its inlet to its outlet.</summary>
    public static CheckResult SeparateFluids(FluidPaths paths, double voxelSizeMm)
    {
        Limit(voxelSizeMm, nameof(voxelSizeMm));
        var method = $"Search through the empty voxel points of the exported part, built with {Number(voxelSizeMm)} mm voxels, from each fluid to its openings. " +
            "Points that share a face are connected. Where only an edge or a corner is shared, the result is inconclusive.";
        CheckResult Result(Outcome outcome, IReadOnlyList<FluidFinding> about, string explanation) =>
            new("separate_fluids", outcome, [about.Count], "", explanation, method)
            {
                Places = CheckResult.Listed(about.Select(it => new CheckPlace(it.AtMm, Math.Max(it.WidthMm ?? 0, it.LengthMm ?? 0) / 2)), voxelSizeMm),
            };

        if (!paths.Findings.All(IsMeasurable) || !paths.Mouths.All(it => IsPlace(it.AtMm) && double.IsFinite(it.AreaMm2)))
            return new("separate_fluids", Outcome.Inconclusive, [], "", "Where the fluids go could not be measured. Build the part again.", method);
        var judged = paths.Findings.Select(it => (Finding: it, Outcome: Judge(it))).ToList();
        var bad = judged.Where(it => it.Outcome == Outcome.Fail).Select(it => it.Finding).OrderBy(it => it.Trouble).ToList();
        if (bad.Count > 0)
            return Result(Outcome.Fail, bad, List(bad));
        var open = judged.Where(it => it.Outcome == Outcome.Inconclusive).Select(it => it.Finding).OrderBy(it => it.Trouble).ToList();
        if (open.Count > 0)
        {
            // Smaller voxels separate what only touches. They change nothing about what the model marks.
            var isRounding = open.All(it => !it.IsCertain && it.Trouble is FluidTrouble.ReachesFluid or FluidTrouble.ReachesOutside or FluidTrouble.ReachesUnmarked or FluidTrouble.Blocked or FluidTrouble.DeadEnd or FluidTrouble.Closed);
            return Result(Outcome.Inconclusive, open, List(open)) with { FinerVoxelSizeMm = isRounding ? voxelSizeMm / 2 : null };
        }
        if (paths.Mouths.Count == 0)
            return new("separate_fluids", Outcome.Inconclusive, [], "", "No fluid was found in the part. Build it again.", method);

        var pockets = paths.Findings.Count;
        var thinnest = paths.Thinnest is { } wall
            ? $" The thinnest wall is {Rounded(wall.ThicknessMm)} mm, between {Name(wall.First)} and {Name(wall.Second)} at {At(wall.AtMm)}." +
              (paths.ThinnestHollow is { } hollow && hollow.ThicknessMm < wall.ThicknessMm ? $" Beside sealed space near {At(hollow.AtMm)}, only {Rounded(hollow.ThicknessMm)} mm of it are solid." : "")
            : "";
        return Result(Outcome.Pass, [],
            $"No fluid reaches another or the outside, and each one gets from its inlet to its outlet.{thinnest} The openings cover {Mouths(paths.Mouths)}, " +
            $"so check that these are all meant to be open.{(pockets > 0 ? $" {pockets} small {(pockets == 1 ? "pocket" : "pockets")} without a flow {(pockets == 1 ? "was" : "were")} left out." : "")} " +
            $"Not seen: a hole under {Rounded(WidestMissedVoxels * voxelSizeMm)} mm wide, a larger one within {Rounded(ThinnestBridgeVoxels * voxelSizeMm)} mm of the edge of a mouth, " +
            $"and a blocked piece up to {Number(LongestMissedWidths)} times as long as it is wide or that the fluid can go round. {Printed}");
    }

    /// <summary>The thinnest wall between any two fluids.</summary>
    public static CheckResult MinFluidWall(FluidPaths paths, double voxelSizeMm, double minMm)
    {
        Limit(voxelSizeMm, nameof(voxelSizeMm));
        Limit(minMm, nameof(minMm));
        const string check = "min_fluid_wall";
        var method = $"Shortest straight line through the solid between two surfaces that different fluids touch, in the exported part, built with {Number(voxelSizeMm)} mm voxels. " +
            $"Voxels round the edges of a mouth. A wall that is under the limit only within {Rounded(3 * voxelSizeMm)} mm of one is inconclusive, or isn't seen if it is under it by less than {Rounded(EdgeVoxels * voxelSizeMm)} mm.";
        CheckResult Result(Outcome outcome, double[] values, string explanation, Vector3? at = null) => new(check, outcome, values, "mm", explanation, method)
        {
            Places = at is { } place ? CheckResult.Listed([new CheckPlace(place, values.DefaultIfEmpty(0).Max() / 2)], voxelSizeMm) : [],
        };

        // Without a wall there, the thinnest one says nothing.
        var leaks = paths.Findings.Where(it => it.Trouble == FluidTrouble.ReachesFluid).OrderByDescending(it => it.IsCertain).ToList();
        if (leaks.FirstOrDefault() is { } leak)
        {
            return leak.IsCertain
                ? Result(Outcome.Fail, [0], $"There is no wall between {Name(leak.Fluid)} and {Name(leak.Other)} at {At(leak.AtMm)}, where one leaks into the other. Close the hole.", leak.AtMm)
                : Result(Outcome.Inconclusive, [], $"{Name(leak.Fluid)} may leak into {Name(leak.Other)} at {At(leak.AtMm)}, so the wall there can't be measured. Make it thicker, or use smaller voxels.", leak.AtMm) with
                { FinerVoxelSizeMm = voxelSizeMm / 2 };
        }
        if (paths.Findings.FirstOrDefault(it => it.Trouble is FluidTrouble.MeetInFront or FluidTrouble.NoChannel || (it.Trouble == FluidTrouble.ReachesOutside && it.IsCertain)) is { } lost)
            return Result(Outcome.Inconclusive, [], $"{Describe(lost)} Its walls can only be measured once it stays inside.", lost.AtMm);
        if (paths.Findings.FirstOrDefault(it => it.Trouble is FluidTrouble.SecondHole or FluidTrouble.HoleBeside) is { } hole)
            return Result(Outcome.Inconclusive, [], $"{Describe(hole)} If that hole goes through a wall between two fluids, the wall is open there.", hole.AtMm);
        if (new[] { paths.Thinnest, paths.ThinnestAtMouth, paths.ThinnestHollow }.Any(it => it is not null && !(double.IsFinite(it.ThicknessMm) && it.ThicknessMm >= 0 && IsPlace(it.AtMm))))
            return Result(Outcome.Inconclusive, [], "The walls between the fluids could not be measured. Build the part again.");
        if (paths.Thinnest is not { } wall)
        {
            return paths.ThinnestAtMouth is { } only
                ? Result(Outcome.Inconclusive, [only.ThicknessMm], $"{Thinnest(only)} But all the walls between the fluids are this close to a mouth, where voxels round the edge. Use smaller voxels, or longer channels.", only.AtMm)
                : Result(Outcome.Inconclusive, [], "No straight line through solid joins two of the fluids, so there is no wall between them to measure. Use min_wall for the walls around each.");
        }

        var (limit, margin) = ($"the limit of {Number(minMm)} mm", WallErrorVoxels * voxelSizeMm);
        double[] values = [wall.ThicknessMm];
        var found = Thinnest(wall);
        if (wall.ThicknessMm < minMm - margin)
            return Result(Outcome.Fail, values, $"{found} That is under {limit}. Move the channels apart, or make them narrower there.", wall.AtMm);
        if (paths.ThinnestHollow is { } hollow && hollow.ThicknessMm < Math.Min(wall.ThicknessMm, minMm + margin))
        {
            return Result(Outcome.Inconclusive, [hollow.ThicknessMm], $"There may be only {Rounded(hollow.ThicknessMm)} mm of solid between {Name(hollow.First)} and {Name(hollow.Second)}, because of a sealed space near {At(hollow.AtMm)}. " +
                "Fill the space in, or mark it as part of a fluid.", hollow.AtMm);
        }
        if (wall.ThicknessMm < PartChecks.LeastVoxelsAcross * voxelSizeMm * (1 - 1e-6))
        {
            return Result(Outcome.Inconclusive, values, $"{found} That is less than {Number(PartChecks.LeastVoxelsAcross)} voxels, too few to be sure of it. Use smaller voxels.", wall.AtMm) with
            { FinerVoxelSizeMm = Math.Min(voxelSizeMm / 2, Math.Floor(wall.ThicknessMm / PartChecks.LeastVoxelsAcross * 1000 * (1 + 1e-6)) / 1000 is > 0 and var finer ? finer : voxelSizeMm / 2) };
        }
        if (wall.ThicknessMm < minMm + margin)
        {
            // Smaller voxels help only if the wall is really thicker.
            return Result(Outcome.Inconclusive, values, $"{found} That is too close to {limit} to be sure. Make the wall at least {Rounded(margin)} mm thicker than the limit.", wall.AtMm) with
            { FinerVoxelSizeMm = wall.ThicknessMm > minMm + (margin / 3) ? voxelSizeMm / 2 : null };
        }
        // The edge itself counts only if it is thinner than rounding explains, as between two countersunk mouths.
        var least = Math.Min(wall.ThicknessMm, paths.ThinnestAtMouth?.ThicknessMm ?? wall.ThicknessMm);
        var edge = paths.ThinnestAtEdge is { } it && (paths.GetsThinner || it.ThicknessMm + (EdgeVoxels * voxelSizeMm) < Math.Max(least, minMm + margin)) ? it : null;
        var mouth = edge is not null && edge.ThicknessMm < minMm + margin + (SlopeVoxels * voxelSizeMm) ? edge : paths.ThinnestAtMouth;
        if (mouth is not null && (mouth == edge || mouth.ThicknessMm < Math.Min(wall.ThicknessMm, minMm + margin)))
        {
            return Result(Outcome.Inconclusive, [mouth.ThicknessMm], $"Right at a mouth, only about {Rounded(mouth.ThicknessMm)} mm are left between {Name(mouth.First)} and {Name(mouth.Second)}, at {At(mouth.AtMm)}. " +
                $"That is too close to {limit} to be sure, because voxels round the edges there. Further in, the wall is at least {Rounded(wall.ThicknessMm)} mm. Move the mouths apart, or make them narrower.", mouth.AtMm);
        }
        mouth = new[] { edge, mouth }.OfType<FluidWall>().MinBy(it => it.ThicknessMm);
        if (mouth is not null && mouth.ThicknessMm < wall.ThicknessMm)
            found += $" Right at a mouth, about {Rounded(mouth.ThicknessMm)} mm are left.";
        return Result(Outcome.Pass, values, $"{found} {Printed}");

        static string Thinnest(FluidWall it) => $"The thinnest wall is {Rounded(it.ThicknessMm)} mm, between {Name(it.First)} and {Name(it.Second)} at {At(it.AtMm)}.";
    }

    /// <summary>What one finding means for the result. A pass here only says that it is too small to matter.</summary>
    internal static Outcome Judge(FluidFinding it)
    {
        var through = it.ThroughMm ?? 0;
        switch (it.Trouble)
        {
            case FluidTrouble.DeadEnd:
                var share = it.LengthMm!.Value / it.WidthMm!.Value;
                if (it.WidthMm < NarrowPocket * through)
                    return share >= ClearlyDead ? Outcome.Inconclusive : Outcome.Pass;
                return share >= ClearlyDead && it.IsCertain ? Outcome.Fail : share >= MaybeDead ? Outcome.Inconclusive : Outcome.Pass;
            case FluidTrouble.Blocked:
                var size = through * through * through;
                var isLong = it.LengthMm >= ClearlyDead * it.WidthMm;
                return it.IsCertain && (it.VolumeMm3 >= size || (isLong && it.WidthMm >= NarrowPocket * through)) ? Outcome.Fail
                    : isLong || it.VolumeMm3 >= size * SmallPiece ? Outcome.Inconclusive : Outcome.Pass;
            case FluidTrouble.ReachesFluid or FluidTrouble.ReachesOutside or FluidTrouble.Closed:
                return it.IsCertain ? Outcome.Fail : Outcome.Inconclusive;
            default:
                return Outcome.Inconclusive;
        }
    }

    private static string List(IReadOnlyList<FluidFinding> findings)
    {
        var more = findings.Count - MostListed;
        return string.Join(" ", findings.Take(MostListed).Select(Describe)) + (more > 0 ? $" And {more} more like these." : "");
    }

    private static string Describe(FluidFinding it)
    {
        var (fluid, at) = (Name(it.Fluid), At(it.AtMm));
        var wide = it.WidthMm is > 0 and var width ? $" through a hole about {Rounded(width)} mm wide" : "";
        const string corners = "where empty voxel points only meet at an edge or a corner. Use smaller voxels, or a thicker wall.";
        return it.Trouble switch
        {
            FluidTrouble.ReachesFluid when it.IsCertain => $"{fluid} leaks into {Name(it.Other)}{wide} at {at}. Close the hole, or leave a wall of at least 3 voxels between them.",
            FluidTrouble.ReachesFluid => $"{fluid} may leak into {Name(it.Other)} at {at}, {corners}",
            FluidTrouble.ReachesOutside when it.IsCertain =>
                $"{fluid} gets out of the part{wide} at {at}, and not through its openings. Either there is a hole to close, or an opening doesn't cover the whole mouth of its channel, " +
                "or the space given to Fluids.Fill goes on outside the part.",
            FluidTrouble.ReachesOutside => $"{fluid} may leak out of the part at {at}, {corners}",
            FluidTrouble.ReachesUnmarked =>
                $"{fluid} also gets into {Rounded(it.VolumeMm3 ?? 0)} mm³ of space around {at} that the model marks for no fluid. If it belongs to the channel, add it with Fluids.Fill. If not, close the way there.",
            FluidTrouble.Blocked when !it.IsCertain => $"Part of {fluid} around {at} may be cut off from the rest: it is connected only over edges and corners of voxels. Make the way wider, or use smaller voxels.",
            FluidTrouble.Blocked when !(it.ThroughMm > 0) => $"{fluid} can't get from its inlet to its outlet. {Rounded(it.VolumeMm3 ?? 0)} mm³ of it end around {at}. Open the channel there.",
            FluidTrouble.Blocked => $"Part of {fluid} around {at}, {Rounded(it.VolumeMm3 ?? 0)} mm³, is cut off from its inlet or its outlet. Open the channel there, or fill it in.",
            FluidTrouble.DeadEnd =>
                $"Part of {fluid} leads nowhere, around {at}: about {Rounded(it.LengthMm ?? 0)} mm long behind an entrance {Rounded(it.WidthMm ?? 0)} mm wide. It is a blocked channel, or a pocket where nothing flows. " +
                "Open it at the far end, or fill it in.",
            FluidTrouble.Closed when !it.IsCertain => $"The opening {Name(it.Other)} may be closed at {at}: it is open only over edges and corners of voxels. Cut the channel further out, or use smaller voxels.",
            FluidTrouble.Closed => $"The opening {Name(it.Other)} of {fluid} leads nowhere at {at}. Cut the channel all the way out of the part there, and mark the opening across its mouth.",
            FluidTrouble.SecondHole =>
                $"The opening {Name(it.Other)} covers a second hole into the same channel, at {at} and {Rounded(it.AreaMm2 ?? 0)} mm² across, which could be a leak. Close it, or lead both into one mouth.",
            FluidTrouble.HoleBeside =>
                $"Another hole near {at} joins the mouth at {Name(it.Other)}, with a bridge of solid between them. Patina can't tell it from a leak. Close it, or end what stands in the mouth, such as fins, before the face.",
            FluidTrouble.SameMouth => $"The inlet and the outlet of {fluid} are both marked at the mouth at {at}, so nothing shows that it gets through. Mark each at its own mouth.",
            FluidTrouble.MeetInFront =>
                $"{fluid} and {Name(it.Other)} both open into the same recess in front of the part, at {at}, and could mix there. Move their mouths apart, or bring them out to a flat face.",
            _ => $"Nothing that the model marks for {fluid} is empty space inside the part, so there is no channel to follow. Mark the whole channel with Fluids.Fill, and cut it out of the part.",
        };
    }

    private static string Mouths(IReadOnlyList<FluidMouth> mouths) => string.Join(", ", mouths.GroupBy(it => it.Opening).Select(it =>
        it.Count() == 1 ? $"{Rounded(it.First().AreaMm2)} mm² at {it.Key}"
            : $"{it.Count()} holes of {Rounded(it.Min(mouth => mouth.AreaMm2))} to {Rounded(it.Max(mouth => mouth.AreaMm2))} mm² at {it.Key}"));

    private static bool IsMeasurable(FluidFinding it) =>
        IsPlace(it.AtMm) && double.IsFinite((it.WidthMm ?? 0) + (it.LengthMm ?? 0) + (it.AreaMm2 ?? 0) + (it.VolumeMm3 ?? 0) + (it.ThroughMm ?? 0))
        && (it.Trouble != FluidTrouble.DeadEnd || (it.WidthMm > 0 && it.LengthMm is not null)) && (it.Trouble != FluidTrouble.Blocked || (it.VolumeMm3 is not null && it.WidthMm is not null && it.LengthMm is not null));

    private static bool IsPlace(Vector3 it) => float.IsFinite(it.X + it.Y + it.Z);

    // A limit that isn't a number would compare as "not under", and pass everything.
    private static void Limit(double value, string name)
    {
        if (!(double.IsFinite(value) && value > 0))
            throw new ArgumentOutOfRangeException(name, value, "A limit must be a number greater than zero.");
    }

    private static string Name(string? name) => $"\"{name}\"";

    private static string At(Vector3 it) => $"({Rounded(it.X)}, {Rounded(it.Y)}, {Rounded(it.Z)}) mm";

    private static string Rounded(double value) => Math.Abs(value) is > 0 and < 0.01
        ? value > 0 ? "less than 0.01" : "0"
        : value.ToString("#,0.##", CultureInfo.InvariantCulture);

    private static string Number(double value) => value.ToString("0.######", CultureInfo.InvariantCulture);
}
