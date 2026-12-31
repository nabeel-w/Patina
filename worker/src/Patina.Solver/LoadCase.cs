using System.Numerics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>Either a total force, shared over the region by area, or a pressure into the surface. A negative pressure pulls.</summary>
public sealed record RegionLoad(string Name, string Region, Triple? ForceN, double? PressureMPa);

/// <summary>A region that can't move in the directions that are true.</summary>
public sealed record RegionSupport(string Region, bool X, bool Y, bool Z);

/// <summary>
/// Puts one load and every support from requirements.yaml on the voxels of a part.
/// <para>
/// Voxels turn a slope into stairs, which have more area than the slope. So the area and the direction come from the real
/// surface, and each patch of it passes its share to the nearest solid voxel. The total is therefore the same at any voxel
/// size.
/// </para>
/// </summary>
public static class LoadCase
{
    /// <summary>
    /// The share of a load that may land on held nodes, where it doesn't load the part. Along an edge that a load and a support
    /// share, that is half a voxel's worth, and less with smaller voxels.
    /// </summary>
    private const double MostHeld = 0.05;

    /// <summary>Throws <see cref="SolverException"/> if the load or a support can't be placed. The solver checks that the part is held.</summary>
    /// <param name="originMm">Where node (0, 0, 0) is.</param>
    /// <param name="load">Null for a part that only its temperatures load.</param>
    public static StressProblem Create(
        VoxelGrid part, Vector3 originMm, ElasticMaterial material, IReadOnlyList<SurfaceRegion> regions,
        IReadOnlyList<RegionSupport> supports, RegionLoad? load)
    {
        var held = new Dictionary<Node, int>();
        foreach (var support in supports)
        {
            var axes = (support.X ? 1 : 0) | (support.Y ? 2 : 0) | (support.Z ? 4 : 0);
            foreach (var (patch, voxel, _, _) in RegionPlaces.Place(part, originMm, RegionPlaces.Find(regions, support.Region), "support"))
                foreach (var node in RegionPlaces.FaceNodes(part, voxel, patch.AreaMm2))
                    held[node] = held.GetValueOrDefault(node) | axes;
        }

        var forces = load is null ? [] : Forces(part, originMm, regions, load, held);
        return new StressProblem(
            part, material,
            [.. held.OrderBy(it => (it.Key.Z, it.Key.Y, it.Key.X)).Select(it => new NodeSupport(
                it.Key, (it.Value & 1) != 0 ? 0 : null, (it.Value & 2) != 0 ? 0 : null, (it.Value & 4) != 0 ? 0 : null))],
            [.. forces.OrderBy(it => (it.Key.Z, it.Key.Y, it.Key.X)).Select(it => new NodeForce(it.Key, it.Value.X, it.Value.Y, it.Value.Z))]);
    }

    /// <summary>The share of a load that each node carries.</summary>
    private static Dictionary<Node, Vector3d> Forces(
        VoxelGrid part, Vector3 originMm, IReadOnlyList<SurfaceRegion> regions, RegionLoad load, Dictionary<Node, int> held)
    {
        var region = RegionPlaces.Find(regions, load.Region);
        if (load.PressureMPa is not null)
            region = region.WithEdges;
        var placed = RegionPlaces.Place(part, originMm, region, $"load \"{load.Name}\"");
        var area = placed.Sum(it => it.Area);
        var pressure = load.PressureMPa ?? 0;
        // What small features lost is spread over the rest, so that the total stays what was asked for.
        var lost = pressure * (Total(region.Patches) - Total(placed.Select(it => it.Patch)));
        var forces = new Dictionary<Node, Vector3d>();
        var (all, onSupport) = (0.0, 0.0);
        foreach (var (patch, voxel, inside, size) in placed)
        {
            var share = size / area;
            var force = load.ForceN is { } total
                ? new Vector3d(total.X, total.Y, total.Z) * share
                : (new Vector3d(patch.AreaMm2) * -pressure) - (lost * share);
            all += force.Size;
            foreach (var (node, weight) in RegionPlaces.Corners(voxel, inside))
            {
                forces[node] = forces.GetValueOrDefault(node) + (force * weight);
                var axes = held.GetValueOrDefault(node);
                onSupport += new Vector3d((axes & 1) != 0 ? force.X : 0, (axes & 2) != 0 ? force.Y : 0, (axes & 4) != 0 ? force.Z : 0).Size * weight;
            }
        }
        if (onSupport > all * MostHeld)
            throw new SolverException(
                Invariant($"{onSupport / all * 100:0}% of the load \"{load.Name}\" pushes on a place that a support holds still, so it would not load the part. ") +
                "Mark the load and the support on different places. If they only meet along an edge, use smaller voxels.");
        return forces;
    }

    private static Vector3d Total(IEnumerable<SurfacePatch> patches) =>
        patches.Aggregate(default(Vector3d), (sum, it) => sum + new Vector3d(it.AreaMm2));
}
