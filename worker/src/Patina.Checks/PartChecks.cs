using System.Globalization;
using System.Numerics;
using Patina.Checks.Materials;

namespace Patina.Checks;

/// <summary>One connected piece of a part.</summary>
/// <param name="VolumeMm3">Inside its outer surface, so a sealed void counts as solid.</param>
/// <param name="MinMm">Lowest corner of the box around it.</param>
/// <param name="MaxMm">Highest corner of the box around it.</param>
public sealed record Piece(double VolumeMm3, Vector3 MinMm, Vector3 MaxMm);

/// <summary>A wall or a gap that is narrower than a limit.</summary>
/// <param name="TypicalMm">The middle width, where the faces are nearly parallel.</param>
/// <param name="NarrowMm">A tenth of the area is narrower than this, including the edges around it.</param>
/// <param name="WideMm">Nine tenths of the area is narrower than this, including the edges around it.</param>
/// <param name="PositionMm">A point in the middle of it.</param>
/// <param name="MinMm">Lowest corner of the box around its middle.</param>
/// <param name="MaxMm">Highest corner of the box around its middle.</param>
/// <param name="AreaMm2">Of the nearly parallel faces, on both sides.</param>
/// <param name="IsParallel">False for a blade, whose faces are 15° to 30° apart.</param>
public sealed record ThinPlace(
    double TypicalMm, double NarrowMm, double WideMm, Vector3 PositionMm, Vector3 MinMm, Vector3 MaxMm,
    double AreaMm2, bool IsParallel)
{
    /// <summary>For a check of one region: the whole place, which may go on outside it. The rest is then about the part in the region.</summary>
    public ThinPlace? Whole { get; init; }

    /// <summary>For a check of one region: how much of the area is more than a voxel from the region's edge.</summary>
    public double ClearAreaMm2 { get; init; }
}

/// <summary>The region that a check looks at, as Patina measured it. The model marks it, so its area is part of the result.</summary>
/// <param name="ClearAreaMm2">As much of it as is more than about a voxel from its edge.</param>
public sealed record CheckedRegion(string Name, double AreaMm2, double ClearAreaMm2);

/// <summary>A place on the part that the model marked, as Patina measured it.</summary>
/// <param name="MiddleMm">Of its surface, weighted by area.</param>
public sealed record MarkedPlace(string Name, double AreaMm2, Vector3 MiddleMm);

/// <summary>An underside flatter than an angle to the build plate.</summary>
/// <param name="AngleDegrees">To the build plate. A tenth of the area is flatter.</param>
/// <param name="WidthMm">Across its narrowest direction.</param>
/// <param name="ReachMm">
/// The furthest any of it is from an edge that rests on something lower. Infinite if there is none, as at the tip of
/// something that hangs down, which would start in mid-air.
/// </param>
/// <param name="UnbridgedMm">
/// The larger of the width and the reach, but only of what isn't on a bridge, which is held up on two opposite sides.
/// </param>
/// <param name="PositionMm">A point near the middle.</param>
public sealed record Overhang(double AngleDegrees, double WidthMm, double ReachMm, double UnbridgedMm, Vector3 PositionMm)
{
    /// <summary>How far it reaches along x, y and z, or zero if that isn't known. Only for the words, and never decides anything.</summary>
    public Vector3 SizeMm { get; init; }
}

/// <summary>
/// Checks on the exported part. They apply only to that file: another voxel size gives another file, which needs its own
/// checks. See "Level 1" in docs/verification.md.
///</summary>
public static class PartChecks
{
    /// <summary>A part this much over a size limit still meets it, so that rounding can't fail a part made to size.</summary>
    public const double SizeRoundingMm = 0.01;

    // Only for the last digit of a multiplication. Without it, a part at exactly its limit could fail.
    private const double ArithmeticRounding = 1e-9;

    // PicoGK keeps the voxel size in single precision, so 0.2 mm is really 0.200000003 mm.
    private const double VoxelSizeRounding = 1e-6;

    /// <summary>With fewer voxels across the limit, a thin wall can be missed. None was with this many, in our trial.</summary>
    public const double LeastVoxelsAcross = 3;

    // Rods and holes near the limit are read up to 0.4 voxels too small. Anything this close to it isn't certain.
    private const double WidthErrorVoxels = 0.75;

    // Where two faces meet at a sharp edge, the width runs down to nothing. A wall keeps at least this share of its width.
    private const double LeastEvenness = 0.7;

    // An edge widens until it reaches the limit. Something that stops short of it, by this share, is a thin wall.
    private const double LeastReach = 0.7;

    /// <summary>
    /// How much of the distance between two regions isn't certain, in voxels. Marks stay clear of the edges of a face, and end at whole
    /// triangles, so each middle is a little off. Set before the first result (row 55 in docs/decisions.md): never raise it.
    /// </summary>
    public const double DistanceErrorVoxels = 1;

    // Angles on curved surfaces are read within about this much.
    private const double AngleErrorDegrees = 2;

    // Flat faces are read far more exactly, so a face made at exactly the limit passes.
    private const double AngleRoundingDegrees = 0.1;

    // Voxels round the edges of a flat strip, so it reads narrower than it is, by up to 2.2 voxels. Slopes within 15° of the
    // limit lose more, up to 3.3, because their rounded edges pass the limit sooner. It hardly ever reads too wide.
    private const double NarrowVoxels = 2.25;
    private const double NarrowVoxelsNearLimit = 4;
    private const double NearLimitDegrees = 15;
    private const double WideVoxels = 0.5;

    // In 393 trials, bridges read from 1.8 voxels shorter to 2.0 voxels longer than they are.
    private const double BridgeErrorVoxels = 2.25;

    // A ledge as narrow as this beside a bridge can't be seen, so every bridge counts as having one. The same as InsideVoxels in Overhangs.cs.
    private const double LedgeVoxels = 2;

    // Voxels a little smaller than a bridge needs to pass, because what is read can change a bit with their size. With 0.5 mm allowed, that
    // is 0.1 mm, the size in the trials of docs/verification.md.
    private const double BridgeMargin = 0.85;

    // Voxels round off the peak of a teardrop hole, which leaves a strip up to this wide that the design doesn't have.
    private const double RoundedPeakVoxels = 4;

    // Narrower strips can't be seen, so a pass needs voxels small enough to see one just over the allowed width. No voxel is
    // small enough to prove that there are none at all, so with 0 allowed the pass says how wide a strip could be missed.
    private const double NarrowestSeenVoxels = 2.5;
    private const double StripToSeeMm = 0.5;

    private const int MostPiecesListed = 5;

    /// <param name="volumeMm3">Volume inside the exported surface.</param>
    /// <param name="material">Null if the material isn't in the list.</param>
    public static CheckResult Mass(
        double volumeMm3, double voxelSizeMm, Material? material, double? minKg = null, double? maxKg = null)
    {
        if (minKg is null && maxKg is null)
            throw new ArgumentException("A mass check needs a smallest or a largest mass.");
        Limit(minKg, nameof(minKg));
        Limit(maxKg, nameof(maxKg));

        var method = $"Volume of the exported part, built with {Number(voxelSizeMm)} mm voxels, × density";
        CheckResult Inconclusive(string why) => new("mass", Outcome.Inconclusive, [], "kg", why, method);
        if (material is null)
            return Inconclusive("The material is not in the material list. Choose one that is, or add yours to a material file.");
        if (material.Density is not { } density || material.DensityKgPerMm3 is not { } perMm3)
            return Inconclusive($"{material.Name} has no density with a source. Add one to a material file.");
        method += $" of {material.Name}, {Number(density.Value)} {density.Unit} ({density.Source})";
        var mass = volumeMm3 * perMm3;
        if (!double.IsFinite(mass) || mass <= 0)
            return Inconclusive("The part has no volume that can be measured. Build it again.");

        var explanation = $"The part is {Grams(mass)}.";
        if (maxKg is { } max && mass > max * (1 + ArithmeticRounding))
            explanation += $" That is {Grams(mass - max)} over the limit of {Grams(max)}.";
        else if (minKg is { } min && mass < min * (1 - ArithmeticRounding))
            explanation += $" That is {Grams(min - mass)} under the smallest mass of {Grams(min)}.";
        else
            return new("mass", Outcome.Pass, [mass], "kg", explanation, method);
        return new("mass", Outcome.Fail, [mass], "kg", explanation, method);
    }

    /// <param name="sizeMm">The box around the exported surface, along x, y and z.</param>
    public static CheckResult Size(Vector3 sizeMm, double voxelSizeMm, Vector3 maxMm)
    {
        double[] size = [sizeMm.X, sizeMm.Y, sizeMm.Z];
        double[] max = [maxMm.X, maxMm.Y, maxMm.Z];
        foreach (var limit in max)
            Limit(limit, nameof(maxMm));

        var method = $"Box around the exported part, built with {Number(voxelSizeMm)} mm voxels, along x, y and z. " +
            $"{Number(SizeRoundingMm)} mm is allowed for rounding.";
        if (size.Any(length => !double.IsFinite(length) || length <= 0))
            return new("size", Outcome.Inconclusive, [], "mm", "The part has no size that can be measured. Build it again.", method);

        var over = Enumerable.Range(0, 3)
            .Where(axis => size[axis] > max[axis] + SizeRoundingMm)
            .Select(axis => $" It is {Millimetres(size[axis] - max[axis])} too long in {"xyz"[axis]}, where the limit is {Number(max[axis])} mm.")
            .ToList();
        var explanation = $"The part is {string.Join(" × ", size.Select(Rounded))} mm.{string.Concat(over)}";
        return new("size", over.Count > 0 ? Outcome.Fail : Outcome.Pass, size, "mm", explanation, method);
    }

    /// <summary>How far the middle of one region is from the middle of another, along one of the part's axes, whichever way round.</summary>
    /// <param name="axis">0, 1 or 2 for x, y or z.</param>
    /// <param name="minMm">The least it may be, or null.</param>
    /// <param name="maxMm">The most it may be, or null.</param>
    public static CheckResult Distance(MarkedPlace region, MarkedPlace from, int axis, double voxelSizeMm, double? minMm, double? maxMm)
    {
        Limit(minMm, nameof(minMm));
        Limit(maxMm, nameof(maxMm));
        Limit(voxelSizeMm, nameof(voxelSizeMm));
        if (minMm is null && maxMm is null)
            throw new ArgumentException("A distance needs a limit.");
        var along = "xyz"[axis];
        // Says where they are, because the model marks them and could mark another place.
        static string At(MarkedPlace it) => $"({string.Join(", ", new[] { it.MiddleMm.X, it.MiddleMm.Y, it.MiddleMm.Z }.Select(mm => Number(Math.Round(mm, 2) + 0.0)))})"; // Adding zero turns -0 into 0.
        var method = $"Distance along {along} between the middles of two regions, weighted by area, on the exported part, built with {Number(voxelSizeMm)} mm " +
            $"voxels. \"{region.Name}\" has {Rounded(region.AreaMm2)} mm² of surface, and \"{from.Name}\" {Rounded(from.AreaMm2)} mm². It is known to about {Number(DistanceErrorVoxels * voxelSizeMm)} mm.";
        var mm = Math.Abs((double)region.MiddleMm[axis] - from.MiddleMm[axis]);
        if (!double.IsFinite(mm) || !(region.AreaMm2 > 0 && from.AreaMm2 > 0))
            return new("distance", Outcome.Inconclusive, [], "mm", "One of the regions has no surface that can be measured. Mark it on the part and build again.", method);

        CheckResult Result(Outcome outcome, string about) => new(
            "distance", outcome, [mm], "mm", $"The middle of \"{region.Name}\" is {Millimetres(mm)} from the middle of \"{from.Name}\" along {along}. They are at {At(region)} and {At(from)} mm.{about}", method)
        {
            Places = outcome == Outcome.Pass ? [] : CheckResult.Listed(new[] { region, from }.Select(it => new CheckPlace(it.MiddleMm, voxelSizeMm)), voxelSizeMm),
        };
        // How far inside each limit it is, and negative outside it.
        var (overLeast, underMost) = (mm - (minMm ?? double.NegativeInfinity), (maxMm ?? double.PositiveInfinity) - mm);
        var error = DistanceErrorVoxels * voxelSizeMm;
        if (overLeast < -error)
            return Result(Outcome.Fail, $" That is {Millimetres(-overLeast)} less than the least, {Number(minMm!.Value)} mm. Move them further apart.");
        if (underMost < -error)
            return Result(Outcome.Fail, $" That is {Millimetres(-underMost)} more than the most, {Number(maxMm!.Value)} mm. Move them closer together.");
        if (overLeast > error && underMost > error)
            return Result(Outcome.Pass, "");
        var (limit, clear) = Math.Abs(overLeast) < Math.Abs(underMost) ? (minMm!.Value, Math.Abs(overLeast)) : (maxMm!.Value, Math.Abs(underMost));
        return Result(Outcome.Inconclusive, $" That is too close to the limit of {Number(limit)} mm to be sure. Use smaller voxels, or move one of them so that there is more room.") with
        {
            // A little smaller than what is needed, because the distance itself changes a little with the voxels.
            FinerVoxelSizeMm = NextVoxelSize(voxelSizeMm, Math.Floor(clear / DistanceErrorVoxels * 0.9 * 1000) / 1000),
            Because = OpenBecause.Close,
        };
    }

    /// <summary>Every loose piece fails, however small, because each one would come off the printer separately.</summary>
    public static CheckResult SingleBody(IReadOnlyList<Piece> pieces, double voxelSizeMm)
    {
        var method = $"Count of separate outer surfaces in the exported part, built with {Number(voxelSizeMm)} mm voxels. " +
            "Parts that only touch at a point or an edge count as separate.";
        CheckResult Inconclusive(string why) => new("single_body", Outcome.Inconclusive, [], "", why, method);
        if (pieces.Count == 0)
            return Inconclusive("No piece of the part could be found. Build it again.");
        if (!pieces.All(IsMeasurable))
            return Inconclusive("Some of the part's surface can't be measured, so its pieces can't be counted. Build it again.");
        if (pieces.Count == 1)
            return new("single_body", Outcome.Pass, [1], "", "The part is one connected piece.", method);

        var sorted = pieces.OrderByDescending(piece => piece.VolumeMm3).ToList();
        var loose = sorted.Skip(1).Take(MostPiecesListed).Select(piece =>
            $"{Rounded(piece.VolumeMm3)} mm³ centred on ({string.Join(", ", Centre(piece).Select(Rounded))}) mm");
        var more = pieces.Count - 1 - MostPiecesListed;
        var explanation = $"The part is in {pieces.Count} separate pieces. Join the others to the largest, or remove them: " +
            $"{string.Join("; ", loose)}{(more > 0 ? $"; and {more} more" : "")}.";
        return new("single_body", Outcome.Fail, [pieces.Count], "", explanation, method)
        {
            Places = CheckResult.Listed(sorted.Skip(1).Select(PlaceOf), voxelSizeMm),
        };
    }

    /// <param name="find">Finds every wall thinner than a limit in mm. It is called with this limit, and a little less.</param>
    /// <param name="region">If only one region counts. <paramref name="find"/> then leaves out everything else.</param>
    public static CheckResult MinWall(Func<double, IReadOnlyList<ThinPlace>> find, double voxelSizeMm, double minMm, CheckedRegion? region = null) =>
        MinWidth("min_wall", "wall", "thin", find, voxelSizeMm, minMm, region);

    /// <param name="find">Finds every gap, slot or hole narrower than a limit in mm, as for a wall.</param>
    /// <param name="region">As for a wall.</param>
    public static CheckResult MinGap(Func<double, IReadOnlyList<ThinPlace>> find, double voxelSizeMm, double minMm, CheckedRegion? region = null) =>
        MinWidth("min_gap", "gap", "narrow", find, voxelSizeMm, minMm, region);

    private static CheckResult MinWidth(
        string check, string what, string narrow, Func<double, IReadOnlyList<ThinPlace>> find, double voxelSizeMm, double minMm, CheckedRegion? region)
    {
        Limit(minMm, nameof(minMm));
        Limit(voxelSizeMm, nameof(voxelSizeMm));
        var method = $"Distance straight through each {what} to the opposite face, where the two are within 15° of parallel, or 30° for a blade, in " +
            $"the exported part, built with {Number(voxelSizeMm)} mm voxels. A {what} too {narrow} for the voxels is not in the " +
            "part, so it can't be found.";
        // Every answer says where it looked, and how large that is, because the model could mark less to avoid a thin place.
        var where = region is null ? "" : $" {(what == "wall" ? "behind" : "in front of")} the region \"{region.Name}\" ({Rounded(region.AreaMm2)} mm²)";
        if (region is not null)
            method += $" Only{where}. The region's edge is known to about a voxel, so a {what} that reaches in by less than that could be missed.";
        CheckResult Result(Outcome outcome, IReadOnlyList<ThinPlace> about, string explanation) => new(
            check, outcome, about.Count > 0 ? [about.Min(place => place.TypicalMm)] : [], "mm", explanation, method)
        {
            Places = outcome == Outcome.Pass ? [] : CheckResult.Listed(about.OrderBy(place => place.TypicalMm)
                .Select(place => new CheckPlace(place.PositionMm, (place.MaxMm - place.MinMm).Length() / 2)), voxelSizeMm),
        };

        var places = find(minMm);
        if (!places.All(IsMeasurable))
            return new(check, Outcome.Inconclusive, [], "mm", $"A {what}{where} could not be measured. Build the part again.", method);

        var limit = $"the limit of {Number(minMm)} mm";
        var too = places.Count > 0 ? ClearlyUnder(find, minMm - WidthErrorVoxels * voxelSizeMm, voxelSizeMm) : [];
        var sure = too.Where(IsClearOfEdge).ToList();
        if (sure.Count > 0)
        {
            return Result(Outcome.Fail, sure,
                $"{Count(sure.Count, what)} narrower than {limit}{where}: {List(sure)}. Make {(sure.Count == 1 ? "it" : "them")} wider.");
        }
        if (too.Count > 0)
        {
            return Result(Outcome.Inconclusive, too,
                $"{Count(too.Count, what)} narrower than {limit}, but too close to the edge of the region to be sure that it counts{where}: {List(too)}. Use " +
                $"smaller voxels, or make {(too.Count == 1 ? "it" : "them")} wider.") with
            { FinerVoxelSizeMm = voxelSizeMm / 2 };
        }
        var close = places.Where(place => IsWall(place, minMm)).ToList();
        if (close.Count > 0)
        {
            return Result(Outcome.Inconclusive, close,
                $"{Count(close.Count, what)} too close to {limit} to be sure{where}: {List(close)}. Use smaller voxels, or make " +
                $"{(close.Count == 1 ? "it" : "them")} wider.") with
            { FinerVoxelSizeMm = voxelSizeMm / 2 };
        }
        // Rounded down, but not to 0 when the limit is tiny, nor from 0.4 to 0.399 because 1.2 / 3 is stored as slightly less.
        var needed = Math.Floor(minMm / LeastVoxelsAcross * 1000 * (1 + VoxelSizeRounding)) / 1000 is > 0 and var rounded ? rounded : minMm / LeastVoxelsAcross;
        var tooLarge = minMm < LeastVoxelsAcross * voxelSizeMm * (1 - VoxelSizeRounding);
        if (places.Count > 0)
        {
            var missed = tooLarge ? $" The voxels are also too large to be sure that no {what} was missed. Use {Number(needed)} mm voxels or smaller." : "";
            return Result(Outcome.Inconclusive, places,
                $"{Count(places.Count, "sharp edge")} narrower than {limit}{where}, which may be where a lattice was cut: {List(places)}. " +
                "Add a rim, blunt the edge, or ask the user whether a smaller limit is acceptable." + missed) with
            { FinerVoxelSizeMm = tooLarge ? needed : null };
        }
        if (tooLarge)
        {
            return Result(Outcome.Inconclusive, [],
                $"No {what} narrower than {limit} was found{where}, but the voxels are too large to be sure. Use " +
                $"{Number(needed)} mm voxels or smaller.") with
            { FinerVoxelSizeMm = needed };
        }
        // All of it is then so close to its edge that a thin place there could have been missed.
        if (region is not null && region.ClearAreaMm2 < voxelSizeMm * voxelSizeMm)
        {
            return Result(Outcome.Inconclusive, [],
                $"No {what} narrower than {limit} was found{where}, but the region is too small or narrow for these voxels to be sure. Use " +
                "smaller voxels, or mark more of the surface.") with
            { FinerVoxelSizeMm = voxelSizeMm / 2 };
        }
        return Result(Outcome.Pass, [], $"No {what} narrower than {limit} was found{where}.");
    }

    /// <summary>
    /// Every wall under a limit. It looks again with smaller and smaller limits, so that a thin patch in a thicker wall is
    /// seen on its own, instead of being averaged away or making the wall look like an edge.
    /// </summary>
    private static List<ThinPlace> ClearlyUnder(Func<double, IReadOnlyList<ThinPlace>> find, double limitMm, double voxelSizeMm)
    {
        var walls = new List<ThinPlace>();
        if (limitMm <= 0)
            return walls;
        var smallest = Math.Min(limitMm, LeastVoxelsAcross * voxelSizeMm);
        for (var at = limitMm; ; at = Math.Max(at * LeastEvenness, smallest))
        {
            // Most of what a lower limit finds is part of a wall that is already listed. Only add it if it is much thinner.
            walls.AddRange(find(at).Where(place => IsMeasurable(place) && IsWall(place, at)).Where(place => !walls.Any(wall =>
                (IsClearOfEdge(wall) || !IsClearOfEdge(place)) && place.TypicalMm >= LeastEvenness * wall.TypicalMm && IsWithin(place.PositionMm, wall, voxelSizeMm))).ToList());
            if (at <= smallest)
                return walls;
        }
    }

    /// <summary>
    /// The angle to look below for undersides that are flatter than a limit. A little less than the limit, so that a slope made at exactly
    /// the limit isn't one. The estimate of supports uses it too: it then never finds any under a part that passes.
    /// </summary>
    public static double TooFlatDegrees(double minDegrees) => Math.Max(minDegrees - AngleRoundingDegrees, minDegrees / 2);

    /// <summary>
    /// Half the size, or the size that a pass needs if that is a little smaller, so that no build is spent on voxels with which
    /// nothing can pass. If it is less than 0.4 times the size, it stays at half: one step that large could run out of
    /// memory, and nextVoxelSize in refine.ts, which has the same limit, would prefer what another check asks for.
    /// </summary>
    private static double NextVoxelSize(double voxelSizeMm, double neededMm) =>
        neededMm >= voxelSizeMm * 0.4 * (1 - VoxelSizeRounding) ? Math.Min(voxelSizeMm / 2, neededMm) : voxelSizeMm / 2;

    private static bool IsWithin(Vector3 point, ThinPlace place, double marginMm)
    {
        var margin = new Vector3((float)marginMm);
        return Vector3.Clamp(point, place.MinMm - margin, place.MaxMm + margin) == point;
    }

    private static bool IsMeasurable(ThinPlace place) =>
        double.IsFinite(place.NarrowMm + place.TypicalMm + place.WideMm + place.AreaMm2) && place.NarrowMm > 0;

    // Otherwise it is an edge, or too small to tell: less than a square as wide as the place is thick.
    // Judged on the whole place, because a region can cut a piece from an edge that looks like a wall.
    private static bool IsWall(ThinPlace place, double limitMm) => place.Whole is { } whole
        ? place.IsParallel && IsWall(whole, limitMm)
        : place.IsParallel && place.AreaMm2 >= place.TypicalMm * place.TypicalMm &&
        (place.NarrowMm >= LeastEvenness * place.WideMm || place.WideMm < LeastReach * limitMm);

    // At least half a square as wide as the place is thick, because a region may be on one side of it only.
    private static bool IsClearOfEdge(ThinPlace place) =>
        place.Whole is null || place.ClearAreaMm2 >= place.TypicalMm * place.TypicalMm / 2;

    private static string Count(int count, string what) => count == 1 ? $"1 {what} is" : $"{count} {what}s are";

    private static string List(IReadOnlyList<ThinPlace> places)
    {
        var listed = places.OrderBy(place => place.TypicalMm).Take(MostPiecesListed).Select(place =>
            $"about {Rounded(place.TypicalMm)} mm at ({Rounded(place.PositionMm.X)}, {Rounded(place.PositionMm.Y)}, {Rounded(place.PositionMm.Z)}) mm");
        var more = places.Count - MostPiecesListed;
        return $"{string.Join("; ", listed)}{(more > 0 ? $"; and {more} more" : "")}";
    }

    /// <param name="find">
    /// Finds every underside flatter than an angle in degrees, for bridges up to a length in mm. It is called twice.
    /// </param>
    /// <param name="minDegrees">0 is a level ceiling and 90 an upright wall.</param>
    /// <param name="allowedMm">Flat strips up to this wide pass, if something holds them up. 0 allows none.</param>
    /// <param name="bridgeMm">
    /// Bridges up to this wide pass: strips held up on two opposite sides. 0 allows none. So does an allowed width of 0, because a
    /// narrow ledge beside a bridge can't be seen.
    /// </param>
    /// <param name="up">Which way is up when the part is printed, if the requirements say so. Only for the words.</param>
    public static CheckResult OverhangAngle(
        Func<double, double, IReadOnlyList<Overhang>> find, double voxelSizeMm, double minDegrees, double allowedMm, double bridgeMm,
        Vector3? up = null)
    {
        Limit(voxelSizeMm, nameof(voxelSizeMm));
        if (!(minDegrees is > 0 and <= 90))
            throw new ArgumentOutOfRangeException(nameof(minDegrees), minDegrees, "An overhang limit must be over 0° and at most 90°.");
        if (!double.IsFinite(allowedMm) || allowedMm < 0)
            throw new ArgumentOutOfRangeException(nameof(allowedMm), allowedMm, "The allowed width must be 0 or more.");
        if (!double.IsFinite(bridgeMm) || bridgeMm < 0)
            throw new ArgumentOutOfRangeException(nameof(bridgeMm), bridgeMm, "The longest bridge must be 0 or more.");
        if (allowedMm == 0)
            bridgeMm = 0;

        var method = $"Angle between each underside and the build plate in the exported part, built with {Number(voxelSizeMm)} mm " +
            $"voxels, without supports. Flat strips up to {Number(allowedMm)} mm wide are allowed if something holds them up" +
            (bridgeMm > 0 ? $", and bridges held up on both sides up to {Number(bridgeMm)} mm. " : ". ") +
            $"The part is printed with {(up is { } turned ? Direction(turned) : "z")} up. What stands on the plate is left out.";
        CheckResult Result(Outcome outcome, IReadOnlyList<Overhang> about, string explanation) => new(
            "overhang_angle", outcome, about.Count > 0 ? [about.Min(it => it.AngleDegrees)] : [], "deg", explanation, method)
        {
            Places = outcome == Outcome.Pass ? [] : CheckResult.Listed(about.OrderByDescending(it => it.WidthMm)
                .Select(it => new CheckPlace(it.PositionMm, it.WidthMm / 2)), voxelSizeMm),
        };

        var all = find(
            TooFlatDegrees(minDegrees), Math.Max(bridgeMm - BridgeErrorVoxels * voxelSizeMm, 0));
        if (all.Any(it => !double.IsFinite(it.AngleDegrees + it.WidthMm) || it.WidthMm < 0 || !(it.ReachMm >= 0) || !(it.UnbridgedMm >= 0)))
            return Result(Outcome.Inconclusive, [], "An overhang could not be measured. Build the part again.");

        var limit = $"the limit of {Number(minDegrees)}°";
        var certainMm = Math.Max(allowedMm + WideVoxels * voxelSizeMm, RoundedPeakVoxels * voxelSizeMm);
        // Nothing can be read as clearly flatter than a limit smaller than the error.
        var steep = all.Count > 0 && minDegrees > AngleErrorDegrees ? find(
            minDegrees - AngleErrorDegrees, bridgeMm > 0 ? bridgeMm + BridgeErrorVoxels * voxelSizeMm : 0) : [];
        var too = steep.Where(it => it.UnbridgedMm > certainMm && (it.WidthMm > certainMm || (it.ReachMm > certainMm && it.WidthMm > voxelSizeMm))).ToList();
        if (too.Count > 0)
        {
            var midAir = too.Any(it => double.IsInfinity(it.ReachMm))
                ? " Whatever starts in mid-air needs something under it."
                : "";
            // A thin rib under a wide shelf is steep enough, but the shelf beside it still hangs (#285).
            var widest = too.MaxBy(it => it.WidthMm)!;
            var size = Extent(widest.SizeMm, voxelSizeMm);
            var which = too.Count == 1 ? ", which" : ". The widest";
            var whole = $" The slope has to be under all of {(too.Count == 1 ? "it" : "each")}{(size == "" ? "" : $"{which} reaches {size}")}. Beside a thinner " +
                "rib the rest stays flat, so make the rib as wide as what it holds up, or that as narrow as the rib.";
            return Result(Outcome.Fail, too,
                $"{Count(too.Count, "underside")} flatter than {limit}: {List(too)}. Add a straight slope of at least " +
                $"{Number(minDegrees)}° under {(too.Count == 1 ? "it" : "them")}, not a round fillet, or turn the part.{whole}{midAir}");
        }
        double NarrowFor(Overhang it) => it.AngleDegrees > minDegrees - NearLimitDegrees ? NarrowVoxelsNearLimit : NarrowVoxels;
        double WidestMm(Overhang it) => it.UnbridgedMm + voxelSizeMm * NarrowFor(it);
        var needed = (allowedMm > 0 ? allowedMm : StripToSeeMm) / NarrowestSeenVoxels;
        // Had it hung, it would have failed above, so something may hold up both of its sides.
        bool MayBeBridge(Overhang it) => bridgeMm > 0 && double.IsFinite(it.ReachMm) && (it.UnbridgedMm < Math.Max(it.WidthMm, it.ReachMm) ||
            (it.UnbridgedMm > certainMm && it.AngleDegrees < minDegrees - AngleErrorDegrees));
        double NextFor(Overhang it)
        {
            // Even the best bridge leaves a ledge this wide, as far as the voxels can tell. Half the size may need more memory than there is (#296).
            var passesMm = allowedMm / (LedgeVoxels + NarrowFor(it));
            var tryMm = BridgeMargin * passesMm;
            // A bridge nearly as long as allowed can't be told from a ledge there yet, and needs the smaller step.
            var isSeen = it.WidthMm <= bridgeMm - BridgeErrorVoxels * tryMm;
            return MayBeBridge(it) && isSeen && voxelSizeMm > passesMm && tryMm >= voxelSizeMm * 0.4 * (1 - VoxelSizeRounding)
                ? tryMm
                : NextVoxelSize(voxelSizeMm, needed);
        }
        var unsure = all.Where(it => WidestMm(it) > allowedMm).ToList();
        if (unsure.Count > 0)
        {
            return Result(Outcome.Inconclusive, unsure,
                $"{Count(unsure.Count, "underside")} too close to {limit}, or to the allowed width of {Number(allowedMm)} mm" +
                $"{(bridgeMm > 0 ? $" or bridge of {Number(bridgeMm)} mm" : "")}, to be sure: {List(unsure)}. Use smaller voxels, or a steeper slope.") with
            { FinerVoxelSizeMm = unsure.Min(NextFor) };
        }
        if (voxelSizeMm > needed * (1 + VoxelSizeRounding))
        {
            return Result(Outcome.Inconclusive, [],
                $"No underside flatter than {limit} was found, but the voxels are too large to be sure. Use {Number(needed)} mm " +
                "voxels or smaller.") with
            { FinerVoxelSizeMm = needed };
        }
        return Result(Outcome.Pass, all, all.Count == 0
            ? $"No underside is flatter than {limit}.{(allowedMm > 0 ? "" : $" Strips under {Rounded(NarrowestSeenVoxels * voxelSizeMm)} mm wide could be missed.")}"
            : $"{Count(all.Count, "flat strip")} narrow enough to print, up to {Rounded(all.Max(it => it.WidthMm))} mm wide.");
    }

    /// <summary>
    /// Every sealed void fails, except for what PicoGK's rounding leaves where curved surfaces meet, even in good parts:
    /// bubbles less than a voxel across are ignored, and longer slivers with less volume than a voxel are inconclusive.
    /// It can't tell whether an opening is large enough for powder.
    /// </summary>
    public static CheckResult TrappedPowder(IReadOnlyList<Piece> voids, double voxelSizeMm)
    {
        Limit(voxelSizeMm, nameof(voxelSizeMm));
        var method = $"Search for spaces that nothing connects to the outside, in the exported part, built with " +
            $"{Number(voxelSizeMm)} mm voxels. Whether an opening is large enough for powder to come out is not checked.";
        if (!voids.All(IsMeasurable))
        {
            return new("trapped_powder", Outcome.Inconclusive, [], "mm3",
                "Some of the part's surface can't be measured, so its voids can't be found. Build it again.", method);
        }
        var real = voids.Where(it => !IsBubble(it)).OrderByDescending(it => it.VolumeMm3).ToList();
        var bubbles = voids.Count - real.Count;
        var ignored = bubbles == 0
            ? ""
            : $" {bubbles} {(bubbles == 1 ? "bubble" : "bubbles")} smaller than a voxel, left by rounding, {(bubbles == 1 ? "was" : "were")} ignored.";
        if (real.Count > 0 && real[0].VolumeMm3 < Math.Pow(voxelSizeMm, 3))
        {
            return new("trapped_powder", Outcome.Inconclusive, [real.Sum(it => it.VolumeMm3)], "mm3",
                $"{Count(real.Count, "sealed space")} too small to tell from rounding. The largest is centred on " +
                $"({string.Join(", ", Centre(real[0]).Select(Rounded))}) mm. Use another voxel size, or fill it in.{ignored}", method)
            { FinerVoxelSizeMm = voxelSizeMm / 2, Places = CheckResult.Listed(real.Select(PlaceOf), voxelSizeMm) };
        }
        if (real.Count == 0)
        {
            return new("trapped_powder", Outcome.Pass, [0], "mm3",
                $"Every space in the part is open to the outside.{ignored}", method);
        }
        var listed = real.Take(MostPiecesListed).Select(it =>
            $"{Rounded(it.VolumeMm3)} mm³ centred on ({string.Join(", ", Centre(it).Select(Rounded))}) mm");
        var more = real.Count - MostPiecesListed;
        return new("trapped_powder", Outcome.Fail, [real.Sum(it => it.VolumeMm3)], "mm3",
            $"{Count(real.Count, "space")} sealed, so powder can't get out: {string.Join("; ", listed)}" +
            $"{(more > 0 ? $"; and {more} more" : "")}. Add a hole to the outside, or fill {(real.Count == 1 ? "it" : "them")} in.{ignored}",
            method)
        { Places = CheckResult.Listed(real.Select(PlaceOf), voxelSizeMm) };

        bool IsBubble(Piece it)
        {
            var size = it.MaxMm - it.MinMm;
            return Math.Max(size.X, Math.Max(size.Y, size.Z)) < voxelSizeMm;
        }
    }

    /// <summary>"x" or "-z" along an axis, and "(0.71, 0, 0.71)" for any other direction.</summary>
    public static string Direction(Vector3 it)
    {
        string[] along = [.. new[] { (it.X, "x"), (it.Y, "y"), (it.Z, "z") }.Where(part => part.Item1 != 0).Select(part => (part.Item1 < 0 ? "-" : "") + part.Item2)];
        return along.Length == 1 ? along[0] : $"({string.Join(", ", new[] { it.X, it.Y, it.Z }.Select(part => part.ToString("0.###", CultureInfo.InvariantCulture)))})";
    }

    private static string List(IReadOnlyList<Overhang> overhangs)
    {
        var listed = overhangs.OrderByDescending(it => it.WidthMm).Take(MostPiecesListed).Select(it =>
            $"{it.AngleDegrees.ToString("0", CultureInfo.InvariantCulture)}° and {Rounded(it.WidthMm)} mm wide at " +
            $"({Rounded(it.PositionMm.X)}, {Rounded(it.PositionMm.Y)}, {Rounded(it.PositionMm.Z)}) mm" +
            (double.IsInfinity(it.ReachMm) ? ", starting in mid-air" : ""));
        var more = overhangs.Count - MostPiecesListed;
        return $"{string.Join("; ", listed)}{(more > 0 ? $"; and {more} more" : "")}";
    }

    /// <summary>Such as "53 mm along x and 11.3 mm along y", without directions in which there is less than a voxel.</summary>
    private static string Extent(Vector3 sizeMm, double voxelSizeMm)
    {
        var along = new[] { (Mm: sizeMm.X, Axis: "x"), (Mm: sizeMm.Y, Axis: "y"), (Mm: sizeMm.Z, Axis: "z") }
            .Where(it => float.IsFinite(it.Mm) && it.Mm > voxelSizeMm)
            .Select(it => $"{it.Mm.ToString("#,0.#", CultureInfo.InvariantCulture)} mm along {it.Axis}").ToArray();
        return along.Length < 2 ? string.Concat(along) : $"{string.Join(", ", along[..^1])} and {along[^1]}";
    }

    private static CheckPlace PlaceOf(Piece piece) => new((piece.MinMm + piece.MaxMm) / 2, (piece.MaxMm - piece.MinMm).Length() / 2);

    private static bool IsMeasurable(Piece piece) =>
        double.IsFinite(piece.VolumeMm3) && piece.VolumeMm3 > 0 && Centre(piece).All(double.IsFinite);

    private static double[] Centre(Piece piece)
    {
        var centre = (piece.MinMm + piece.MaxMm) / 2;
        return [centre.X, centre.Y, centre.Z];
    }

    // A limit that isn't a number would compare as "not over", and pass everything.
    private static void Limit(double? limit, string name)
    {
        if (limit is { } value && !(double.IsFinite(value) && value > 0))
            throw new ArgumentOutOfRangeException(name, value, "A limit must be a number greater than zero.");
    }

    private static string Grams(double kg) => $"{Small(kg * 1000)} g";

    private static string Millimetres(double mm) => $"{Small(mm)} mm";

    // Two decimals, but never "0" for something that isn't.
    private static string Small(double value) => value >= 0.01
        ? value.ToString("#,0.##", CultureInfo.InvariantCulture)
        : "less than 0.01";

    private static string Rounded(double value) => Math.Abs(value) is > 0 and < 0.01
        ? value > 0 ? "less than 0.01" : "0"
        : value.ToString("#,0.##", CultureInfo.InvariantCulture);

    private static string Number(double value) => value.ToString("0.######", CultureInfo.InvariantCulture);
}
