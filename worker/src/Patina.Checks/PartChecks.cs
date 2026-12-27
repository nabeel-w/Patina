using System.Globalization;
using System.Numerics;
using Patina.Checks.Materials;

namespace Patina.Checks;

/// <summary>One connected piece of a part.</summary>
/// <param name="VolumeMm3">Inside its outer surface, so a sealed void counts as solid.</param>
/// <param name="MinMm">Lowest corner of the box around it.</param>
/// <param name="MaxMm">Highest corner of the box around it.</param>
public sealed record Piece(double VolumeMm3, Vector3 MinMm, Vector3 MaxMm);

/// <summary>
/// Checks on the exported part. They apply only to that file: another voxel size gives another file, which needs its own
/// checks. See "Level 1" in docs/verification.md.
/// </summary>
public static class PartChecks
{
    /// <summary>A part this much over a size limit still meets it, so that rounding can't fail a part made to size.</summary>
    public const double SizeRoundingMm = 0.01;

    // Only for the last digit of a multiplication. Without it, a part at exactly its limit could fail.
    private const double ArithmeticRounding = 1e-9;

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
        return new("single_body", Outcome.Fail, [pieces.Count], "", explanation, method);
    }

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
