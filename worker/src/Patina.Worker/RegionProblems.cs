using Patina.Geometry;

namespace Patina.Worker;

/// <summary>A load on a region that isn't there would act on nothing, so this stops the build instead.</summary>
internal static class RegionProblems
{
    /// <summary>What is wrong and what to do about it, or null.</summary>
    public static string? Find(IReadOnlyList<PartRegion> marked, IReadOnlyList<string> needed)
    {
        var empty = marked.Where(it => it.AreaMm2 <= 0).Select(it => it.Name).ToList();
        if (empty.Count > 0)
        {
            return $"The model marks {List(empty)}, but none of the part's surface is inside. " +
                "The shape given to Regions.Mark has to reach a little to both sides of the surface. Correct its position and size, " +
                "or use the shape that a building block gives, such as BoltHole.Wall or Plate.Face. Then build again.";
        }
        var missing = needed.Distinct().Except(marked.Select(it => it.Name)).ToList();
        if (missing.Count == 0)
            return null;
        var has = marked.Count == 0 ? "The model marks no regions." : $"The model marks only {List([.. marked.Select(it => it.Name)])}.";
        return $"requirements.yaml refers to {List(missing)}, which the model doesn't mark, so nothing was checked. {has} " +
            $"Mark each place in Build, such as with Regions.Mark(\"{missing[0]}\", ...), and build again.";
    }

    private static string List(IReadOnlyList<string> names) =>
        $"the region{(names.Count == 1 ? "" : "s")} {string.Join(", ", names.Select(it => $"\"{it}\""))}";
}
