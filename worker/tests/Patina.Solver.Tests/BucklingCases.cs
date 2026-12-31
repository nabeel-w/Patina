using System.Numerics;

namespace Patina.Solver.Tests;

/// <summary>
/// Parts of which it is known when they buckle. Each gives how far off Patina's answer is, as a share of the known one. The limit was set
/// before the first result (docs/decisions.md, row 58) and is never loosened.
/// </summary>
internal static class BucklingCases
{
    private const double Depth = 10;

    /// <summary>
    /// A square column, 20 times as long as it is deep, that is held at its foot and pressed at its free top. Euler, 1744: it bends away at
    /// π²EI / 4L². Engesser, 1891, counts shear too, which takes off 0.1% here.
    /// </summary>
    /// <param name="aside">How far its sides lie beside the voxels, in voxels.</param>
    public static double Column(int voxelsDeep, double aside = VibrationCases.Between)
    {
        const double length = 20 * Depth, force = 1000;
        var (part, origin) = VibrationCases.Bar(voxelsDeep, length, aside, aside);
        var problem = LoadCase.Create(part, origin, Parts.Steel,
            [Parts.Flat("foot", Vector3.Zero, new(0, 0, (float)Depth), new(0, (float)Depth, 0)),
                Parts.Flat("top", new((float)length, 0, 0), new(0, (float)Depth, 0), new(0, 0, (float)Depth))],
            [new RegionSupport("foot", true, true, true)], new RegionLoad("press", "top", new Triple(-force, 0, 0), null));
        const double area = Depth * Depth, inertia = area * area / 12;
        var (modulus, ratio) = (Parts.Steel.YoungsModulusMPa, Parts.Steel.PoissonsRatio);
        var euler = Math.PI * Math.PI * modulus * inertia / (4 * length * length);
        var known = euler / (1 + (euler * 1.2 / (area * modulus / (2 * (1 + ratio)))));
        return (Solve(problem).Times * force / known) - 1;
    }

    /// <summary>
    /// A square plate, 30 times as wide as it is thick, that is pressed from two sides and can't leave its plane at any edge. A thin one bulges
    /// at 4π²D / b²: Timoshenko and Gere, "Theory of Elastic Stability", 2nd edition, 1961, chapter 9.
    /// </summary>
    public static double Plate(int voxelsThick)
    {
        const int width = 30;
        var (count, size) = (width / 2 * voxelsThick, 1.0 / voxelsThick);
        var part = VibrationCases.Sheet(count, voxelsThick, VibrationCases.Between);
        const double stress = 10;
        var supports = Parts.Nodes(part).Where(it => it.X == 0 || it.Y == 0 || it.X == count || it.Y == count).Select(it =>
            new NodeSupport(it, it.X == 0 ? 0 : null, it.Y == 0 ? 0 : null, it.X == count || it.Y == count ? 0 : null));
        var forces =
            from node in Parts.Nodes(part)
            where node.X == count
            let along = node.Y == 0 || node.Y == count ? 0.5 : 1
            let up = (part.Fill(count - 1, 0, node.Z) + part.Fill(count - 1, 0, node.Z - 1)) / 2.0 / VoxelGrid.Full
            select new NodeForce(node, -stress * size * size * along * up, 0, 0);
        var problem = new StressProblem(part, Parts.Steel, [.. supports], [.. forces]);
        var (modulus, ratio) = (Parts.Steel.YoungsModulusMPa, Parts.Steel.PoissonsRatio);
        var known = 4 * Math.PI * Math.PI * modulus / (12 * (1 - (ratio * ratio))) / (width * width);
        return (Solve(problem).Times * stress / known) - 1;
    }

    public static BucklingSolution Solve(StressProblem problem) =>
        new VoxelBucklingSolver().Solve(problem, new VoxelStressSolver().Solve(problem));
}
