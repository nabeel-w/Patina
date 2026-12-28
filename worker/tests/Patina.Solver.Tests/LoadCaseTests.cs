using System.Numerics;
using Xunit;

namespace Patina.Solver.Tests;

public class LoadCaseTests
{
    private const double Exact = 1e-5; // Patches are in single precision, as they come from PicoGK.

    private static readonly RegionSupport Bottom = new("bottom", true, true, true);

    [Theory]
    [InlineData(1)]
    [InlineData(0.5)]
    [InlineData(0.25)]
    public void A_force_keeps_its_total_and_where_it_acts(double size)
    {
        // On the left half of the top of a block of 8 × 4 × 2 mm, so its middle is at (2, 2, 2).
        var part = Block(8, 4, 2, size);
        var problem = Create(part, new RegionLoad("push", "top left", new Triple(3, -4, -50), null),
            Parts.Flat("top left", new(0, 0, 2), new(4, 0, 0), new(0, 4, 0)), BottomOf(8, 4));

        var (force, moment) = Total(problem);
        Near(new Triple(3, -4, -50), force);
        // r × F for a force of (3, −4, −50) at (2, 2, 2).
        Near(new Triple((2 * -50) - (2 * -4), (2 * 3) - (2 * -50), (2 * -4) - (2 * 3)), moment);
        Assert.All(problem.Forces, it => Assert.Equal(part.CountZ, it.Node.Z));
        Assert.All(problem.Forces, it => Assert.InRange(it.Node.X * size, 0, 4));
    }

    [Theory]
    [InlineData(1, 4)]
    [InlineData(0.5, 4)]
    [InlineData(0.25, 4)]
    [InlineData(0.25, -4)]
    public void A_pressure_on_a_curve_uses_the_real_surface_and_not_the_stairs(double size, double pressure)
    {
        // The upper half of a rod of radius 5 and length 6. Whatever its shape, the pressure presses down on the 10 × 6 mm
        // that it covers. The stairs of the voxels have more surface, and would also give more on slopes.
        var part = Parts.Part((int)(12 / size), (int)(6 / size), (int)(6 / size), size, (x, _, z) =>
            Math.Pow(((x + 0.5) * size) - 6, 2) + Math.Pow((z + 0.5) * size, 2) < 25);
        var problem = Create(part, new RegionLoad("squeeze", "curve", null, pressure), Curve(200),
            Parts.Flat("bottom", new(3, 0, 0), new(0, 6, 0), new(6, 0, 0))); // Away from the ends of the curve.

        var (force, _) = Total(problem);
        Near(new Triple(0, 0, -pressure * 60), force, pressure: true);
        // Never on a place without a voxel, which the solver would refuse.
        Assert.All(problem.Forces, it => Assert.Contains(Parts.Places(2, 2, 2), near => part[it.Node.X - near.X, it.Node.Y - near.Y, it.Node.Z - near.Z]));
    }

    [Fact]
    public void A_support_holds_the_face_and_nothing_else()
    {
        var part = Block(8, 4, 2, 0.5);
        var problem = Create(part, new RegionLoad("push", "top", new Triple(0, 0, -1), null),
            [Parts.Flat("top", new(0, 0, 2), new(8, 0, 0), new(0, 4, 0)), BottomOf(8, 4)], [new RegionSupport("bottom", true, false, true)]);

        Assert.Equal(17 * 9, problem.Supports.Count);
        Assert.All(problem.Supports, it => Assert.Equal((0, 0.0, null, 0.0), (it.Node.Z, it.XMm, it.YMm, it.ZMm)));
    }

    [Fact]
    public void Supports_on_neighbouring_faces_hold_their_shared_edge_in_both_directions()
    {
        var part = Block(4, 4, 4, 1);
        var problem = Create(part, new RegionLoad("push", "top", new Triple(0, 0, -1), null),
            [Parts.Flat("top", new(0, 0, 4), new(4, 0, 0), new(0, 4, 0)), BottomOf(4, 4), Parts.Flat("left", new(0, 0, 0), new(0, 0, 4), new(0, 4, 0))],
            [new RegionSupport("bottom", false, false, true), new RegionSupport("left", true, false, false)]);

        Assert.Equal(new NodeSupport(new Node(0, 2, 0), 0, null, 0), problem.Supports.Single(it => it.Node == new Node(0, 2, 0)));
        Assert.Equal(new NodeSupport(new Node(0, 2, 2), 0, null, null), problem.Supports.Single(it => it.Node == new Node(0, 2, 2)));
        Assert.Equal(new NodeSupport(new Node(2, 2, 0), null, null, 0), problem.Supports.Single(it => it.Node == new Node(2, 2, 0)));
    }

    [Fact]
    public void A_bar_pulled_through_its_regions_has_the_force_over_its_section()
    {
        var part = Block(10, 3, 4, 0.5);
        var problem = Create(part, new RegionLoad("pull", "right", new Triple(600, 0, 0), null),
            [Parts.Flat("right", new(10, 0, 0), new(0, 3, 0), new(0, 0, 4)), Parts.Flat("left", new(0, 0, 0), new(0, 0, 4), new(0, 3, 0))],
            [new RegionSupport("left", true, true, true)]);
        var solution = new VoxelStressSolver().Solve(problem, cancel: TestContext.Current.CancellationToken);

        // Away from the held end, which can't get thinner. 600 N / 12 mm² = 50 MPa.
        Assert.All(Enumerable.Range(0, solution.Elements).Where(it => solution.Voxel(it).X >= 14),
            it => Assert.Equal(50, solution.StressMPa(it).XX, 0.1));
        Assert.Equal(-600, solution.SupportForceN.X, 0.01);
    }

    [Fact]
    public void Small_features_that_the_voxels_miss_are_made_up_for_until_they_are_too_many()
    {
        // The plate is there, but not the pin on it that holds a share of the region.
        SurfaceRegion Top(float pin) => new("top",
        [
            .. Parts.Flat("", new(0, 0, 2), new(8, 0, 0), new(0, 4, 0)).Patches,
            .. Parts.Flat("", new(3, 1, 6), new(pin, 0, 0), new(0, 1, 0)).Patches,
        ]);
        var part = Block(8, 4, 2, 0.5);
        foreach (var load in new[] { new RegionLoad("push", "top", new Triple(0, 0, -33), null), new("push", "top", null, 1) })
            Near(new Triple(0, 0, -33), Total(Create(part, load, Top(1), BottomOf(8, 4))).Force);
        Assert.Contains("11% of the region top, for the load \"push\", is too thin or too small for 0.5 mm voxels. Use smaller voxels.",
            Refused(part, new("push", "top", null, 1), [Top(4), BottomOf(8, 4)], [Bottom]));
    }

    [Fact]
    public void What_can_not_be_placed_is_refused_with_the_reason()
    {
        var part = Block(8, 4, 2, 0.5);
        var top = Parts.Flat("top", new(0, 0, 2), new(8, 0, 0), new(0, 4, 0));
        var push = new RegionLoad("push", "top", new Triple(0, 0, -1), null);
        Assert.Contains("doesn't mark the region top", Refused(part, push, [BottomOf(8, 4)], [Bottom]));
        Assert.Contains("doesn't mark the region bottom", Refused(part, push, [top], [Bottom]));
        Assert.Contains("has no surface", Refused(part, push, [new SurfaceRegion("top", []), BottomOf(8, 4)], [Bottom]));
        Assert.Contains("a support holds still", Refused(part, push, [top, BottomOf(8, 4)], [new RegionSupport("top", false, false, true)]));
        // Sideways it isn't held there, so this is fine.
        Create(part, push with { ForceN = new Triple(1, 0, 0) }, [top, BottomOf(8, 4)], [new RegionSupport("top", false, false, true)]);
        // Nothing holds it down. The solver finds that out.
        var free = Create(part, push, [top, BottomOf(8, 4)], [new RegionSupport("bottom", true, true, false)]);
        Assert.Contains("can slide or turn", Assert.Throws<SolverException>(
            () => new VoxelStressSolver().Solve(free, cancel: TestContext.Current.CancellationToken)).Message);
    }

    [Theory]
    [InlineData(0.001, 0)] // The two loose voxels are 0.2% of the part.
    [InlineData(0.01, 2)]
    public void Specks_are_cleared_only_when_they_are_a_tiny_share(double most, int cleared)
    {
        var part = Parts.Part(12, 10, 10, 1, (x, y, z) =>
            x < 9 || (x == 9 && y < 9) || (x, y, z) is (10, 9, 9) or (11, 0, 0)); // The first touches the part along an edge.
        Assert.Equal(cleared, part.ClearSpecks(most, TestContext.Current.CancellationToken));
        Assert.Equal(cleared == 0, part[11, 0, 0]);
        Assert.True(part[9, 8, 9]);
    }

    private static VoxelGrid Block(double x, double y, double z, double size) =>
        Parts.Box((int)(x / size), (int)(y / size), (int)(z / size), size);

    /// <summary>A flat face from a corner along two edges, facing first × second, in patches of 0.1 mm or so.</summary>
    [Fact]
    public void A_load_beside_a_support_counts_what_the_support_takes()
    {
        // They share an edge, but no patch. A narrow strip of load gives half of itself to the held nodes.
        var held = new RegionSupport("left", true, true, true);
        StressProblem Strip(float width, double size)
        {
            var part = Parts.Box((int)(20 / size), (int)(4 / size), (int)(2 / size), size);
            return Create(part, new RegionLoad("push", "strip", new Triple(0, 0, -10), null),
                [Parts.Flat("strip", new(0, 0, 2), new(width, 0, 0), new(0, 4, 0)), Parts.Flat("left", new(0, 0, 0), new(0, 0, 2), new(0, 4, 0))], [held]);
        }

        Assert.Contains("50% of the load \"push\"", Assert.Throws<SolverException>(() => Strip(1, 1)).Message);
        Assert.Contains("use smaller voxels", Assert.Throws<SolverException>(() => Strip(5, 1)).Message);
        Assert.Equal(-10, Strip(5, 0.25).Forces.Sum(it => it.ZN), 1e-9);
    }

    [Fact]
    public void A_wall_that_the_voxels_lost_does_not_pass_its_load_to_another_one()
    {
        // The loaded sheet was at z = 1.6 to 2.4 and faces a block that starts at z = 3. No voxel stands for the sheet.
        var part = Parts.Part(8, 4, 8, 1, (_, _, z) => z >= 3);
        var problem = Refused(part, new RegionLoad("push", "sheet", new Triple(0, 0, -10), null),
            [Parts.Flat("sheet", new(0, 0, 2.4f), new(8, 0, 0), new(0, 4, 0)), Parts.Flat("top", new(0, 0, 8), new(8, 0, 0), new(0, 4, 0))],
            [new RegionSupport("top", true, true, true)]);
        Assert.StartsWith("100% of the region sheet, for the load \"push\", is too thin or too small", problem);
    }

    [Fact]
    public void A_pressure_counts_the_strip_that_a_region_leaves_out_along_its_edges()
    {
        // 28 × 28 mm in the middle of a face, marked with voxels of 1 mm, and 1.4 of them all around it.
        var inner = Parts.Flat("top", new(1, 1, 2), new(28, 0, 0), new(0, 28, 0)) with { StripMm2 = SurfaceRegion.Strip(4 * 28, 1) };
        // The same on voxels twice the size.
        foreach (var part in new[] { Parts.Box(30, 30, 2), Parts.Box(15, 15, 1, 2) })
        {
            Assert.Equal(-3 * ((28 * 28) + (4 * 28 * 1.4)), Down(part, new RegionLoad("press", "top", null, 3)), 1e-3);
            // A force is what was asked for either way.
            Assert.Equal(-3, Down(part, new RegionLoad("push", "top", new Triple(0, 0, -3), null)), 1e-9);
        }

        double Down(VoxelGrid part, RegionLoad load) => Create(part, load, inner, BottomOf(30, 30)).Forces.Sum(it => it.ZN);
    }

    [Fact]
    public void A_pressure_that_would_rest_on_a_guess_is_refused()
    {
        // Only 2 mm of its 4 mm are marked.
        var narrow = Parts.Flat("top", new(1, 1, 2), new(6, 0, 0), new(0, 2, 0)) with { StripMm2 = SurfaceRegion.Strip(16, 1) };
        SurfaceRegion[] regions = [narrow, BottomOf(8, 4)];
        Assert.Contains("only a few voxels wide or deep, so its area isn't known well enough for the pressure \"press\"", Refused(Parts.Box(8, 4, 2), new RegionLoad("press", "top", null, 3), regions, [Bottom]));
        Assert.Equal(-3, Create(Parts.Box(8, 4, 2), new RegionLoad("push", "top", new Triple(0, 0, -3), null), regions).Forces.Sum(it => it.ZN), 1e-9);
    }

    /// <summary>The underside of a part that is that long and wide.</summary>
    private static SurfaceRegion BottomOf(float x, float y) => Parts.Flat("bottom", new(0, 0, 0), new(0, y, 0), new(x, 0, 0));

    /// <summary>The upper half of a rod along y, of radius 5 around (6, 0), in flat strips whose ends lie on the circle.</summary>
    private static SurfaceRegion Curve(int strips)
    {
        Vector3 At(int i) => new(6 + (5 * MathF.Cos(MathF.PI * i / strips)), 0, 5 * MathF.Sin(MathF.PI * i / strips));
        return new SurfaceRegion("curve",
        [
            .. from i in Enumerable.Range(0, strips)
               from j in Enumerable.Range(0, 30)
               select new SurfacePatch(
                   ((At(i) + At(i + 1)) / 2) + new Vector3(0, (j + 0.5f) / 5, 0),
                   Vector3.Cross(new Vector3(0, 0.2f, 0), At(i + 1) - At(i))),
        ]);
    }

    private static StressProblem Create(VoxelGrid part, RegionLoad load, params SurfaceRegion[] regions) => Create(part, load, regions, [Bottom]);

    private static StressProblem Create(VoxelGrid part, RegionLoad load, SurfaceRegion[] regions, RegionSupport[] supports) =>
        LoadCase.Create(part, Vector3.Zero, Parts.Steel, regions, supports, load);

    private static string Refused(VoxelGrid part, RegionLoad load, SurfaceRegion[] regions, RegionSupport[] supports) =>
        Assert.Throws<SolverException>(() => Create(part, load, regions, supports)).Message;

    private static (Triple Force, Triple Moment) Total(StressProblem problem)
    {
        var h = problem.Part.SizeMm;
        return (
            new(problem.Forces.Sum(it => it.XN), problem.Forces.Sum(it => it.YN), problem.Forces.Sum(it => it.ZN)),
            new(
                problem.Forces.Sum(it => h * ((it.Node.Y * it.ZN) - (it.Node.Z * it.YN))),
                problem.Forces.Sum(it => h * ((it.Node.Z * it.XN) - (it.Node.X * it.ZN))),
                problem.Forces.Sum(it => h * ((it.Node.X * it.YN) - (it.Node.Y * it.XN)))));
    }

    private static void Near(Triple expected, Triple found, bool pressure = false)
    {
        var most = Exact * Math.Max(1, Math.Abs(expected.Z)) * (pressure ? 5 : 1);
        Assert.Equal(expected.X, found.X, most * 3);
        Assert.Equal(expected.Y, found.Y, most * 3);
        Assert.Equal(expected.Z, found.Z, most * 3);
    }
}
