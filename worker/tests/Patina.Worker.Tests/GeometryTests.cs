using System.Numerics;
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

    public void Dispose() => Directory.Delete(_folder, recursive: true);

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
        using (var library = new Library(0.5f))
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

        var walls = part.FindThinWalls(1.5);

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

        var gaps = part.FindNarrowGaps(1.5);

        Assert.Empty(part.FindThinWalls(1.5));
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

        var walls = part.FindThinWalls(1.2);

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

        Assert.InRange(Assert.Single(part.FindThinWalls(1.5)).TypicalMm, 1.35, 1.42);
        Assert.InRange(Assert.Single(part.FindThinWalls(1.3)).TypicalMm, 0.45, 0.52);
        Assert.InRange(Assert.Single(part.FindThinWalls(1.5)).TypicalMm, 1.35, 1.42);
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

        var walls = part.FindThinWalls(1.5);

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

        var walls = part.FindThinWalls(1.5);

        Assert.Equal(2, walls.Count);
        Assert.All(walls, wall => Assert.InRange(wall.TypicalMm, 0.75, 0.82));
        Assert.InRange(Assert.Single(part.FindNarrowGaps(1.5)).TypicalMm, 1.15, 1.22);
    }

    [Fact]
    public void A_huge_limit_finds_the_whole_part_and_ends()
    {
        using var part = Reopen(0.5f, library => Box(library, new Vector3(6)));

        Assert.InRange(Assert.Single(part.FindThinWalls(1e30)).TypicalMm, 5.9, 6.1);
        Assert.Empty(part.FindNarrowGaps(1e30));
    }

    [Fact]
    public void Refuses_to_look_for_thin_places_in_an_inside_out_plate()
    {
        using var part = Reopen(0.25f, library => new Voxels(
            library,
            new Implicit(p => p.X < 8 ? InBox(p, 8, 8, 8) : -InBox(p - new Vector3(14, 0, 0), 6, 6, 0.8f)),
            new BBox3(new Vector3(-6), new Vector3(20, 6, 6))));

        Assert.Contains("inside out", Assert.Throws<PartException>(() => part.FindThinWalls(1.5)).Message);
    }

    [Fact]
    public void Refuses_to_look_for_thin_places_in_a_broken_surface()
    {
        using var part = Reopen(0.5f, library => Shape(library, 8, p => p.Z));

        Assert.Contains("has holes", Assert.Throws<PartException>(() => part.FindThinWalls(1)).Message);
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindNarrowGaps(double.NaN));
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
        using (var library = new Library(voxelSizeMm))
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
        using (var library = new Library(1f))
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
