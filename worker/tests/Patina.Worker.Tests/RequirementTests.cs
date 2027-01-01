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

    private static Requirement Need(string check, double[]? min = null, double[]? max = null, string? load = null, string? region = null, int? count = null,
        double? strip = null, double? bridge = null) =>
        new() { Check = check, Min = min, Max = max, Load = load, Region = region, Count = count, StripMm = strip, BridgeMm = bridge };

    private static Requirement Overhang(double degrees = 45, double strip = 0.5, double bridge = 2) =>
        Need("overhang_angle", min: [degrees], strip: strip, bridge: bridge);

    private static Task<IReadOnlyList<RequirementResult>> Check(string source, params Requirement[] list) => Check(source, 0.25, list);

    private static Task<IReadOnlyList<RequirementResult>> Check(string source, double voxelSizeMm, params Requirement[] list) =>
        CheckIn("alsi10mg-lpbf-as-built", source, voxelSizeMm, list);

    private static async Task<IReadOnlyList<RequirementResult>> CheckIn(string material, string source, double voxelSizeMm, params Requirement[] list)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { Material = material, List = list };
        var result = await worker.Build(source, voxelSizeMm);
        Assert.Equal(list.Length, result.Checks.Count);
        Assert.All(result.Checks, it => Assert.Equal(voxelSizeMm, it.VoxelSizeMm));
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

    // It starts with 0.5 mm voxels and builds at most twice more, as "patina check" does. Only 0.1 mm settles these holes.
    [Theory]
    [InlineData(50)]
    [InlineData(55)]
    public async Task A_good_teardrop_hole_passes_within_two_rebuilds(int angle)
    {
        var model = $$"""
            [MaxSize(20, 12, 20)]
            public sealed class Test : IDesign
            {
                public Voxels Build(Library lib)
                {
                    var part = new Plate(new(0, 0, 0), new(20, 12, 20)).Build(lib);
                    part.BoolSubtract(new BoltHole(new(10, 0, 8), Vector3.UnitY, 6, 12) { Teardrop = true, TeardropAngle = {{angle}} }.Build(lib));
                    return part;
                }
            }
            """;
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [Overhang()] };
        var sizes = new List<double> { 0.5 };
        while (true)
        {
            var check = Assert.Single((await worker.Build(model, sizes[^1])).Checks);
            if (check.Outcome != Outcome.Inconclusive || sizes.Count == 3)
            {
                Assert.True(check.Outcome == Outcome.Pass, $"With {string.Join(", ", sizes)} mm voxels: {check.Explanation}");
                break;
            }
            sizes.Add(check.FinerVoxelSizeMm!.Value);
        }
        Assert.Equal([0.5, 0.2, 0.1], sizes);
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
        var checks = await CheckIn("unobtainium", Boxes("0, 0, 0, 20, 20, 20"), 0.25,
            Need("safety_factor", min: [1], load: "shelf load"), Need("deflection", max: [1], load: "shelf load"), Need("trapped_powder", region: "holes"),
            Need("no_such_check"), Need("single_body"));

        Assert.Equal(
            [Outcome.Inconclusive, Outcome.Inconclusive, Outcome.NotChecked, Outcome.NotChecked, Outcome.Pass], checks.Select(it => it.Outcome));
        Assert.Contains("names no material that Patina knows", checks[0].Explanation);
        Assert.Contains("can't check no_such_check yet", checks[3].Explanation);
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
    public void A_temperature_limit_may_be_below_zero_but_not_at_absolute_zero()
    {
        RequirementChecks.EnsureValid(new() { List = [Need("max_temperature", null, [-40])] });
        Assert.Throws<BuildException>(() => RequirementChecks.EnsureValid(new() { List = [Need("max_temperature", null, [-273.15])] }));
        Assert.Throws<BuildException>(() => RequirementChecks.EnsureValid(new() { List = [Need("max_temperature", null, [80], "shelf load")] }));
    }

    public static TheoryData<HeatEntry> UnusableHeat => new()
    {
        new HeatEntry { Region = "a" },
        new HeatEntry { Region = "a", Celsius = 20, Watts = 5 },
        new HeatEntry { Region = "a", Celsius = -300 },
        new HeatEntry { Region = "a", Celsius = double.NaN },
        new HeatEntry { Region = "a", Watts = 0 },
        new HeatEntry { Region = "a", Convection = new Convection { WattsPerM2K = 0, FluidCelsius = 20 } },
        new HeatEntry { Region = "a", Convection = new Convection { WattsPerM2K = 10, FluidCelsius = -274 } },
    };

    [Theory]
    [MemberData(nameof(UnusableHeat))]
    public void Heat_that_the_solver_could_not_use_is_refused(HeatEntry heat)
    {
        var error = Assert.Throws<BuildException>(() => RequirementChecks.EnsureValid(new() { List = [], Heat = [heat] }));
        Assert.Contains("The heat on the region \"a\" can't be used", error.Message);
        RequirementChecks.EnsureValid(new() { List = [], Heat = [new HeatEntry { Region = "a", Watts = -5 }] });
    }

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

    [Theory]
    [InlineData("overhang_angle", 45d, null, 2d)]
    [InlineData("overhang_angle", 45d, 0.5, null)]
    [InlineData("overhang_angle", 45d, -0.1, 2d)]
    [InlineData("overhang_angle", 45d, 0.5, 1e40)]
    [InlineData("overhang_angle", 45d, double.NaN, 2d)]
    [InlineData("overhang_angle", 45d, 2d, 0d)]
    [InlineData("overhang_angle", 0d, 0.5, 2d)]
    [InlineData("overhang_angle", 91d, 0.5, 2d)]
    [InlineData("min_wall", 1d, 0.5, null)]
    [InlineData("trapped_powder", null, null, 2d)]
    public void Overhangs_need_an_angle_and_both_widths_and_nothing_else_takes_a_width(string check, double? min, double? strip, double? bridge) =>
        Assert.Throws<BuildException>(() => RequirementChecks.EnsureValid(new()
        {
            List = [Need(check, min is { } limit ? [limit] : null, strip: strip, bridge: bridge)],
        }));

    [Fact]
    public async Task Upright_walls_pass_and_a_shelf_fails_and_up_is_z()
    {
        var upright = await Check(Boxes("0, 0, 0, 6, 6, 6"), 0.2, Overhang());
        // A shelf 4 mm out from a post. Standing on any side but the one along z, it would be fine.
        var shelf = await Check(Boxes("0, 0, 0, 4, 4, 8", "0, 0, 6, 8, 4, 2"), 0.2, Overhang());
        var onItsSide = await Check(Boxes("0, 0, 0, 8, 4, 4", "6, 0, 0, 2, 4, 8"), 0.2, Overhang());

        Assert.Equal([Outcome.Pass, Outcome.Fail, Outcome.Pass], new[] { upright, shelf, onItsSide }.Select(it => Assert.Single(it).Outcome));
        Assert.InRange(Assert.Single(shelf[0].Values), 0, 2);
        Assert.Equal("deg", shelf[0].Unit);
    }

    // Two walls 1.5 mm apart with a roof across.
    [Fact]
    public async Task The_widths_that_the_user_allows_reach_the_overhang_check()
    {
        var checks = await Check(Boxes("0, 0, 0, 2, 4, 5", "3.5f, 0, 0, 2, 4, 5", "0, 0, 3, 5.5f, 4, 2"), 0.1,
            Overhang(), Overhang(bridge: 1), Overhang(strip: 2), Overhang(strip: 0, bridge: 0));
        // A ledge of 1.2 mm is no bridge, however long those may be.
        var ledge = await Check(Boxes("0, 0, 0, 4, 4, 6", "0, 0, 4, 5.2f, 4, 2"), 0.1, Overhang(), Overhang(strip: 2));

        Assert.Equal([Outcome.Pass, Outcome.Fail, Outcome.Pass, Outcome.Fail], checks.Select(it => it.Outcome));
        Assert.Equal([Outcome.Fail, Outcome.Pass], ledge.Select(it => it.Outcome));
        Assert.Contains("up to 0.5 mm wide", checks[0].Method);
        Assert.Contains("up to 2 mm", checks[0].Method);
        Assert.Equal(1, checks[1].Requirement.BridgeMm);
    }

    // A 10 mm box with walls of 2 mm, so 6 × 6 × 6 = 216 mm³ inside. The second has a 2 mm opening in one wall.
    [Fact]
    public async Task Sealed_powder_fails_and_an_opening_lets_it_out()
    {
        string[] sides = ["0, 0, 0, 10, 10, 2", "0, 0, 8, 10, 10, 2", "0, 0, 0, 2, 10, 10", "8, 0, 0, 2, 10, 10", "0, 0, 0, 10, 2, 10"];

        var closed = Assert.Single(await Check(Boxes([.. sides, "0, 8, 0, 10, 2, 10"]), Need("trapped_powder")));
        var open = Assert.Single(await Check(Boxes([.. sides, "0, 8, 0, 4, 2, 10", "6, 8, 0, 4, 2, 10"]), Need("trapped_powder")));

        Assert.Equal(Outcome.Fail, closed.Outcome);
        Assert.InRange(Assert.Single(closed.Values), 216 * 0.99, 216 * 1.01);
        Assert.Equal("mm3", closed.Unit);
        Assert.Equal(Outcome.Pass, open.Outcome);
    }

    // A block with a shelf at its top, out to x = 20. Upside down, or standing on the block's back, nothing hangs over. Standing on the end of the
    // shelf, the rest of the block does. The boxes overlap, because two that only touch leave a seam between them, which is an overhang too.
    [Theory]
    [InlineData(null, "z", Outcome.Fail)]
    [InlineData("0, 0, 3", "z", Outcome.Fail)]
    [InlineData("0, 0, -1", "-z", Outcome.Pass)]
    [InlineData("2, 0, 0", "x", Outcome.Pass)]
    [InlineData("-1, 0, 0", "-x", Outcome.Fail)]
    public async Task The_overhang_check_uses_the_build_direction(string? direction, string up, Outcome expected)
    {
        double[] parts = [.. (direction ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries).Select(it => double.Parse(it, System.Globalization.CultureInfo.InvariantCulture))];
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [Overhang()], BuildDirection = direction is null ? null : new() { X = parts[0], Y = parts[1], Z = parts[2] } };

        var result = Assert.Single((await worker.Build(Boxes("0, 0, 0, 10, 10, 10", "8, 0, 6, 12, 10, 4"), 0.2)).Checks);

        Assert.True(expected == result.Outcome, result.Explanation);
        Assert.Contains($"printed with {up} up", result.Method);
    }

    [Theory]
    [InlineData(0, 0, 0)]
    [InlineData(double.NaN, 0, 1)]
    [InlineData(double.PositiveInfinity, 0, 1)]
    public void Refuses_a_build_direction_that_points_nowhere(double x, double y, double z) => Assert.Contains("build direction",
        Assert.Throws<BuildException>(() => RequirementChecks.EnsureValid(new() { List = [Overhang()], BuildDirection = new() { X = x, Y = y, Z = z } })).Message);

    /// <summary>A part whose measurements look fine, but whose surface turns out to be damaged.</summary>
    private sealed class Damaged(bool pieces) : IPrintablePart
    {
        public float VoxelSizeMm => 0.2f;
        public PartSize Measure() => throw new NotSupportedException();
        public IReadOnlyList<PartPiece> FindPieces() =>
            pieces ? throw new PartException("Part of the surface is inside out.") : [new(1000, Vector3.Zero, new(10))];
        public IReadOnlyList<ThinPlace> FindThinWalls(double limitMm, CancellationToken cancel = default, MarkedSurface? region = null) => throw new PartException("The part is too large to search.");
        public IReadOnlyList<ThinPlace> FindNarrowGaps(double limitMm, CancellationToken cancel = default, MarkedSurface? region = null) => [];
        public MarkedSurface FindMarked(string vdbPath, string name) => throw new NotSupportedException();
        public IReadOnlyList<RoundHole> FindRoundHoles(double fromMm, double toMm) => [];
        public IReadOnlyList<Geometry.Overhang> FindOverhangs(double limitDegrees, Vector3 up, double bridgeMm = 0) => throw new PartException("The part is too large to search.");
        public IReadOnlyList<PartPiece> FindSealedVoids() => throw new PartException("The part is too large to search.");
        public void SaveStl(string path) => throw new NotSupportedException();
        public void Dispose() { }
    }

    private static readonly Requirements Several = new()
    {
        Material = "alsi10mg-lpbf-as-built",
        List = [Need("mass", max: [1]), Need("size", max: [20, 20, 20]), Need("min_wall", min: [1]), Need("min_gap", min: [1]), Need("deflection", max: [1], load: "a"),
            Overhang(), Need("trapped_powder")],
    };

    [Fact]
    public void Nothing_passes_on_a_part_whose_surface_is_damaged()
    {
        var checks = RequirementChecks.Run(new Damaged(pieces: true), new(1000, Vector3.Zero, new(10)), Several);

        Assert.Equal(
            [Outcome.Inconclusive, Outcome.Inconclusive, Outcome.Inconclusive, Outcome.Inconclusive, Outcome.NotChecked, Outcome.Inconclusive, Outcome.Inconclusive], checks.Select(it => it.Outcome));
        Assert.Contains("inside out", checks[0].Explanation);
    }

    [Fact]
    public void One_check_that_can_not_finish_does_not_stop_the_others()
    {
        var checks = RequirementChecks.Run(new Damaged(pieces: false), new(1000, Vector3.Zero, new(10)), Several);

        Assert.Equal(
            [Outcome.Pass, Outcome.Pass, Outcome.Inconclusive, Outcome.Pass, Outcome.NotChecked, Outcome.Inconclusive, Outcome.Inconclusive], checks.Select(it => it.Outcome));
        Assert.Contains("too large to search", checks[2].Explanation);
        Assert.Equal(0.2, checks[0].VoxelSizeMm);
    }
}
