using System.Numerics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>A held part, and what it carries. It asks at which frequency the part shakes by itself.</summary>
/// <param name="DensityKgPerMm3">Of the material.</param>
/// <param name="Supports">They hold their places still, so each movement that they give is 0.</param>
public sealed record VibrationProblem(
    VoxelGrid Part, ElasticMaterial Material, double DensityKgPerMm3, IReadOnlyList<NodeSupport> Supports, IReadOnlyList<CarriedMass> Carried);

/// <summary>Something heavy that the part carries, such as a motor on a face.</summary>
/// <param name="OffsetMm">From the middle of the region to the middle of the mass.</param>
public sealed record RegionMass(string Region, double Kg, Triple OffsetMm);

/// <summary>
/// A mass at one point, which goes along with the average movement and turning of some nodes. So it doesn't make them stiffer, as
/// something rigid would. How it resists being turned itself is left out.
/// </summary>
/// <param name="Follows">For each node, how much of it the mass takes over: its movement along x, y and z for each of the node's.</param>
public sealed record CarriedMass(double Kg, IReadOnlyList<(Node Node, double[] Share)> Follows)
{
    /// <summary>The share of a mass that may be on held nodes, where it wouldn't shake. The same as for a load.</summary>
    private const double MostHeld = 0.05;

    /// <summary>Puts every support and mass from requirements.yaml on the voxels. Throws <see cref="SolverException"/> if one can't be placed.</summary>
    /// <param name="originMm">Where node (0, 0, 0) is.</param>
    public static VibrationProblem Create(
        VoxelGrid part, Vector3 originMm, ElasticMaterial material, double densityKgPerMm3, IReadOnlyList<SurfaceRegion> regions,
        IReadOnlyList<RegionSupport> supports, IReadOnlyList<RegionMass> masses)
    {
        var held = LoadCase.Create(part, originMm, material, regions, supports, null).Supports;
        var isHeld = held.ToDictionary(it => it.Node, it => new[] { it.XMm, it.YMm, it.ZMm }.Count(axis => axis is not null) / 3.0);
        return new VibrationProblem(part, material, densityKgPerMm3, held, [.. masses.Select(it => Place(part, originMm, regions, it, isHeld))]);
    }

    private static CarriedMass Place(
        VoxelGrid part, Vector3 originMm, IReadOnlyList<SurfaceRegion> regions, RegionMass mass, Dictionary<Node, double> held)
    {
        var region = RegionPlaces.Find(regions, mass.Region);
        var placed = RegionPlaces.Place(part, originMm, region, "carried mass");
        var area = placed.Sum(it => it.Area);
        var shares = new Dictionary<Node, double>();
        foreach (var (_, voxel, inside, size) in placed)
            foreach (var (node, share) in RegionPlaces.Corners(voxel, inside))
                shares[node] = shares.GetValueOrDefault(node) + (share * size / area);
        var onSupport = shares.Sum(it => it.Value * held.GetValueOrDefault(it.Key));
        if (onSupport > MostHeld)
            throw new SolverException(
                Invariant($"{onSupport * 100:0}% of what the region {mass.Region} carries is on a place that a support holds still, so it would not shake. ") +
                "Mark what is carried and what is held on different places.");
        // The middle of the real surface, because the nodes lie up to half a voxel beside it.
        var middle = placed.Aggregate(default(Vector3d), (sum, it) => sum + (new Vector3d(it.Patch.MiddleMm - originMm) * (it.Area / area)));
        var offset = mass.OffsetMm;
        return Following(part.SizeMm, mass.Kg, [.. shares.OrderBy(it => (it.Key.Z, it.Key.Y, it.Key.X)).Select(it => (it.Key, it.Value))],
            middle + new Vector3d(offset.X, offset.Y, offset.Z));
    }

    /// <summary>A mass that follows some nodes, each as much as its share. The shares add up to 1.</summary>
    internal static CarriedMass Following(double sizeMm, double kg, IReadOnlyList<(Node Node, double Share)> nodes, Vector3d at)
    {
        Vector3d Place(Node it) => new Vector3d(it.X, it.Y, it.Z) * sizeMm;
        var middle = nodes.Aggregate(default(Vector3d), (sum, it) => sum + (Place(it.Node) * it.Share));
        var arm = at - middle;
        // The turning that fits the movements best is this matrix, turned round, times how much they go round the middle.
        var spread = new double[3, 3];
        foreach (var (node, share) in nodes)
        {
            var out_ = Place(node) - middle;
            double[] away = [out_.X, out_.Y, out_.Z];
            var square = out_.Size * out_.Size;
            for (var i = 0; i < 3; i++)
                for (var j = 0; j < 3; j++)
                    spread[i, j] += share * ((i == j ? square : 0) - (away[i] * away[j]));
        }
        var turning = arm.Size == 0 ? new double[3, 3] : Inverse(spread);
        return new CarriedMass(kg, [.. nodes.Select(it => (it.Node, Share(Place(it.Node) - middle, it.Share)))]);

        double[] Share(Vector3d away, double share)
        {
            var follows = new double[9];
            for (var axis = 0; axis < 3; axis++)
            {
                var moved = new Vector3d(axis == 0 ? share : 0, axis == 1 ? share : 0, axis == 2 ? share : 0);
                var round = Cross(away, moved);
                var turned = Cross(new Vector3d(Row(0), Row(1), Row(2)), arm);
                (follows[axis], follows[3 + axis], follows[6 + axis]) = (moved.X + turned.X, moved.Y + turned.Y, moved.Z + turned.Z);

                double Row(int i) => (turning[i, 0] * round.X) + (turning[i, 1] * round.Y) + (turning[i, 2] * round.Z);
            }
            return follows;
        }
    }

    private static Vector3d Cross(Vector3d a, Vector3d b) =>
        new((a.Y * b.Z) - (a.Z * b.Y), (a.Z * b.X) - (a.X * b.Z), (a.X * b.Y) - (a.Y * b.X));

    private static double[,] Inverse(double[,] m)
    {
        double Minor(int i, int j)
        {
            var (a, b, c, d) = ((i + 1) % 3, (i + 2) % 3, (j + 1) % 3, (j + 2) % 3);
            return (m[a, c] * m[b, d]) - (m[a, d] * m[b, c]);
        }
        var all = (m[0, 0] * Minor(0, 0)) + (m[0, 1] * Minor(0, 1)) + (m[0, 2] * Minor(0, 2));
        var size = m[0, 0] + m[1, 1] + m[2, 2];
        if (!(all > size * size * size * 1e-9))
            throw new SolverException("What carries a mass is hardly more than a line, so nothing says how the mass turns with it. Mark a larger surface.");
        var inverse = new double[3, 3];
        for (var i = 0; i < 3; i++)
            for (var j = 0; j < 3; j++)
                inverse[j, i] = Minor(i, j) / all;
        return inverse;
    }
}
