using System.Globalization;
using System.Numerics;

namespace Patina.Checks;

/// <summary>A straight hole with a round wall, blind or not. The same as in Patina.Geometry, which this can't refer to.</summary>
/// <param name="NarrowestMm">The smallest diameter along it.</param>
/// <param name="WidestMm">The largest diameter along it.</param>
/// <param name="CentreMm">Halfway along its axis.</param>
/// <param name="Axis">Its direction, of length 1.</param>
/// <param name="LengthMm">Of the round part.</param>
/// <param name="StraightShare">The share of its length where it is hardly wider than at its narrowest, and not bent. 0 if a pin doesn't fit through.</param>
/// <param name="RoundDegrees">How far round the wall is part of the circle. A teardrop has a gap at its peak.</param>
/// <param name="OffRound">How far the wall is from a circle, as a share of the diameter.</param>
/// <param name="ClearMm">How far a pin could go on past each end, whichever is less, up to the hole's own width.</param>
/// <param name="IsOpenAtSide">Whether its wall is nowhere whole.</param>
/// <param name="IsSealed">Whether it may lie inside a sealed space.</param>
public sealed record RoundHole(
    double NarrowestMm, double WidestMm, Vector3 CentreMm, Vector3 Axis, double LengthMm,
    double StraightShare, double RoundDegrees, double OffRound, double ClearMm, bool IsOpenAtSide,
    bool IsSealed);

/// <summary>
/// Whether a part has the round holes it needs. See "Through holes" in docs/verification.md for the trials behind the numbers.
/// </summary>
public static class HoleChecks
{
    /// <summary>With fewer voxels across the smallest diameter, there is no answer.</summary>
    public const double LeastVoxelsAcross = 8;

    private const double DiameterErrorVoxels = 0.15;

    // In walls too thin to be sure of a hole, the rounded rims can add up to 0.6.
    private const double ShortErrorVoxels = 1;

    // Between slots, which read up to 220° in our trials, and teardrops with sides of up to 63°, which read at least 265°.
    private const double LeastRoundDegrees = 240;

    // Between true holes, up to 0.0067, and octagons, from 0.0112.
    private const double MostOffRound = 0.009;

    // The openings in many lattices are round, but widen towards both ends. Of those at least this long, none was straight
    // for more than 0.67 of its length. A shorter one can look as straight as a drilled hole.
    private const double LeastLengthVoxels = 8;
    private const double LeastStraightShare = 0.85;

    // In walls of 2.5 voxels and less, some holes weren't found at all. In walls of 3 or more, all were.
    private const double HidesHolesVoxels = 4;

    // Past the end of a blind hole there is solid within 1.5 voxels.
    private const double BlindVoxels = 2;
    private const double BlindShare = 0.25;
    private const double OpenShare = 0.95;

    private static readonly double SameDirection = Math.Cos(5 * Math.PI / 180);

    // For the explanation only. Holes this much too small or too large are listed when some are missing.
    private const double LookBelow = 0.7, LookAbove = 1.4;

    private const int MostListed = 8;

    private enum Fit { No, Unsure, Yes }

    private sealed record Judged(RoundHole Hole, Fit Fit, string Why = "", double? FinerVoxelSizeMm = null);

    /// <param name="find">Finds the round holes between two diameters in mm, blind ones included.</param>
    /// <param name="findThinWalls">Finds the walls thinner than a limit in mm. Used only before saying that a hole is missing.</param>
    /// <param name="count">The fewest holes that pass. More are fine.</param>
    public static CheckResult ThroughHoles(
        Func<double, double, IReadOnlyList<RoundHole>> find, Func<double, IReadOnlyList<ThinPlace>> findThinWalls, double voxelSizeMm, int count, double minMm, double maxMm)
    {
        if (!(double.IsFinite(voxelSizeMm) && voxelSizeMm > 0))
            throw new ArgumentOutOfRangeException(nameof(voxelSizeMm), voxelSizeMm, "The voxel size must be a number greater than zero.");
        if (count < 1)
            throw new ArgumentOutOfRangeException(nameof(count), count, "At least one hole must be asked for.");
        if (!(double.IsFinite(minMm) && minMm > 0 && double.IsFinite(maxMm) && maxMm >= minMm))
            throw new ArgumentOutOfRangeException(nameof(minMm), minMm, "The diameters must be greater than zero, the smallest first.");

        var method = $"Circles fitted to the walls of each hole in the exported part, built with {Number(voxelSizeMm)} mm voxels. Only " +
            "straight, round holes that are open at both ends count, and teardrops. Where they are is not checked.";
        CheckResult Result(Outcome outcome, int found, string explanation, double? finer = null) =>
            new("through_holes", outcome, [found], "", explanation, method) { FinerVoxelSizeMm = finer };

        if (minMm < LeastVoxelsAcross * voxelSizeMm * (1 - 1e-6))
        {
            var needed = Math.Floor(minMm / LeastVoxelsAcross * 1000 * (1 + 1e-6)) / 1000 is > 0 and var rounded ? rounded : minMm / LeastVoxelsAcross;
            // Only just small enough would often leave the diameter too close to a limit, and need another build.
            var finer = Math.Min(needed, voxelSizeMm / 2);
            return new CheckResult("through_holes", Outcome.Inconclusive, [], "",
                $"The voxels are too large to measure holes of {Number(minMm)} mm. Use {Number(finer)} mm voxels or smaller.", method)
            { FinerVoxelSizeMm = finer };
        }

        var holes = find(minMm * LookBelow, maxMm * LookAbove);
        if (!holes.All(IsMeasurable))
            return new("through_holes", Outcome.Inconclusive, [], "", "A hole could not be measured. Build the part again.", method);

        var judged = holes.Select(hole => Judge(hole, voxelSizeMm, minMm, maxMm)).ToList();
        var sure = OnePerLine(judged.Where(it => it.Fit == Fit.Yes)).ToList();
        var unsure = judged.Where(it => it.Fit == Fit.Unsure)
            .Concat(judged.Where(it => it.Fit == Fit.Yes).Except(sure)
                .Select(it => it with { Why = "on the same line as another, so the two may be meant as one" }))
            .ToList();
        var wanted = $"{Holes(count)} {(minMm == maxMm ? Number(minMm) : $"{Number(minMm)} to {Number(maxMm)}")} mm wide";

        if (sure.Count >= count)
            return Result(Outcome.Pass, sure.Count, $"The part has {Holes(sure.Count)} of the right size, and needs {count}: {List(sure)}.");

        if (sure.Count + unsure.Count >= count)
        {
            var finer = unsure.Min(it => it.FinerVoxelSizeMm);
            return Result(Outcome.Inconclusive, sure.Count,
                $"The part needs {wanted}. {Counted(sure)} {(unsure.Count == 1 ? "1 more is" : $"{unsure.Count} more are")} not certain: " +
                $"{List(unsure)}. Change {(unsure.Count == 1 ? "it" : "them")} so that the answer is clear" +
                $"{(finer is null ? "" : ", or use smaller voxels")}.", finer);
        }
        if (findThinWalls(HidesHolesVoxels * voxelSizeMm).FirstOrDefault(it => CouldHide(it, minMm)) is { } wall)
        {
            var at = wall.PositionMm;
            return Result(Outcome.Inconclusive, sure.Count,
                $"The part needs {wanted}. {Counted(sure)} The wall at ({Rounded(at.X)}, {Rounded(at.Y)}, {Rounded(at.Z)}) mm is too thin for the " +
                "voxels, so holes in it can be missed. Use smaller voxels, or make it thicker.", voxelSizeMm / 2);
        }
        var others = judged.Where(it => it.Fit == Fit.No).ToList();
        var doubtful = unsure.Count == 0 ? "" : $" Even with {unsure.Count} more that {(unsure.Count == 1 ? "is" : "are")} not certain, there are too few: {List(unsure)}.";
        return Result(Outcome.Fail, sure.Count,
            $"The part needs {wanted}. {Counted(sure)}{doubtful}{(others.Count > 0 ? $" These don't count: {List(others)}." : "")} " +
            "Add the missing holes, or ask the user whether they are still needed.");
    }

    private static Judged Judge(RoundHole hole, double voxelSizeMm, double minMm, double maxMm)
    {
        var error = DiameterErrorVoxels * voxelSizeMm;
        if (hole.ClearMm <= Math.Max(BlindVoxels * voxelSizeMm, BlindShare * hole.NarrowestMm))
            return new(hole, Fit.No, "blocked at one end");
        // An oval hole is wider one way and narrower the other than the circle that fits it best.
        error += 2 * hole.OffRound * hole.NarrowestMm;
        var isShort = hole.LengthMm < LeastLengthVoxels * voxelSizeMm;
        var most = isShort ? Math.Max(error, ShortErrorVoxels * voxelSizeMm) : error;
        if (hole.WidestMm < minMm - most)
            return new(hole, Fit.No, "too narrow");
        if (hole.NarrowestMm > maxMm + most)
            return new(hole, Fit.No, "too wide");
        if (hole.IsOpenAtSide)
            return new(hole, Fit.Unsure, "open at the side");
        if (hole.NarrowestMm < minMm + error || hole.WidestMm > maxMm - error)
            return new(hole, Fit.Unsure, "too close to a limit", voxelSizeMm / 2);
        if (hole.OffRound > MostOffRound || hole.RoundDegrees < LeastRoundDegrees)
            return new(hole, Fit.Unsure, "not quite round", voxelSizeMm / 2);
        if (isShort)
            return new(hole, Fit.Unsure, "in a wall too thin for the voxels", hole.LengthMm / (LeastLengthVoxels + 2));
        if (hole.StraightShare < LeastStraightShare)
            return new(hole, Fit.Unsure, "it isn't straight all the way, like an opening in a lattice");
        if (hole.IsSealed)
            return new(hole, Fit.Unsure, "may lead only to a sealed space");
        return hole.ClearMm < OpenShare * hole.NarrowestMm
            ? new(hole, Fit.Unsure, $"something is {Rounded(hole.ClearMm)} mm from one end")
            : new(hole, Fit.Yes);
    }

    /// <summary>A hole drilled through both sides of a tube is found twice, and may be meant as one.</summary>
    private static List<Judged> OnePerLine(IEnumerable<Judged> holes)
    {
        var kept = new List<Judged>();
        foreach (var it in holes)
        {
            if (!kept.Any(other => IsSameLine(it.Hole, other.Hole)))
                kept.Add(it);
        }
        return kept;
    }

    private static bool IsSameLine(RoundHole a, RoundHole b)
    {
        // The longer one has the more exact direction.
        var (from, to) = a.LengthMm >= b.LengthMm ? (a, b) : (b, a);
        var between = to.CentreMm - from.CentreMm;
        var beside = (between - Vector3.Dot(between, from.Axis) * from.Axis).Length();
        return Math.Abs(Vector3.Dot(a.Axis, b.Axis)) >= SameDirection && beside < Math.Min(a.NarrowestMm, b.NarrowestMm) / 2;
    }

    /// <summary>Whether a hole this wide would fit in a thin wall. Edges and narrow strips are no reason for doubt.</summary>
    private static bool CouldHide(ThinPlace wall, double holeMm)
    {
        var size = wall.MaxMm - wall.MinMm;
        double[] sides = [size.X, size.Y, size.Z];
        return wall.IsParallel && !(sides.Order().ElementAt(1) < holeMm);
    }

    private static bool IsMeasurable(RoundHole hole) =>
        double.IsFinite(hole.NarrowestMm + hole.WidestMm + hole.LengthMm + hole.StraightShare + hole.RoundDegrees + hole.OffRound + hole.ClearMm)
        && float.IsFinite(hole.CentreMm.Length()) && float.IsFinite(hole.Axis.Length()) && hole.NarrowestMm > 0;

    private static string Holes(int count) => count == 1 ? "1 round through hole" : $"{count} round through holes";

    private static string Counted(List<Judged> sure) => sure.Count == 0 ? "None certainly fits." : $"{sure.Count} certainly {(sure.Count == 1 ? "fits" : "fit")}: {List(sure)}.";

    private static string List(IReadOnlyList<Judged> holes)
    {
        var listed = holes.OrderBy(it => it.Hole.CentreMm.X).ThenBy(it => it.Hole.CentreMm.Y).ThenBy(it => it.Hole.CentreMm.Z).Take(MostListed).Select(it =>
        {
            var (hole, at) = (it.Hole, it.Hole.CentreMm);
            return $"{Rounded((hole.NarrowestMm + hole.WidestMm) / 2)} mm at ({Rounded(at.X)}, {Rounded(at.Y)}, {Rounded(at.Z)}) mm" +
                (it.Why == "" ? "" : $", {it.Why}");
        });
        var more = holes.Count - MostListed;
        return $"{string.Join("; ", listed)}{(more > 0 ? $"; and {more} more" : "")}";
    }

    private static string Rounded(double value) => Math.Abs(value) < 0.005 ? "0" : value.ToString("#,0.##", CultureInfo.InvariantCulture);

    private static string Number(double value) => value.ToString("0.######", CultureInfo.InvariantCulture);
}
