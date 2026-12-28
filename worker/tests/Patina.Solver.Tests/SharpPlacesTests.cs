using System.Numerics;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>Which places are left out because their stress may keep growing, and the coarser part to compare with.</summary>
public sealed class SharpPlacesTests
{
    private const double Voxel = 0.5;

    [Theory]
    [InlineData(0, true)]
    [InlineData(0.8, true)] // Under 2 voxels.
    [InlineData(1.2, false)]
    [InlineData(4, false)]
    public void An_inside_corner_needs_a_fillet(double radius, bool isSharp)
    {
        var surface = Corner(radius);
        var found = Sharp(surface).Find(surface, Stress(surface, new Vector3((float)(radius * 0.3) + 0.1f, (float)(radius * 0.3) + 0.1f, 5)));
        Assert.Equal(isSharp ? Patina.Solver.Sharp.Corner : null, found?.Why);
    }

    [Fact]
    public void An_outside_corner_and_a_flat_face_are_not_sharp()
    {
        SurfacePatch[] surface = [.. Corner(0).Select(it => it with { AreaMm2 = -it.AreaMm2 })];
        Assert.Null(Sharp(surface).Find(surface, Stress(surface, new Vector3(0, 0, 5))));
    }

    [Fact]
    public void A_corner_counts_only_where_the_stress_could_become_the_highest()
    {
        var surface = Corner(0);
        // The highest stress is 10 mm away from the corner. Beside the corner there is a share of it.
        double[] With(double share) => [.. surface.Select(it => it.MiddleMm.X > 10 ? 100 : it.MiddleMm.X < 1 && it.MiddleMm.Y < 1 ? 100 * share : 1)];
        Assert.Null(Sharp(surface).Find(surface, With(0.65)));
        Assert.Equal(Patina.Solver.Sharp.Corner, Sharp(surface).Find(surface, With(0.75))?.Why);
    }

    [Fact]
    public void The_edge_of_what_is_held_is_sharp()
    {
        var surface = Corner(8);
        var held = surface.Where(it => it.MiddleMm.X > 18).ToArray();
        var places = Sharp(surface, held);
        Assert.Equal(Patina.Solver.Sharp.Support, places.Find(surface, Stress(surface, new Vector3(17, 0, 5)))?.Why);
        Assert.Null(places.Find(surface, Stress(surface, new Vector3(15, 0, 5))));
    }

    [Fact]
    public void A_stress_that_can_not_be_read_is_passed_over()
    {
        var surface = Corner(0);
        Assert.Null(Sharp(surface).Find(surface, [.. surface.Select(_ => double.NaN)]));
        Assert.Null(Sharp(surface).Find([], []));
    }

    [Fact]
    public void Half_as_many_voxels_hold_the_same_amount_of_material()
    {
        var part = Parts.Shape(21, 14, 6, 0.5, (x, y) => Math.Sqrt((x * x) + (y * y)) - 5);
        var coarser = part.Coarser();
        Assert.Equal((11, 7, 3, 1.0), (coarser.CountX, coarser.CountY, coarser.CountZ, coarser.SizeMm));
        Assert.Equal(Volume(part), Volume(coarser), Volume(part) * 0.005);
        Assert.Equal(VoxelGrid.Full, coarser.Fill(1, 1, 1));
        Assert.Equal(0, coarser.Fill(10, 6, 0));

        static double Volume(VoxelGrid it) => Parts.Places(it.CountX, it.CountY, it.CountZ).Sum(at => it.Fill(at.X, at.Y, at.Z)) * Math.Pow(it.SizeMm, 3) / VoxelGrid.Full;
    }

    private static SharpPlaces Sharp(SurfacePatch[] surface, SurfacePatch[]? held = null) =>
        new(surface, held ?? [], Voxel, TestContext.Current.CancellationToken);

    /// <summary>Highest at one place, and falling away from it.</summary>
    private static double[] Stress(SurfacePatch[] surface, Vector3 at) => [.. surface.Select(it => 100 / (1 + Vector3.Distance(it.MiddleMm, at)))];

    /// <summary>Two faces of 20 × 10 mm that meet along z at a right angle, with material behind both, and a fillet between them.</summary>
    private static SurfacePatch[] Corner(double radius)
    {
        const double step = 0.25;
        var line = new List<(double X, double Y, double OutX, double OutY, double Length)>();
        for (var at = radius + (step / 2); at < 20; at += step)
        {
            line.Add((at, 0, 0, 1, step));
            line.Add((0, at, 1, 0, step));
        }
        var turns = (int)Math.Ceiling(radius * Math.PI / 2 / step);
        for (var i = 0; i < turns; i++)
        {
            var angle = (i + 0.5) / turns * Math.PI / 2;
            line.Add((radius * (1 - Math.Cos(angle)), radius * (1 - Math.Sin(angle)), Math.Cos(angle), Math.Sin(angle), radius * Math.PI / 2 / turns));
        }
        return
        [
            .. from it in line
               from k in Enumerable.Range(0, (int)(10 / step))
               let area = (float)(it.Length * step)
               select new SurfacePatch(new((float)it.X, (float)it.Y, (float)((k + 0.5) * step)), new((float)it.OutX * area, (float)it.OutY * area, 0)),
        ];
    }
}
