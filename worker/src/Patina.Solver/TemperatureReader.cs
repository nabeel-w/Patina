using System.Numerics;

namespace Patina.Solver;

/// <summary>The highest temperature on a surface.</summary>
/// <param name="UnreadShare">The share of the surface that no solid voxel stands for, so that it has no temperature.</param>
public readonly record struct HottestPlace(double Celsius, Vector3 AtMm, double UnreadShare);

/// <summary>
/// Reads temperatures from a heat solution. The temperature is a value at each corner of the voxels, and it changes smoothly, so
/// a place on the real surface gets it from the corners of the solid voxel that stands for that place, by how near each is. The
/// same is done for the movement of a region in <see cref="StressReader"/>.
/// </summary>
public sealed class TemperatureReader
{
    private readonly VoxelGrid _part;
    private readonly Vector3 _originMm;
    private readonly HeatSolution _solution;

    /// <param name="originMm">Where node (0, 0, 0) is.</param>
    public TemperatureReader(VoxelGrid part, Vector3 originMm, HeatSolution solution) =>
        (_part, _originMm, _solution) = (part, originMm, solution);

    /// <summary>What it reads.</summary>
    public HeatSolution Solution => _solution;

    /// <summary>The temperature on each patch, in °C. It isn't a number where no solid voxel stands for the patch.</summary>
    public double[] Read(IReadOnlyList<SurfacePatch> surface, CancellationToken cancel = default)
    {
        var found = new double[surface.Count];
        Parallel.For(0, surface.Count, new ParallelOptions { CancellationToken = cancel }, i => found[i] = At(surface[i]) ?? double.NaN);
        return found;
    }

    /// <summary>The temperature at a place on the surface, or null if no solid voxel stands for it.</summary>
    public double? At(SurfacePatch patch)
    {
        if (RegionPlaces.Locate(_part, _originMm, patch) is not var (voxel, inside))
            return null;
        var sum = 0.0;
        foreach (var (node, share) in RegionPlaces.Corners(voxel, inside))
        {
            if (_solution.Celsius(node) is not { } celsius)
                return null;
            sum += share * celsius;
        }
        return sum;
    }

    /// <summary>The hottest of these patches, or null if none has a temperature.</summary>
    /// <param name="found">What <see cref="Read"/> gave for the same patches.</param>
    public static HottestPlace? Peak(IReadOnlyList<SurfacePatch> surface, double[] found)
    {
        var (best, all, unread) = (-1, 0.0, 0.0);
        for (var i = 0; i < found.Length; i++)
        {
            var area = surface[i].AreaMm2.Length();
            all += area;
            if (double.IsNaN(found[i]))
                unread += area;
            else if (best < 0 || found[i] > found[best])
                best = i;
        }
        return best < 0 ? null : new HottestPlace(found[best], surface[best].MiddleMm, all > 0 ? unread / all : 1);
    }
}
