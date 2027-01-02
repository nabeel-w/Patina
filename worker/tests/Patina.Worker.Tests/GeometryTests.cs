using System.Numerics;
using Patina.Checks;
using Patina.Geometry;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// For tests that use PicoGK inside the test process. They run while no other test does, because the others start worker
/// processes. On Windows a new process inherits any file PicoGK has open at that moment, and the file can't be deleted
/// until that process ends.
/// </summary>
[CollectionDefinition(DisableParallelization = true)]
public class UsesPicoGKDirectly;

[Collection(typeof(UsesPicoGKDirectly))]
public sealed class GeometryTests : IDisposable
{
    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    [Fact]
    public void Uses_the_pinned_version_of_PicoGK()
    {
        Assert.Equal("2.4.1", PicoGKPart.KernelVersion);
    }

    // Exact volume is 4/3 π r³. One percent allows for 0.5 mm voxels on a 10 mm radius.
    [Fact]
    public void Measures_a_saved_sphere_without_opening_a_window()
    {
        var vdb = Path.Combine(_folder, "sphere.vdb");
        using (var library = KernelLibrary.Open(0.5f))
            Voxels.voxSphere(library, new Vector3(5, 0, 0), 10f).SaveToVdbFile(vdb);

        using var part = PicoGKPart.Open(vdb, 0.5f);
        var size = part.Measure();

        var exact = 4.0 / 3.0 * Math.PI * 1000.0;
        Assert.InRange(size.VolumeMm3, exact * 0.99, exact * 1.01);
        Assert.InRange(Vector3.Distance(size.MinMm, new Vector3(-5, -10, -10)), 0, 0.5);
        Assert.InRange(Vector3.Distance(size.MaxMm, new Vector3(15, 10, 10)), 0, 0.5);
    }

    private const double Sphere = 4.0 / 3.0 * Math.PI;

    // The surface cuts corners, so parts measure slightly low. The limits are just above the errors listed under "How volume
    // is measured" in docs/verification.md.
    [Theory]
    [InlineData("sphere", 0.5f, Sphere * 1000, 0.4)]
    [InlineData("sphere", 0.25f, Sphere * 1000, 0.1)]
    [InlineData("cube", 0.5f, 8000, 0.7)]
    [InlineData("cube", 0.25f, 8000, 0.2)]
    [InlineData("plate", 0.5f, 3200, 2)]
    [InlineData("plate", 0.25f, 3200, 0.6)]
    [InlineData("thin plate", 0.5f, 1600, 4)]
    [InlineData("thin plate", 0.25f, 1600, 1)]
    [InlineData("cube off the voxel grid", 0.5f, 8000, 0.3)]
    [InlineData("sealed void", 0.5f, Sphere * (1000 - 216), 0.4)]
    [InlineData("sealed void", 0.25f, Sphere * (1000 - 216), 0.1)]
    [InlineData("two bodies", 0.25f, Sphere * 250, 0.4)]
    [InlineData("tenth of the distance", 0.25f, Sphere * 1000, 0.1)]
    [InlineData("three times the distance", 0.25f, Sphere * 1000, 0.1)]
    public void Measures_shapes_with_an_exact_volume(string shape, float voxelSizeMm, double exactMm3, double percent)
    {
        using var part = Reopen(voxelSizeMm, library => shape switch
        {
            "sphere" => Voxels.voxSphere(library, Vector3.Zero, 10),
            "cube" => Box(library, new Vector3(20)),
            "plate" => Box(library, new Vector3(40, 40, 2)),
            "thin plate" => Box(library, new Vector3(40, 40, 1)),
            "cube off the voxel grid" => Box(library, new Vector3(20), new Vector3(0.13f, 0.21f, 0.07f)),
            "sealed void" => Hollow(library),
            "two bodies" => Voxels.voxSphere(library, Vector3.Zero, 5).voxBoolAdd(Voxels.voxSphere(library, new Vector3(60, 0, 0), 5)),
            "tenth of the distance" => Shape(library, 12, p => (p.Length() - 10) * 0.1f),
            _ => Shape(library, 12, p => (p.Length() - 10) * 3),
        });

        Assert.InRange((part.Measure().VolumeMm3 / exactMm3 - 1) * 100, -percent, percent);
    }

    // The holes in the steep sphere are the same on every side, so their areas cancel out. Only the edges show them.
    [Theory]
    [InlineData("steep")]
    [InlineData("cut by its bounds")]
    public void Refuses_a_surface_with_holes(string shape)
    {
        using var part = Reopen(0.5f, library => shape == "steep"
            ? Shape(library, 12, p => (p.Length() - 10) * 10)
            : Shape(library, 8, p => p.Z));

        Assert.Contains("has holes", Assert.Throws<PartException>(() => part.Measure()).Message);
        Assert.Contains("has holes", Assert.Throws<PartException>(() => part.FindPieces()).Message);
    }

    // Volumes are of the outer surface, so a sealed void isn't taken off and isn't a piece.
    [Theory]
    [InlineData("one", new[] { 1000.0 })]
    [InlineData("sealed void", new[] { 1000.0 })]
    [InlineData("loose in a sealed void", new[] { 1000.0, 8 })]
    [InlineData("apart", new[] { 1000.0, 125 })]
    [InlineData("overlapping", new[] { 1000.0 + 125 })]
    public void Finds_each_connected_piece(string shape, double[] radiiCubed)
    {
        using var part = Reopen(0.25f, library =>
        {
            var solid = shape.Contains("void") ? Hollow(library) : Voxels.voxSphere(library, Vector3.Zero, 10);
            if (shape == "loose in a sealed void")
                solid.BoolAdd(Voxels.voxSphere(library, new Vector3(2, 0, 0), 2));
            if (shape is "apart" or "overlapping")
                solid.BoolAdd(Voxels.voxSphere(library, new Vector3(shape == "apart" ? 40 : 14.9f, 0, 0), 5));
            return solid;
        });

        var pieces = part.FindPieces();

        Assert.Equal(radiiCubed.Length, pieces.Count);
        foreach (var (piece, cubed) in pieces.Zip(radiiCubed))
            Assert.InRange(piece.VolumeMm3 / (Sphere * cubed), 0.98, 1.01);
    }

    // Where the ball meets the socket, PicoGK leaves a few triangles squeezed into one point, with nothing inside them.
    [Theory]
    [InlineData(0.5f)]
    [InlineData(0.25f)]
    public void Triangles_squeezed_into_a_point_are_not_a_piece(float voxelSizeMm)
    {
        using var part = Reopen(voxelSizeMm, library =>
        {
            var socket = Hollow(library);
            socket.BoolSubtract(Box(library, new Vector3(30, 30, 10), new Vector3(0, 0, 8)));
            socket.BoolAdd(Voxels.voxSphere(library, new Vector3(4, 0, 0), 2));
            return socket;
        });

        var piece = Assert.Single(part.FindPieces());
        Assert.Equal(part.Measure().VolumeMm3, piece.VolumeMm3, 6);
    }

    // An inside-out sphere next to the part, as a damaged or hostile file could hold.
    [Fact]
    public void Refuses_a_void_that_is_outside_the_part()
    {
        using var part = Reopen(0.5f, library =>
        {
            return new Voxels(library, new Implicit(p => p.X < 15 ? p.Length() - 10 : 5 - (p - new Vector3(30, 0, 0)).Length()),
                new BBox3(new Vector3(-12), new Vector3(42, 12, 12)));
        });

        Assert.Contains("inside out", Assert.Throws<PartException>(() => part.FindPieces()).Message);
    }

    // Turned and moved, so that nothing lines up with the voxels.
    private static readonly Quaternion Turn = Quaternion.CreateFromAxisAngle(Vector3.Normalize(new(1, 2, 3)), 0.44f);

    private static float InBox(Vector3 p, float x, float y, float z)
    {
        var outside = Vector3.Abs(p) - new Vector3(x, y, z) / 2;
        return Vector3.Max(outside, Vector3.Zero).Length() + Math.Min(Math.Max(outside.X, Math.Max(outside.Y, outside.Z)), 0);
    }

    private static float Around(Vector3 p) => new Vector2(p.X, p.Y).Length();

    // The last value is the exact width, or 0 when nothing is narrower than the 1.5 mm limit.
    [Theory]
    [InlineData("plate", 1.0)]
    [InlineData("plate with steep distances", 1.0)]
    [InlineData("plate with shallow distances", 1.0)]
    [InlineData("rod", 1.2)]
    [InlineData("short web between blocks", 0.9)]
    [InlineData("thick plate", 0)]
    [InlineData("box", 0)]
    [InlineData("wedge", 0)]
    [InlineData("ball", 0)]
    public void Finds_thin_walls_but_not_corners(string shape, double exactMm)
    {
        using var part = Reopen(0.25f, library => Shape(library, 17, p =>
        {
            p = Vector3.Transform(p - new Vector3(0.13f, 0.21f, 0.07f), Turn);
            return shape switch
            {
                "plate" => InBox(p, 20, 20, 1),
                "plate with steep distances" => InBox(p, 20, 20, 1) * 3,
                "plate with shallow distances" => InBox(p, 20, 20, 1) * 0.2f,
                "rod" => Math.Max(Around(p) - 0.6f, Math.Abs(p.Z) - 10),
                "short web between blocks" => Math.Min(InBox(p, 3, 0.9f, 4), InBox(p with { Z = Math.Abs(p.Z) - 5 }, 6, 6, 6)),
                "thick plate" => InBox(p, 20, 20, 1.7f),
                "box" => InBox(p, 5, 8, 12),
                // Two faces that meet at 60°.
                "wedge" => Math.Max(Math.Abs(p.Y) * 0.866f + p.X * 0.5f - 4, Math.Max(-p.X - 6, Math.Abs(p.Z) - 6)),
                _ => p.Length() - 8,
            };
        }));

        var walls = part.FindThinWalls(1.5, TestContext.Current.CancellationToken);

        if (exactMm == 0)
        {
            Assert.Empty(walls);
            return;
        }
        var wall = Assert.Single(walls);
        Assert.InRange(wall.TypicalMm, exactMm - 0.2, exactMm + 0.02); // Thin rods are read up to 0.65 voxels too small.
        Assert.InRange(wall.NarrowMm / wall.WideMm, 0.7, 1);
        var middle = Vector3.Transform(wall.PositionMm - new Vector3(0.13f, 0.21f, 0.07f), Turn);
        Assert.InRange(shape is "rod" ? Around(middle) : Math.Abs(shape.Contains("plate") ? middle.Z : middle.Y), 0, 0.15);
    }

    [Theory]
    [InlineData("slot", 0.8)]
    [InlineData("hole", 0.9)]
    [InlineData("wide slot", 0)]
    [InlineData("inside corner", 0)]
    public void Finds_narrow_gaps(string shape, double exactMm)
    {
        using var part = Reopen(0.25f, library => Shape(library, 15, p =>
        {
            p = Vector3.Transform(p, Turn);
            return Math.Max(InBox(p, 16, 12, 12), shape switch
            {
                "slot" => -InBox(p - new Vector3(0, 0, 6), 0.8f, 30, 12),
                "hole" => 0.45f - Around(p),
                "wide slot" => -InBox(p - new Vector3(0, 0, 6), 1.7f, 30, 12),
                _ => -InBox(p - new Vector3(8, 0, 6), 16, 30, 12),
            });
        }));

        var gaps = part.FindNarrowGaps(1.5, TestContext.Current.CancellationToken);

        Assert.Empty(part.FindThinWalls(1.5, TestContext.Current.CancellationToken));
        if (exactMm == 0)
            Assert.Empty(gaps);
        else
            Assert.InRange(Assert.Single(gaps).TypicalMm, exactMm - 0.2, exactMm + 0.02);
    }

    // The walls are at least 1.6 mm thick everywhere, but the cut leaves edges that run down to nothing. A rim covers them.
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void A_cut_lattice_has_sharp_edges_but_no_thin_walls(bool rim)
    {
        using var part = Reopen(0.25f, library => Shape(library, 11, p =>
        {
            var s = Vector3.Transform(p, Turn) * (2 * MathF.PI / 12);
            var gyroid = MathF.Sin(s.X) * MathF.Cos(s.Y) + MathF.Sin(s.Y) * MathF.Cos(s.Z) + MathF.Sin(s.Z) * MathF.Cos(s.X);
            var lattice = Math.Abs(gyroid) - 0.8f * MathF.Sqrt(3) * 2 * MathF.PI / 12;
            return Math.Max(rim ? Math.Min(lattice, -InBox(p, 14, 14, 14)) : lattice, InBox(p, 18, 18, 18));
        }));

        var walls = part.FindThinWalls(1.2, TestContext.Current.CancellationToken);

        Assert.Equal(rim, walls.Count == 0);
        Assert.All(walls, wall => Assert.InRange(wall.NarrowMm / wall.WideMm, 0, 0.7));
    }

    [Fact]
    public void Finds_a_thin_patch_inside_a_wall_that_is_almost_thick_enough()
    {
        using var part = Reopen(0.25f, library => Shape(library, 17, p =>
        {
            p = Vector3.Transform(p, Turn);
            return Math.Max(InBox(p, 20, 20, 1.4f), -InBox(p - new Vector3(3, 3, 1.2f), 6, 6, 2.8f));
        }));

        Assert.InRange(Assert.Single(part.FindThinWalls(1.5, TestContext.Current.CancellationToken)).TypicalMm, 1.35, 1.42);
        Assert.InRange(Assert.Single(part.FindThinWalls(1.3, TestContext.Current.CancellationToken)).TypicalMm, 0.45, 0.52);
        Assert.InRange(Assert.Single(part.FindThinWalls(1.5, TestContext.Current.CancellationToken)).TypicalMm, 1.35, 1.42);
    }

    [Theory]
    [InlineData(12, true, true)]
    [InlineData(20, true, false)]
    [InlineData(40, false, false)]
    public void Finds_blades_but_not_ordinary_corners(float degrees, bool isFound, bool isParallel)
    {
        var (sin, cos) = MathF.SinCos(degrees * MathF.PI / 360);
        using var part = Reopen(0.25f, library => Shape(library, 14, p =>
        {
            p = Vector3.Transform(p, Turn);
            return Math.Max(Math.Abs(p.Y) * cos + (p.X - 6) * sin, Math.Max(-p.X - 6, Math.Abs(p.Z) - 6));
        }));

        var walls = part.FindThinWalls(1.5, TestContext.Current.CancellationToken);

        Assert.Equal(isFound, walls.Count > 0);
        Assert.All(walls, wall => Assert.Equal(isParallel, wall.IsParallel));
    }

    [Fact]
    public void Tells_two_thin_fins_apart()
    {
        using var part = Reopen(0.25f, library => Shape(library, 12, p =>
        {
            p = Vector3.Transform(p, Turn);
            return InBox(p with { Z = Math.Abs(p.Z) - 1 }, 14, 14, 0.8f);
        }));

        var walls = part.FindThinWalls(1.5, TestContext.Current.CancellationToken);

        Assert.Equal(2, walls.Count);
        Assert.All(walls, wall => Assert.InRange(wall.TypicalMm, 0.75, 0.82));
        Assert.InRange(Assert.Single(part.FindNarrowGaps(1.5, TestContext.Current.CancellationToken)).TypicalMm, 1.15, 1.22);
    }

    [Fact]
    public void A_huge_limit_finds_the_whole_part_and_ends()
    {
        using var part = Reopen(0.5f, library => Box(library, new Vector3(6)));

        Assert.InRange(Assert.Single(part.FindThinWalls(1e30, TestContext.Current.CancellationToken)).TypicalMm, 5.9, 6.1);
        Assert.Empty(part.FindNarrowGaps(1e30, TestContext.Current.CancellationToken));
    }

    [Fact]
    public void Refuses_to_look_for_thin_places_in_an_inside_out_plate()
    {
        using var part = Reopen(0.25f, library => new Voxels(
            library,
            new Implicit(p => p.X < 8 ? InBox(p, 8, 8, 8) : -InBox(p - new Vector3(14, 0, 0), 6, 6, 0.8f)),
            new BBox3(new Vector3(-6), new Vector3(20, 6, 6))));

        Assert.Contains("inside out", Assert.Throws<PartException>(() => part.FindThinWalls(1.5, TestContext.Current.CancellationToken)).Message);
    }

    // A block that stands on the plate, with something at its side. The part and the build direction are turned together. The
    // exact width is 0 when nothing is flatter than 45°.
    [Theory]
    [InlineData("block", 0, 0)]
    [InlineData("shelf, 2 mm", 0, 2)]
    [InlineData("arm at 40°", 40, 7.8)] // 6 mm out, along a 40° slope.
    [InlineData("arm at 55°", 0, 0)] // The edges of a turned part can read up to about 7° too flat.
    [InlineData("round fillet under a shelf", 0, 4.59)] // Flatter than 45° for an eighth of a circle, 12 × sin 22.5° across.
    public void Finds_undersides_that_are_too_flat(string shape, double exactDegrees, double exactMm)
    {
        using var part = Standing(shape);

        var found = part.FindOverhangs(45, Vector3.Transform(Vector3.UnitZ * 7, Quaternion.Inverse(Turn)));

        if (exactMm == 0)
        {
            Assert.Empty(found);
            return;
        }
        var overhang = Assert.Single(found);
        Assert.InRange(overhang.AngleDegrees, exactDegrees - 1, exactDegrees + 12);
        // Rounded edges take up to 2.25 voxels off the width, or 4 near the limit, which the check allows for.
        Assert.InRange(overhang.WidthMm, exactMm - (exactDegrees > 30 ? 4 : 2.25) * 0.25, exactMm + 0.125);
        Assert.InRange(overhang.ReachMm, 0.4 * exactMm, exactMm + 0.4);
    }

    // The same part, modelled turned and printed in that direction (row 62 in docs/decisions.md). Each has a clear answer at 45°. Its verdict
    // along z comes first, so that a wrong shape can't hide.
    [Theory]
    [InlineData("block", Outcome.Pass)]
    [InlineData("arm at 55°", Outcome.Pass)]
    [InlineData("arm at 40°", Outcome.Fail)]
    [InlineData("shelf, 2 mm", Outcome.Fail)]
    [InlineData("round fillet under a shelf", Outcome.Fail)]
    [InlineData("point that hangs down", Outcome.Fail)]
    public void A_build_direction_gives_the_same_verdict_as_a_turned_model(string shape, Outcome expected)
    {
        Quaternion About(float x, float y, float z, float degrees) => Quaternion.CreateFromAxisAngle(new(x, y, z), degrees * MathF.PI / 180);
        (string Up, Quaternion Turn)[] ways = [
            ("z", Quaternion.Identity), ("x", About(0, 1, 0, -90)), ("-x", About(0, 1, 0, 90)), ("y", About(1, 0, 0, 90)), ("-y", About(1, 0, 0, -90)),
            ("-z", About(1, 0, 0, 180)), ("tilted", Turn)];
        foreach (var (name, turn) in ways)
        {
            using var part = Standing(shape, turn, 0.2f);
            var up = Vector3.Transform(Vector3.UnitZ, Quaternion.Inverse(turn));
            if (name != "tilted")
                Assert.Equal(name, PartChecks.Direction(new(MathF.Round(up.X), MathF.Round(up.Y), MathF.Round(up.Z))));

            var result = PartChecks.OverhangAngle(
                (limit, bridge) => [.. part.FindOverhangs(limit, up, bridge).Select(it => new Checks.Overhang(it.AngleDegrees, it.WidthMm, it.ReachMm, it.UnbridgedMm, it.PositionMm))],
                0.2, 45, 0.5, 2, up);

            Assert.True(expected == result.Outcome, $"{shape} with {name} up: {result.Outcome}. {result.Explanation}");
        }
    }

    [Theory]
    [InlineData("peak of a teardrop hole", false)]
    [InlineData("point that hangs down", true)]
    public void Tells_a_held_up_strip_from_one_that_starts_in_mid_air(string shape, bool isInMidAir)
    {
        using var part = Standing(shape);

        var overhang = part.FindOverhangs(43, Vector3.Transform(Vector3.UnitZ, Quaternion.Inverse(Turn))).MaxBy(it => it.ReachMm)!;

        Assert.Equal(isInMidAir, double.IsInfinity(overhang.ReachMm));
        Assert.InRange(overhang.WidthMm, 0, 0.75); // Both are sharp, so this is only rounding.
    }

    /// <summary>The top of a hole for a pipe, cut off flat where its sides of 50° are 1.4 mm apart, as an agent made it (#296).</summary>
    [Theory]
    [InlineData(0.5f, new[] { 0.5, 0.2, 0.1 })]
    [InlineData(0.25f, new[] { 0.25, 0.1 })]
    [InlineData(0.125f, new[] { 0.125, 0.1 })]
    public void A_short_bridge_gets_its_answer_at_a_tenth_of_a_millimetre(float startMm, double[] sizes)
    {
        List<double> tried = [];
        for (double? size = startMm; size is { } voxelMm;)
        {
            using var part = Reopen((float)voxelMm, library => Shape(library, 9, p =>
            {
                var (sin, cos) = MathF.SinCos(50 * MathF.PI / 180);
                var teardrop = Math.Min(new Vector2(p.X, p.Z).Length() - 5, Math.Max((Math.Abs(p.X) * sin) + (p.Z * cos) - 5, -p.Z));
                var flatMm = (5 - (0.7f * sin)) / cos;
                return Math.Max(InBox(p, 16, 6, 17), -Math.Max(teardrop, p.Z - flatMm));
            }));
            var result = PartChecks.OverhangAngle(
                (limit, bridge) => [.. part.FindOverhangs(limit, Vector3.UnitZ, bridge).Select(it => new Checks.Overhang(it.AngleDegrees, it.WidthMm, it.ReachMm, it.UnbridgedMm, it.PositionMm))],
                voxelMm, 45, 0.5, 2);
            tried.Add(Math.Round(voxelMm, 6));
            Assert.Equal(tried.Count == sizes.Length ? Outcome.Pass : Outcome.Inconclusive, result.Outcome);
            size = result.FinerVoxelSizeMm;
        }
        Assert.Equal(sizes, tried);
    }

    // Two posts with a roof 1.6 mm wide between them, a strip as wide between slopes of 50°, or shapes that only look like that: a roof on one post, two roofs that
    // almost meet, and a ledge that sticks out from under the end of a bridge.
    [Theory]
    [InlineData("bridge", 1.9, true)]
    [InlineData("bridge", 1.3, false)]
    [InlineData("strip between slopes", 1.9, true)]
    [InlineData("strip between slopes", 1.3, false)]
    [InlineData("ledge", 5, false)]
    [InlineData("split bridge", 1.9, false)]
    [InlineData("bridge with a ledge", 1.9, false)]
    [InlineData("ledge with a chamfered end", 5, false)]
    [InlineData("ledge with a rounded end", 5, false)]
    [InlineData("shallow groove in the base", 1.9, true)]
    public void Only_what_is_held_up_on_two_opposite_sides_is_a_bridge(string shape, double bridgeMm, bool isBridge)
    {
        using var part = Reopen(0.1f, library => Shape(library, 5, turned =>
        {
            var p = Vector3.Transform(turned, Turn);
            var left = InBox(p - new Vector3(-1.3f, 0, 0), 1, 3, 3);
            var right = InBox(p - new Vector3(1.3f, 0, 0), 1, 3, 3);
            var roof = InBox(p - new Vector3(0, 0, 1), 3.6f, 3, 1);
            return shape switch
            {
                "bridge" => Math.Min(Math.Min(left, right), roof),
                "strip between slopes" => Math.Max(
                    InBox(p, 5, 3, 3), -Math.Max(p.Z - 0.5f, ((Math.Abs(p.X) - 0.8f) * 0.766f) + ((p.Z - 0.5f) * 0.6428f))),
                "ledge" => Math.Min(left, roof),
                // 1.2 mm of level underside, then up to a free end.
                "ledge with a chamfered end" => Math.Min(left, Math.Max(roof, ((p.X - 0.4f) * 0.7071f) - ((p.Z - 0.5f) * 0.7071f))),
                "ledge with a rounded end" => Math.Min(left, Math.Max(
                    roof, p.X > 0.4f && p.Z < 1.3f ? new Vector2(p.X - 0.4f, p.Z - 1.3f).Length() - 0.8f : -1)),
                "shallow groove in the base" => Math.Max(InBox(p, 5, 3, 3), -InBox(p + new Vector3(0, 0, 1.5f), 1.6f, 9, 0.2f)),
                "split bridge" => Math.Min(Math.Min(left, right), Math.Max(roof, Math.Max(0.2f - Math.Abs(p.X), p.Y - 1))),
                _ => Math.Min(Math.Min(left, right), InBox(p - new Vector3(0, 0.5f, 1), 3.6f, 4, 1)),
            };
        }));

        var up = Vector3.Transform(Vector3.UnitZ, Quaternion.Inverse(Turn));
        var overhang = part.FindOverhangs(43, up, bridgeMm).MaxBy(it => it.WidthMm)!;

        if (isBridge)
            Assert.Equal(0.2, overhang.UnbridgedMm, 0.001); // Two voxels, the least it can be.
        else
            Assert.InRange(overhang.UnbridgedMm, 0.45, 3);
        // Allowing bridges never makes a strip count for more.
        Assert.All(part.FindOverhangs(43, up, bridgeMm), it => Assert.InRange(it.UnbridgedMm, 0, Math.Max(it.WidthMm, it.ReachMm)));
        // Without bridges it is the whole strip.
        Assert.All(part.FindOverhangs(43, up), it => Assert.Equal(Math.Max(it.WidthMm, it.ReachMm), it.UnbridgedMm));
    }

    // A blade hangs from an arm. Its lower end is cut at an angle steep enough that the blade is beside its own cut.
    [Theory]
    [InlineData(42, 45)]
    [InlineData(50, 55)]
    public void A_cut_tip_in_mid_air_does_not_hold_itself_up(float cutDegrees, double limitDegrees)
    {
        var (sin, cos) = MathF.SinCos(cutDegrees * MathF.PI / 180);
        using var part = Reopen(0.1f, library => Shape(library, 5, p =>
        {
            var post = InBox(p - new Vector3(-2, 0, 0), 1, 2, 6);
            var arm = InBox(p - new Vector3(0, 0, 2.5f), 5, 2, 1);
            var blade = Math.Max(InBox(p - new Vector3(1.5f, 0, 1), 0.4f, 2, 4), (p.X - 1.5f) * sin - (p.Z + 0.6f) * cos);
            return Math.Min(Math.Min(post, arm), blade);
        }));

        var tip = part.FindOverhangs(limitDegrees, Vector3.UnitZ).Single(it => it.PositionMm.Z < 0);

        Assert.True(double.IsInfinity(tip.ReachMm));
    }

    // The peak is a narrow strip that climbs 7 mm, but the sides hold it up all the way.
    [Fact]
    public void The_peak_of_a_climbing_teardrop_channel_is_held_up_along_its_sides()
    {
        using var part = Reopen(0.1f, library => Shape(library, 8, p =>
        {
            var along = Vector3.Transform(p, Quaternion.CreateFromAxisAngle(Vector3.UnitX, -30 * MathF.PI / 180));
            var (x, z) = (Math.Abs(along.X), along.Z);
            var channel = Math.Min(new Vector2(x, z).Length() - 1, Math.Max((x * 0.866f) + (z * 0.5f) - 1, -z));
            return Math.Max(InBox(p, 5, 12, 12), -channel);
        }));

        Assert.All(part.FindOverhangs(45, Vector3.UnitZ), it => Assert.InRange(it.ReachMm, 0, 0.3));
    }

    // Both stick out 0.3 mm from a post, with an underside that slopes at 25°, either down to the tip or down to the post.
    [Theory]
    [InlineData(-1, true)]
    [InlineData(1, false)]
    public void A_barb_that_droops_starts_in_mid_air(int slope, bool isInMidAir)
    {
        using var part = Reopen(0.05f, library => Shape(library, 3, p =>
        {
            var post = InBox(p, 1, 1, 4);
            var barb = Math.Max(InBox(p - new Vector3(0.4f, 0, 0), 0.8f, 1, 1.5f), (slope * (p.X - 0.5f) * 0.4226f) - (p.Z * 0.9063f));
            return Math.Min(post, barb);
        }));

        Assert.Equal(isInMidAir, double.IsInfinity(Assert.Single(part.FindOverhangs(45, Vector3.UnitZ)).ReachMm));
    }

    // Both hang from an arm: a point 0.15 mm from a post, and a leg that ends 0.07 mm above the plate.
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Something_close_by_does_not_hold_up_what_it_does_not_touch(bool isPoint)
    {
        using var part = Reopen(0.1f, library => Shape(library, 5, p =>
        {
            var post = InBox(p - new Vector3(-1, 0, 0), 1, 2, 6);
            var arm = InBox(p - new Vector3(0.5f, 0, 2.5f), 4, 2, 1);
            var leg = InBox(p - new Vector3(1.5f, 0, 0.07f), 0.4f, 2, 6);
            var point = Math.Max(
                InBox(p - new Vector3(-0.15f, 0, 1), 0.4f, 2, 4), Math.Abs(p.X + 0.15f) * 0.866f - (p.Z + 0.8f) * 0.5f);
            return Math.Min(Math.Min(post, arm), isPoint ? point : leg);
        }));

        Assert.Contains(part.FindOverhangs(45, Vector3.UnitZ), it => it.PositionMm.Z < 0 && double.IsInfinity(it.ReachMm));
    }

    [Fact]
    public void Finds_a_narrow_groove_in_the_base_that_is_shallower_than_a_voxel()
    {
        using var part = Reopen(0.2f, library => Shape(library, 5, p =>
            Math.Max(InBox(p, 6, 6, 4), -InBox(p + new Vector3(0, 0, 2), 0.9f, 8, 0.3f)))); // 0.15 mm deep.

        Assert.NotEmpty(part.FindOverhangs(45, Vector3.UnitZ));
    }

    [Fact]
    public void Finds_a_recess_in_the_base_that_is_shallower_than_a_voxel()
    {
        using var part = Reopen(0.25f, library => Shape(library, 8, p =>
            Math.Max(InBox(p, 12, 12, 6), -InBox(p + new Vector3(0, 0, 3), 8, 8, 0.4f)))); // 0.2 mm deep.

        var ceiling = Assert.Single(part.FindOverhangs(45, Vector3.UnitZ));

        Assert.InRange(ceiling.WidthMm, 7, 8.2);
    }

    private PicoGKPart Standing(string shape, Quaternion? turn = null, float voxelSizeMm = 0.25f) => Reopen(voxelSizeMm, library => Shape(library, 16, turned =>
    {
        var p = Vector3.Transform(turned, turn ?? Turn) + new Vector3(2, 0, 6);
        float Slope(float degrees, float x, float z)
        {
            var (sin, cos) = MathF.SinCos(degrees * MathF.PI / 180);
            return (p.X - x) * sin - (p.Z - z) * cos;
        }
        var block = InBox(p - new Vector3(0, 0, 6), 8, 8, 12);
        var side = InBox(p - new Vector3(5, 0, 9), 10, 8, 6); // From z = 6 to 12, and out to x = 10.
        return shape switch
        {
            "block" => block,
            "shelf, 2 mm" => Math.Min(block, InBox(p - new Vector3(2, 0, 9), 8, 8, 6)),
            "arm at 40°" => Math.Min(block, Math.Max(InBox(p - new Vector3(5, 0, 6), 10, 8, 12), Slope(40, 4, 2))),
            "arm at 55°" => Math.Min(block, Math.Max(InBox(p - new Vector3(5, 0, 6), 10, 8, 12), Slope(55, 4, 2))),
            "round fillet under a shelf" => Math.Min(
                Math.Min(block, InBox(p - new Vector3(5, 0, 11), 10, 8, 2)),
                Math.Max(InBox(p - new Vector3(6.5f, 0, 7.5f), 7, 8, 7), 6 - new Vector2(p.X - 10, p.Z - 4).Length())),
            "peak of a teardrop hole" => Math.Max(block, -Math.Min(
                new Vector2(p.X, p.Z - 5).Length() - 2,
                Math.Max((Math.Abs(p.X) + p.Z - 5) * 0.7071f - 2 + (Math.Abs(p.X) * 0.1f), 5 - p.Z))),
            _ => Math.Min(
                Math.Min(block, Math.Max(side, Slope(50, 4, 6))),
                Math.Max(new Vector2(p.X - 8, p.Y).Length() * 0.866f - (p.Z - 5) * 0.5f, p.Z - 11.5f)),
        };
    }));

    [Fact]
    public void Finds_sealed_voids_but_not_open_ones()
    {
        using var hollow = Reopen(0.5f, Hollow);
        var inside = Assert.Single(hollow.FindSealedVoids());
        Assert.InRange(inside.VolumeMm3, 0.97 * 4 / 3 * Math.PI * 216, 1.01 * 4 / 3 * Math.PI * 216); // 6 mm radius.

        using var open = Reopen(0.5f, library =>
        {
            var part = Hollow(library);
            part.BoolSubtract(Voxels.voxSphere(library, new Vector3(8, 0, 0), 3));
            return part;
        });
        Assert.Empty(open.FindSealedVoids());
    }

    [Fact]
    public void Refuses_a_build_direction_or_an_angle_that_makes_no_sense()
    {
        using var part = Reopen(0.5f, library => Box(library, new Vector3(6)));

        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindOverhangs(45, Vector3.Zero));
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindOverhangs(45, new Vector3(float.NaN, 0, 1)));
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindOverhangs(double.NaN, Vector3.UnitZ));
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindOverhangs(45, Vector3.UnitZ, -1));
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindOverhangs(45, Vector3.UnitZ, double.NaN));
    }

    [Fact]
    public void Refuses_to_look_for_thin_places_in_a_broken_surface()
    {
        using var part = Reopen(0.5f, library => Shape(library, 8, p => p.Z));

        Assert.Contains("has holes", Assert.Throws<PartException>(() => part.FindThinWalls(1, TestContext.Current.CancellationToken)).Message);
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindNarrowGaps(double.NaN, TestContext.Current.CancellationToken));
    }

    [Fact]
    public void Finds_where_a_tiny_fragment_is()
    {
        using var part = Reopen(0.5f, library =>
        {
            var solid = Voxels.voxSphere(library, Vector3.Zero, 10);
            solid.BoolAdd(Voxels.voxSphere(library, new Vector3(100, -50, 25), 0.8f)); // PicoGK makes nothing smaller.
            return solid;
        });

        var pieces = part.FindPieces();

        Assert.Equal(2, pieces.Count);
        Assert.Equal(part.Measure().VolumeMm3, pieces.Sum(piece => piece.VolumeMm3), 9);
        var fragment = pieces[1];
        Assert.InRange(fragment.VolumeMm3, 1, Sphere * 0.512);
        Assert.InRange(Vector3.Distance((fragment.MinMm + fragment.MaxMm) / 2, new Vector3(100, -50, 25)), 0, 0.25);
    }

    /// <summary>Saves a shape and opens it again, as a build does.</summary>
    private PicoGKPart Reopen(float voxelSizeMm, Func<Library, Voxels> create)
    {
        var vdb = Path.Combine(_folder, "part.vdb");
        using (var library = KernelLibrary.Open(voxelSizeMm))
            create(library).SaveToVdbFile(vdb);
        return PicoGKPart.Open(vdb, voxelSizeMm);
    }

    private static Voxels Hollow(Library library)
    {
        var part = Voxels.voxSphere(library, Vector3.Zero, 10);
        part.BoolSubtract(Voxels.voxSphere(library, Vector3.Zero, 6));
        return part;
    }

    private static Voxels Box(Library library, Vector3 size, Vector3 centre = default) => Shape(library, size.X / 2 + 2, p =>
    {
        var outside = Vector3.Abs(p - centre) - size / 2;
        return Vector3.Max(outside, Vector3.Zero).Length() + Math.Min(Math.Max(outside.X, Math.Max(outside.Y, outside.Z)), 0);
    });

    private static Voxels Shape(Library library, float reach, Func<Vector3, float> distance) =>
        new(library, new Implicit(distance), new BBox3(new Vector3(-reach), new Vector3(reach)));

    private sealed class Implicit(Func<Vector3, float> distance) : IImplicit
    {
        public float fSignedDistance(in Vector3 p) => distance(p);
    }

    [Fact]
    public void Refuses_voxels_of_another_size()
    {
        var vdb = Path.Combine(_folder, "sphere.vdb");
        using (var library = KernelLibrary.Open(1f))
            Voxels.voxSphere(library, Vector3.Zero, 10f).SaveToVdbFile(vdb);

        Assert.Throws<PartException>(() => PicoGKPart.Open(vdb, 0.5f));
    }

    [Fact]
    public void Refuses_a_corrupt_file()
    {
        var vdb = Path.Combine(_folder, "corrupt.vdb");
        File.WriteAllText(vdb, "this is not a voxel file");

        Assert.Throws<PartException>(() => PicoGKPart.Open(vdb, 0.5f));
    }
}
