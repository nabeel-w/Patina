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

    [Theory]
    [InlineData(0.36f, 0f)] // It falls away at 20°.
    [InlineData(0.18f, 0f)] // 10°.
    [InlineData(1f, 0f)]
    [InlineData(0f, 0.25f)] // A ledge half a voxel lower.
    [InlineData(0f, 0.6f)] // 1.2 voxels.
    [InlineData(0f, 2f)]
    public void A_strip_whose_sides_fall_away_or_step_down(float slope, float step) =>
        // A ledge of over a voxel is a clear edge, as on a flat face.
        Near(5 * 30, Strip(slope, step), step > 0.5f ? 0.01 : HalfAVoxelAtEachEnd(5, 0.5));

    [Fact]
    public void The_same_strip_anywhere_on_the_voxel_grid()
    {
        // The mark's last triangles may lean already, and a small ledge may look like a slope. Too much is the safe side.
        foreach (var up in (float[])[0, 0.12f, 0.25f, 0.38f])
            foreach (var aside in (float[])[0, 0.2f])
                foreach (var (slope, step) in ((float, float)[])[(0, 0.12f), (0, 0.25f), (0, 0.4f), (0, 0.6f), (0.36f, 0)])
                {
                    var off = (Strip(slope, step, up, aside) / (5 * 30)) - 1;
                    Assert.True(off is > -0.06 and < 0.25, $"{off * 100:0.0}% off with a slope of {slope}, a step of {step}, {up} up and {aside} aside");
                }
    }

    [Fact]
    public void A_ledge_is_not_part_of_the_face_above_it() => Near(5 * 30, Strip(0, 0.4f, 0.25f, 0.2f), HalfAVoxelAtEachEnd(5, 0.5));

    // The top is 5 mm wide. Its long sides fall away or step down.
    private double Strip(float slope, float step, float up = 0, float aside = 0)
    {
        float Shaped(Vector3 p)
        {
            var beside = MathF.Abs(p.X - 14.5f - aside) - 2.5f;
            var above = p.Z - 10 - up;
            var top = step > 0 ? MathF.Min(MathF.Max(above, beside), above + step) : MathF.Max(above, (above + (beside * slope)) / MathF.Sqrt(1 + (slope * slope)));
            return MathF.Max(top, MathF.Max(-p.Z, MathF.Max(MathF.Abs(p.X - 14.5f) - 12, MathF.Abs(p.Y - 15) - 15)));
        }
        var strip = new Plate(new(12 + aside, 0, 0), new(17 + aside, 30, 10 + up));
        return Area(0.5f, lib => Shape(lib, Shaped), (_, lib) => strip.Face(lib, Vector3.UnitZ), Vector3.UnitZ);
    }

    [Theory]
    [InlineData(20f)] // 40 voxels, which looks almost flat.
    [InlineData(27.5f)]
    [InlineData(40f)]
    public void Part_of_a_wide_curve(float radius)
    {
        // Nothing is missing, because the curve goes on beside the mark. Its ends are 10 voxels from those of the part.
        float Away(Vector3 p) => new Vector2(p.X - 15, p.Z - 20 + radius).Length() - radius;
        Voxels Mark(Voxels part, Library lib) => Shape(lib, p => MathF.Max(MathF.Abs(Away(p)) - 1, MathF.Max(MathF.Abs(p.X - 15) - 2.5f, MathF.Abs(p.Y - 15) - 10)));
        Voxels Part(Library lib) => Shape(lib, p => MathF.Max(Away(p), MathF.Max(5 - p.Z, MathF.Max(MathF.Abs(p.X - 15) - 13, MathF.Abs(p.Y - 15) - 15))));
        Near(Area(0.5f, Part, Mark, whole: false), Area(0.5f, Part, Mark), 0.02);
    }

    [Theory]
    [InlineData(0f)]
    [InlineData(0.13f)]
    public void The_end_of_a_boss_with_a_small_hole(float aside)
    {
        // The end goes on behind the hole, which is 4 voxels wide.
        var boss = new Boss(new(15 + aside, 15 + aside, 0), Vector3.UnitZ, 10, 10) { Hole = 2 };
        Near(Math.PI * (25 - 1), Area(0.5f, boss.Build, (_, lib) => boss.End(lib), Vector3.UnitZ), 0.03);
    }

    [Fact]
    public void The_curve_of_the_smallest_fillet()
    {
        // 3 voxels in radius. Its mark covers only half of the curve.
        var corner = new Fillet(new(5, 0, 5), new(0, 30, 0), Vector3.UnitX, Vector3.UnitZ, 1.5f);
        Voxels Part(Library lib) => More(More(new Plate(new(0, 0, 0), new(28, 30, 5)).Build(lib), new Plate(new(0, 0, 0), new(5, 30, 28)).Build(lib)), corner.Build(lib));
        var width = Math.PI / 2 * 1.5;
        Near(width * 30, Area(0.5f, Part, (_, lib) => corner.Curve(lib)), HalfAVoxelAtEachEnd(width, 0.5));
    }

    [Fact]
    public void A_face_that_ends_at_a_narrow_groove()
    {
        // 1.5 voxels wide, and the part goes on behind it at the same height.
        Voxels Part(Library lib) => Shape(lib, p =>
        {
            var groove = (p.Z - 10 + 0.375f - MathF.Abs(p.X - 15.1f)) / MathF.Sqrt(2);
            return MathF.Max(MathF.Max(9.725f - p.X, p.X - 27), MathF.Max(MathF.Abs(p.Y - 15) - 15, MathF.Max(-p.Z, MathF.Max(p.Z - 10, groove))));
        });
        var strip = new Plate(new(9.725f, 0, 0), new(14.725f, 30, 10));
        Near(5 * 30, Area(0.5f, Part, (_, lib) => strip.Face(lib, Vector3.UnitZ), Vector3.UnitZ), HalfAVoxelAtEachEnd(5, 0.5));
    }

    [Theory]
    [InlineData(0.05f, 0f)] // It falls away at 3°.
    [InlineData(0.09f, 0f)]
    [InlineData(0f, 10f)] // It bends down with a radius of 20 voxels.
    [InlineData(0f, 20f)]
    public void A_strip_whose_sides_start_to_fall_away_slowly(float slope, float radius)
    {
        Voxels Part(Library lib) => Shape(lib, p =>
        {
            var beside = MathF.Max(0, MathF.Abs(p.X - 15) - 2.5f);
            var top = radius > 0
                ? (beside > 0 ? new Vector2(beside, p.Z - 10 + radius).Length() - radius : p.Z - 10)
                : (p.Z - 10 + (beside * slope)) / MathF.Sqrt(1 + (slope * slope));
            return MathF.Max(top, MathF.Max(1 - p.Z, MathF.Max(MathF.Abs(p.X - 15) - 9, MathF.Abs(p.Y - 15) - 15)));
        });
        var strip = new Plate(new(12.5f, 0, 0), new(17.5f, 30, 10));
        // No more than a voxel too much on each side, and hardly too little.
        Assert.InRange(Area(0.5f, Part, (_, lib) => strip.Face(lib, Vector3.UnitZ), Vector3.UnitZ) / (5 * 30), 0.94, 1.25);
    }

    [Theory]
    [InlineData(0.6f)]
    [InlineData(1f)]
    public void A_narrow_line_in_the_middle_of_a_face(float width)
    {
        // The face goes on beside it, so nothing is missing.
        Voxels Mark(Voxels part, Library lib) => Shape(lib, p => MathF.Max(MathF.Abs(p.X - 15) - (width / 2), MathF.Max(MathF.Abs(p.Y - 15) - 10, MathF.Abs(p.Z - 5) - 1)));
        Near(Area(0.5f, Plate, Mark, Vector3.UnitZ, whole: false), Area(0.5f, Plate, Mark, Vector3.UnitZ), 0.02);
    }

    [Fact]
    public void Half_of_a_small_pin()
    {
        // 6 voxels in radius. The mark ends where the pin goes on.
        var pin = new BoltHole(new(15, 0, 15), Vector3.UnitY, 6, 30);
        Voxels Mark(Voxels part, Library lib) => Shape(lib, p => MathF.Max(MathF.Abs(new Vector2(p.X - 15, p.Z - 15).Length() - 3) - 1, MathF.Max(15 - p.Z, MathF.Abs(p.Y - 15) - 14.5f)));
        Near(Math.PI * 3 * 30, Area(0.5f, pin.Build, Mark), 0.05);
    }

    [Fact]
    public void A_hole_that_is_narrow_and_shallow()
    {
        var plate = new Plate(new(0, 0, 0), new(30, 30, 2.5f));
        var hole = new BoltHole(new(15.13f, 15.13f, 0), Vector3.UnitZ, 1.5f, 2.5f);
        Near(Math.PI * 1.5 * 2.5, Area(0.5f, lib => Less(plate.Build(lib), hole.Build(lib)), (_, lib) => hole.Wall(lib)), HalfAVoxelAtEachEnd(2.5, 0.5));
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

    // The surface doesn't show just where a face ends, so this much is allowed where nothing smaller can be expected.
    private static double HalfAVoxelAtEachEnd(double widthMm, double voxelMm) => voxelMm / widthMm;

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
        var areas = whole ? part.FindWholeAreas(region, part.FindSurface(), TestContext.Current.CancellationToken) : [.. region.Patches.Select(it => it.AreaMm2)];
        // Seen from one side, as a pressure counts it.
        return areas.Where((_, i) => region.Patches[i].MiddleMm.X >= from).Sum(it => facing is { } way ? Math.Max(0, (double)Vector3.Dot(it, way)) : it.Length());
    }

    private sealed class Implicit(Func<Vector3, float> distance) : IImplicit
    {
        public float fSignedDistance(in Vector3 p) => distance(p);
    }
}
