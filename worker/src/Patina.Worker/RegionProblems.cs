using System.Globalization;
using System.Numerics;
using Patina.Geometry;

namespace Patina.Worker;

/// <summary>A load on a region that isn't there would act on nothing, so this stops the build instead.</summary>
internal static class RegionProblems
{
    /// <summary>What is wrong and what to do about it, or null.</summary>
    public static string? Find(IReadOnlyList<PartRegion> marked, IReadOnlyList<string> needed)
    {
        var empty = marked.Where(it => it.AreaMm2 <= 0).ToList();
        if (empty.Count > 0)
        {
            return $"The model marks {List([.. empty.Select(it => it.Name)])}, but none of the part's surface is inside. " +
                string.Concat(empty.Select(Where)) +
                "The shape given to Regions.Mark has to reach a little to both sides of the surface. Correct its position and size, " +
                "or use the shape that a building block gives, such as BoltHole.Wall or Plate.Face. " +
                (empty.Any(it => it.Missed is not null) ? "If the nearest surface isn't the place that the region is for, correct the part instead. " : "") +
                "Then build again.";
        }
        var missing = needed.Distinct().Except(marked.Select(it => it.Name)).ToList();
        if (missing.Count == 0)
            return null;
        var has = marked.Count == 0 ? "The model marks no regions." : $"The model marks only {List([.. marked.Select(it => it.Name)])}.";
        return $"requirements.yaml refers to {List(missing)}, which the model doesn't mark, so nothing was checked. {has} " +
            $"Mark each place in Build, such as with Regions.Mark(\"{missing[0]}\", ...), and build again.";
    }

    /// <summary>Where the shape is and how far it is from the surface, so that nobody has to guess which way to move it (#286).</summary>
    private static string Where(PartRegion it) => it.Missed is var (shape, surface)
        ? $"The middle of \"{it.Name}\" is at {At(shape)} mm, and the nearest surface is about {Number(Vector3.Distance(shape, surface))} mm away, at {At(surface)} mm. "
        : "";

    private static string At(Vector3 it) => $"({Number(it.X)}, {Number(it.Y)}, {Number(it.Z)})";

    private static string Number(float mm) => (MathF.Round(mm, 2) + 0f).ToString("0.##", CultureInfo.InvariantCulture);

    private static string List(IReadOnlyList<string> names) =>
        $"the region{(names.Count == 1 ? "" : "s")} {string.Join(", ", names.Select(it => $"\"{it}\""))}";
}
