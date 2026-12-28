using System.Numerics;
using Patina.Checks;
using Patina.Checks.Materials;
using Patina.Geometry;
using Patina.Protocol;
using Outcome = Patina.Protocol.Outcome;

namespace Patina.Worker;

/// <summary>
/// Runs each requirement's check on a part. The checks themselves, and what passes, are in Patina.Checks. This decides only
/// which one to run, and never turns a missing or doubtful answer into a pass.
/// </summary>
internal static class RequirementChecks
{
    /// <summary>How many numbers each limit of a check has. Zero means that the check doesn't use that limit.</summary>
    private sealed record Limits(int Min, int Max, bool Either = false, bool Counted = false, bool FlatStrips = false);

    private static readonly Dictionary<string, Limits> Built = new()
    {
        ["mass"] = new(1, 1, Either: true),
        ["size"] = new(0, 3),
        ["single_body"] = new(0, 0),
        ["min_wall"] = new(1, 0),
        ["min_gap"] = new(1, 0),
        ["through_holes"] = new(1, 1, Counted: true),
        ["overhang_angle"] = new(1, 0, FlatStrips: true),
        ["trapped_powder"] = new(0, 0),
    };

    /// <summary>
    /// Refuses a limit that its check would ignore, or can't use, before anything is built. The core has already read the
    /// file, so this only happens if the two disagree about what a check needs.
    /// </summary>
    public static void EnsureValid(Requirements? requirements)
    {
        foreach (var it in requirements?.List ?? [])
        {
            if (Built.TryGetValue(it.Check, out var limits) && !Fits(it, limits))
            {
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The requirement \"{it.Check}\" has limits that its check can't use: one is missing, not needed, zero or out of " +
                    "range. Correct it in requirements.yaml and try again.");
            }
        }
    }

    private static bool Fits(Requirement it, Limits limits)
    {
        bool Matches(IReadOnlyList<double>? given, int count) =>
            given is null ? count == 0 || limits.Either : given.Count == count && given.All(value => float.IsFinite((float)value) && (float)value > 0); // Sizes are compared in single precision.
        return it.Load is null && Matches(it.Min, limits.Min) && Matches(it.Max, limits.Max)
            && !(limits.Either && it.Min is null && it.Max is null)
            && (limits.Counted ? it.Count >= 1 && (float)it.Min![0] < (float)it.Max![0] : it.Count is null)
            && (limits.FlatStrips ? it.Min![0] <= 90 && IsWidth(it.StripMm) && IsWidth(it.BridgeMm) && it.BridgeMm >= it.StripMm : it.StripMm is null && it.BridgeMm is null);
    }

    // Never filled in here: the core always gives both, so that the result says which widths were used.
    // A bridge is a flat strip too, so allowing less for bridges would say something that the check doesn't do.
    private static bool IsWidth(double? mm) => mm >= 0 && float.IsFinite((float)mm.Value);

    /// <summary>One result for each requirement, in the same order.</summary>
    public static IReadOnlyList<RequirementResult> Run(IPrintablePart part, PartSize size, Requirements? requirements)
    {
        if (requirements is not { List.Count: > 0 })
            return [];
        // For every part, even when only its mass is asked for. If the surface is inside out, no measurement can be trusted.
        IReadOnlyList<Piece> pieces = [];
        string? damaged = null;
        try
        {
            pieces = [.. part.FindPieces().Select(Piece)];
        }
        catch (PartException error)
        {
            damaged = $"{error.Message} Nothing measured on this part can be trusted. Change the model or its parameters and build again.";
        }

        return [.. requirements.List.Select(it =>
        {
            if (!Built.ContainsKey(it.Check))
                return Unanswered(it, Outcome.NotChecked, $"Patina can't check {it.Check} yet.");
            if (it.Region is not null)
                return Unanswered(it, Outcome.NotChecked, $"Patina can't check {it.Check} in one region yet. Leave out the region to check the whole part.");
            if (damaged is not null)
                return Unanswered(it, Outcome.Inconclusive, damaged);
            if (it.Check == "mass" && requirements.Material is null)
                return Unanswered(it, Outcome.Inconclusive, "requirements.yaml names no material, so the density isn't known. Add one, such as \"material: alsi10mg-lpbf-as-built\".");
            try
            {
                return Answer(it, Check(it, part, size, pieces, requirements.Material));
            }
            catch (PartException error)
            {
                return Unanswered(it, Outcome.Inconclusive, error.Message);
            }
        })];

        RequirementResult Answer(Requirement it, CheckResult found) => new()
        {
            Requirement = it,
            Outcome = found.Outcome switch
            {
                Checks.Outcome.Pass => Outcome.Pass,
                Checks.Outcome.Fail => Outcome.Fail,
                _ => Outcome.Inconclusive,
            },
            Values = found.Values,
            Unit = found.Unit,
            Explanation = found.Explanation,
            Method = found.Method,
            FinerVoxelSizeMm = found.FinerVoxelSizeMm is { } finer ? Rounded((float)finer) : null,
            VoxelSizeMm = Rounded(part.VoxelSizeMm),
        };

        RequirementResult Unanswered(Requirement it, Outcome outcome, string why) => new()
        {
            Requirement = it,
            Outcome = outcome,
            Values = [],
            Unit = "",
            Explanation = why,
            Method = "",
            VoxelSizeMm = Rounded(part.VoxelSizeMm),
        };
    }

    private static CheckResult Check(Requirement it, IPrintablePart part, PartSize size, IReadOnlyList<Piece> pieces, string? material)
    {
        double voxel = part.VoxelSizeMm;
        return it.Check switch
        {
            "mass" => PartChecks.Mass(size.VolumeMm3, voxel, MaterialList.Starter.Find(material!), it.Min?[0], it.Max?[0]),
            "size" => PartChecks.Size(size.MaxMm - size.MinMm, voxel, new Vector3((float)it.Max![0], (float)it.Max[1], (float)it.Max[2])),
            "single_body" => PartChecks.SingleBody(pieces, voxel),
            "min_wall" => PartChecks.MinWall(limit => Places(part.FindThinWalls(limit)), voxel, it.Min![0]),
            "min_gap" => PartChecks.MinGap(limit => Places(part.FindNarrowGaps(limit)), voxel, it.Min![0]),
            "through_holes" => HoleChecks.ThroughHoles(
                (from, to) => [.. part.FindRoundHoles(from, to).Select(hole => new Checks.RoundHole(
                    hole.NarrowestMm, hole.WidestMm, hole.CentreMm, hole.Axis, hole.LengthMm, hole.StraightShare, hole.RoundDegrees, hole.OffRound,
                    hole.ClearMm, hole.IsOpenAtSide, hole.IsSealed))],
                limit => Places(part.FindThinWalls(limit)), voxel, it.Count!.Value, it.Min![0], it.Max![0]),
            // The part is built upwards along z. requirements.yaml has no other direction yet.
            "overhang_angle" => PartChecks.OverhangAngle(
                (limit, bridge) => [.. part.FindOverhangs(limit, Vector3.UnitZ, bridge).Select(found => new Checks.Overhang(
                    found.AngleDegrees, found.WidthMm, found.ReachMm, found.UnbridgedMm, found.PositionMm))],
                voxel, it.Min![0], it.StripMm!.Value, it.BridgeMm!.Value),
            "trapped_powder" => PartChecks.TrappedPowder([.. part.FindSealedVoids().Select(Piece)], voxel),
            _ => throw new InvalidOperationException($"{it.Check} is listed as built, but nothing runs it."),
        };
    }

    private static Piece Piece(PartPiece it) => new(it.VolumeMm3, it.MinMm, it.MaxMm);

    private static List<Checks.ThinPlace> Places(IReadOnlyList<Geometry.ThinPlace> places) => [.. places.Select(it => new Checks.ThinPlace(
        it.TypicalMm, it.NarrowMm, it.WideMm, it.PositionMm, it.MinMm, it.MaxMm, it.AreaMm2, it.IsParallel))];

    // PicoGK keeps the size in single precision, where 0.2 is 0.200000003.
    private static double Rounded(float voxelSizeMm) => double.Parse(voxelSizeMm.ToString("R", System.Globalization.CultureInfo.InvariantCulture), System.Globalization.CultureInfo.InvariantCulture);
}
