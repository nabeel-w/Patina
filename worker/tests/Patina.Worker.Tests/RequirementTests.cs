using System.Numerics;
using Patina.Geometry;
using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>That each requirement reaches the right check with the right numbers. The checks have their own tests.</summary>
public class RequirementTests
{
    /// <summary>Boxes, given by their lowest corner and size in mm, so that every answer is known.</summary>
    private static string Boxes(params string[] boxes) => $$"""
        [MaxSize(60, 60, 60)]
        public sealed class Test : IDesign
        {
            public Voxels Build(Library lib)
            {
                var part = new Voxels(lib);
                {{string.Concat(boxes.Select(it => $"part.BoolAdd(new Voxels(lib, new Box({it})));"))}}
                return part;
            }
        }

        public sealed class Box(float x, float y, float z, float dx, float dy, float dz) : IBoundedImplicit
        {
            public BBox3 oBounds => new(new Vector3(x - 1, y - 1, z - 1), new Vector3(x + dx + 1, y + dy + 1, z + dz + 1));

            public float fSignedDistance(in Vector3 p)
            {
                var half = new Vector3(dx, dy, dz) / 2;
                var q = Vector3.Abs(p - new Vector3(x, y, z) - half) - half;
                return Vector3.Max(q, Vector3.Zero).Length() + MathF.Min(MathF.Max(q.X, MathF.Max(q.Y, q.Z)), 0);
            }
        }
        """;

    private static Requirement Need(string check, double[]? min = null, double[]? max = null, string? load = null, string? region = null, int? count = null) =>
        new() { Check = check, Min = min, Max = max, Load = load, Region = region, Count = count };

    private static async Task<IReadOnlyList<RequirementResult>> Check(string source, params Requirement[] list)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { Material = "alsi10mg-lpbf-as-built", List = list };
        var result = await worker.Build(source, 0.25);
        Assert.Equal(list.Length, result.Checks.Count);
        Assert.All(result.Checks, it => Assert.Equal(0.25, it.VoxelSizeMm));
        return result.Checks;
    }

    // A 20 mm cube is 8000 mm³, which measures up to 0.2% low, and AlSi10Mg is 2.67 g/cm³ in the material list: 21.36 g.
    [Fact]
    public async Task A_solid_cube_meets_limits_just_above_it_and_fails_those_just_below()
    {
        var checks = await Check(Boxes("0, 0, 0, 20, 20, 20"),
            Need("mass", max: [0.0214]), Need("mass", max: [0.0212]), Need("mass", min: [0.0214]), Need("mass", min: [0.0212], max: [0.0214]),
            Need("size", max: [20.1, 20.1, 20.1]), Need("size", max: [20.1, 19.5, 20.1]),
            Need("single_body"), Need("min_wall", min: [2]), Need("min_gap", min: [2]));

        Assert.Equal(
            [Outcome.Pass, Outcome.Fail, Outcome.Fail, Outcome.Pass, Outcome.Pass, Outcome.Fail, Outcome.Pass, Outcome.Pass, Outcome.Pass],
            checks.Select(it => it.Outcome));
        Assert.InRange(Assert.Single(checks[0].Values), 0.02136 * 0.998, 0.02136);
        Assert.Equal("kg", checks[0].Unit);
        Assert.Contains("AlSi10Mg", checks[0].Method);
        Assert.Contains("too long in y", checks[5].Explanation);
        Assert.Equal([1], checks[6].Values);
    }

    // Agents are given it as a model to copy.
    [Theory]
    [InlineData(0.5, 5)]
    [InlineData(0.25, 5)]
    [InlineData(0.5, 3)]
    [InlineData(0.5, 10)]
    public async Task The_example_bracket_is_one_piece(double voxelSizeMm, double plate)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [Need("single_body")] };

        var result = await worker.Build(Models.Bracket, voxelSizeMm, ("Plate", plate));

        Assert.Equal(Outcome.Pass, Assert.Single(result.Checks).Outcome);
    }

    [Fact]
    public async Task A_thin_wall_a_narrow_gap_and_a_loose_piece_are_each_found()
    {
        // Two plates 1 mm thick and 1 mm apart, with nothing joining them.
        var checks = await Check(Boxes("0, 0, 0, 20, 20, 1", "0, 0, 2, 20, 20, 1"),
            Need("min_wall", min: [2]), Need("min_gap", min: [2]), Need("single_body"));

        Assert.All(checks, it => Assert.Equal(Outcome.Fail, it.Outcome));
        Assert.InRange(Assert.Single(checks[0].Values), 0.9, 1.1);
        Assert.InRange(Assert.Single(checks[1].Values), 0.9, 1.1);
        Assert.Equal([2], checks[2].Values);
    }

    // 3 voxels have to fit in the limit, so 2 mm needs 0.666 mm voxels.
    [Fact]
    public async Task The_suggested_voxel_size_settles_a_check_whose_voxels_were_too_large()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [Need("min_wall", min: [2])] };

        var coarse = Assert.Single((await worker.Build(Boxes("0, 0, 0, 20, 20, 20"), 1)).Checks);
        Assert.Equal(Outcome.Inconclusive, coarse.Outcome);
        Assert.Equal(0.666, coarse.FinerVoxelSizeMm);

        var finer = Assert.Single((await worker.Build(Boxes("0, 0, 0, 20, 20, 20"), 0.666)).Checks);
        Assert.Equal(Outcome.Pass, finer.Outcome);
        Assert.Null(finer.FinerVoxelSizeMm);
    }

    // 0.4 is 0.4000000059604645 in single precision, and half of that must not end up in a saved version.
    [Fact]
    public async Task A_suggested_voxel_size_is_a_plain_number()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [Need("min_wall", min: [1.5])] };

        var check = Assert.Single((await worker.Build(Boxes("0, 0, 0, 20, 20, 1.4f"), 0.4)).Checks);

        Assert.Equal(Outcome.Inconclusive, check.Outcome);
        Assert.Equal(0.2, check.FinerVoxelSizeMm);
    }

    [Fact]
    public async Task What_can_not_be_checked_yet_is_listed_and_never_passes()
    {
        var checks = await Check(Boxes("0, 0, 0, 20, 20, 20"),
            Need("safety_factor", min: [1], load: "shelf load"), Need("trapped_powder"), Need("min_wall", min: [2], region: "holes"),
            Need("no_such_check"), Need("single_body"));

        Assert.Equal(
            [Outcome.NotChecked, Outcome.NotChecked, Outcome.NotChecked, Outcome.NotChecked, Outcome.Pass], checks.Select(it => it.Outcome));
        Assert.Contains("can't check safety_factor yet", checks[0].Explanation);
        Assert.Contains("in one region", checks[2].Explanation);
        Assert.Equal("holes", checks[2].Requirement.Region);
        Assert.All(checks.Take(4), it => Assert.Empty(it.Values));
    }

    [Theory]
    [InlineData(null, "names no material")]
    [InlineData("unobtainium", "not in the material list")]
    public async Task Without_a_known_material_the_mass_is_inconclusive(string? material, string expected)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { Material = material, List = [Need("mass", max: [1000])] };

        var result = await worker.Build(Boxes("0, 0, 0, 20, 20, 20"), 0.5);

        var check = Assert.Single(result.Checks);
        Assert.Equal(Outcome.Inconclusive, check.Outcome);
        Assert.Contains(expected, check.Explanation);
    }

    // With 512 MB, the wall search runs out of memory on this part. It must not be reached.
    [Fact]
    public async Task A_part_larger_than_it_declares_is_refused_whatever_its_requirements_are()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [Need("min_wall", min: [2])] };
        var source = Boxes("0, 0, 0, 40, 40, 40").Replace("[MaxSize(60, 60, 60)]", "[MaxSize(9, 9, 9)]");

        var error = await worker.FailToBuild(source);

        Assert.Equal(FailureKind.TooLarge, error.Data!.Kind);
        Assert.Contains("larger than the [MaxSize]", error.Message);
    }

    [Fact]
    public async Task Without_requirements_there_are_no_results()
    {
        await using var worker = await WorkerProcess.Start();

        Assert.Empty((await worker.Build(Boxes("0, 0, 0, 20, 20, 20"), 0.5)).Checks);
    }

    // 300 results are far more than the 64 KB that is kept of what a program prints.
    [Fact]
    public async Task Many_requirements_all_get_a_result()
    {
        var checks = await Check(Boxes("0, 0, 0, 20, 20, 20"), [.. Enumerable.Repeat(Need("mass", max: [1]), 300)]);

        Assert.All(checks, it => Assert.Equal(Outcome.Pass, it.Outcome));
    }

    [Fact]
    public async Task A_model_can_not_answer_for_the_checks()
    {
        await using var worker = await WorkerProcess.Start(unscreened: true);
        worker.Requirements = new() { List = [Need("size", max: [1, 1, 1])] };

        var result = await worker.Build(Models.WithBuild(
            "System.IO.File.WriteAllText(\"reply.json\", \"{\\\"checks\\\":[]}\"); Console.WriteLine(\"{\\\"checks\\\":[]}\"); return Sphere(lib);"));

        Assert.Equal(Outcome.Fail, Assert.Single(result.Checks).Outcome);
    }

    public static TheoryData<string, double[]?, double[]?, string?> Unusable => new()
    {
        { "mass", null, null, null }, // It would ask for nothing.
        { "mass", null, [0], null },
        { "mass", null, [1, 2], null },
        { "size", null, [1], null },
        { "size", null, [60, 40, 1e40], null }, // Infinite in single precision.
        { "size", [1, 1, 1], [1, 1, 1], null }, // A smallest size would be ignored.
        { "min_wall", null, null, null },
        { "min_wall", [1], [2], null },
        { "single_body", [1], null, null },
        { "single_body", null, null, "shelf load" },
    };

    [Theory]
    [MemberData(nameof(Unusable))]
    public void A_limit_that_its_check_would_ignore_is_refused(string check, double[]? min, double[]? max, string? load)
    {
        var error = Assert.Throws<BuildException>(() => RequirementChecks.EnsureValid(new() { List = [Need(check, min, max, load)] }));

        Assert.Contains(check, error.Message);
    }

    [Theory]
    [InlineData("through_holes", null, 3.9, 4.3)]
    [InlineData("through_holes", 0, 3.9, 4.3)]
    [InlineData("through_holes", 4, 3.9, 3.9)]
    [InlineData("through_holes", 4, 4.3, 3.9)]
    [InlineData("mass", 4, 1, 2)]
    public void Holes_need_a_count_and_a_range_and_nothing_else_takes_a_count(string check, int? count, double min, double max) =>
        Assert.Throws<BuildException>(() => RequirementChecks.EnsureValid(new() { List = [Need(check, [min], [max], count: count)] }));

    [Fact]
    public async Task A_part_that_lost_a_hole_fails()
    {
        // A plate with a 6 mm hole, made as a model makes it.
        var source = """
            [MaxSize(30, 30, 10)]
            public sealed class Test : IDesign
            {
                public Voxels Build(Library lib) => new(lib, new Plate());
            }

            public sealed class Plate : IBoundedImplicit
            {
                public BBox3 oBounds => new(new Vector3(-12, -12, -4), new Vector3(12, 12, 4));

                public float fSignedDistance(in Vector3 p)
                {
                    var plate = MathF.Max(MathF.Max(MathF.Abs(p.X), MathF.Abs(p.Y)) - 10, MathF.Abs(p.Z) - 2);
                    return MathF.Max(plate, 3 - new Vector2(p.X, p.Y).Length());
                }
            }
            """;

        var checks = await Check(source, Need("through_holes", [5.8], [6.2], count: 1), Need("through_holes", [5.8], [6.2], count: 2));

        Assert.Equal([Outcome.Pass, Outcome.Fail], checks.Select(it => it.Outcome));
        Assert.All(checks, it => Assert.Equal([1], it.Values));
        Assert.Matches(@"6 mm at \(0, 0, -?0(\.\d+)?\) mm\.$", checks[0].Explanation);
    }

    /// <summary>A part whose measurements look fine, but whose surface turns out to be damaged.</summary>
    private sealed class Damaged(bool pieces) : IPart
    {
        public float VoxelSizeMm => 0.2f;
        public PartSize Measure() => throw new NotSupportedException();
        public IReadOnlyList<PartPiece> FindPieces() =>
            pieces ? throw new PartException("Part of the surface is inside out.") : [new(1000, Vector3.Zero, new(10))];
        public IReadOnlyList<ThinPlace> FindThinWalls(double limitMm) => throw new PartException("The part is too large to search.");
        public IReadOnlyList<ThinPlace> FindNarrowGaps(double limitMm) => [];
        public IReadOnlyList<RoundHole> FindRoundHoles(double fromMm, double toMm) => [];
        public void SaveStl(string path) => throw new NotSupportedException();
        public void Dispose() { }
    }

    private static readonly Requirements Several = new()
    {
        Material = "alsi10mg-lpbf-as-built",
        List = [Need("mass", max: [1]), Need("size", max: [20, 20, 20]), Need("min_wall", min: [1]), Need("min_gap", min: [1]), Need("deflection", max: [1], load: "a")],
    };

    [Fact]
    public void Nothing_passes_on_a_part_whose_surface_is_damaged()
    {
        var checks = RequirementChecks.Run(new Damaged(pieces: true), new(1000, Vector3.Zero, new(10)), Several);

        Assert.Equal(
            [Outcome.Inconclusive, Outcome.Inconclusive, Outcome.Inconclusive, Outcome.Inconclusive, Outcome.NotChecked], checks.Select(it => it.Outcome));
        Assert.Contains("inside out", checks[0].Explanation);
    }

    [Fact]
    public void One_check_that_can_not_finish_does_not_stop_the_others()
    {
        var checks = RequirementChecks.Run(new Damaged(pieces: false), new(1000, Vector3.Zero, new(10)), Several);

        Assert.Equal(
            [Outcome.Pass, Outcome.Pass, Outcome.Inconclusive, Outcome.Pass, Outcome.NotChecked], checks.Select(it => it.Outcome));
        Assert.Contains("too large to search", checks[2].Explanation);
        Assert.Equal(0.2, checks[0].VoxelSizeMm);
    }
}
