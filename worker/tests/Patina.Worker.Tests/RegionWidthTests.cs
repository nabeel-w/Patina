using System.Globalization;
using System.Numerics;
using System.Text.RegularExpressions;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Sdk;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Walls and gaps in one region of a part, on shapes whose widths are known (#170).</summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class RegionWidthTests : IDisposable
{
    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    public static TheoryData<float> Voxels => [0.5f, 0.25f, 0.125f];

    private static readonly Plate Base = new(new(0, 0, 0), new(40, 12, 5));

    // Not a Plate, which refuses to be under 3 voxels thick.
    private static Voxels Box(Library lib, Vector3 min, Vector3 max) => Shape(lib, min, max, p =>
    {
        var q = Vector3.Abs(p - ((min + max) / 2)) - ((max - min) / 2);
        return Vector3.Max(q, Vector3.Zero).Length() + MathF.Min(MathF.Max(q.X, MathF.Max(q.Y, q.Z)), 0);
    });

    /// <summary>A wall that stands on the base, 12 mm long and 10 mm high.</summary>
    private static Voxels Fin(Library lib, float x, float thick) => Box(lib, new(x, 0, 4), new(x + thick, 12, 15));

    /// <summary>The side of a wall at x = 5 that faces away from it, or the side of a slot there, as a block marks it.</summary>
    private static Voxels Side(Library lib, bool ofSlot) => ofSlot
        ? new Plate(new(0, 0, 5), new(5, 12, 15)).Face(lib, Vector3.UnitX)
        : new Plate(new(5, 0, 5), new(20, 12, 15)).Face(lib, -Vector3.UnitX);

    /// <summary>A cut into a block from above, 10 mm deep.</summary>
    private static Voxels Slot(Library lib, float x, float wide) => Box(lib, new(x, -5, 5), new(x + wide, 17, 20));

    [Theory, MemberData(nameof(Voxels))]
    public void Only_the_wall_in_the_region_counts(float voxel)
    {
        // Only one side of each wall is marked.
        RequirementResult Marked(float thick, float other) => Check("min_wall", 2, voxel,
            lib => More(Base.Build(lib), Fin(lib, 5, thick), Fin(lib, 30, other)), (_, lib) => Side(lib, ofSlot: false));

        var thin = Marked(1, 4);
        Assert.Equal(Outcome.Fail, thin.Outcome);
        Assert.InRange(thin.Values[0], 0.9, 1.1);
        Assert.InRange(thin.Places![0].AtMm.X, 5, 6);
        Assert.Contains("the region \"place\" (", thin.Explanation);

        var elsewhere = Marked(4, 1);
        Assert.Equal(Outcome.Pass, elsewhere.Outcome);
        // 12 × 10 mm, less one or two voxels along each edge. Whoever reads it can see how much was looked at.
        var area = float.Parse(Regex.Match(elsewhere.Explanation, @"the region ""place"" \(([\d.]+) mm²\)").Groups[1].Value, CultureInfo.InvariantCulture);
        Assert.InRange(area, (12 - (4 * voxel)) * (10 - (4 * voxel)), 12 * 10);
        Assert.Contains("the region \"place\" (", elsewhere.Method);
    }

    [Theory, MemberData(nameof(Voxels))]
    public void The_far_side_of_a_very_thin_wall_is_not_the_edge_of_the_region(float voxel)
    {
        // It is closer than the edge of the region would be, but faces the other way.
        var result = Check("min_wall", 2, voxel, lib => More(Base.Build(lib), Fin(lib, 5, 1.3f * voxel)), (_, lib) => Side(lib, ofSlot: false));
        Assert.Equal(Outcome.Fail, result.Outcome);
        Assert.InRange(result.Values[0], voxel, 1.6 * voxel);
    }

    [Theory, MemberData(nameof(Voxels))]
    public void Only_the_gap_in_the_region_counts(float voxel)
    {
        RequirementResult Marked(float wide, float other) => Check("min_gap", 2, voxel,
            lib => Less(Less(new Plate(new(0, 0, 0), new(40, 12, 15)).Build(lib), Slot(lib, 5, wide)), Slot(lib, 30, other)), (_, lib) => Side(lib, ofSlot: true));

        var narrow = Marked(1, 4);
        Assert.Equal(Outcome.Fail, narrow.Outcome);
        Assert.InRange(narrow.Values[0], 0.9, 1.1);
        Assert.Contains("in front of the region", narrow.Explanation);
        Assert.Equal(Outcome.Pass, Marked(4, 1).Outcome);
    }

    /// <summary>12 mm wide with a flat top. It is 4 mm thick up to x = 20, and 1 mm from there on.</summary>
    private static Voxels Step(Library lib) => More(Box(lib, new(0, 0, 6), new(20, 12, 10)), Box(lib, new(18, 0, 9), new(40, 12, 10)));

    /// <summary>The top of the step, from x = 2 up to where it is told to end.</summary>
    private static Voxels TopUpTo(Library lib, float end) => Shape(lib, new(2, 1, 9), new(end, 11, 11), p =>
        MathF.Max(MathF.Abs(p.Z - 10) - 0.4f, MathF.Max(MathF.Max(2 - p.X, p.X - end), MathF.Abs(p.Y - 6) - 5)));

    [Theory, MemberData(nameof(Voxels))]
    public void A_thick_face_marked_up_to_where_a_thinner_wall_starts_passes(float voxel)
    {
        Assert.Equal(Outcome.Pass, Check("min_wall", 3, voxel, Step, (_, lib) => new Plate(new(0, 0, 6), new(20, 12, 10)).Face(lib, Vector3.UnitZ)).Outcome);
        Assert.Equal(Outcome.Fail, Check("min_wall", 3, voxel, Step).Outcome); // Without the region.
    }

    [Theory, MemberData(nameof(Voxels))]
    public void A_thin_wall_at_the_edge_of_the_region_is_never_a_fail(float voxel)
    {
        foreach (var voxels in (float[])[0.25f, 0.5f, 0.75f, 1])
        {
            var result = Check("min_wall", 3, voxel, Step, (_, lib) => TopUpTo(lib, 20 + (voxels * voxel)));
            Assert.NotEqual(Outcome.Fail, result.Outcome);
        }
        // From a voxel on it isn't missed either.
        var doubtful = Check("min_wall", 3, voxel, Step, (_, lib) => TopUpTo(lib, 20 + (1.2f * voxel)));
        Assert.Equal(Outcome.Inconclusive, doubtful.Outcome);
        Assert.Contains("too close to the edge of the region", doubtful.Explanation);
        Assert.Equal(voxel / 2, doubtful.FinerVoxelSizeMm!.Value, 6);
    }

    [Theory, MemberData(nameof(Voxels))]
    public void A_strip_as_narrow_as_the_voxels_beside_a_thinner_wall_does_not_pass(float voxel)
    {
        Voxels Strip(Library lib, float wide) => Shape(lib, new(20 - wide, 1, 9), new(20, 11, 11), p =>
            MathF.Max(MathF.Abs(p.Z - 10) - 0.4f, MathF.Max(MathF.Max(20 - wide - p.X, p.X - 20), MathF.Abs(p.Y - 6) - 5)));
        var narrow = Check("min_wall", 3, voxel, Step, (_, lib) => Strip(lib, 1.5f * voxel));
        Assert.Equal(Outcome.Inconclusive, narrow.Outcome);
        Assert.Contains("too small or narrow", narrow.Explanation);
        Assert.Equal(Outcome.Pass, Check("min_wall", 3, voxel, Step, (_, lib) => Strip(lib, 8 * voxel)).Outcome);
    }

    [Theory, MemberData(nameof(Voxels))]
    public void A_thin_wall_that_reaches_well_into_the_region_fails(float voxel) =>
        Assert.Equal(Outcome.Fail, Check("min_wall", 3, voxel, Step, (_, lib) => TopUpTo(lib, 20 + (5 * voxel))).Outcome);

    [Theory, MemberData(nameof(Voxels))]
    public void The_inside_of_a_tube(float voxel)
    {
        var bore = new BoltHole(new(10, 6, 5), Vector3.UnitZ, 6, 10);
        Voxels Tube(Library lib) => Less(More(Base.Build(lib), new Boss(new(10, 6, 4), Vector3.UnitZ, 8, 11).Build(lib)), bore.Build(lib));

        var wall = Check("min_wall", 2, voxel, Tube, (_, lib) => bore.Wall(lib));
        Assert.Equal(Outcome.Fail, wall.Outcome);
        Assert.InRange(wall.Values[0], 0.85, 1.1);
        Assert.Equal(Outcome.Pass, Check("min_wall", 2, voxel, Tube, (_, lib) => Base.Face(lib, -Vector3.UnitZ)).Outcome);
    }

    [Theory, MemberData(nameof(Voxels))]
    public void A_piece_that_the_region_cuts_from_a_sharp_edge_is_not_a_wall(float voxel)
    {
        // A wedge of 11.3° that ends in an edge at x = 20. The region covers it where it is about 1.2 to 1.6 mm thick.
        static float Wedge(Vector3 p) => MathF.Max((p.Z - ((20 - p.X) * 0.2f)) * 0.98f, MathF.Max(-p.Z, MathF.Max(-p.X, MathF.Abs(p.Y - 6) - 6)));
        var result = Check("min_wall", 2, voxel, lib => Shape(lib, new(0, 0, 0), new(20, 12, 4), Wedge),
            (_, lib) => Shape(lib, new(12, 1, -1), new(14, 11, 1), p => MathF.Max(MathF.Abs(p.Z) - 0.4f, MathF.Max(MathF.Abs(p.X - 13) - 1, MathF.Abs(p.Y - 6) - 5))));

        Assert.Equal(Outcome.Inconclusive, result.Outcome);
        Assert.Contains("sharp edge", result.Explanation);
    }

    [Theory, MemberData(nameof(Voxels))]
    public void A_region_over_the_whole_part_gives_the_same_answer_as_none(float voxel)
    {
        foreach (var check in (string[])["min_wall", "min_gap"])
        {
            // Fewer where each takes seconds.
            foreach (var limit in voxel < 0.2f ? (double[])[1.1, 3] : [0.5, 0.9, 1.1, 2, 3, 5])
            {
                Voxels Part(Library lib) => Less(More(Step(lib), Fin(lib, 5, 1), Fin(lib, 8, 2)), new BoltHole(new(15, 6, 0), Vector3.UnitZ, 2, 20).Build(lib));
                var all = Check(check, limit, voxel, Part, (_, lib) => Box(lib, new(-2, -2, -2), new(42, 14, 18)));
                var none = Check(check, limit, voxel, Part);
                Assert.Equal((none.Outcome, none.FinerVoxelSizeMm), (all.Outcome, all.FinerVoxelSizeMm));
                Assert.Equal(none.Values, all.Values);
                Assert.Equal(none.Places?.Select(it => it.AtMm), all.Places?.Select(it => it.AtMm));
            }
        }
    }

    [Fact]
    public void A_region_that_is_not_marked_is_inconclusive()
    {
        var path = Path.Combine(_folder, "part.vdb");
        using (var lib = KernelLibrary.Open(0.5f))
            Base.Build(lib).SaveToVdbFile(path);
        using var part = PicoGKPart.Open(path, 0.5f);
        var result = Assert.Single(RequirementChecks.Run(part, part.Measure(), Need("min_wall", 2, "place")));
        Assert.Equal(Outcome.Inconclusive, result.Outcome);
        Assert.Contains("doesn't mark a region called place", result.Explanation);
    }

    private RequirementResult Check(string check, double limit, float voxel, Func<Library, Voxels> build, Func<Voxels, Library, Voxels>? mark = null)
    {
        var (path, regionsPath) = (Path.Combine(_folder, "part.vdb"), Path.Combine(_folder, "regions.vdb"));
        using (var lib = KernelLibrary.Open(voxel))
        {
            var voxels = build(lib);
            voxels.SaveToVdbFile(path);
            if (mark is not null)
            {
                using var file = new OpenVdbFile(lib);
                file.nAdd(Base.Face(lib, -Vector3.UnitZ), "other");
                file.nAdd(mark(voxels, lib), "place");
                file.SaveToFile(regionsPath);
            }
        }
        using var part = PicoGKPart.Open(path, voxel);
        return Assert.Single(RequirementChecks.Run(part, part.Measure(), Need(check, limit, mark is null ? null : "place"), regionsPath: mark is null ? null : regionsPath));
    }

    private static Requirements Need(string check, double limit, string? region) =>
        new() { List = [new() { Check = check, Min = [limit], Region = region }] };

    private static Voxels More(Voxels voxels, params Voxels[] others)
    {
        foreach (var other in others)
            voxels.BoolAdd(other);
        return voxels;
    }

    private static Voxels Less(Voxels voxels, Voxels other)
    {
        voxels.BoolSubtract(other);
        return voxels;
    }

    /// <summary>Drawn only in this box, with a millimetre around it, because every voxel in it takes time.</summary>
    private static Voxels Shape(Library lib, Vector3 min, Vector3 max, Func<Vector3, float> distance) =>
        new(lib, new Implicit(distance), new BBox3(min - Vector3.One, max + Vector3.One));

    private sealed class Implicit(Func<Vector3, float> distance) : IImplicit
    {
        public float fSignedDistance(in Vector3 p) => distance(p);
    }
}
