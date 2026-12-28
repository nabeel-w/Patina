using System.Numerics;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>That a stress and a movement read from stepped voxels are those of the real shape.</summary>
public sealed class StressReaderTests
{
    [Theory]
    [InlineData(10, 4)]
    [InlineData(10, 12)]
    [InlineData(26.565, 8)]
    [InlineData(45, 8)]
    public void A_tilted_bar_has_one_stress_whatever_the_steps_of_its_surface(double degrees, int width)
    {
        // Its ends move apart evenly, so the stress is the stretch times Young's modulus everywhere: 200 MPa.
        const double stretch = 1e-3;
        var (cos, sin) = (Math.Cos(degrees * Math.PI / 180), Math.Sin(degrees * Math.PI / 180));
        double length = 5 * width;
        var box = (int)(length + width) + 4;
        (double Along, double Across) Local(double x, double y) =>
            (((x - (box / 2.0)) * cos) + ((y - (box / 2.0)) * sin), ((y - (box / 2.0)) * cos) - ((x - (box / 2.0)) * sin));
        var part = Parts.Shape(box, box, 4, 1, (x, y) =>
        {
            var (along, across) = Local(x, y);
            return Math.Max(Math.Abs(across) - (width / 2.0), Math.Abs(along) - (length / 2));
        });
        var supports =
            from node in Solid(part)
            let at = Local(node.X, node.Y)
            let isEnd = Math.Abs(at.Along) > (length / 2) - 2
            let along = stretch * at.Along
            let across = -0.3 * stretch * at.Across
            where isEnd || node.Z == 0
            select new NodeSupport(node, isEnd ? (along * cos) - (across * sin) : null, isEnd ? (along * sin) + (across * cos) : null, node.Z == 0 ? 0 : null);
        var reader = Read(part, new StressProblem(part, Parts.Steel, [.. supports], []));

        // Both long sides, away from the ends.
        var sides =
            from i in Enumerable.Range(0, 100)
            from side in new[] { -1, 1 }
            let along = ((i / 99.0) - 0.5) * length / 2
            let across = side * width / 2.0
            select new SurfacePatch(
                new((float)((along * cos) - (across * sin) + (box / 2.0)), (float)((along * sin) + (across * cos) + (box / 2.0)), 2),
                new((float)(-side * sin), (float)(side * cos), 0));
        Assert.All(sides, it => Assert.Equal(200, reader.StressAt(it)!.Value.VonMises, 200 * 0.05));
    }

    [Theory]
    [InlineData(20)]
    [InlineData(32)]
    public void The_peak_at_a_hole_settles_instead_of_growing(int across)
    {
        // A quarter of a plate 40 mm wide with a 10 mm hole, pulled with 100 MPa. Peterson's Stress Concentration Factors, chart 4.1.
        var size = 10.0 / across;
        const double left = 1 - (10.0 / 40);
        var expected = 100 / left * (2 + (0.284 * left) - (0.600 * left * left) + (1.32 * left * left * left));
        var part = Parts.Shape(3 * across, 2 * across, 2, size, (x, y) => 5 - Math.Sqrt((x * x) + (y * y)));
        var forces = Parts.OnEnd(part, 100 * 20 * 2 * size, 0, 0);
        var reader = Read(part, new StressProblem(part, Parts.Steel, [.. Mirrors(part)], [.. forces]));

        // The highest stress is at the top of the hole, on the plane of symmetry. A fit there would need the voxels of the other
        // quarter, so it is read a little beside it, where it is 1% lower.
        var peak = Peak(reader, Round(5, -1, size, 4, 90))!.Value;
        Assert.Equal(expected, peak.VonMisesMPa, expected * 0.1);
        Assert.InRange(peak.AtMm.Y, 4.8, 5);
        Assert.Equal(0, peak.UnreadShare);
    }

    [Fact]
    public void The_stress_inside_a_thick_pipe_under_pressure_is_that_of_Lame()
    {
        // A quarter of it, with radii of 5 and 10 mm and 10 MPa inside. Roark's Formulas for Stress and Strain, table 13.5.
        const double size = 0.25;
        var part = Parts.Shape(41, 41, 2, size, (x, y) => Math.Abs(Math.Sqrt((x * x) + (y * y)) - 7.5) - 2.5);
        var inside = new SurfaceRegion("inside", Round(5, -1, size, 0, 90));
        var problem = LoadCase.Create(part, Vector3.Zero, Parts.Steel, [inside], [], new RegionLoad("pressure", "inside", null, 10));
        var reader = Read(part, problem with { Supports = [.. Mirrors(part)] });

        var (around, inwards) = (10 * 125.0 / 75, -10.0);
        var expected = Math.Sqrt((around * around) - (around * inwards) + (inwards * inwards));
        Assert.Equal(expected, Peak(reader, Round(5, -1, size, 10, 80))!.Value.VonMisesMPa, expected * 0.05);
    }

    // This is what the 10% of SimulationChecks.MostDifference is worth. The error allowed is the one in docs/decisions.md, row 32.
    // The worst case we found is the pipe at 12 voxels, which reads 5.5% low.
    [Theory]
    [InlineData(true, 12, false)]
    [InlineData(true, 16, false)]
    [InlineData(true, 32, true)]
    [InlineData(false, 12, true)]
    [InlineData(false, 32, true)]
    public void Where_two_voxel_sizes_agree_the_finer_is_within_its_limit(bool isHole, int voxels, bool agree)
    {
        var (exact, solve) = isHole ? Hole(voxels) : Pipe(voxels);
        var (fine, coarse) = solve;
        Assert.Equal(agree, Math.Abs(fine - coarse) <= fine * 0.1);
        Assert.True(!agree || Math.Abs(fine - exact) <= exact * 0.1, $"{fine} MPa instead of {exact} MPa");
    }

    /// <summary>The plate of the test above, at a voxel size and at twice that size.</summary>
    private static (double Exact, (double Fine, double Coarse)) Hole(int across)
    {
        var size = 10.0 / across;
        const double left = 1 - (10.0 / 40);
        var exact = 100 / left * (2 + (0.284 * left) - (0.600 * left * left) + (1.32 * left * left * left));
        var plate = Parts.Shape(3 * across, 2 * across, 4, size, (x, y) => 5 - Math.Sqrt((x * x) + (y * y)));
        return (exact, TwoSizes(plate, Round(5, -1, 2 * size, 4, 90), part =>
            new StressProblem(part, Parts.Steel, [.. Mirrors(part)], [.. Parts.OnEnd(part, 100 * 20 * 4 * size, 0, 0)])));
    }

    /// <summary>The pipe of the test above.</summary>
    private static (double Exact, (double Fine, double Coarse)) Pipe(int through)
    {
        var size = 5.0 / through;
        var (around, inwards) = (10 * 125.0 / 75, -10.0);
        var pipe = Parts.Shape((2 * through) + 2, (2 * through) + 2, 4, size, (x, y) => Math.Abs(Math.Sqrt((x * x) + (y * y)) - 7.5) - 2.5);
        var inside = Round(5, -1, 2 * size, 0, 90);
        return (Math.Sqrt((around * around) - (around * inwards) + (inwards * inwards)), TwoSizes(pipe, Round(5, -1, 2 * size, 10, 80), part =>
            LoadCase.Create(part, Vector3.Zero, Parts.Steel, [new SurfaceRegion("inside", inside)], [], new RegionLoad("pressure", "inside", null, 10))
                with
            { Supports = [.. Mirrors(part)] }));
    }

    private static (double Fine, double Coarse) TwoSizes(VoxelGrid part, SurfacePatch[] at, Func<VoxelGrid, StressProblem> problem)
    {
        return (Highest(part), Highest(part.Coarser()));
        double Highest(VoxelGrid it) => Peak(Read(it, problem(it)), at)!.Value.VonMisesMPa;
    }

    [Fact]
    public void A_cantilever_has_the_bending_stress_and_the_movement_of_beam_theory()
    {
        var part = Parts.Box(60, 10, 10);
        var origin = new Vector3(-30, 5, 100);
        var problem = new StressProblem(part, Parts.Steel, [.. Parts.Nodes(part).Where(it => it.X == 0).Select(Parts.Fixed)], [.. Parts.OnEnd(part, 0, 0, -100)]);
        var reader = Read(part, problem, origin);

        // A third of the way along: 40 mm from the load.
        var top = new SurfacePatch(origin + new Vector3(20, 5, 10), new(0, 0, 1));
        Assert.Equal(6.0 * 100 * 40 / 1000, reader.StressAt(top)!.Value.XX, 24 * 0.03);
        Assert.Equal(-24, reader.StressAt(new SurfacePatch(origin + new Vector3(20, 5, 0), new(0, 0, -1)))!.Value.XX, 24 * 0.03);

        var expected = (100 * 216_000 / (3 * 200_000 * (10_000 / 12.0))) + (1.2 * 100 * 60 / (200_000 / 2.6 * 100));
        var all = reader.Movement();
        Assert.Equal(expected, all.Mm, expected * 0.03);
        Assert.Equal(30, all.AtMm.X);
        var end = reader.Movement(new SurfaceRegion("end", [new SurfacePatch(origin + new Vector3(60, 5, 5), new(1, 0, 0))]));
        Assert.Equal(expected, end.Mm, expected * 0.03);
        var middle = reader.Movement(new SurfaceRegion("middle", [new SurfacePatch(origin + new Vector3(30, 5, 10), new(0, 0, 1))]));
        Assert.InRange(middle.Mm, expected * 0.29, expected * 0.34); // 5/16 of the end's.
        Assert.Equal(all.Mm, reader.MovementAt(all.AtMm)!.Value, expected * 1e-4);
        Assert.Equal(middle.Mm, reader.MovementAt(origin + new Vector3(30, 5, 10))!.Value, expected * 1e-4);
        Assert.Null(reader.MovementAt(origin + new Vector3(30, 5, 20)));
    }

    [Fact]
    public void The_other_side_of_a_gap_is_not_read()
    {
        // Two bars, 1 voxel apart, so that a fit could reach across. Only the upper one is pulled.
        var part = Parts.Part(30, 6, 13, 1, (_, _, z) => z != 6);
        var problem = new StressProblem(part, Parts.Steel, [.. Solid(part).Where(it => it.X == 0).Select(Parts.Fixed)],
            [.. Parts.OnEnd(part, 1000, 0, 0).Where(it => it.Node.Z > 6)]);
        var reader = Read(part, problem);
        Assert.InRange(reader.StressAt(new SurfacePatch(new(15, 3, 6), new(0, 0, 1)))!.Value.VonMises, 0, 1e-3);
        Assert.InRange(reader.StressAt(new SurfacePatch(new(15, 3, 7), new(0, 0, -1)))!.Value.VonMises, 5, 100);
    }

    [Fact]
    public void Says_how_much_of_the_surface_can_not_be_read()
    {
        var part = Parts.Box(20, 6, 6);
        var reader = Read(part, new StressProblem(part, Parts.Steel, [.. Parts.Nodes(part).Where(it => it.X == 0).Select(Parts.Fixed)], [.. Parts.OnEnd(part, 100, 0, 0)]));
        var top = new SurfacePatch(new(10, 3, 6), new(0, 0, 3));
        var away = new SurfacePatch(new(10, 3, 20), new(0, 0, 1));
        Assert.Equal(0.25, Peak(reader, [away, top])!.Value.UnreadShare, 1e-9);
        Assert.Equal(top.MiddleMm, Peak(reader, [away, top])!.Value.AtMm);
        Assert.Null(Peak(reader, [away]));
        Assert.Null(Peak(reader, []));
    }

    [Fact]
    public void A_half_full_voxel_is_half_as_stiff()
    {
        // Pulled along x, with a top layer that is 40% full: the section is 8 × 4.4 voxels.
        var part = new VoxelGrid(20, 8, 5, 1, [.. Parts.Places(20, 8, 5).Select(it => it.Z < 4 ? VoxelGrid.Full : (byte)102)]);
        var solution = new VoxelStressSolver().Solve(new StressProblem(part, new ElasticMaterial(1000, 0),
            [.. Parts.Nodes(part).Where(it => it.X is 0 or 20).Select(it => new NodeSupport(it, it.X * 0.001, 0, 0))], []), cancel: TestContext.Current.CancellationToken);
        Assert.Equal(1, solution.StressMPa(solution.Elements - 1).XX, 1e-6); // Of the material that is there.
        Assert.Equal(0, solution.SupportForceN.X, 1e-6);
        var held = new VoxelStressSolver().Solve(new StressProblem(part, new ElasticMaterial(1000, 0),
            [.. Parts.Nodes(part).Where(it => it.X == 0).Select(Parts.Fixed)], [new NodeForce(new Node(20, 4, 2), 35.2, 0, 0)]), cancel: TestContext.Current.CancellationToken);
        Assert.Equal(1, Enumerable.Range(0, held.Elements).Where(it => held.Voxel(it).X == 8 && held.Voxel(it).Z < 4).Average(it => held.StressMPa(it).XX), 0.03);
    }

    private static StressPeak? Peak(StressReader reader, IReadOnlyList<SurfacePatch> surface) => reader.Peak(surface, TestContext.Current.CancellationToken);

    private static StressReader Read(VoxelGrid part, StressProblem problem, Vector3 origin = default) =>
        new(part, origin, new VoxelStressSolver().Solve(problem, cancel: TestContext.Current.CancellationToken));

    private static IEnumerable<Node> Solid(VoxelGrid part) => Parts.Nodes(part).Where(it =>
        Parts.Places(2, 2, 2).Any(near => part[it.X - near.X, it.Y - near.Y, it.Z - near.Z]));

    /// <summary>Holds the planes x = 0, y = 0 and z = 0 as mirrors, so that a quarter stands for the whole shape.</summary>
    private static IEnumerable<NodeSupport> Mirrors(VoxelGrid part) =>
        Solid(part).Where(it => it.X == 0 || it.Y == 0 || it.Z == 0)
            .Select(it => new NodeSupport(it, it.X == 0 ? 0 : null, it.Y == 0 ? 0 : null, it.Z == 0 ? 0 : null));

    /// <summary>A round surface about z, two voxels long, between two angles from the y axis.</summary>
    private static SurfacePatch[] Round(double radius, int side, double size, double first, double last) =>
    [
        .. from i in Enumerable.Range(0, 200)
           from j in Enumerable.Range(0, 8)
           let angle = (first + ((last - first) * (i + 0.5) / 200)) * Math.PI / 180
           let outwards = new Vector3((float)Math.Sin(angle), (float)Math.Cos(angle), 0)
           select new SurfacePatch(
               (outwards * (float)radius) + new Vector3(0, 0, (float)((j + 0.5) * size / 4)),
               outwards * (side * (float)(radius * (last - first) * Math.PI / 180 / 200 * size / 4))),
    ];
}
