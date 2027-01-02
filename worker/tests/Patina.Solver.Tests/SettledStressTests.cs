using System.Numerics;
using Patina.Checks;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>What settles a stress beside a sharp place, and what is still known where one isn't settled (#297).</summary>
public sealed class SettledStressTests
{
    // How thick the bars are, in voxels, and how far the shape lies off them.
    public static TheoryData<int, double> Bars => new() { { 16, 0 }, { 16, 0.5 }, { 24, 0 }, { 24, 0.5 }, { 32, 0 }, { 32, 0.5 } };

    /// <summary>
    /// Two bars that meet at a right angle, held at the end of one and pushed at the end of the other. docs/simulation.md has the
    /// numbers, and the advice beside a sharp corner names this radius.
    /// </summary>
    [Theory]
    [MemberData(nameof(Bars))]
    public void A_fillet_of_the_advised_radius_settles_the_stress(int thick, double off)
    {
        Assert.InRange(Differ(thick, SimulationChecks.SettledRadiusVoxels, off), 0, SimulationChecks.MostDifference);
        // Half of it doesn't, so a smaller number would be wrong advice.
        Assert.InRange(Differ(thick, SimulationChecks.SettledRadiusVoxels / 2, off), SimulationChecks.MostDifference, 1);
    }

    private static double Differ(int thick, double radius, double off)
    {
        var count = (3 * thick) + 2;
        var corner = off + thick;
        var part = Parts.Shape(count, count, 8, 1, (x, y) =>
        {
            var metal = Math.Min(x - corner, y - corner);
            if (metal >= 0 && x < corner + radius && y < corner + radius)
                metal = Math.Min(metal, radius - Math.Sqrt(Math.Pow(corner + radius - x, 2) + Math.Pow(corner + radius - y, 2)));
            return Math.Max(metal, Math.Max(off - x, off - y));
        });
        List<SurfacePatch> surface = [];
        for (var degree = 0.5; degree < 90; degree++)
        {
            var (sin, cos) = Math.SinCos(degree * Math.PI / 180);
            surface.Add(new(new((float)(corner + (radius * (1 - cos))), (float)(corner + (radius * (1 - sin))), 4), new((float)cos, (float)sin, 0)));
        }
        for (var at = corner + radius; at < 2 * corner; at += 0.5)
        {
            surface.Add(new(new((float)corner, (float)at, 4), Vector3.UnitX));
            surface.Add(new(new((float)at, (float)corner, 4), Vector3.UnitY));
        }
        var (fine, coarse) = (Read(part), Read(part.Coarser()));
        return TwoSizes.Compare(fine.Max(), coarse.Max(), default, fine, coarse).Difference;

        double[] Read(VoxelGrid it)
        {
            var nodes = Parts.Nodes(it).Where(node => Touches(it, node)).ToArray();
            var problem = new StressProblem(it, Parts.Steel,
                [
                    .. nodes.Where(node => node.Y == it.CountY).Select(Parts.Fixed),
                    .. nodes.Where(node => node.Y != it.CountY && (node.Z == 0 || node.Z == it.CountZ)).Select(node => new NodeSupport(node, null, null, 0)),
                ],
                [.. Parts.OnEnd(it, 0, -100, 0).Where(force => Touches(it, force.Node))]);
            return Solve(problem).Read(surface, TestContext.Current.CancellationToken);
        }
    }

    /// <summary>
    /// A bar that is held at one end and pushed at the other. At the end that is held its stress grows without end. Away from there it
    /// is 6 F a / (b h²), where a is the distance to the force. The limit, 10%, was set before the first result.
    /// </summary>
    [Theory]
    [InlineData(8)]
    [InlineData(12)]
    [InlineData(20)]
    public void Away_from_what_is_held_the_stress_is_right(int high)
    {
        const double force = 100;
        var (length, wide) = (8 * high, high);
        var part = Parts.Box(length, wide, high);
        var end = Parts.Flat("end", Vector3.Zero, new(0, 0, high), new(0, wide, 0));
        var top = Parts.Flat("top", new(0, 0, high), new(length, 0, 0), new(0, wide, 0));
        SurfacePatch[] surface = [.. end.Patches, .. top.Patches];
        var places = new SharpPlaces(part, Vector3.Zero, surface, [new HeldSurface(end, true, true, true)], TestContext.Current.CancellationToken);
        var (fine, coarse) = (Read(part), Read(part.Coarser()));

        Assert.Equal(Sharp.Support, places.Find(top.Patches, fine)?.Why);
        var away = places.Away(top.Patches, fine);

        var at = top.Patches[away[0]].MiddleMm;
        Assert.True(at.X > 6, $"{at} is beside the end that is held.");
        var known = 6 * force * (length - at.X) / (wide * high * high);
        Assert.InRange(fine[away[0]], known * 0.9, known * 1.1);
        Assert.InRange(coarse[away[0]], known * 0.9, known * 1.1);
        // Never more than the highest anywhere, so a limit that it misses is missed by the part too.
        Assert.True(fine[away[0]] <= fine.Max());

        double[] Read(VoxelGrid it) => Solve(new StressProblem(it, Parts.Steel,
            [.. Parts.Nodes(it).Where(node => node.X == 0).Select(Parts.Fixed)], [.. Parts.OnEnd(it, 0, 0, -force)])).Read(top.Patches, TestContext.Current.CancellationToken);
    }

    [Fact]
    public void Where_everything_is_beside_something_sharp_nothing_is_away_from_it()
    {
        var part = Parts.Box(6, 6, 6);
        var end = Parts.Flat("end", Vector3.Zero, new(0, 0, 6), new(0, 6, 0));
        var top = Parts.Flat("top", new(0, 0, 6), new(6, 0, 0), new(0, 6, 0));
        var places = new SharpPlaces(part, Vector3.Zero, [.. end.Patches, .. top.Patches], [new HeldSurface(end, true, true, true)], TestContext.Current.CancellationToken);
        Assert.Empty(places.Away([top.Patches[0]], [1]));
        Assert.Empty(places.Away([top.Patches[^1]], [double.NaN]));
    }

    private static bool Touches(VoxelGrid part, Node node) => Parts.Places(2, 2, 2).Any(it => // A voxel that is less than 5% full is left out.
        node.X - it.X is var x && node.Y - it.Y is var y && node.Z - it.Z is var z
        && x >= 0 && y >= 0 && z >= 0 && x < part.CountX && y < part.CountY && z < part.CountZ && part.Fill(x, y, z) >= VoxelGrid.Full / 10);

    private static StressReader Solve(StressProblem problem) =>
        new(problem.Part, Vector3.Zero, new VoxelStressSolver().Solve(problem, cancel: TestContext.Current.CancellationToken));
}
