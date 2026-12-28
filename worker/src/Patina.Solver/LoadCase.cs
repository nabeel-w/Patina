using System.Numerics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>A small piece of a part's real surface: its middle, and its area times the direction it faces, outwards.</summary>
public readonly record struct SurfacePatch(Vector3 MiddleMm, Vector3 AreaMm2);

/// <summary>A named place on a part. Its patches are smaller than a voxel.</summary>
public sealed record SurfaceRegion(string Name, IReadOnlyList<SurfacePatch> Patches);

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
    /// <summary>The share of a region that may be too thin or too small for the voxels.</summary>
    private const double MostMissing = 0.05;

    /// <summary>The share of a load that may land on a support, as along an edge that both regions share.</summary>
    private const double MostHeld = 0.01;

    // In voxels, from the real surface to a voxel that stands for it. Half a voxel is usual.
    private const double Furthest = 1.5;

    /// <summary>Throws <see cref="SolverException"/> if the load or a support can't be placed. The solver checks that the part is held.</summary>
    /// <param name="originMm">Where node (0, 0, 0) is.</param>
    public static StressProblem Create(
        VoxelGrid part, Vector3 originMm, ElasticMaterial material, IReadOnlyList<SurfaceRegion> regions,
        IReadOnlyList<RegionSupport> supports, RegionLoad load)
    {
        var held = new Dictionary<Node, int>();
        var directions = new Dictionary<Vector3, int>(); // Which directions are held at each patch.
        foreach (var support in supports)
        {
            var axes = (support.X ? 1 : 0) | (support.Y ? 2 : 0) | (support.Z ? 4 : 0);
            foreach (var (patch, voxel, _, _) in Place(part, originMm, Find(regions, support.Region), "support"))
            {
                directions[patch.MiddleMm] = directions.GetValueOrDefault(patch.MiddleMm) | axes;
                foreach (var node in FaceNodes(part, voxel, patch.AreaMm2))
                    held[node] = held.GetValueOrDefault(node) | axes;
            }
        }

        var placed = Place(part, originMm, Find(regions, load.Region), $"load \"{load.Name}\"");
        var area = placed.Sum(it => it.Area);
        // What small features lost is spread over the rest, so that the total stays what was asked for.
        var lost = (load.PressureMPa ?? 0) * (Total(Find(regions, load.Region).Patches) - Total(placed.Select(it => it.Patch)));
        var forces = new Dictionary<Node, Vector3d>();
        var (all, onSupport) = (0.0, 0.0);
        foreach (var (patch, voxel, inside, size) in placed)
        {
            var share = size / area;
            var force = load.ForceN is { } total
                ? new Vector3d(total.X, total.Y, total.Z) * share
                : (new Vector3d(patch.AreaMm2) * -load.PressureMPa!.Value) - (lost * share);
            all += force.Size;
            var fixedHere = directions.GetValueOrDefault(patch.MiddleMm);
            onSupport += new Vector3d((fixedHere & 1) != 0 ? force.X : 0, (fixedHere & 2) != 0 ? force.Y : 0, (fixedHere & 4) != 0 ? force.Z : 0).Size;
            for (var corner = 0; corner < 8; corner++)
            {
                var (x, y, z) = (corner & 1, corner >> 1 & 1, corner >> 2);
                var weight = (x == 0 ? 1 - inside.X : inside.X) * (y == 0 ? 1 - inside.Y : inside.Y) * (z == 0 ? 1 - inside.Z : inside.Z);
                if (weight == 0)
                    continue;
                var node = new Node(voxel.X + x, voxel.Y + y, voxel.Z + z);
                forces[node] = forces.GetValueOrDefault(node) + (force * weight);
            }
        }
        if (onSupport > all * MostHeld)
            throw new SolverException(
                Invariant($"{onSupport / all * 100:0}% of the load \"{load.Name}\" pushes on a place that a support holds still, so it would not load the part. ") +
                "Mark the load and the support on different places.");
        return new StressProblem(
            part, material,
            [.. held.OrderBy(it => (it.Key.Z, it.Key.Y, it.Key.X)).Select(it => new NodeSupport(
                it.Key, (it.Value & 1) != 0 ? 0 : null, (it.Value & 2) != 0 ? 0 : null, (it.Value & 4) != 0 ? 0 : null))],
            [.. forces.OrderBy(it => (it.Key.Z, it.Key.Y, it.Key.X)).Select(it => new NodeForce(it.Key, it.Value.X, it.Value.Y, it.Value.Z))]);
    }

    private static SurfaceRegion Find(IReadOnlyList<SurfaceRegion> regions, string name) =>
        regions.FirstOrDefault(it => it.Name == name)
        ?? throw new SolverException($"The model doesn't mark the region {name}.");

    private static Vector3d Total(IEnumerable<SurfacePatch> patches) =>
        patches.Aggregate(default(Vector3d), (sum, it) => sum + new Vector3d(it.AreaMm2));

    /// <summary>The solid voxel that each patch belongs to, and where in it the patch is, from 0 to 1 in each direction.</summary>
    private static List<(SurfacePatch Patch, Node Voxel, Vector3d Inside, double Area)> Place(
        VoxelGrid part, Vector3 originMm, SurfaceRegion region, string what)
    {
        var placed = new List<(SurfacePatch, Node, Vector3d, double)>();
        var (all, missing) = (0.0, 0.0);
        foreach (var patch in region.Patches)
        {
            var area = new Vector3d(patch.AreaMm2).Size;
            if (area == 0)
                continue;
            all += area;
            var at = new Vector3d(patch.MiddleMm - originMm) * (1 / part.SizeMm);
            if (Nearest(part, at, new Vector3d(patch.AreaMm2) * (1 / area)) is { } found)
                placed.Add((patch, found.Voxel, found.Inside, area));
            else
                missing += area;
        }
        if (all == 0)
            throw new SolverException($"The region {region.Name} of the {what} has no surface.");
        if (missing > all * MostMissing)
            throw new SolverException(Invariant(
                $"{missing / all * 100:0}% of the region {region.Name}, for the {what}, is too thin or too small for {part.SizeMm:0.####} mm voxels. Use smaller voxels."));
        return placed;
    }

    private static (Node Voxel, Vector3d Inside)? Nearest(VoxelGrid part, Vector3d at, Vector3d outwards)
    {
        // Half a voxel into the part is nearly always in the right one.
        var start = at - (outwards * 0.5);
        var (x, y, z) = ((int)Math.Floor(start.X), (int)Math.Floor(start.Y), (int)Math.Floor(start.Z));
        if (part[x, y, z])
            return (new Node(x, y, z), Inside(at, x, y, z));
        (Node, Vector3d)? best = null;
        var least = Furthest;
        for (var k = z - 2; k <= z + 2; k++)
            for (var j = y - 2; j <= y + 2; j++)
                for (var i = x - 2; i <= x + 2; i++)
                {
                    if (!part[i, j, k])
                        continue;
                    var inside = Inside(at, i, j, k);
                    var distance = (at - (inside + new Vector3d(i, j, k))).Size;
                    if (distance < least)
                        (least, best) = (distance, (new Node(i, j, k), inside));
                }
        return best;
    }

    private static Vector3d Inside(Vector3d at, int x, int y, int z) =>
        new(Math.Clamp(at.X - x, 0, 1), Math.Clamp(at.Y - y, 0, 1), Math.Clamp(at.Z - z, 0, 1));

    /// <summary>The corners of the voxel's outer faces that face about the same way as the surface.</summary>
    private static IEnumerable<Node> FaceNodes(VoxelGrid part, Node voxel, Vector3 facing)
    {
        var length = facing.Length();
        var faces = new List<(int Axis, int Side, float Agrees)>();
        for (var axis = 0; axis < 3; axis++)
        {
            var side = facing[axis] >= 0 ? 1 : 0;
            var step = side == 1 ? 1 : -1;
            if (!part[voxel.X + (axis == 0 ? step : 0), voxel.Y + (axis == 1 ? step : 0), voxel.Z + (axis == 2 ? step : 0)])
                faces.Add((axis, side, Math.Abs(facing[axis]) / length));
        }
        // Any surface faces one of the three directions by at least 0.57. If that face is covered, take the best that isn't.
        var chosen = faces.Where(it => it.Agrees >= 0.5f).ToList();
        if (chosen.Count == 0 && faces.Count > 0)
            chosen.Add(faces.MaxBy(it => it.Agrees));
        return
            from face in chosen
            from corner in Enumerable.Range(0, 8)
            where (corner >> face.Axis & 1) == face.Side
            select new Node(voxel.X + (corner & 1), voxel.Y + (corner >> 1 & 1), voxel.Z + (corner >> 2));
    }

    /// <summary>System.Numerics has only single precision, which would lose part of a total.</summary>
    private readonly record struct Vector3d(double X, double Y, double Z)
    {
        public Vector3d(Vector3 it) : this(it.X, it.Y, it.Z) { }

        public double Size => Math.Sqrt((X * X) + (Y * Y) + (Z * Z));

        public static Vector3d operator +(Vector3d a, Vector3d b) => new(a.X + b.X, a.Y + b.Y, a.Z + b.Z);

        public static Vector3d operator -(Vector3d a, Vector3d b) => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);

        public static Vector3d operator *(Vector3d a, double by) => new(a.X * by, a.Y * by, a.Z * by);

        public static Vector3d operator *(double by, Vector3d a) => a * by;
    }
}
