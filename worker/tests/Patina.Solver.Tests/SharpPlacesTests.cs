using System.Numerics;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>Which places are left out because their stress may keep growing, and the coarser part to compare with.</summary>
public sealed class SharpPlacesTests
{
    private const double Voxel = 0.5;

    // Node (0, 0, 0) of every part here. The corner is at x = 0 and y = 0.
    private static readonly Vector3 Origin = new(-10, -10, 0);

    [Theory]
    [InlineData(0, true)]
    [InlineData(1, true)] // 2 voxels.
    [InlineData(2.5, false)] // 5 voxels.
    [InlineData(4, false)]
    public void An_inside_corner_needs_a_fillet(double radius, bool isSharp)
    {
        var surface = Corner(radius);
        var middle = (float)(radius * (1 - Math.Sqrt(0.5)));
        var found = Sharp(radius, surface).Find(surface, Stress(surface, new Vector3(middle, middle, 5)));
        Assert.Equal(isSharp ? Patina.Solver.Sharp.Corner : null, found?.Why);
    }

    [Theory]
    [InlineData(20, false)] // Its stress grows by 13% when voxels are halved, so the comparison of two sizes catches it.
    [InlineData(45, true)]
    [InlineData(60, true)]
    public void A_corner_need_not_be_square(double turn, bool isSharp)
    {
        // Solid below y = 0, and below a slope that rises from x = 0.
        var (cos, sin) = (Math.Cos(turn * Math.PI / 180), Math.Sin(turn * Math.PI / 180));
        var part = Parts.Shape(40, 40, 20, Voxel, (x, y) => Math.Min(y - 10, ((y - 10) * cos) - ((x - 10) * sin)));
        SurfacePatch[] surface = [new(new(-0.2f, 0, 5), new(0, 0.1f, 0)), new(new(-6, 0, 5), new(0, 0.1f, 0))];
        var places = new SharpPlaces(part, Origin, surface, [], TestContext.Current.CancellationToken);
        Assert.Equal(isSharp, places.Find([surface[0]], [1]) is not null);
        Assert.Null(places.Find([surface[1]], [1]));
    }

    [Fact]
    public void An_outside_corner_is_not_sharp()
    {
        var part = Parts.Shape(60, 60, 20, Voxel, (x, y) => Math.Max(10 - x, 10 - y));
        SurfacePatch[] surface = [.. Corner(0).Select(it => it with { AreaMm2 = -it.AreaMm2 })];
        var places = new SharpPlaces(part, Origin, surface, [], TestContext.Current.CancellationToken);
        Assert.Null(places.Find(surface, Stress(surface, new Vector3(0, 0, 5))));
    }

    [Fact]
    public void A_corner_counts_only_where_the_stress_could_become_the_highest()
    {
        var surface = Corner(0);
        // The highest stress is 10 mm away from the corner. Beside the corner there is a share of it.
        double[] With(double share) => [.. surface.Select(it => it.MiddleMm.X > 10 ? 100 : it.MiddleMm.X < 1 && it.MiddleMm.Y < 1 ? 100 * share : 1)];
        Assert.Null(Sharp(0, surface).Find(surface, With(0.65)));
        Assert.Equal(Patina.Solver.Sharp.Corner, Sharp(0, surface).Find(surface, With(0.75))?.Why);
    }

    [Fact]
    public void The_edge_of_what_is_held_is_sharp_but_not_its_middle()
    {
        // The last 10 mm of the lower face, up to its end at x = 20.
        var surface = Corner(4);
        var held = new SurfaceRegion("held", [.. surface.Where(it => it.MiddleMm.X > 10)]);
        foreach (var places in new[] { Sharp(4, surface, new HeldSurface(held, true, true, true)), Sharp(4, surface, new HeldSurface(held, false, true, false)) })
        {
            Assert.Equal(Patina.Solver.Sharp.Support, places.Find(surface, Stress(surface, new Vector3(10, 0, 5)))?.Why);
            Assert.Null(places.Find(surface, Stress(surface, new Vector3(15, 0, 5))));
            Assert.Null(places.Find(surface, Stress(surface, new Vector3(7, 0, 5))));
        }
    }

    [Fact]
    public void A_whole_face_held_like_a_mirror_has_no_sharp_edge()
    {
        // The end of a bar, and its top. Only the first is held.
        var part = Parts.Box(40, 20, 20, Voxel);
        var end = Parts.Flat("end", Vector3.Zero, new(0, 0, 10), new(0, 10, 0));
        var top = Parts.Flat("top", new(0, 0, 10), new(20, 0, 0), new(0, 10, 0));
        SurfacePatch[] surface = [.. end.Patches, .. top.Patches];
        bool IsSharp(bool alongY) => new SharpPlaces(part, Vector3.Zero, surface, [new HeldSurface(end, true, alongY, false)], TestContext.Current.CancellationToken)
            .Find(surface, Stress(surface, new Vector3(0, 5, 10))) is not null;
        Assert.False(IsSharp(alongY: false));
        Assert.True(IsSharp(alongY: true));
    }

    [Fact]
    public void A_stress_that_can_not_be_read_is_passed_over()
    {
        var surface = Corner(0);
        Assert.Null(Sharp(0, surface).Find(surface, [.. surface.Select(_ => double.NaN)]));
        Assert.Null(Sharp(0, surface).Find([], []));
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

    /// <summary>Solid to the left of x = 0 and below y = 0, with a fillet between the two.</summary>
    private static SharpPlaces Sharp(double radius, SurfacePatch[] surface, params HeldSurface[] held)
    {
        var part = Parts.Shape(60, 60, 20, Voxel, (right, up) =>
        {
            var (x, y) = (right - 10, up - 10);
            return x < radius && y < radius && x > 0 && y > 0
                ? radius - Math.Sqrt(((radius - x) * (radius - x)) + ((radius - y) * (radius - y)))
                : Math.Min(x, y);
        });
        return new SharpPlaces(part, Origin, surface, held, TestContext.Current.CancellationToken);
    }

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
