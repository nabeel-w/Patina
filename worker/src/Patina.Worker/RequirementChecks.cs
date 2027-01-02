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
    /// <param name="Fluids">The fewest that the file has to list, for a check that follows them through the part.</param>
    /// <param name="Between">Whether it measures from one region to another, along an axis.</param>
    /// <param name="Repeated">Whether it is about a load that comes and goes, so that it needs to know how, and the fatigue strength.</param>
    /// <param name="Shakes">Whether it is about how the held part shakes, so that it needs supports and no load.</param>
    private sealed record Limits(int Min, int Max, bool Either = false, bool Counted = false, bool FlatStrips = false, bool Load = false, bool Region = false, bool Heat = false, bool Flow = false, bool Fluid = false, int Fluids = 0, bool Between = false, bool Repeated = false, bool Shakes = false)
    {
        public bool Simulated => Load || Heat || Shakes;
    }

    // Following the fluids of a part with 22 million empty points took 45 s on 4 cores. Longer, and other checks may not get their turn.
    private static readonly TimeSpan MostTimeForFluids = TimeSpan.FromSeconds(60), MostTimeToMeasure = PicoGKPart.MostTimeToMeasure;

    // The coldest a temperature limit could be, in °C.
    private const double AbsoluteZeroCelsius = -273.15;

    private static readonly Dictionary<string, Limits> Built = new()
    {
        ["mass"] = new(1, 1, Either: true),
        ["size"] = new(0, 3),
        ["single_body"] = new(0, 0),
        ["min_wall"] = new(1, 0, Region: true),
        ["min_gap"] = new(1, 0, Region: true),
        ["through_holes"] = new(1, 1, Counted: true),
        ["distance"] = new(1, 1, Either: true, Region: true, Between: true),
        ["overhang_angle"] = new(1, 0, FlatStrips: true),
        ["trapped_powder"] = new(0, 0),
        ["separate_fluids"] = new(0, 0, Fluids: 1),
        ["min_fluid_wall"] = new(1, 0, Fluids: 2),
        ["safety_factor"] = new(1, 0, Load: true),
        ["max_stress"] = new(0, 1, Load: true, Region: true),
        ["deflection"] = new(0, 1, Load: true, Region: true),
        ["stiffness"] = new(1, 0, Load: true),
        ["buckling_factor"] = new(1, 0, Load: true),
        ["fatigue_factor"] = new(1, 0, Load: true, Repeated: true),
        ["min_frequency"] = new(1, 0, Shakes: true),
        ["max_temperature"] = new(0, 1, Region: true, Heat: true),
        ["pressure_drop"] = new(0, 1, Flow: true, Fluid: true),
        ["heat_transfer"] = new(1, 0, Flow: true),
    };

    private static bool IsSimulated(Requirement it) => Built.TryGetValue(it.Check, out var limits) && limits.Simulated;

    /// <summary>
    /// Refuses a limit that its check would ignore, or can't use, before anything is built. The core has already read the
    /// file, so this only happens if the two disagree about what a check needs.
    /// </summary>
    public static void EnsureValid(Requirements? requirements)
    {
        foreach (var it in requirements?.Heat ?? [])
        {
            var given = new[] { it.Celsius is not null, it.Watts is not null, it.Convection is not null }.Count(isSet => isSet);
            var usable = given == 1 && (it.Celsius is not { } celsius || IsTemperature(celsius))
                && (it.Watts is not { } watts || (double.IsFinite(watts) && watts != 0))
                && (it.Convection is not { } convection || (double.IsFinite(convection.WattsPerM2K) && convection.WattsPerM2K > 0 && IsTemperature(convection.FluidCelsius)));
            if (!usable)
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The heat on the region \"{it.Region}\" can't be used: it needs exactly one of a temperature above absolute zero, a heat " +
                    "flow that isn't zero, and convection with a coefficient over zero. Correct it in requirements.yaml and try again.");
        }
        foreach (var it in requirements?.Loads ?? [])
        {
            if (it.StressFreeCelsius is { } stressFree && (!IsTemperature(stressFree) || requirements!.Heat is not { Count: > 0 }))
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The load \"{it.Name}\" can't be used: with a temperature at which the part has no stress, that has to be above absolute zero, and " +
                    "the file needs a heat list. Correct it in requirements.yaml and try again.");
        }
        foreach (var it in requirements?.Locks ?? [])
        {
            if (!RegionLocks.IsUsable(it))
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The limits on the region \"{it.Region}\" can't be used: they need an area over zero, and a box whose first corner is " +
                    "the lowest. Correct them in requirements.yaml and try again.");
        }
        var carries = requirements?.Carries ?? [];
        if (carries.DistinctBy(it => it.Region).Count() != carries.Count
            || carries.Any(it => !(it.Kg > 0) || !double.IsFinite(it.Kg + it.OffsetMm.X + it.OffsetMm.Y + it.OffsetMm.Z)))
            throw new BuildException(FailureKind.InvalidParameter,
                "What the part carries can't be used: each region carries one thing, with a mass over zero and the place of its middle. Correct it in requirements.yaml and try again.");
        if (requirements?.BuildDirection is not null && Up(requirements) is null)
            throw new BuildException(FailureKind.InvalidParameter,
                "The build direction can't be used: it needs three numbers that aren't all zero. Correct it in requirements.yaml and try again.");
        var fluids = requirements?.Fluids ?? [];
        var openings = fluids.SelectMany(it => new[] { it.Inlet, it.Outlet }).ToList();
        if (fluids.DistinctBy(it => it.Name).Count() != fluids.Count || openings.Distinct().Count() != openings.Count)
            throw new BuildException(FailureKind.InvalidParameter,
                "The fluids can't be used: each needs a name of its own, and an inlet and an outlet that nothing else uses. Correct them in requirements.yaml and try again.");
        foreach (var it in fluids.Where(it => !FlowingFluids.IsUsable(it)))
            throw new BuildException(FailureKind.InvalidParameter,
                $"What flows through \"{it.Name}\" can't be used: it needs water or its own properties, one flow over zero, and a temperature at the " +
                "inlet that the properties are known for. Correct it in requirements.yaml and try again.");
        foreach (var it in requirements?.List ?? [])
        {
            if (!Built.TryGetValue(it.Check, out var limits))
                continue;
            if (!Fits(it, limits))
            {
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The requirement \"{it.Check}\" has limits that its check can't use: one is missing, not needed, zero or out of " +
                    "range. Correct it in requirements.yaml and try again.");
            }
            if (it.Check == "stiffness" && CountsHeat(it, requirements!))
            {
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The requirement \"stiffness\" can't use the load \"{it.Load}\", because the part also moves when it gets warmer, without a force. " +
                    "Use deflection, or a load without a temperature. Correct it in requirements.yaml and try again.");
            }
            if (it.Check is "buckling_factor" or "fatigue_factor" && CountsHeat(it, requirements!))
            {
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The requirement \"{it.Check}\" can't use the load \"{it.Load}\", because it can't take the part's temperatures into account yet. " +
                    "Use a load without a temperature. Correct it in requirements.yaml and try again.");
            }
            if (limits.Shakes && requirements!.Supports is not { Count: > 0 })
            {
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The requirement \"{it.Check}\" needs to know what holds the part. Add supports to requirements.yaml and try again.");
            }
            if (limits.Repeated && !(requirements!.Fatigue is { StrengthMpa: > 0 and < double.PositiveInfinity, Cycles: >= 1 }))
            {
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The requirement \"{it.Check}\" needs a fatigue strength over zero, with its source. Correct it in requirements.yaml and try again.");
            }
            if (fluids.Count < limits.Fluids)
            {
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The requirement \"{it.Check}\" needs {(limits.Fluids == 1 ? "a fluid" : "two fluids")} under \"fluids\", with an inlet and an outlet. Correct it in requirements.yaml and try again.");
            }
            if (limits.Flow && !HasFlows(it, fluids))
            {
                throw new BuildException(FailureKind.InvalidParameter,
                    $"The requirement \"{it.Check}\" needs {(limits.Fluid ? "a fluid that the file lists" : "exactly two fluids, at different temperatures")}, with " +
                    "what it is, its flow and its temperature at the inlet. Correct it in requirements.yaml and try again.");
            }
        }
    }

    /// <summary>Whether the load of a requirement counts what the part's temperatures do.</summary>
    private static bool CountsHeat(Requirement it, Requirements requirements) =>
        it.Load is not null && (requirements.Loads ?? []).Any(load => load.Name == it.Load && load.StressFreeCelsius is not null);

    private static bool Fits(Requirement it, Limits limits)
    {
        // A temperature can be below zero, but not below absolute zero.
        bool Usable(double value) => float.IsFinite((float)value) && (limits.Heat ? value > AbsoluteZeroCelsius : (float)value > 0); // Sizes are compared in single precision.
        bool Matches(IReadOnlyList<double>? given, int count) =>
            given is null ? count == 0 || limits.Either : given.Count == count && given.All(Usable);
        return it.Load is not null == limits.Load && it.Repeats is not null == limits.Repeated && it.Fluid is not null == limits.Fluid && Matches(it.Min, limits.Min) && Matches(it.Max, limits.Max)
            && !(limits.Either && it.Min is null && it.Max is null)
            && (limits.Counted ? it.Count >= 1 && (float)it.Min![0] < (float)it.Max![0] : it.Count is null)
            && (limits.Between
                ? it is { Region: { } region, From: { } from, Along: not null } && region != from && !(it.Min is not null && it.Max is not null && (float)it.Min[0] >= (float)it.Max[0])
                : it.From is null && it.Along is null)
            && (limits.FlatStrips ? it.Min![0] <= 90 && IsWidth(it.StripMm) && IsWidth(it.BridgeMm) && it.BridgeMm >= it.StripMm : it.StripMm is null && it.BridgeMm is null);
    }

    /// <summary>Whether the file says what flows, for a check of one fluid, or of the heat between two.</summary>
    private static bool HasFlows(Requirement it, IReadOnlyList<Fluid> fluids) => it.Fluid is { } name
        ? fluids.Any(fluid => fluid.Name == name && FlowingFluids.IsComplete(fluid))
        : fluids.Count == 2 && fluids.All(FlowingFluids.IsComplete) && Math.Abs(fluids[0].InletCelsius!.Value - fluids[1].InletCelsius!.Value) > 1e-9; // 60 degC and 140 degF are the same.

    private static bool IsTemperature(double celsius) => double.IsFinite(celsius) && celsius > AbsoluteZeroCelsius;

    // Never filled in here: the core always gives both, so that the result says which widths were used.
    // A bridge is a flat strip too, so allowing less for bridges would say something that the check doesn't do.
    private static bool IsWidth(double? mm) => mm >= 0 && float.IsFinite((float)mm.Value);

    /// <summary>
    /// The order to check them in, with the place of each in the list. Simulations go last. They stop when most of the time is used, so the other
    /// checks still get theirs. Those of one load follow each other, so that only one has to be kept, and the heat goes after the loads that don't
    /// need it, so that those have the memory to themselves. Buckling comes after everything else, because it takes by far the longest and can't
    /// pass yet: it must never take the time of a check that can.
    /// </summary>
    internal static IEnumerable<(int Index, Requirement Item)> InOrder(Requirements requirements) => requirements.List.Index()
        .OrderBy(it => IsSimulated(it.Item)).ThenBy(it => it.Item.Check == "buckling_factor").ThenBy(it => Built.GetValueOrDefault(it.Item.Check)?.Shakes != true)
        .ThenBy(it => it.Item.Load is null).ThenBy(it => CountsHeat(it.Item, requirements)).ThenBy(it => it.Item.Load, StringComparer.Ordinal);

    /// <summary>One result for each requirement, in the same order.</summary>
    /// <param name="simulation">For the checks that need one. It does nothing until one asks for a load.</param>
    /// <param name="regionsPath">The regions that the model saved, or null if it marked none.</param>
    /// <param name="fluidsPath">The same for its fluids.</param>
    /// <param name="regions">The same regions, measured. A region with limits that isn't among them doesn't keep to them.</param>
    /// <param name="alwaysSimulate">Even if another check needs smaller voxels, because the part won't be built again.</param>
    public static IReadOnlyList<RequirementResult> Run(
        IPrintablePart part, PartSize size, Requirements? requirements, Simulation? simulation = null, string? regionsPath = null, IReadOnlyList<PartRegion>? regions = null,
        string? fluidsPath = null, bool alwaysSimulate = false)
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

        var marked = new Dictionary<string, MarkedSurface>(); // A wall and a gap often ask for the same one.
        (Geometry.FluidPaths? Found, string? Problem, bool RanOut)? paths = null; // All checks of fluids ask for the same.
        FlowingFluids.WallCuts? cuts = null;
        var results = new RequirementResult[requirements.List.Count];
        foreach (var (index, it) in InOrder(requirements))
            results[index] = Result(it);
        simulation?.SaveFields();
        SolveLattices();
        return results;

        // Last of all, because it takes long and can't pass, so it must never take the time of a check that can. Until here these have the rough guide.
        void SolveLattices()
        {
            if (paths?.Found is not { } found)
                return;
            // A build with smaller voxels needs the time more, and solves the flow itself.
            var other = alwaysSimulate ? null : FinerFirst();
            var flows = new LatticeFlows(() => simulation?.BytesLeft(), simulation?.Deadline ?? default);
            var waits = $"because {other} needs smaller voxels first, so this is the formula for a pipe.";
            // The heat needs the flow with the smaller voxels, so it comes after every fluid has had the larger ones.
            foreach (var alsoFine in new[] { false, true })
                foreach (var (index, it) in requirements.List.Index().Where(it => FlowingFluids.IsLattice(it.Item, found) && results[it.Index].Values.Count > 0))
                {
                    results[index] = Answer(it, FlowingFluids.Check(
                        it, requirements, found, cuts!, part.VoxelSizeMm,
                        lattice => other is null ? flows.Solve(lattice, alsoFine) : (null, $"The flow wasn't simulated, {waits}"),
                        lattice => other is not null ? (null, $"The heat wasn't simulated, {waits}") : alsoFine ? flows.Heat(lattice) : FlowFirst(lattice)));
                }

            // So that every fluid has the flow with the larger voxels before any has its heat. The second round gives the answer.
            (SimulatedFilm?, string?) FlowFirst(FlowingFluids.FlowInLattice lattice)
            {
                flows.Solve(lattice, alsoFine: false);
                return (null, null);
            }
        }

        // Then the part is built again, and that needs the time more. The core doesn't do it if something failed.
        string? FinerFirst()
        {
            var others = results.Where(it => it is not null && !IsSimulated(it.Requirement)).ToList();
            return others.Any(it => it.Outcome == Outcome.Fail) ? null : others.FirstOrDefault(it => it.FinerVoxelSizeMm is not null)?.Requirement.Check;
        }

        RequirementResult Result(Requirement it)
        {
            if (!Built.TryGetValue(it.Check, out var limits) || (limits.Simulated && simulation is null))
                return Unanswered(it, Outcome.NotChecked, $"Patina can't check {it.Check} yet.");
            if (it.Region is not null && !limits.Region)
                return Unanswered(it, Outcome.NotChecked, $"Patina can't check {it.Check} in one region yet. Leave out the region to check the whole part.");
            if (damaged is not null)
                return Unanswered(it, Outcome.Inconclusive, damaged);
            if (it.Check == "mass" && requirements.Material is null)
                return Unanswered(it, Outcome.Inconclusive, "requirements.yaml names no material, so the density isn't known. Add one, such as \"material: alsi10mg-lpbf-as-built\".");
            if (limits.Flow || limits.Fluids > 0)
            {
                // Measuring the channels takes longer, so only when something needs them.
                if (paths is null)
                {
                    paths = Follow(part, requirements.Fluids ?? [], fluidsPath, requirements.List.Any(other => Built.GetValueOrDefault(other.Check)?.Flow == true), simulation?.Deadline ?? default);
                    cuts = new FlowingFluids.WallCuts(paths.Value.Found?.Contact, simulation?.Deadline ?? default);
                }
                return paths.Value.Found is { } found
                    ? Answer(it, limits.Flow ? FlowingFluids.Check(it, requirements, found, cuts!, part.VoxelSizeMm) : it.Check == "separate_fluids" ? FluidChecks.SeparateFluids(Paths(found), part.VoxelSizeMm) : FluidChecks.MinFluidWall(Paths(found), part.VoxelSizeMm, it.Min![0]))
                    : Unanswered(it, Outcome.Inconclusive, paths.Value.Problem!) with { RanOut = paths.Value.RanOut ? true : null };
            }
            if (limits.Simulated && !alwaysSimulate && FinerFirst() is { } other)
                return Unanswered(it, Outcome.Inconclusive, $"Not simulated, because {other} needs smaller voxels first.");
            try
            {
                // Before anything is measured, because a load that acts on another place is another question.
                if (RegionLocks.Problem(it, requirements, limits.Heat, limits.Shakes, regions ?? [], name => simulation?.WholeAreaMm2(name), part.VoxelSizeMm) is { } moved)
                    return Unanswered(it, Outcome.Inconclusive, moved);
                return Answer(it, limits.Heat
                    ? SimulatedHeat(it, part, simulation!, requirements)
                    : limits.Shakes
                    ? Shaken(it, part, simulation!, requirements)
                    : limits.Load
                    ? Simulated(it, part, size, simulation!, requirements)
                    : limits.Between
                    ? PartChecks.Distance(Placed(it.Region!), Placed(it.From!), (int)it.Along!.Value, part.VoxelSizeMm, it.Min?[0], it.Max?[0])
                    : Check(it, part, size, pieces, requirements, Marked(it.Region)));
            }
            catch (PartException error)
            {
                return Unanswered(it, Outcome.Inconclusive, error.Message);
            }
        }

        MarkedPlace Placed(string name) => (regions ?? []).FirstOrDefault(it => it.Name == name) is { MiddleMm: { } middle } found
            ? new(name, found.AreaMm2, middle)
            : throw new PartException($"The model doesn't mark the region \"{name}\" on the part's surface.");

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
            // What the number comes from, which may be larger than what the part was built with.
            VoxelSizeMm = Rounded(!IsSimulated(it) ? part.VoxelSizeMm : Built[it.Check].Shakes ? simulation!.ShakingVoxelSizeMm : simulation!.VoxelSizeMm),
            DependsOnVoxels = found.DependsOnVoxels ? true : null,
            RanOut = found.RanOut ? true : null,
            Because = found.Because switch
            {
                Checks.OpenBecause.Close => Protocol.OpenBecause.Close,
                Checks.OpenBecause.Bends => Protocol.OpenBecause.Bends,
                Checks.OpenBecause.Undecided => Protocol.OpenBecause.Undecided,
                _ => null,
            },
            Widen = found.Widen.Count == 0 ? null : found.Widen,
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

    /// <summary>Where the fluids go, or why nobody knows.</summary>
    private static (Geometry.FluidPaths? Found, string? Problem, bool RanOut) Follow(IPart part, IReadOnlyList<Fluid> fluids, string? fluidsPath, bool sizes, CancellationToken deadline)
    {
        // The build stops before this if the model doesn't mark the fluids of the file.
        if (fluidsPath is null || part is not IFluidPart followed)
            return (null, "The model marks no fluids, so there is nothing to follow. Mark them with Fluids.Fill and Fluids.Open.", false);
        using var time = CancellationTokenSource.CreateLinkedTokenSource(deadline);
        // Measuring stops by itself, so the leaks always have the same time. Each fluid's channels and the repeat of its lattice have a time each.
        time.CancelAfter(MostTimeForFluids + (sizes ? ((2 * fluids.Count) + 2) * MostTimeToMeasure : TimeSpan.Zero));
        try
        {
            return (followed.FindFluidPaths(fluidsPath, [.. fluids.Select(it => new FluidPath(it.Name, it.Inlet, it.Outlet))], time.Token, sizes), null, false);
        }
        catch (PartException error)
        {
            return (null, error.Message, false);
        }
        catch (OperationCanceledException) when (time.IsCancellationRequested)
        {
            return (null, "Following the fluids took too long, so nothing is known about where they go. Use a larger voxel size, or give the build more time.", true);
        }
    }

    internal static Checks.FluidPaths Paths(Geometry.FluidPaths it) => new(
        [.. it.Findings.Select(found => new Checks.FluidFinding(
            Enum.Parse<Checks.FluidTrouble>(found.Trouble.ToString()), found.Fluid, found.Other, found.IsCertain, found.AtMm, found.WidthMm, found.LengthMm, found.AreaMm2, found.VolumeMm3, found.ThroughMm))],
        [.. it.Mouths.Select(mouth => new Checks.FluidMouth(mouth.Opening, mouth.AreaMm2, mouth.AtMm))],
        Wall(it.Thinnest), Wall(it.ThinnestAtMouth), Wall(it.ThinnestAtEdge), Wall(it.ThinnestHollow), it.GetsThinner);

    private static Checks.FluidWall? Wall(Geometry.FluidWall? it) => it is null ? null : new(it.First, it.Second, it.ThicknessMm, it.AtMm);

    /// <summary>Which way is up when the part is printed, with length 1: z if requirements.yaml doesn't say. Null if it can't be used.</summary>
    internal static Vector3? Up(Requirements? requirements)
    {
        if (requirements?.BuildDirection is not { } it)
            return Vector3.UnitZ;
        var length = Math.Sqrt((it.X * it.X) + (it.Y * it.Y) + (it.Z * it.Z));
        return double.IsFinite(length) && length > 0
            ? Vector3.Normalize(new((float)(it.X / length), (float)(it.Y / length), (float)(it.Z / length)))
            : null;
    }

    private static CheckResult Check(Requirement it, IPrintablePart part, PartSize size, IReadOnlyList<Piece> pieces, Requirements requirements, MarkedSurface? marked)
    {
        double voxel = part.VoxelSizeMm;
        var region = marked is null ? null : new CheckedRegion(marked.Name, marked.AreaMm2, marked.ClearAreaMm2);
        return it.Check switch
        {
            "mass" => PartChecks.Mass(size.VolumeMm3, voxel, MaterialList.Starter.Find(requirements.Material!), it.Min?[0], it.Max?[0]),
            "size" => PartChecks.Size(size.MaxMm - size.MinMm, voxel, new Vector3((float)it.Max![0], (float)it.Max[1], (float)it.Max[2])),
            "single_body" => PartChecks.SingleBody(pieces, voxel),
            "min_wall" => PartChecks.MinWall(limit => Places(part.FindThinWalls(limit, region: marked)), voxel, it.Min![0], region),
            "min_gap" => PartChecks.MinGap(limit => Places(part.FindNarrowGaps(limit, region: marked)), voxel, it.Min![0], region),
            "through_holes" => HoleChecks.ThroughHoles(
                (from, to) => [.. part.FindRoundHoles(from, to).Select(hole => new Checks.RoundHole(
                    hole.NarrowestMm, hole.WidestMm, hole.CentreMm, hole.Axis, hole.LengthMm, hole.StraightShare, hole.RoundDegrees, hole.OffRound,
                    hole.ClearMm, hole.IsOpenAtSide, hole.IsSealed))],
                limit => Places(part.FindThinWalls(limit)), voxel, it.Count!.Value, it.Min![0], it.Max![0]),
            "overhang_angle" => PartChecks.OverhangAngle(
                (limit, bridge) => [.. part.FindOverhangs(limit, Up(requirements)!.Value, bridge).Select(found => new Checks.Overhang(
                    found.AngleDegrees, found.WidthMm, found.ReachMm, found.UnbridgedMm, found.PositionMm) { SizeMm = found.SizeMm })],
                voxel, it.Min![0], it.StripMm!.Value, it.BridgeMm!.Value, requirements.BuildDirection is null ? null : Up(requirements)),
            "trapped_powder" => PartChecks.TrappedPowder([.. part.FindSealedVoids().Select(Piece)], voxel),
            _ => throw new InvalidOperationException($"{it.Check} is listed as built, but nothing runs it."),
        };
    }

    /// <summary>What the stress solver needs to know about a material, or which value has no source. Patina never guesses one.</summary>
    internal static (ElasticMaterial? Known, string? Problem) Elastic(Material material) => (material.YoungsModulusMPa, material.PoissonsRatio) switch
    {
        (null, _) => (null, $"{material.Name} has no Young's modulus with a source. Add one to a material file."),
        (_, null) => (null, $"{material.Name} has no Poisson's ratio with a source, and Patina doesn't guess one. Ask the user whether another material would do."),
        ({ } modulus, { } ratio) => (new(modulus, ratio.Value), null),
    };

    private static CheckResult Simulated(Requirement it, IPrintablePart part, PartSize size, Simulation simulation, Requirements requirements)
    {
        if (requirements.Material is null || MaterialList.Starter.Find(requirements.Material) is not { } material)
            return SimulationChecks.NoAnswer(it.Check, "requirements.yaml names no material that Patina knows, so its stiffness isn't known. Add one, such as \"material: ti-6al-4v-lpbf-as-built\".");
        if (Elastic(material) is not ({ } elastic, _))
            return SimulationChecks.NoAnswer(it.Check, Elastic(material).Problem!);
        WarmedMaterial? warmed = null;
        if (CountsHeat(it, requirements))
        {
            if (material.ThermalExpansionPerK is not { } expansion)
                return SimulationChecks.NoAnswer(it.Check, $"{material.Name} has no thermal expansion with a source, and Patina doesn't guess one. So the stress from temperature isn't known. Ask the user whether another material would do.");
            if (material.ThermalConductivityWPerMmK is not { } perMm)
                return SimulationChecks.NoAnswer(it.Check, $"{material.Name} has no thermal conductivity with a source, and Patina doesn't guess one. So the part's temperatures aren't known. Ask the user whether another material would do.");
            warmed = new(material.Name, perMm * 1000, expansion, material.ThermalExpansion!);
        }
        try
        {
            if (simulation.TooFine is { } tooFine)
                return SimulationChecks.NoAnswer(it.Check, tooFine);
            var solved = simulation.Solve(requirements, it.Load!, elastic, warmed);
            var on = new SimulatedLoad(it.Load!, Rounded(simulation.VoxelSizeMm), solved.Solver) { Warmth = solved.Warmth, Material = material };
            var sides = size.MaxMm - size.MinMm;
            if (it.Check == "buckling_factor")
            {
                var buckled = simulation.SolveBuckling(requirements, it.Load!, elastic);
                return SimulationChecks.Buckling(on with { Solver = $"{solved.Solver}, {buckled.Solver}" }, buckled.Found, ThinWalls(part, simulation, simulation.VoxelSizeMm, SimulationChecks.LeastVoxelsToBuckle),
                    solved.Fine.Movement().Mm, Math.Max(sides.X, Math.Max(sides.Y, sides.Z)), it.Min![0]);
            }
            if (it.Check == "fatigue_factor")
            {
                var fatigue = requirements.Fatigue!;
                return SimulationChecks.Fatigue(on, Peak(solved, simulation.Surface, simulation, requirements), material, it.Repeats == Repeats.Reversed, fatigue.StrengthMpa,
                    string.Create(System.Globalization.CultureInfo.InvariantCulture, $"for {fatigue.Cycles:#,0} times, from requirements.yaml: {fatigue.Source}"), it.Min![0]);
            }
            var highest = simulation.HighestStress(solved);
            var whole = new WholePart(
                highest?.VonMisesMPa ?? 0, highest?.AtMm ?? default, highest?.UnreadShare ?? 1, solved.Fine.Movement().Mm,
                Math.Max(sides.X, Math.Max(sides.Y, sides.Z)), material.YieldStrengthMPa,
                mm => Places(part.FindThinWalls(mm, simulation.Deadline)));
            if (it.Check is "safety_factor" or "max_stress")
            {
                var peak = Peak(solved, it.Region is null ? simulation.Surface : simulation.Region(it.Region).Patches, simulation, requirements);
                return it.Check == "safety_factor"
                    ? SimulationChecks.SafetyFactor(on, peak, whole, material, it.Min![0])
                    : SimulationChecks.MaxStress(on, peak, whole, it.Max![0]);
            }
            var region = (it.Check == "stiffness" ? requirements.Loads!.First(load => load.Name == it.Load).Region : it.Region) is { } name
                ? simulation.Region(name)
                : null;
            var moved = Movement(solved.Fine);
            var both = Compare();
            return it.Check == "deflection"
                ? SimulationChecks.Deflection(on, both, whole, it.Max![0])
                : SimulationChecks.Stiffness(on, solved.ForceN, solved.PushesN, both, whole, it.Min![0]);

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
            return SimulationChecks.NoAnswer(it.Check, error.Message, error.Trouble == SolverTrouble.Memory);
        }
        catch (OperationCanceledException) when (simulation.Deadline.IsCancellationRequested)
        {
            return SimulationChecks.NoAnswer(it.Check, simulation.OutOfTime, ranOut: true);
        }
    }

    private static List<Checks.ThinPlace> ThinWalls(IPrintablePart part, Simulation simulation, double voxelMm, double across) =>
        Places(part.FindThinWalls(SimulationChecks.WallsToFind(voxelMm, across, part.VoxelSizeMm), simulation.Deadline));

    private static CheckResult Shaken(Requirement it, IPrintablePart part, Simulation simulation, Requirements requirements)
    {
        if (requirements.Material is null || MaterialList.Starter.Find(requirements.Material) is not { } material)
            return SimulationChecks.NoAnswer(it.Check, "requirements.yaml names no material that Patina knows, so its stiffness and density aren't known. Add one, such as \"material: ti-6al-4v-lpbf-as-built\".");
        if (Elastic(material) is not ({ } elastic, _))
            return SimulationChecks.NoAnswer(it.Check, Elastic(material).Problem!);
        if (material.DensityKgPerMm3 is not { } density)
            return SimulationChecks.NoAnswer(it.Check, $"{material.Name} has no density with a source. Add one to a material file.");
        try
        {
            if (simulation.TooFine is { } tooFine)
                return SimulationChecks.NoAnswer(it.Check, tooFine);
            var solved = simulation.SolveVibration(requirements, elastic, density);
            return SimulationChecks.MinFrequency(
                Rounded(simulation.ShakingVoxelSizeMm), solved.Solver, material, solved.Found, Carried(requirements.Carries), ThinWalls(part, simulation, simulation.ShakingVoxelSizeMm, SimulationChecks.LeastVoxelsToShake), it.Min![0]);
        }
        catch (SolverException error)
        {
            return SimulationChecks.NoAnswer(it.Check, error.Message, error.Trouble == SolverTrouble.Memory);
        }
        catch (OperationCanceledException) when (simulation.Deadline.IsCancellationRequested)
        {
            return SimulationChecks.NoAnswer(it.Check, simulation.OutOfTime, ranOut: true);
        }
    }

    /// <summary>What the part carries, in words. Null if the file doesn't say.</summary>
    private static string? Carried(IReadOnlyList<Protocol.CarriedMass>? carries) => carries is null ? null : carries.Count == 0
        ? "nothing, as requirements.yaml says"
        : string.Join(" and ", carries.Select(it => string.Create(System.Globalization.CultureInfo.InvariantCulture,
            $"{it.Kg:0.####} kg on {it.Region}, with its middle at ({it.OffsetMm.X:0.##}, {it.OffsetMm.Y:0.##}, {it.OffsetMm.Z:0.##}) mm from the middle of the region and its own size left out")));

    private static CheckResult SimulatedHeat(Requirement it, IPrintablePart part, Simulation simulation, Requirements requirements)
    {
        if (requirements.Material is null || MaterialList.Starter.Find(requirements.Material) is not { } material)
            return SimulationChecks.NoAnswer(it.Check, "requirements.yaml names no material that Patina knows, so how well it conducts heat isn't known. Add one, such as \"material: alsi10mg-lpbf-as-built\".");
        if (material.ThermalConductivityWPerMmK is not { } perMm)
            return SimulationChecks.NoAnswer(it.Check, $"{material.Name} has no thermal conductivity with a source, and Patina doesn't guess one. Ask the user whether another material would do.");
        try
        {
            if (simulation.TooFine is { } tooFine)
                return SimulationChecks.NoAnswer(it.Check, tooFine);
            var solved = simulation.SolveHeat(requirements, perMm * 1000);
            var patches = it.Region is null ? simulation.Surface : simulation.Region(it.Region).Patches;
            var hottest = Hottest(patches, solved.Fine.Read(patches, simulation.Deadline), solved.Coarse?.Read(patches, simulation.Deadline), solved);
            return SimulationChecks.MaxTemperature(new Checks.SimulatedHeat(Rounded(simulation.VoxelSizeMm), solved.Solver), hottest, it.Max![0]);
        }
        catch (SolverException error)
        {
            return SimulationChecks.NoAnswer(it.Check, error.Message, error.Trouble == SolverTrouble.Memory);
        }
        catch (OperationCanceledException) when (simulation.Deadline.IsCancellationRequested)
        {
            return SimulationChecks.NoAnswer(it.Check, simulation.OutOfTime, ranOut: true);
        }
    }

    /// <summary>The hottest of these patches, compared by how far each voxel size rises above the coldest given temperature.</summary>
    /// <param name="fine">The temperature on each patch.</param>
    /// <param name="coarse">The same with the larger voxels, or null if they gave no answer.</param>
    internal static HottestTemperature Hottest(IReadOnlyList<SurfacePatch> patches, double[] fine, double[]? coarse, SolvedHeat solved)
    {
        // Heat taken out can cool the part below every given temperature. Its rise then counts from its coldest place, so
        // that the two sizes are still compared by how much the temperature changes across the part.
        var reference = Math.Min(solved.ReferenceCelsius, fine.Where(double.IsFinite).DefaultIfEmpty(solved.ReferenceCelsius).Min());
        if (TemperatureReader.Peak(patches, fine) is not { } peak)
            return new HottestTemperature(new TwoSizes(0, 0, default, 0), reference, 1);
        return new HottestTemperature(Compare(), reference, peak.UnreadShare);

        TwoSizes Compare()
        {
            var rise = peak.Celsius - reference;
            TwoSizes No(string? why) => new(rise, null, peak.AtMm, 0, why);
            if (coarse is null)
                return No(solved.NotCompared);
            if (TemperatureReader.Peak(patches, coarse) is not { } rough || rough.UnreadShare > SimulationChecks.MostUnread)
                return No("The part is too thin for them to read its temperature everywhere.");
            return TwoSizes.Compare(rise, rough.Celsius - reference, peak.AtMm, [.. fine.Select(t => t - reference)], [.. coarse.Select(t => t - reference)]);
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
            Compare(), peak.UnreadShare, sharp?.Why == Sharp.Corner ? sharp.Value.AtMm : null, sharp?.Why == Sharp.Support ? sharp.Value.AtMm : null)
        { Away = sharp is null || coarse is null ? null : Away(coarse) };

        // Only for showing: see PeakStress.Away.
        TwoSizes? Away(double[] coarse)
        {
            var away = places.Away(patches, fine);
            if (away.Count == 0)
                return null;
            var rough = away.Select(i => coarse[i]).ToArray();
            var two = TwoSizes.Compare(fine[away[0]], rough[0], patches[away[0]].MiddleMm, [.. away.Select(i => fine[i])], rough);
            return two.Coarse is null || !(two.Difference <= SimulationChecks.MostDifference) ? null : two;
        }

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
