using System.Numerics;
using Patina.Geometry;
using Patina.Sdk;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>That a pressure gets the area of the real face, although marks stay a voxel away from its edges.</summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class WholeAreaTests : IDisposable
{
    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    [Theory]
    [InlineData(1f, 0.03)]
    [InlineData(0.5f, 0.01)]
    [InlineData(0.3f, 0.01)]
    [InlineData(0.25f, 0.01)]
    public void A_flat_face(float voxel, double limit) =>
        Near(30 * 5, Area(voxel, Plate, (_, lib) => Block.Face(lib, -Vector3.UnitX), -Vector3.UnitX), limit);

    [Theory]
    [InlineData(6f, 0f, 1f)] // 5 voxels deep.
    [InlineData(6f, 0.13f, 1f)]
    [InlineData(6f, 0f, 0.5f)]
    [InlineData(6f, 0.13f, 0.5f)]
    [InlineData(6f, 0f, 0.25f)]
    [InlineData(16f, 0.27f, 0.3f)]
    [InlineData(1.5f, 0.13f, 0.5f)] // 3 voxels wide.
    public void The_wall_of_a_hole(float diameter, float aside, float voxel)
    {
        var hole = new BoltHole(new(15 + aside, 15 + aside, 0), Vector3.UnitZ, diameter, 5);
        Near(Math.PI * diameter * 5, Area(voxel, lib => Less(Plate(lib), hole.Build(lib)), (_, lib) => hole.Wall(lib)), 0.1);
    }

    [Fact]
    public void Several_faces_in_one_region()
    {
        // The top is much larger than the wall of the hole, and meets a side at an edge.
        var hole = new BoltHole(new(15, 15, 0), Vector3.UnitZ, 6, 5);
        Voxels Part(Library lib) => Less(Plate(lib), hole.Build(lib));
        Voxels Mark(Voxels _, Library lib) => More(More(hole.Wall(lib), Block.Face(lib, Vector3.UnitZ)), Block.Face(lib, Vector3.UnitX));
        Near((30 * 30) - (Math.PI * 9), Area(0.5f, Part, Mark, Vector3.UnitZ), 0.02);
        // Without the wall of the hole, which faces that way too.
        Near(30 * 5, Area(0.5f, Part, Mark, Vector3.UnitX, from: 25), 0.02);
    }

    [Theory]
    [InlineData(0.5f)]
    [InlineData(0.3f)] // Off the voxel grid, where the bevel is between the marks and belongs to both.
    public void Faces_that_share_an_edge(float voxel) =>
        Near(30 * 5, Area(voxel, Plate, (_, lib) => More(More(Block.Face(lib, -Vector3.UnitX), Block.Face(lib, -Vector3.UnitZ)), Block.Face(lib, Vector3.UnitZ)),
            -Vector3.UnitX), 0.025);

    [Fact]
    public void A_mark_that_ends_in_the_middle_of_a_face()
    {
        // The top from x = 10 on, as Plate.Face gives it for a plate that is part of a longer one. It stays a voxel away on all sides.
        var end = new Plate(new(10, 0, 0), new(30, 30, 5));
        Near(19.5 * 30, Area(0.5f, Plate, (_, lib) => end.Face(lib, Vector3.UnitZ), Vector3.UnitZ), 0.02);
    }

    [Fact]
    public void The_curve_of_a_fillet_ends_where_the_flat_faces_start()
    {
        var fillet = new Fillet(new(5, 0, 5), new(0, 30, 0), Vector3.UnitX, Vector3.UnitZ, 4);
        Voxels Part(Library lib) => More(More(Plate(lib), new Plate(new(0, 0, 0), new(5, 30, 20)).Build(lib)), fillet.Build(lib));
        var marked = Area(0.5f, Part, (_, lib) => fillet.Curve(lib), whole: false);
        Near(marked, Area(0.5f, Part, (_, lib) => fillet.Curve(lib)), 0.08);
    }

    [Fact]
    public void A_face_that_ends_in_a_sharp_edge_or_a_chamfer()
    {
        // The slope of a wedge of 45°, 30 mm wide.
        static float Wedge(Vector3 p) => MathF.Max(MathF.Max(-p.Z, (p.X + p.Z - 20) * MathF.Sqrt(0.5f)), MathF.Max(-p.X, MathF.Abs(p.Y - 15) - 15));
        var slope = Vector3.Normalize(new(1, 0, 1));
        var wedge = Area(0.5f, lib => Shape(lib, Wedge), (_, lib) => Shape(lib, p => MathF.Max(MathF.Abs(p.X + p.Z - 20) - 1,
            MathF.Max(MathF.Abs(p.Y - 15) - 14.5f, MathF.Max(0.36f - p.Z, 0.36f - p.X)))), slope);
        // Voxels wear off its edges, so the real surface has 5% less than the 849 mm² of the model.
        Near(805, wedge, 0.03);

        // The wall of a hole, with a chamfer of 2 mm at the top.
        var hole = new BoltHole(new(15, 15, 0), Vector3.UnitZ, 8, 5);
        static float Cone(Vector3 p) => MathF.Max((new Vector2(p.X - 15, p.Y - 15).Length() - 4 - (p.Z - 3)) * MathF.Sqrt(0.5f), MathF.Abs(p.Z - 5) - 3);
        var wall = Area(0.5f, lib => Less(Less(Plate(lib), hole.Build(lib)), Shape(lib, Cone)), (_, lib) => new BoltHole(new(15, 15, 0), Vector3.UnitZ, 8, 3).Wall(lib));
        Near(Math.PI * 8 * 3, wall, 0.12);
    }

    private static readonly Plate Block = new(new(0, 0, 0), new(30, 30, 5));

    private static Voxels Plate(Library lib) => Block.Build(lib);

    private static Voxels Less(Voxels from, Voxels what)
    {
        from.BoolSubtract(what);
        return from;
    }

    private static Voxels More(Voxels to, Voxels what)
    {
        to.BoolAdd(what);
        return to;
    }

    private static Voxels Shape(Library lib, Func<Vector3, float> distance) => new(lib, new Implicit(distance), new BBox3(new(-3), new(33)));

    private static void Near(double expected, double found, double limit) =>
        Assert.True(Math.Abs(found - expected) <= expected * limit, $"{found:0.00} mm² instead of {expected:0.00}, {((found / expected) - 1) * 100:0.0}%");

    /// <summary>The area that a pressure on a mark acts on, or as much of it as is seen from one side.</summary>
    private double Area(float voxel, Func<Library, Voxels> build, Func<Voxels, Library, Voxels> mark, Vector3? facing = null, bool whole = true, float from = 0)
    {
        var (vdb, marks) = (Path.Combine(_folder, "part.vdb"), Path.Combine(_folder, "regions.vdb"));
        using (var library = new Library(voxel))
        {
            using var made = build(library);
            made.SaveToVdbFile(vdb);
            using var file = new OpenVdbFile(library);
            file.nAdd(mark(made, library), "marked");
            file.SaveToFile(marks);
        }
        using var part = PicoGKPart.Open(vdb, voxel);
        var region = Assert.Single(part.FindRegionSurfaces(marks));
        var areas = whole ? part.FindWholeAreas(region, TestContext.Current.CancellationToken) : [.. region.Patches.Select(it => it.AreaMm2)];
        // Seen from one side, as a pressure counts it.
        return areas.Where((_, i) => region.Patches[i].MiddleMm.X >= from).Sum(it => facing is { } way ? Math.Max(0, (double)Vector3.Dot(it, way)) : it.Length());
    }

    private sealed class Implicit(Func<Vector3, float> distance) : IImplicit
    {
        public float fSignedDistance(in Vector3 p) => distance(p);
    }
}
