using System.Globalization;
using System.Numerics;
using Patina.Geometry;
using Patina.Protocol;

namespace Patina.Worker;

/// <summary>
/// Holds the regions to the limits that the user approved (#89). A model marks its own regions, so without this an agent could
/// lower a stress by moving or shrinking the place that a load acts on. A result that depends on such a place is then open,
/// never a pass or a fail.
/// </summary>
internal static class RegionLocks
{
    public static bool IsUsable(RegionLock it) =>
        double.IsFinite(it.MinAreaMm2) && it.MinAreaMm2 > 0
        && double.IsFinite(it.MinMm.X + it.MinMm.Y + it.MinMm.Z + it.MaxMm.X + it.MaxMm.Y + it.MaxMm.Z)
        && it.MinMm.X <= it.MaxMm.X && it.MinMm.Y <= it.MaxMm.Y && it.MinMm.Z <= it.MaxMm.Z;

    /// <summary>Why this requirement can't be answered, or null if every region it depends on keeps to its limits.</summary>
    /// <param name="usesHeat">Whether its check depends on where heat goes in and out.</param>
    /// <param name="shakes">Whether its check is about how the held part shakes, with what it carries.</param>
    /// <param name="wholeAreaMm2">The area of a region up to the edges of its faces, or null if it couldn't be measured.</param>
    public static string? Problem(Requirement asked, Requirements requirements, bool usesHeat, bool shakes, IReadOnlyList<PartRegion> marked, Func<string, double?> wholeAreaMm2, float voxelSizeMm)
    {
        if (requirements.Locks is not { Count: > 0 } locks)
            return null;
        // Every support acts together with each load, so one that moves changes the answer for all of them.
        var used = new HashSet<string?> { asked.Region, asked.From };
        if (asked.Load is not null)
        {
            used.UnionWith((requirements.Loads ?? []).Where(it => it.Name == asked.Load).Select(it => it.Region));
            used.UnionWith((requirements.Supports ?? []).Select(it => it.Region));
        }
        if (shakes)
            used.UnionWith((requirements.Supports ?? []).Select(it => it.Region).Concat((requirements.Carries ?? []).Select(it => it.Region)));
        // What the heat does to a load that counts it depends on where it goes in and out.
        if (usesHeat || (asked.Load is not null && (requirements.Loads ?? []).Any(it => it.Name == asked.Load && it.StressFreeCelsius is not null)))
            used.UnionWith((requirements.Heat ?? []).Select(it => it.Region));
        var problems = locks.Where(it => used.Contains(it.Region)).Select(it => Problem(it, marked, wholeAreaMm2, voxelSizeMm)).OfType<string>().ToList();
        return problems.Count == 0 ? null
            : $"{string.Join(" ", problems)} So this isn't the question that the user approved, and it has no answer. " +
              "Put the region back where it was, or ask the user to approve other limits for it.";
    }

    /// <summary>The regions with a load, a support, a carried mass or heat on them, and those that a requirement is limited to.</summary>
    public static IEnumerable<string> Carrying(Requirements requirements) =>
        (requirements.Loads ?? []).Select(it => it.Region).OfType<string>()
            .Concat((requirements.Supports ?? []).Select(it => it.Region))
            .Concat((requirements.Carries ?? []).Select(it => it.Region))
            .Concat((requirements.Heat ?? []).Select(it => it.Region))
            .Concat(requirements.List.Select(it => it.Region).OfType<string>()).Distinct();

    private static string? Problem(RegionLock it, IReadOnlyList<PartRegion> marked, Func<string, double?> wholeAreaMm2, float voxelSizeMm)
    {
        if (marked.FirstOrDefault(region => region.Name == it.Region) is not { AreaMm2: > 0 } found)
            return $"The model doesn't mark the region \"{it.Region}\" on the part's surface.";
        // Marks stay clear of the edges of a face by over a voxel, so the marked area alone would depend on the voxel size.
        if (wholeAreaMm2(it.Region) is not { } area)
            return $"There was no time left to measure the region \"{it.Region}\".";
        if (area < it.MinAreaMm2)
            return $"The region \"{it.Region}\" has {Number(area)} mm² of surface, and the requirements ask for at least {Number(it.MinAreaMm2)} mm².";
        // Whole triangles count, so a mark that doesn't stay clear of the edges can reach up to a voxel further than it should.
        var (low, high) = (Vector(it.MinMm) - new Vector3(voxelSizeMm), Vector(it.MaxMm) + new Vector3(voxelSizeMm));
        var isInside = Vector3.Min(found.MinMm, low) == low && Vector3.Max(found.MaxMm, high) == high;
        return isInside ? null
            : $"The region \"{it.Region}\" reaches from {Place(found.MinMm)} to {Place(found.MaxMm)} mm, and the requirements keep it " +
              $"between {Place(Vector(it.MinMm))} and {Place(Vector(it.MaxMm))} mm.";
    }

    private static Vector3 Vector(Point it) => new((float)it.X, (float)it.Y, (float)it.Z);

    private static string Place(Vector3 at) => $"({Number(at.X)}, {Number(at.Y)}, {Number(at.Z)})";

    // Adding zero turns -0 into 0.
    private static string Number(double value) => (Math.Round(value, 2) + 0.0).ToString("0.##", CultureInfo.InvariantCulture);
}
