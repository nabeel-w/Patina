using System.Numerics;
using Patina.Checks;
using Patina.Checks.Materials;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Solver;
using Outcome = Patina.Protocol.Outcome;

namespace Patina.Worker;

/// <summary>
/// Runs each requirement's check on a part. The checks themselves, and what passes, are in Patina.Checks. This decides only
/// which one to run, and never turns a missing or doubtful answer into a pass.
/// </summary>
internal static class RequirementChecks
{
    /// <summary>How many numbers each limit of a check has. Zero means that the check doesn't use that limit.</summary>
    private sealed record Limits(int Min, int Max, bool Either = false, bool Counted = false, bool FlatStrips = false, bool Load = false, bool Region = false);

    private static readonly Dictionary<string, Limits> Built = new()
    {
        ["mass"] = new(1, 1, Either: true),
        ["size"] = new(0, 3),
        ["single_body"] = new(0, 0),
        ["min_wall"] = new(1, 0, Region: true),
        ["min_gap"] = new(1, 0, Region: true),
        ["through_holes"] = new(1, 1, Counted: true),
        ["overhang_angle"] = new(1, 0, FlatStrips: true),
        ["trapped_powder"] = new(0, 0),
        ["safety_factor"] = new(1, 0, Load: true),
        ["max_stress"] = new(0, 1, Load: true, Region: true),
        ["deflection"] = new(0, 1, Load: true, Region: true),
        ["stiffness"] = new(1, 0, Load: true),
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
        return it.Load is not null == limits.Load && Matches(it.Min, limits.Min) && Matches(it.Max, limits.Max)
            && !(limits.Either && it.Min is null && it.Max is null)
            && (limits.Counted ? it.Count >= 1 && (float)it.Min![0] < (float)it.Max![0] : it.Count is null)
            && (limits.FlatStrips ? it.Min![0] <= 90 && IsWidth(it.StripMm) && IsWidth(it.BridgeMm) && it.BridgeMm >= it.StripMm : it.StripMm is null && it.BridgeMm is null);
    }

    // Never filled in here: the core always gives both, so that the result says which widths were used.
    // A bridge is a flat strip too, so allowing less for bridges would say something that the check doesn't do.
    private static bool IsWidth(double? mm) => mm >= 0 && float.IsFinite((float)mm.Value);

    /// <summary>One result for each requirement, in the same order.</summary>
    /// <param name="simulation">For the checks that need one. It does nothing until one asks for a load.</param>
    /// <param name="regionsPath">The regions that the model saved, or null if it marked none.</param>
    public static IReadOnlyList<RequirementResult> Run(IPrintablePart part, PartSize size, Requirements? requirements, Simulation? simulation = null, string? regionsPath = null)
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

        // Simulations go last. They stop when most of the time is used, so the other checks still get theirs. Those of one load
        // follow each other, so that only one has to be kept.
        var marked = new Dictionary<string, MarkedSurface>(); // A wall and a gap often ask for the same one.
        var results = new RequirementResult[requirements.List.Count];
        foreach (var (index, it) in requirements.List.Index().OrderBy(it => it.Item.Load is not null).ThenBy(it => it.Item.Load, StringComparer.Ordinal))
            results[index] = Result(it);
        simulation?.SaveFields();
        return results;

        // Then the part is built again, and that needs the time more. The core doesn't do it if something failed.
        string? FinerFirst()
        {
            var others = results.Where(it => it is not null && it.Requirement.Load is null).ToList();
            return others.Any(it => it.Outcome == Outcome.Fail) ? null : others.FirstOrDefault(it => it.FinerVoxelSizeMm is not null)?.Requirement.Check;
        }

        RequirementResult Result(Requirement it)
        {
            if (!Built.TryGetValue(it.Check, out var limits) || (limits.Load && simulation is null))
                return Unanswered(it, Outcome.NotChecked, $"Patina can't check {it.Check} yet.");
            if (it.Region is not null && !limits.Region)
                return Unanswered(it, Outcome.NotChecked, $"Patina can't check {it.Check} in one region yet. Leave out the region to check the whole part.");
            if (damaged is not null)
                return Unanswered(it, Outcome.Inconclusive, damaged);
            if (it.Check == "mass" && requirements.Material is null)
                return Unanswered(it, Outcome.Inconclusive, "requirements.yaml names no material, so the density isn't known. Add one, such as \"material: alsi10mg-lpbf-as-built\".");
            if (limits.Load && FinerFirst() is { } other)
                return Unanswered(it, Outcome.Inconclusive, $"Not simulated, because {other} needs smaller voxels first.");
            try
            {
                return Answer(it, limits.Load
                    ? Simulated(it, part, simulation!, requirements)
                    : Check(it, part, size, pieces, requirements.Material, Marked(it.Region)));
            }
            catch (PartException error)
            {
                return Unanswered(it, Outcome.Inconclusive, error.Message);
            }
        }

        MarkedSurface? Marked(string? name)
        {
            if (name is null)
                return null;
            if (!marked.TryGetValue(name, out var found))
                marked[name] = found = part.FindMarked(regionsPath ?? throw new PartException($"The model doesn't mark a region called {name}."), name);
            return found;
        }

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
            Places = found.Places.Count == 0 ? null : [.. found.Places.Select(place => new ResultPlace
            {
                AtMm = new Point { X = place.PositionMm.X, Y = place.PositionMm.Y, Z = place.PositionMm.Z },
                RadiusMm = place.RadiusMm,
            })],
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

    private static CheckResult Check(Requirement it, IPrintablePart part, PartSize size, IReadOnlyList<Piece> pieces, string? material, MarkedSurface? marked)
    {
        double voxel = part.VoxelSizeMm;
        var region = marked is null ? null : new CheckedRegion(marked.Name, marked.AreaMm2, marked.ClearAreaMm2);
        return it.Check switch
        {
            "mass" => PartChecks.Mass(size.VolumeMm3, voxel, MaterialList.Starter.Find(material!), it.Min?[0], it.Max?[0]),
            "size" => PartChecks.Size(size.MaxMm - size.MinMm, voxel, new Vector3((float)it.Max![0], (float)it.Max[1], (float)it.Max[2])),
            "single_body" => PartChecks.SingleBody(pieces, voxel),
            "min_wall" => PartChecks.MinWall(limit => Places(part.FindThinWalls(limit, region: marked)), voxel, it.Min![0], region),
            "min_gap" => PartChecks.MinGap(limit => Places(part.FindNarrowGaps(limit, region: marked)), voxel, it.Min![0], region),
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

    private static CheckResult Simulated(Requirement it, IPrintablePart part, Simulation simulation, Requirements requirements)
    {
        if (requirements.Material is null || MaterialList.Starter.Find(requirements.Material) is not { } material)
            return SimulationChecks.NoAnswer(it.Check, "requirements.yaml names no material that Patina knows, so its stiffness isn't known. Add one, such as \"material: ti-6al-4v-lpbf-as-built\".");
        if (material.YoungsModulusMPa is not { } modulus)
            return SimulationChecks.NoAnswer(it.Check, $"{material.Name} has no Young's modulus with a source. Add one to a material file.");
        if (material.PoissonsRatio is not { } ratio)
            return SimulationChecks.NoAnswer(it.Check, $"{material.Name} has no Poisson's ratio with a source, and Patina doesn't guess one. Ask the user whether another material would do.");
        try
        {
            if (simulation.TooFine is { } tooFine)
                return SimulationChecks.NoAnswer(it.Check, tooFine);
            var solved = simulation.Solve(requirements, it.Load!, new ElasticMaterial(modulus, ratio.Value));
            var on = new SimulatedLoad(it.Load!, Rounded(part.VoxelSizeMm), solved.Solver);
            if (it.Check is "safety_factor" or "max_stress")
            {
                var peak = Peak(solved, it.Region is null ? simulation.Surface : simulation.Region(it.Region).Patches, simulation, requirements);
                return it.Check == "safety_factor"
                    ? SimulationChecks.SafetyFactor(on, peak, material, it.Min![0])
                    : SimulationChecks.MaxStress(on, peak, it.Max![0]);
            }
            var region = (it.Check == "stiffness" ? requirements.Loads!.First(load => load.Name == it.Load).Region : it.Region) is { } name
                ? simulation.Region(name)
                : null;
            var moved = Movement(solved.Fine);
            var both = Compare();
            return it.Check == "deflection"
                ? SimulationChecks.Deflection(on, both, it.Max![0])
                : SimulationChecks.Stiffness(on, solved.ForceN, solved.PushesN, both, it.Min![0]);

            TwoSizes Compare()
            {
                if (solved.Coarse is not { } coarse)
                    return new TwoSizes(moved.Mm, null, moved.AtMm, 0, solved.NotCompared);
                try
                {
                    return TwoSizes.Compare(moved.Mm, Movement(coarse).Mm, moved.AtMm, [moved.Mm], [coarse.MovementAt(moved.AtMm) ?? double.NaN]);
                }
                catch (SolverException error)
                {
                    // The region is too small for the larger voxels.
                    return new TwoSizes(moved.Mm, null, moved.AtMm, 0, error.Message);
                }
            }

            LargestMovement Movement(StressReader reader) => region is null ? reader.Movement() : reader.Movement(region);
        }
        catch (SolverException error)
        {
            return SimulationChecks.NoAnswer(it.Check, error.Message);
        }
        catch (OperationCanceledException) when (simulation.Deadline.IsCancellationRequested)
        {
            return SimulationChecks.NoAnswer(it.Check, Simulation.OutOfTime);
        }
    }

    private static PeakStress Peak(SolvedLoad solved, IReadOnlyList<SurfacePatch> patches, Simulation simulation, Requirements requirements)
    {
        return Peak(patches, solved.Fine.Read(patches, simulation.Deadline), solved.Coarse?.Read(patches, simulation.Deadline), solved.NotCompared, simulation.Sharp(requirements));
    }

    /// <param name="fine">The stress on each patch.</param>
    /// <param name="coarse">The same with the larger voxels, or null if they gave no answer.</param>
    internal static PeakStress Peak(IReadOnlyList<SurfacePatch> patches, double[] fine, double[]? coarse, string? notCompared, SharpPlaces places)
    {
        if (StressReader.Peak(patches, fine) is not { } peak)
            return new PeakStress(new TwoSizes(0, 0, default, 0), 1);
        var sharp = places.Find(patches, fine);
        return new PeakStress(
            Compare(), peak.UnreadShare, sharp?.Why == Sharp.Corner ? sharp.Value.AtMm : null, sharp?.Why == Sharp.Support ? sharp.Value.AtMm : null);

        TwoSizes Compare()
        {
            TwoSizes No(string? why) => new(peak.VonMisesMPa, null, peak.AtMm, 0, why);
            if (coarse is null)
                return No(notCompared);
            if (StressReader.Peak(patches, coarse) is not { } rough || rough.UnreadShare > SimulationChecks.MostUnread)
                return No("The part is too thin for them to read its stress everywhere.");
            return TwoSizes.Compare(peak.VonMisesMPa, rough.VonMisesMPa, peak.AtMm, fine, coarse);
        }
    }

    private static Piece Piece(PartPiece it) => new(it.VolumeMm3, it.MinMm, it.MaxMm);

    internal static List<Checks.ThinPlace> Places(IReadOnlyList<Geometry.ThinPlace> places) => [.. places.Select(Place)];

    private static Checks.ThinPlace Place(Geometry.ThinPlace it) => new(
        it.TypicalMm, it.NarrowMm, it.WideMm, it.PositionMm, it.MinMm, it.MaxMm, it.AreaMm2, it.IsParallel)
    {
        Whole = it.Whole is null ? null : Place(it.Whole),
        ClearAreaMm2 = it.ClearAreaMm2,
    };

    // PicoGK keeps the size in single precision, where 0.2 is 0.200000003.
    internal static double Rounded(float voxelSizeMm) => double.Parse(voxelSizeMm.ToString("R", System.Globalization.CultureInfo.InvariantCulture), System.Globalization.CultureInfo.InvariantCulture);
}
