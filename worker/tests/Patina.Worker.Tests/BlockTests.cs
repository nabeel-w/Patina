using System.Numerics;
using Patina.Checks;
using Patina.Geometry;
using Patina.Sdk;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// The building blocks against sizes worked out by hand. They are placed off the voxel grid, so that no side is exact by luck.
/// </summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class BlockTests : IDisposable
{
    private static readonly Vector3 At = new(0.13f, 0.07f, 0.21f);
    private static readonly Vector3 X = Vector3.UnitX, Y = Vector3.UnitY, Z = Vector3.UnitZ;

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    /// <summary>A region with its real area and the length of all its edges.</summary>
    private sealed record Known(string Name, double AreaMm2, double EdgesMm, Func<Library, Voxels> Mark);

    public static TheoryData<float> VoxelSizes => [0.5f, 0.25f, 0.125f];

    [Theory]
    [MemberData(nameof(VoxelSizes))]
    public void Plate_has_its_size_volume_and_faces(float voxel)
    {
        var plate = new Plate(At, At + new Vector3(30, 20, 5));

        Matches(voxel, plate.Build, 30 * 20 * 5, new(30, 20, 5),
            new("top", 30 * 20, 100, lib => plate.Face(lib, Z)),
            new("bottom", 30 * 20, 100, lib => plate.Face(lib, -Z)),
            new("right", 20 * 5, 50, lib => plate.Face(lib, X)),
            new("front", 30 * 5, 70, lib => plate.Face(lib, -Y)));
    }

    // Posts take their own area away from the face, and the bottom of their sides must hardly count.
    [Theory]
    [MemberData(nameof(VoxelSizes))]
    public void A_face_leaves_out_what_stands_on_it(float voxel)
    {
        var plate = new Plate(At, At + new Vector3(40, 30, 5));
        using var part = Open(voxel, lib =>
        {
            var part = plate.Build(lib);
            for (var i = 0; i < 12; i++)
                part.BoolAdd(new Boss(At + new Vector3(5 + (10 * (i % 4)), 5 + (10 * (i / 4)), 5), Z, 4, 10).Build(lib));
            return part;
        }, new Known("top", 0, 0, lib => plate.Face(lib, Z)));

        var area = (40 * 30) - (12 * Math.PI * 4);
        var (outside, posts) = (140, 12 * Math.PI * 4);
        Assert.InRange(Assert.Single(part.FindRegions(Regions)).AreaMm2, area - (1.5 * voxel * outside), area + (voxel * posts));
    }

    // The corners lose what a square of twice the radius has outside its circle.
    [Theory]
    [MemberData(nameof(VoxelSizes))]
    public void Plate_with_round_corners_has_its_size_volume_and_faces(float voxel)
    {
        var plate = new Plate(At, At + new Vector3(5, 20, 30)) { CornerRadius = 4 };
        var face = (30 * 20) - ((4 - Math.PI) * 16);

        Matches(voxel, plate.Build, face * 5, new(5, 20, 30),
            new("wide", face, 68 + (8 * Math.PI), lib => plate.Face(lib, X)),
            new("narrow", 22 * 5, 54, lib => plate.Face(lib, Y)),
            new("end", 12 * 5, 34, lib => plate.Face(lib, Z)));
    }

    [Theory]
    [MemberData(nameof(VoxelSizes))]
    public void Bolt_hole_goes_right_through_and_has_its_wall(float voxel)
    {
        var plate = new Plate(At, At + new Vector3(30, 20, 5));
        var hole = new BoltHole(At + new Vector3(10, 10, 0), Z, 4.5f, 5);

        Matches(voxel, lib => Cut(lib, plate, hole), 3000 - (Math.PI * 4.5 * 4.5 / 4 * 5), new(30, 20, 5),
            new Known("wall", Math.PI * 4.5 * 5, 2 * Math.PI * 4.5, hole.Wall));
    }

    // At 45° through a 5 mm plate, a hole is 5 √2 long, and so is its wall on average. It needs 3 mm more at each end.
    [Fact]
    public void A_slanted_bolt_hole_leaves_nothing_behind_if_it_reaches_past_the_faces()
    {
        var plate = new Plate(At, At + new Vector3(40, 20, 5));
        var hole = new BoltHole(At + new Vector3(15, 10, 0), new(1, 0, 1), 6, 5 * MathF.Sqrt(2)) { Past = 3 };
        using var part = Open(0.125f, lib => Cut(lib, plate, hole), new Known("wall", 0, 0, hole.Wall));

        var expected = 4000 - (Math.PI * 9 * 5 * Math.Sqrt(2));
        Assert.InRange(part.Measure().VolumeMm3, expected * 0.998, expected * 1.0005);
        Assert.Single(part.FindPieces());
        var wall = Math.PI * 6 * 5 * Math.Sqrt(2);
        Assert.InRange(Assert.Single(part.FindRegions(Regions)).AreaMm2, wall * 0.97, wall * 1.03);
    }

    // Two sides at 50° touch the circle 50° to each side of its top: 2 × 50° less circle, and a kite with sides of r and r tan 50°.
    [Theory]
    [MemberData(nameof(VoxelSizes))]
    public void Teardrop_has_its_volume_and_wall(float voxel)
    {
        var block = new Plate(At, At + new Vector3(20, 12, 20));
        var hole = new BoltHole(At + new Vector3(10, 0, 8), Y, 6, 12) { Teardrop = true };
        var (angle, tan) = (50 * Math.PI / 180, Math.Tan(50 * Math.PI / 180));
        var around = 2 * 3 * (Math.PI - angle + tan);

        Matches(voxel, lib => Cut(lib, block, hole), (20 * 12 * 20) - (12 * 9 * (Math.PI - angle + tan)), new(20, 12, 20),
            new Known("wall", 12 * around, 2 * around, hole.Wall));
    }

    /// <summary>The example in blocks-guide.ts, which a test there compares with this one, and the mistake that it warns about (#285).</summary>
    [Fact]
    public void A_shelf_prints_without_supports_on_a_rib_as_wide_as_it_and_not_on_thin_ones()
    {
        var wall = new Plate(new(0, 0, 0), new(4, 24, 40));
        var shelf = new Plate(new(3, 6, 36), new(30, 18, 40));
        var rib = new Rib(new(4, 12, 36), new(26, 0, 0), new(0, 0, -30), 12);
        Rib Thin(float y) => new(new(4, y, 36), new(26, 0, 0), new(0, 0, -30), 2);
        using var whole = Open(0.1f, lib => Sum(lib, wall.Build, shelf.Build, rib.Build));
        using var ribs = Open(0.1f, lib => Sum(lib, wall.Build, shelf.Build, Thin(7).Build, Thin(17).Build));

        Assert.True(Overhangs(whole).Outcome == Outcome.Pass, Overhangs(whole).Explanation);
        // 8 mm of the shelf are left between the two.
        var result = Overhangs(ribs);
        Assert.Equal(Outcome.Fail, result.Outcome);
        Assert.Matches(@"under all of it, which reaches 2[56]\.?\d* mm along x and (7\.\d+|8(\.\d+)?) mm along y\.", result.Explanation);
    }

    /// <summary>Its narrowest direction alone would say 10 mm, and a rib of that width leaves 30 mm of this shelf in the air.</summary>
    [Fact]
    public void A_shelf_wider_than_it_is_deep_says_both()
    {
        using var part = Open(0.2f, lib => Sum(lib, new Plate(new(0, 0, 0), new(4, 40, 20)).Build, new Plate(new(3, 0, 16), new(14, 40, 20)).Build));

        var size = Assert.Single(part.FindOverhangs(45, Z, 2), it => it.WidthMm > 1).SizeMm;

        Assert.InRange(size.X, 9.4, 10.2);
        Assert.InRange(size.Y, 39.4, 40.2);
        Assert.Matches(@"reaches (9\.\d+|10(\.\d+)?) mm along x and (39\.\d+|40(\.\d+)?) mm along y", Overhangs(part).Explanation);
    }

    private static Voxels Sum(Library lib, params Func<Library, Voxels>[] builds)
    {
        var part = builds[0](lib);
        foreach (var build in builds[1..])
            part.BoolAdd(build(lib));
        return part;
    }

    [Fact]
    public void Teardrop_prints_without_supports_and_still_counts_as_a_round_hole()
    {
        var block = new Plate(At, At + new Vector3(20, 12, 20));
        var from = At + new Vector3(10, 0, 8);
        using var round = Open(0.1f, lib => Cut(lib, block, new BoltHole(from, Y, 6, 12)));
        using var teardrop = Open(0.1f, lib => Cut(lib, block, new BoltHole(from, Y, 6, 12) { Teardrop = true }));

        Assert.Equal(Outcome.Fail, Overhangs(round).Outcome);
        Assert.True(Overhangs(teardrop).Outcome == Outcome.Pass, Overhangs(teardrop).Explanation);
        Assert.InRange(Assert.Single(teardrop.FindRoundHoles(5.8, 6.2)).NarrowestMm, 5.9, 6.1);
    }

    [Theory]
    [MemberData(nameof(VoxelSizes))]
    public void Boss_has_its_volume_end_and_side_in_any_direction(float voxel)
    {
        var plain = new Boss(At, Z, 10, 12);
        Matches(voxel, plain.Build, Math.PI * 25 * 13, new(10, 10, 13),
            new("end", Math.PI * 25, Math.PI * 10, plain.End),
            new("side", Math.PI * 10 * 12, 2 * Math.PI * 10, plain.Side));

        var tilted = new Boss(At, new(1, 2, 3), 10, 12) { Hole = 4, Root = 2 };
        Matches(voxel, tilted.Build, (Math.PI * 25 * 14) - (Math.PI * 4 * 12), null,
            new("end", Math.PI * 21, Math.PI * 14, tilted.End),
            new("side", Math.PI * 10 * 12, 2 * Math.PI * 10, tilted.Side));
    }

    // The triangle is 15 × 20, so its slope is 25. The root adds a strip of 1 mm along both sides, and the corner between them.
    [Theory]
    [MemberData(nameof(VoxelSizes))]
    public void Rib_has_its_volume_and_edge(float voxel)
    {
        var rib = new Rib(At, new(15, 0, 0), new(0, 0, 20), 4);

        Matches(voxel, rib.Build, 4 * ((15 * 20 / 2) + 15 + 20 + 1), new(16, 4, 21), new Known("edge", 25 * 4, 58, rib.Edge));
    }

    // In its corner, a fillet adds a square less a quarter circle, 20 mm long.
    [Theory]
    [MemberData(nameof(VoxelSizes))]
    public void Fillet_has_its_volume_and_curve(float voxel)
    {
        var fillet = new Fillet(At, new(0, 20, 0), X, Z, 6);
        var floor = new Plate(At + new Vector3(-3, 0, -3), At + new Vector3(20, 20, 0));
        var wall = new Plate(At + new Vector3(-3, 0, -3), At + new Vector3(0, 20, 20));

        Matches(voxel, lib =>
        {
            var part = floor.Build(lib);
            part.BoolAdd(wall.Build(lib));
            part.BoolAdd(fillet.Build(lib));
            return part;
        }, (23 * 20 * 3) + (20 * 20 * 3) + (20 * 36 * (1 - (Math.PI / 4))), new(23, 20, 23),
            new Known("curve", Math.PI / 2 * 6 * 20, 40 + (Math.PI * 6), fillet.Curve));
    }

    // Weyl's formula gives the volume of a wall of thickness t around a surface: area × t + total curvature × t³ / 12.
    [Theory]
    [InlineData(8, 0.8f, 0.125f)]
    [InlineData(16, 1.6f, 0.25f)]
    public void Gyroid_infill_has_the_volume_of_its_walls_and_leaves_the_shape_alone(float cell, float wall, float voxel)
    {
        var shape = new Plate(At, At + new Vector3(2 * cell));
        using var library = KernelLibrary.Open(voxel);
        using var solid = shape.Build(library);
        using var filled = new GyroidInfill(cell, wall) { Origin = At }.Fill(solid);

        var (area, curvature) = MiddleOfGyroid();
        var expected = 8 * ((area * cell * cell * wall) + (curvature * Math.Pow(wall, 3) / 12));
        Assert.InRange(Volume(filled), expected * 0.98, expected * 1.005);
        Assert.InRange(Volume(solid), Math.Pow(2 * cell, 3) * 0.995, Math.Pow(2 * cell, 3));
    }

    // The surface has an Euler number of -8 in each cell, so by the Gauss-Bonnet theorem its total curvature is 2π × -8.
    [Fact]
    public void The_area_and_curvature_used_for_the_gyroid_are_right()
    {
        Assert.InRange(MiddleOfGyroid().Area, 3.088, 3.095); // Settles at 3.0915 with finer steps.
        Assert.InRange(MiddleOfGyroid().Curvature, -16 * Math.PI * 1.01, -16 * Math.PI * 0.99);
    }

    /// <summary>
    /// Area and total curvature of sin x cos y + sin y cos z + sin z cos x = 0 in one cell with sides of 1. Added up over a thin
    /// layer around the surface, straight from the formula and without Patina's own code.
    /// </summary>
    private static (double Area, double Curvature) MiddleOfGyroid()
    {
        const int Steps = 160;
        const double Layer = 0.1;
        var (area, curvature) = (0.0, 0.0);
        for (var i = 0; i < Steps; i++)
        {
            var (sx, cx) = Math.SinCos(2 * Math.PI * (i + 0.5) / Steps);
            for (var j = 0; j < Steps; j++)
            {
                var (sy, cy) = Math.SinCos(2 * Math.PI * (j + 0.5) / Steps);
                for (var k = 0; k < Steps; k++)
                {
                    var (sz, cz) = Math.SinCos(2 * Math.PI * (k + 0.5) / Steps);
                    var value = Math.Abs((sx * cy) + (sy * cz) + (sz * cx));
                    if (value >= Layer)
                        continue;
                    // Falls to nothing at the edge of the layer. Counting every point the same gave an area 1% off.
                    var weight = 1 + Math.Cos(Math.PI * value / Layer);
                    var (x, y, z) = ((cx * cy) - (sz * sx), (cy * cz) - (sx * sy), (cz * cx) - (sy * sz));
                    // Second derivatives, then the usual formula for the Gaussian curvature of an implicit surface.
                    var (xx, yy, zz) = (-(sx * cy) - (sz * cx), -(sy * cz) - (sx * cy), -(sz * cx) - (sy * cz));
                    var (xy, yz, zx) = (-(cx * sy), -(cy * sz), -(cz * sx));
                    var top = (x * x * ((yy * zz) - (yz * yz))) + (y * y * ((xx * zz) - (zx * zx))) + (z * z * ((xx * yy) - (xy * xy)))
                        + (2 * ((x * y * ((zx * yz) - (xy * zz))) + (y * z * ((xy * zx) - (yz * xx))) + (x * z * ((xy * yz) - (zx * yy)))));
                    var slope = Math.Sqrt((x * x) + (y * y) + (z * z));
                    area += weight * slope;
                    curvature += weight * top / Math.Pow(slope, 3);
                }
            }
        }
        // A step is 1 / Steps of the cell, and a slope here is per radian. Curvature has no unit once added up.
        var each = 1 / (Math.Pow(Steps, 3) * 2 * Layer);
        return (area * each * 2 * Math.PI, curvature * each * Math.Pow(2 * Math.PI, 3));
    }

    // Counted from points spread evenly through the box, straight from the lines that the beams follow.
    [Theory]
    [InlineData(0.25f, 0.025)]
    [InlineData(0.125f, 0.01)]
    public void Beam_lattice_has_its_size_and_the_volume_of_its_beams(float voxel, double tolerance)
    {
        var size = new Vector3(20, 20, 24);
        var lattice = new BeamLattice(At, At + size, 10, 2);
        // A 10 mm cell is 14.14 mm across, and beams at 50° or more then need at least 16.85 mm of height: one cell of 24 mm.
        var cell = new Vector3(10, 10, 24);
        var (inside, all) = (0, 0);
        for (var x = 0.1f; x < cell.X; x += 0.2f)
        {
            for (var y = 0.1f; y < cell.Y; y += 0.2f)
            {
                for (var z = 0.1f; z < cell.Z; z += 0.2f)
                {
                    all++;
                    // Every cell is its own mirror image, so one beam stands for all four.
                    if (IsInBeam(new(x, y, z)) || IsInBeam(new(cell.X - x, y, z)) || IsInBeam(new(x, cell.Y - y, z)) || IsInBeam(new(cell.X - x, cell.Y - y, z)))
                        inside++;
                }
            }
        }

        using var part = Open(voxel, lattice.Build);
        var found = part.Measure();

        var expected = (double)inside / all * size.X * size.Y * size.Z;
        Assert.InRange(found.VolumeMm3, expected * (1 - tolerance), expected * 1.005);
        Near(size, found.MaxMm - found.MinMm, voxel);
        Assert.Single(part.FindPieces());
        Assert.Empty(part.FindSealedVoids());

        bool IsInBeam(Vector3 p) => (p - (cell * Vector3.Dot(p, cell) / cell.LengthSquared())).Length() < 1;
    }

    // A cell is 16.85 mm high for each 10 mm of width with beams at 50°, so these are as flat as they get: 50.2° or less.
    [Theory]
    [InlineData(10, 2, 17)]
    [InlineData(10, 3, 17)]
    [InlineData(5, 1, 17)]
    [InlineData(4, 0.8f, 13.5f)]
    public void Beam_lattice_prints_without_supports(float cell, float beam, float height)
    {
        using var part = Open(0.1f, new BeamLattice(At, At + new Vector3(20, 20, height), cell, beam).Build);

        Assert.True(Overhangs(part).Outcome == Outcome.Pass, Overhangs(part).Explanation);
    }

    [Fact]
    public void Lattices_have_faces()
    {
        var beams = new BeamLattice(At, At + new Vector3(20, 20, 24), 10, 2);
        using var part = Open(0.25f, beams.Build, new Known("top", 0, 0, lib => beams.Face(lib, Z)));
        // Four beams end in the middle of the top, and parts of others along its sides. A beam 2 mm across cuts it at 59.5° or
        // so, in an ellipse of π / sin 59.5° = 3.65 mm².
        var top = Assert.Single(part.FindRegions(Regions));
        Assert.InRange(top.AreaMm2, 5, 25);
        Assert.InRange(top.MinMm.Z, At.Z + 23, At.Z + 24.1);

        var gyroid = new GyroidBlock(At, At + new Vector3(16), 6, 1);
        using var block = Open(0.25f, gyroid.Build, new Known("top", 0, 0, lib => gyroid.Face(lib, Z)), new Known("drained", 0, 0, lib => gyroid.Face(lib, X)));
        var faces = block.FindRegions(Regions).ToDictionary(it => it.Name, it => it.AreaMm2);
        Assert.InRange(faces["top"], 256 - (64 * 0.25 * 1.5), 256);
        Assert.InRange(faces["drained"], 256 - (64 * 0.25 * 1.5) - 15, faces["top"] - 1);
    }

    public static TheoryData<string, Func<Library, Voxels>, string> Refused => new()
    {
        { "corners swapped", lib => new Plate(new(10, 0, 0), new(0, 10, 5)).Build(lib), "lowest corner first" },
        { "thin plate", lib => new Plate(Vector3.Zero, new(10, 10, 1.4f)).Build(lib), "at least 1.5 mm across" },
        { "corner radius", lib => new Plate(Vector3.Zero, new(10, 20, 5)) { CornerRadius = 5.1f }.Build(lib), "from 0 to 5 mm" },
        { "no such face", lib => new Plate(Vector3.Zero, new(10, 20, 5)).Face(lib, new(1, 1, 0)), "along one axis" },
        { "no face", lib => new Plate(Vector3.Zero, new(10, 20, 5)).Face(lib, Vector3.Zero), "along one axis" },
        { "narrow hole", lib => new BoltHole(Vector3.Zero, Z, 1.4f, 5).Build(lib), "at least 1.5 mm wide" },
        { "hole that stops short", lib => new BoltHole(Vector3.Zero, Z, 4, 5) { Past = -1 }.Build(lib), "Past must be 0 mm or more" },
        { "hole without length", lib => new BoltHole(Vector3.Zero, Z, 4, 0).Build(lib), "length above 0 mm" },
        { "hole without direction", lib => new BoltHole(Vector3.Zero, Vector3.Zero, 4, 5).Build(lib), "needs a direction" },
        { "upright teardrop", lib => new BoltHole(Vector3.Zero, Z, 4, 5) { Teardrop = true }.Build(lib), "away from upright" },
        { "flat teardrop", lib => new BoltHole(Vector3.Zero, X, 4, 5) { Teardrop = true, TeardropAngle = 39 }.Wall(lib), "from 40° to 80°" },
        { "thin boss", lib => new Boss(Vector3.Zero, Z, 1.4f, 5).Build(lib), "at least 1.5 mm across" },
        { "thin wall of a boss", lib => new Boss(Vector3.Zero, Z, 6, 5) { Hole = 3.2f }.Build(lib), "wall of a boss" },
        { "tiny hole in a boss", lib => new Boss(Vector3.Zero, Z, 6, 5) { Hole = 0.4f }.Build(lib), "hole in a boss" },
        { "low boss", lib => new Boss(Vector3.Zero, Z, 6, 1.4f).End(lib), "height of a boss" },
        { "thin rib", lib => new Rib(Vector3.Zero, new(10, 0, 0), new(0, 0, 10), 1.4f).Build(lib), "at least 1.5 mm across" },
        { "slanted rib", lib => new Rib(Vector3.Zero, new(10, 0, 0), new(5, 0, 10), 3).Build(lib), "square to each other" },
        { "small fillet", lib => new Fillet(Vector3.Zero, new(0, 10, 0), X, Z, 1.4f).Build(lib), "radius of a fillet" },
        { "slanted fillet", lib => new Fillet(Vector3.Zero, new(0, 10, 0), X, new(0, 1, 1), 3).Build(lib), "square to each other" },
        { "thin gyroid", lib => new GyroidInfill(10, 1.4f).Fill(Voxels.voxSphere(lib, Vector3.Zero, 5)), "at least 1.5 mm across" },
        { "closed gyroid", lib => new GyroidInfill(10, 3.6f).Fill(Voxels.voxSphere(lib, Vector3.Zero, 5)), "at most 3.5 mm" },
        { "thin beams", lib => new BeamLattice(Vector3.Zero, new(20), 10, 1.4f).Build(lib), "at least 1.5 mm across" },
        { "thick beams", lib => new BeamLattice(Vector3.Zero, new(20), 10, 3.6f).Build(lib), "at most 3.5 mm" },
        { "low lattice", lib => new BeamLattice(Vector3.Zero, new(20, 20, 16), 10, 2).Build(lib), "16.85 mm high" },
        { "narrow lattice", lib => new BeamLattice(Vector3.Zero, new(20, 4, 30), 10, 2).Build(lib), "too small for one 10 mm cell" },
        { "flat beams", lib => new BeamLattice(Vector3.Zero, new(20), 10, 2) { Angle = 19 }.Build(lib), "from 20° to 75°" },
        { "not a number", lib => new Boss(new(float.NaN, 0, 0), Z, 6, 5).Build(lib), "needs a foot" },
    };

    [Theory]
    [MemberData(nameof(Refused))]
    public void Sizes_outside_the_valid_range_are_refused_with_advice(string what, Func<Library, Voxels> build, string advice)
    {
        using var library = KernelLibrary.Open(0.5f);

        var error = Assert.Throws<ArgumentException>(() => build(library));

        Assert.True(error.Message.Contains(advice), $"{what}: {error.Message}");
    }

    /// <summary>A message that names a voxel size has to name one that works (#286).</summary>
    [Theory]
    [InlineData(1, 0.33f)]
    [InlineData(1.4f, 0.46f)]
    [InlineData(0.6f, 0.2f)]
    [InlineData(0.75f, 0.25f)]
    [InlineData(0.9f, 0.3f)] // Three times 0.3 is more than 0.9 in single precision.
    [InlineData(0.45f, 0.15f)]
    public void Something_too_thin_for_the_voxels_gets_a_voxel_size_that_fits(float thick, float voxel)
    {
        Func<Library, Voxels>[] blocks =
        [
            lib => new Plate(Vector3.Zero, new(10, 10, thick)).Build(lib),
            lib => new BoltHole(Vector3.Zero, Z, thick, 5).Build(lib),
            lib => new GyroidBlock(Vector3.Zero, new(14), 8, thick) { Rim = 2 }.Build(lib),
        ];
        foreach (var build in blocks)
        {
            using (var coarse = KernelLibrary.Open(0.5f))
                Assert.Contains($"or use voxels of {voxel} mm or smaller", Assert.Throws<ArgumentException>(() => build(coarse)).Message);
            using var library = KernelLibrary.Open(voxel);
            using var built = build(library);
        }
    }

    [Theory]
    [InlineData(0.1f)]
    [InlineData(0)]
    [InlineData(float.NaN)]
    public void Something_far_too_thin_gets_no_voxel_size(float thick)
    {
        using var library = KernelLibrary.Open(0.5f);
        var message = Assert.Throws<ArgumentException>(() => new Rib(Vector3.Zero, new(10, 0, 0), new(0, 0, 10), thick).Build(library)).Message;
        Assert.EndsWith("Make it larger.", message);
    }

    private string Regions => Path.Combine(_folder, "regions.vdb");

    private void Matches(float voxel, Func<Library, Voxels> build, double volume, Vector3? size, params Known[] regions)
    {
        using var part = Open(voxel, build, regions);
        var found = part.Measure();

        // Voxels round off edges, so everything reads a little low, and less so with smaller voxels.
        var most = voxel switch { 0.5f => 0.02, 0.25f => 0.005, _ => 0.002 };
        Assert.InRange(found.VolumeMm3, volume * (1 - most), volume * 1.0005);
        if (size is { } real)
            Near(real, found.MaxMm - found.MinMm, voxel);
        Assert.Single(part.FindPieces());
        var measured = part.FindRegions(Regions).ToDictionary(it => it.Name, it => it.AreaMm2);
        Assert.Equal(regions.Length, measured.Count);
        // One voxel is left out along every edge, and half of one more can be lost to rounding.
        Assert.All(regions, it => Assert.InRange(measured[it.Name], it.AreaMm2 - (1.5 * voxel * it.EdgesMm), it.AreaMm2 * 1.005));
    }

    private static void Near(Vector3 expected, Vector3 found, float voxel)
    {
        for (var axis = 0; axis < 3; axis++)
            Assert.InRange(found[axis], expected[axis] - (0.1 * voxel), expected[axis] + (0.1 * voxel));
    }

    private PicoGKPart Open(float voxel, Func<Library, Voxels> build, params Known[] regions)
    {
        var vdb = Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb");
        using (var library = KernelLibrary.Open(voxel))
        {
            using var voxels = build(library);
            voxels.SaveToVdbFile(vdb);
            using var file = new OpenVdbFile(library);
            foreach (var it in regions)
                file.nAdd(it.Mark(library), it.Name);
            if (regions.Length > 0)
                file.SaveToFile(Regions);
        }
        return PicoGKPart.Open(vdb, voxel);
    }

    private static Voxels Cut(Library library, Plate plate, BoltHole hole)
    {
        var part = plate.Build(library);
        part.BoolSubtract(hole.Build(library));
        return part;
    }

    private static double Volume(Voxels voxels)
    {
        voxels.CalculateProperties(out var volume, out _);
        return volume;
    }

    private static CheckResult Overhangs(PicoGKPart part) => PartChecks.OverhangAngle((limit, bridge) => [.. part.FindOverhangs(limit, Z, bridge).Select(it =>
        new Checks.Overhang(it.AngleDegrees, it.WidthMm, it.ReachMm, it.UnbridgedMm, it.PositionMm) { SizeMm = it.SizeMm })], part.VoxelSizeMm, 45, 0.5, 2);
}
