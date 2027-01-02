using System.Numerics;
using Patina.Checks.Materials;
using Xunit;

namespace Patina.Checks.Tests;

/// <summary>Expected values are worked out by hand from exact shapes. Finding the volume, box and pieces of a real part is tested in GeometryTests.</summary>
public class PartChecksTests
{
    // A made-up density that keeps the arithmetic easy: a 20 mm cube is 8 cm³, so it weighs 20 g.
    private static readonly Material Easy = new("easy", "Easy metal")
    {
        Density = new SourcedValue(2.5, "g/cm3", "none", "our example"),
    };

    [Theory]
    [InlineData(null, 0.021, Outcome.Pass)]
    [InlineData(null, 0.02, Outcome.Pass)] // Exactly at the limit.
    [InlineData(null, 0.01999, Outcome.Fail)]
    [InlineData(0.019, null, Outcome.Pass)]
    [InlineData(0.02, null, Outcome.Pass)]
    [InlineData(0.02001, null, Outcome.Fail)]
    [InlineData(null, 0.01999999, Outcome.Fail)] // Rounding covers the last digits of the arithmetic, and nothing more.
    [InlineData(0.019, 0.021, Outcome.Pass)]
    [InlineData(0.021, 0.022, Outcome.Fail)]
    [InlineData(0.018, 0.019, Outcome.Fail)]
    public void Mass_is_compared_with_its_limits(double? minKg, double? maxKg, Outcome expected)
    {
        var result = PartChecks.Mass(8000, 0.5, Easy, minKg, maxKg);

        Assert.Equal(expected, result.Outcome);
        Assert.Equal(0.02, Assert.Single(result.Values), 12);
        Assert.Equal("kg", result.Unit);
    }

    [Fact]
    public void Mass_says_how_far_over_it_is_and_where_the_numbers_come_from()
    {
        var result = PartChecks.Mass(8000, 0.25, Easy, maxKg: 0.0185);

        Assert.Equal("The part is 20 g. That is 1.5 g over the limit of 18.5 g.", result.Explanation);
        Assert.Equal(
            "Volume of the exported part, built with 0.25 mm voxels, × density of Easy metal, 2.5 g/cm3 (our example)",
            result.Method);
    }

    [Fact]
    public void A_tiny_amount_over_is_not_shown_as_nothing()
    {
        Assert.Contains("less than 0.01 g over", PartChecks.Mass(8000, 0.5, Easy, maxKg: 0.019999).Explanation);
    }

    [Fact]
    public void Mass_is_inconclusive_without_a_material_or_its_density()
    {
        var unknown = PartChecks.Mass(8000, 0.5, null, maxKg: 1);
        var noDensity = PartChecks.Mass(8000, 0.5, new Material("new", "New alloy"), maxKg: 1);

        Assert.Equal(Outcome.Inconclusive, unknown.Outcome);
        Assert.Empty(unknown.Values);
        Assert.Contains("not in the material list", unknown.Explanation);
        Assert.Equal(Outcome.Inconclusive, noDensity.Outcome);
        Assert.Contains("New alloy has no density", noDensity.Explanation);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-5)]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    public void Mass_is_inconclusive_when_the_volume_makes_no_sense(double volumeMm3)
    {
        Assert.Equal(Outcome.Inconclusive, PartChecks.Mass(volumeMm3, 0.5, Easy, maxKg: 1).Outcome);
        Assert.Equal(Outcome.Inconclusive, PartChecks.Mass(volumeMm3, 0.5, Easy, minKg: 1).Outcome);
    }

    [Fact]
    public void A_limit_that_would_pass_everything_is_refused()
    {
        Assert.Throws<ArgumentException>(() => PartChecks.Mass(8000, 0.5, Easy));
        Assert.Throws<ArgumentOutOfRangeException>(() => PartChecks.Mass(8000, 0.5, Easy, maxKg: double.NaN));
        Assert.Throws<ArgumentOutOfRangeException>(() => PartChecks.Mass(8000, 0.5, Easy, minKg: 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => PartChecks.Size(new(10), 0.5, new(20, float.NaN, 20)));
    }

    [Theory]
    [InlineData(60, 40, 60, Outcome.Pass)] // Made exactly to size.
    [InlineData(60.009f, 40, 60, Outcome.Pass)]
    [InlineData(60.02f, 40, 60, Outcome.Fail)]
    [InlineData(40, 60, 60, Outcome.Fail)] // It would fit if it were turned.
    [InlineData(1, 1, 1, Outcome.Pass)]
    public void Size_is_compared_along_each_axis(float x, float y, float z, Outcome expected)
    {
        var result = PartChecks.Size(new(x, y, z), 0.5, new(60, 40, 60));

        Assert.Equal(expected, result.Outcome);
        Assert.Equal([x, y, z], result.Values);
    }

    [Fact]
    public void Size_names_every_axis_that_is_too_long()
    {
        var result = PartChecks.Size(new(62, 40, 60.5f), 0.5, new(60, 40, 60));

        Assert.Equal(
            "The part is 62 × 40 × 60.5 mm. It is 2 mm too long in x, where the limit is 60 mm. " +
            "It is 0.5 mm too long in z, where the limit is 60 mm.",
            result.Explanation);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(float.NaN)]
    [InlineData(float.PositiveInfinity)]
    public void Size_is_inconclusive_when_the_box_makes_no_sense(float length)
    {
        Assert.Equal(Outcome.Inconclusive, PartChecks.Size(new(10, length, 10), 0.5, new(60)).Outcome);
    }

    [Fact]
    public void One_piece_passes_and_none_is_inconclusive()
    {
        Assert.Equal(Outcome.Pass, PartChecks.SingleBody([Cube(1000, 0)], 0.5).Outcome);
        Assert.Equal(Outcome.Inconclusive, PartChecks.SingleBody([], 0.5).Outcome);
    }

    [Theory]
    [InlineData(double.NaN, 1)]
    [InlineData(0, 1)]
    [InlineData(-5, 1)]
    [InlineData(double.PositiveInfinity, 1)]
    [InlineData(1000, float.NaN)]
    public void A_piece_that_makes_no_sense_is_inconclusive(double volumeMm3, float x)
    {
        var piece = new Piece(volumeMm3, new(-5), new(x, 5, 5));

        Assert.Equal(Outcome.Inconclusive, PartChecks.SingleBody([piece], 0.5).Outcome);
        Assert.Equal(Outcome.Inconclusive, PartChecks.SingleBody([Cube(1000, 0), piece], 0.5).Outcome);
    }

    [Fact]
    public void Loose_pieces_fail_however_small_and_are_located()
    {
        var result = PartChecks.SingleBody([Cube(0.001, 30), Cube(1000, 0), Cube(8, -20)], 0.5);

        Assert.Equal(Outcome.Fail, result.Outcome);
        Assert.Equal([3], result.Values);
        Assert.Equal(
            "The part is in 3 separate pieces. Join the others to the largest, or remove them: " +
            "8 mm³ centred on (-20, 0, 0) mm; less than 0.01 mm³ centred on (30, 0, 0) mm.",
            result.Explanation);
    }

    [Fact]
    public void Many_loose_pieces_are_counted_but_not_all_listed()
    {
        var result = PartChecks.SingleBody([.. Enumerable.Range(1, 9).Select(it => Cube(it, it * 10))], 0.5);

        Assert.StartsWith("The part is in 9 separate pieces.", result.Explanation);
        Assert.EndsWith("4 mm³ centred on (40, 0, 0) mm; and 3 more.", result.Explanation);
    }

    private static ThinPlace Even(double mm) => new(mm, mm * 0.9, mm * 1.05, new(1, 2, 3), new(0, 0, 3), new(9, 9, 3), 50, true);

    private static ThinPlace SharpEdge(double mm) => new(mm, mm * 0.3, mm * 1.9, new(4, 5, 6), new(4, 0, 6), new(4, 9, 6), 50, true);

    // As the search does, it finds only what is narrower than the limit it is given.
    private static Func<double, IReadOnlyList<ThinPlace>> Find(params ThinPlace[] places) =>
        limit => [.. places.Where(place => place.TypicalMm < limit)];

    [Fact]
    public void No_thin_wall_passes_only_with_enough_voxels_across_the_limit()
    {
        Assert.Equal(Outcome.Pass, PartChecks.MinWall(Find(), 0.5, 1.5).Outcome); // Exactly three.
        var coarse = PartChecks.MinWall(Find(), 0.5, 1.4);
        Assert.Equal(Outcome.Inconclusive, coarse.Outcome);
        Assert.Contains("Use 0.466 mm voxels or smaller", coarse.Explanation);
        Assert.Equal(Outcome.Pass, PartChecks.MinWall(Find(), 0.466, 1.4).Outcome);
    }

    [Theory]
    [InlineData(1.0, Outcome.Fail)]
    [InlineData(1.11, Outcome.Fail)]
    [InlineData(1.13, Outcome.Inconclusive)] // Within 0.75 voxels of the limit.
    [InlineData(1.49, Outcome.Inconclusive)]
    public void A_thin_wall_fails_unless_it_is_too_close_to_the_limit(double mm, Outcome expected)
    {
        Assert.Equal(expected, PartChecks.MinWall(Find(Even(mm)), 0.5, 1.5).Outcome);
        Assert.Equal(expected, PartChecks.MinGap(Find(Even(mm)), 0.5, 1.5).Outcome);
    }

    [Fact]
    public void A_sharp_edge_is_inconclusive_but_never_hides_a_thin_wall()
    {
        var edge = PartChecks.MinWall(Find(SharpEdge(0.6)), 0.25, 1.5);
        Assert.Equal(Outcome.Inconclusive, edge.Outcome);
        Assert.Contains("1 sharp edge is narrower", edge.Explanation);

        var both = PartChecks.MinWall(Find(SharpEdge(0.6), Even(1)), 0.25, 1.5);
        Assert.Equal(Outcome.Fail, both.Outcome);
        Assert.Equal("1 wall is narrower than the limit of 1.5 mm: about 1 mm at (1, 2, 3) mm. Make it wider.", both.Explanation);
        Assert.Equal([1], both.Values);
    }

    [Fact]
    public void A_very_thin_patch_is_not_averaged_away_by_the_wall_around_it()
    {
        // One place with the higher limit, which is nearly wide enough, but the patch alone with the lower one.
        var result = PartChecks.MinWall(limit => [Even(limit > 1.4 ? 1.4 : 0.5)], 0.25, 1.5);

        Assert.Equal(Outcome.Fail, result.Outcome);
        Assert.Contains("about 0.5 mm", result.Explanation);
    }

    [Fact]
    public void A_wall_with_a_step_in_it_is_not_taken_for_an_edge()
    {
        // Half 0.5 mm and half 1 mm. Only a lower limit shows the thin half on its own.
        var result = PartChecks.MinWall(
            limit => [limit > 1 ? Even(0.75) with { NarrowMm = 0.5, WideMm = 1 } : Even(0.5)], 0.25, 1.5);

        Assert.Equal(Outcome.Fail, result.Outcome);
        Assert.Equal([0.5], result.Values);
    }

    [Fact]
    public void Lists_a_thin_patch_and_the_thin_wall_around_it_but_each_only_once()
    {
        var result = PartChecks.MinWall(limit => limit > 1.2 ? [Even(1.2)] : [Even(0.5)], 0.25, 1.5);

        Assert.StartsWith("2 walls are narrower than the limit of 1.5 mm: about 0.5 mm at", result.Explanation);
        Assert.Equal([0.5], result.Values);
        Assert.StartsWith("1 wall is", PartChecks.MinWall(Find(Even(0.5)), 0.25, 1.5).Explanation);
        // A slightly thinner patch in the same wall isn't another wall.
        Assert.StartsWith("1 wall is", PartChecks.MinWall(limit => [Even(limit > 1.2 ? 1 : 0.8)], 0.25, 1.5).Explanation);
    }

    // PicoGK's voxel size is in single precision, which is a little over 0.2 or 0.1 as a double.
    [Theory]
    [InlineData(0.1f, 0.3)]
    [InlineData(0.2f, 0.6)]
    [InlineData(0.4f, 1.2)]
    public void Three_voxels_are_enough_in_single_precision_too(float voxelSizeMm, double limitMm) =>
        Assert.Equal(Outcome.Pass, PartChecks.MinWall(Find(), voxelSizeMm, limitMm).Outcome);

    [Fact]
    public void A_tapered_wall_that_is_thin_all_over_fails() =>
        Assert.Equal(Outcome.Fail, PartChecks.MinWall(Find(new ThinPlace(0.6, 0.44, 0.76, default, default, default, 50, true)), 0.25, 1.5).Outcome);

    [Theory]
    [InlineData(50, false)] // A blade.
    [InlineData(0.3, true)] // A sliver, smaller across than it is thick.
    public void A_blade_or_a_sliver_is_inconclusive(double areaMm2, bool isParallel) =>
        Assert.Equal(Outcome.Inconclusive, PartChecks.MinWall(Find(Even(0.6) with { AreaMm2 = areaMm2, IsParallel = isParallel }), 0.25, 1.5).Outcome);

    [Theory]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    [InlineData(-1)]
    [InlineData(0)]
    public void A_wall_that_makes_no_sense_is_inconclusive_and_such_a_limit_is_refused(double mm)
    {
        Assert.Equal(Outcome.Inconclusive, PartChecks.MinWall(_ => [new(mm, mm, mm, default, default, default, 50, true)], 0.5, 1.5).Outcome);
        Assert.Throws<ArgumentOutOfRangeException>(() => PartChecks.MinWall(Find(), 0.5, mm));
        Assert.Throws<ArgumentOutOfRangeException>(() => PartChecks.MinGap(Find(), mm, 1.5));
    }

    private static readonly CheckedRegion LoadFace = new("load_face", 120, 100);

    private static ThinPlace InRegion(double mm, double clearMm2) => Even(mm) with { AreaMm2 = 3, Whole = Even(mm), ClearAreaMm2 = clearMm2 };

    [Theory]
    [InlineData(3, Outcome.Fail)]
    [InlineData(0.13, Outcome.Fail)] // One side of a square as wide as the wall is thick, which is half of 0.5 × 0.5 mm.
    [InlineData(0.12, Outcome.Inconclusive)]
    [InlineData(0, Outcome.Inconclusive)]
    public void A_wall_fails_only_if_enough_of_it_is_clear_of_the_regions_edge(double clearMm2, Outcome expected)
    {
        var result = PartChecks.MinWall(Find(InRegion(0.5, clearMm2)), 0.25, 1.5, LoadFace);
        Assert.Equal(expected, result.Outcome);
        Assert.Contains("behind the region \"load_face\" (120 mm²)", result.Explanation);
        Assert.Equal(expected == Outcome.Fail ? null : 0.125, result.FinerVoxelSizeMm);
        Assert.Equal(expected, PartChecks.MinGap(Find(InRegion(0.5, clearMm2)), 0.25, 1.5, LoadFace).Outcome);
    }

    [Fact]
    public void A_doubtful_wall_does_not_hide_one_that_is_clear_of_the_regions_edge()
    {
        // The second is in the same place, but is only found with a lower limit.
        var result = PartChecks.MinWall(limit => limit > 1 ? [InRegion(0.8, 0)] : [InRegion(0.7, 3)], 0.25, 1.5, LoadFace);
        Assert.Equal(Outcome.Fail, result.Outcome);
        Assert.Equal([0.7], result.Values);
    }

    [Fact]
    public void A_piece_of_a_sharp_edge_in_a_region_is_still_an_edge()
    {
        var piece = Even(1) with { Whole = SharpEdge(1), ClearAreaMm2 = 50 };
        var result = PartChecks.MinWall(Find(piece), 0.25, 1.5, LoadFace);
        Assert.Equal(Outcome.Inconclusive, result.Outcome);
        Assert.Contains("sharp edge", result.Explanation);
    }

    [Theory]
    [InlineData(0.07, Outcome.Pass)]
    [InlineData(0.06, Outcome.Inconclusive)] // Less than one voxel's side, 0.25 × 0.25 mm.
    [InlineData(0, Outcome.Inconclusive)]
    public void A_region_that_is_all_edge_can_not_pass(double clearMm2, Outcome expected)
    {
        var result = PartChecks.MinWall(Find(), 0.25, 1.5, new("line", 8, clearMm2));
        Assert.Equal(expected, result.Outcome);
        Assert.Equal(expected == Outcome.Pass ? null : 0.125, result.FinerVoxelSizeMm);
    }

    [Fact]
    public void A_pass_says_which_region_it_is_about_and_how_large_it_is()
    {
        var result = PartChecks.MinGap(Find(), 0.25, 1.5, LoadFace);
        Assert.Equal(Outcome.Pass, result.Outcome);
        Assert.Contains("in front of the region \"load_face\" (120 mm²)", result.Explanation);
        Assert.Contains("could be missed", result.Method);
        Assert.DoesNotContain("region", PartChecks.MinGap(Find(), 0.25, 1.5).Explanation + PartChecks.MinGap(Find(), 0.25, 1.5).Method);
    }

    private static Overhang Strip(double widthMm, double angle = 10, double? reachMm = null) =>
        new(angle, widthMm, reachMm ?? widthMm / 2, Math.Max(widthMm, reachMm ?? 0), new(1, 2, 3));

    // As the search does, it finds only what is flatter than the angle it is given.
    private static CheckResult Overhangs(double voxelSizeMm, params Overhang[] found) => PartChecks.OverhangAngle(
        (limit, _) => [.. found.Where(it => it.AngleDegrees < limit)], voxelSizeMm, 45, 0.5, 0);

    /// <summary>An agent put thin ribs under a wide shelf, which leaves the shelf beside them flat (#285).</summary>
    [Fact]
    public void A_flat_underside_says_how_wide_its_slope_has_to_be()
    {
        var one = Overhangs(0.25, Strip(11.34, 0) with { SizeMm = new(53.04f, 11.34f, 0.1f) }).Explanation;
        Assert.Contains("Add a straight slope of at least 45° under it, not a round fillet", one);
        Assert.Contains("under all of it, which reaches 53 mm along x and 11.3 mm along y. Beside a thinner rib the rest stays flat", one);

        var two = Overhangs(0.25, Strip(3, 0) with { SizeMm = new(3, 90, 0) }, Strip(10, 5) with { SizeMm = new(10, 40, 2) }).Explanation;
        Assert.Contains("under all of each. The widest reaches 10 mm along x, 40 mm along y and 2 mm along z.", two);

        Assert.Contains("under all of it. Beside a thinner rib", Overhangs(0.25, Strip(3, 0)).Explanation);
    }

    // As the search does, it leaves a ledge of this width beside a bridge, and nothing is bridged that is longer than asked.
    private static CheckResult Bridges(double voxelSizeMm, double spanMm, double ledgeMm = 0) => PartChecks.OverhangAngle(
        (_, bridgeMm) => [new(5, spanMm, spanMm / 2, spanMm <= bridgeMm ? Math.Max(ledgeMm, 2 * voxelSizeMm) : spanMm, default)],
        voxelSizeMm, 45, 0.5, 2);

    [Theory]
    [InlineData(1.77, 0.1, 0, Outcome.Pass)]
    [InlineData(1.78, 0.1, 0, Outcome.Inconclusive)]
    [InlineData(2.22, 0.1, 0, Outcome.Inconclusive)] // Bridges read up to 2 voxels too long or too short.
    [InlineData(2.23, 0.1, 0, Outcome.Fail)]
    [InlineData(1.5, 0.125, 0, Outcome.Inconclusive)] // The voxels are too large to see a ledge beside it.
    [InlineData(1.5, 0.1, 0.4, Outcome.Inconclusive)]
    [InlineData(1.5, 0.1, 0.8, Outcome.Fail)]
    public void Only_a_short_bridge_without_a_ledge_is_allowed(double spanMm, double voxelSizeMm, double ledgeMm, Outcome expected)
    {
        var result = Bridges(voxelSizeMm, spanMm, ledgeMm);

        Assert.Equal(expected, result.Outcome);
        Assert.Contains("bridges held up on both sides up to 2 mm", result.Method);
    }

    [Theory]
    [InlineData(0.2, 0.1, Outcome.Pass)]
    [InlineData(0.27, 0.1, Outcome.Pass)]
    [InlineData(0.28, 0.1, Outcome.Inconclusive)] // Strips are read up to 2.25 voxels too narrow.
    [InlineData(0.54, 0.1, Outcome.Inconclusive)]
    [InlineData(0.56, 0.1, Outcome.Fail)]
    [InlineData(0.9, 0.25, Outcome.Inconclusive)] // Could be the rounded peak of a teardrop hole.
    [InlineData(1.1, 0.25, Outcome.Fail)]
    public void Only_a_narrow_flat_strip_is_allowed(double widthMm, double voxelSizeMm, Outcome expected) =>
        Assert.Equal(expected, Overhangs(voxelSizeMm, Strip(widthMm)).Outcome);

    [Fact]
    public void Allowed_strips_are_counted_in_the_result()
    {
        var result = Overhangs(0.1, Strip(0.2), Strip(0.25));

        Assert.Equal(Outcome.Pass, result.Outcome);
        Assert.Equal("2 flat strips are narrow enough to print, up to 0.25 mm wide.", result.Explanation);
        Assert.Contains("up to 0.5 mm wide are allowed", result.Method);
    }

    // Rounded edges take more off a strip whose slope is near the limit, up to 4 voxels.
    [Theory]
    [InlineData(29, Outcome.Pass)]
    [InlineData(31, Outcome.Inconclusive)]
    public void A_strip_near_the_limit_needs_a_larger_margin(double angle, Outcome expected) =>
        Assert.Equal(expected, Overhangs(0.1, Strip(0.2, angle)).Outcome);

    [Theory]
    [InlineData(0.3, Outcome.Fail)]
    [InlineData(0.05, Outcome.Inconclusive)] // Narrower than a voxel, so it could be roughness.
    public void Something_that_starts_in_mid_air_never_passes(double widthMm, Outcome expected)
    {
        var result = Overhangs(0.1, Strip(widthMm, reachMm: double.PositiveInfinity));

        Assert.Equal(expected, result.Outcome);
        Assert.Contains("starting in mid-air", result.Explanation);
    }

    [Theory]
    [InlineData(42.9, Outcome.Fail)]
    [InlineData(43.1, Outcome.Inconclusive)]
    [InlineData(44.8, Outcome.Inconclusive)]
    [InlineData(45, Outcome.Pass)]
    public void A_slope_close_to_the_limit_is_inconclusive_unless_it_is_exact(double angle, Outcome expected) =>
        Assert.Equal(expected, Overhangs(0.1, Strip(5, angle)).Outcome);

    [Fact]
    public void No_overhang_passes_only_when_a_strip_could_be_seen()
    {
        Assert.Equal(Outcome.Pass, Overhangs(0.2f).Outcome);
        var coarse = Overhangs(0.25);
        Assert.Equal(Outcome.Inconclusive, coarse.Outcome);
        Assert.Contains("Use 0.2 mm voxels or smaller", coarse.Explanation);
    }

    [Theory]
    [InlineData(0.05)]
    [InlineData(1)]
    [InlineData(2)]
    public void A_limit_smaller_than_the_error_in_the_angle_never_fails_a_part(double minDegrees)
    {
        CheckResult Check(params Overhang[] all) => PartChecks.OverhangAngle(
            (limit, _) => limit > 0 ? all : throw new ArgumentOutOfRangeException(nameof(limit)), 0.1, minDegrees, 0.5, 2);

        Assert.Equal(Outcome.Pass, Check().Outcome);
        Assert.Equal(Outcome.Inconclusive, Check(Strip(5, 0)).Outcome);
    }

    [Fact]
    public void Allowing_no_strips_never_passes_one()
    {
        CheckResult Strict(params Overhang[] found) => PartChecks.OverhangAngle(
            (_, bridgeMm) => bridgeMm == 0 ? found : throw new ArgumentOutOfRangeException(nameof(bridgeMm)), 0.1, 45, 0, 2);

        Assert.Equal(Outcome.Pass, Strict().Outcome);
        Assert.Contains("Strips under 0.25 mm wide could be missed", Strict().Explanation);
        Assert.Equal(Outcome.Inconclusive, PartChecks.OverhangAngle((_, _) => [], 0.1, 45, 0.2, 2).Outcome);
        Assert.Equal(Outcome.Pass, PartChecks.OverhangAngle((_, _) => [], 0.08, 45, 0.2, 2).Outcome);
        Assert.Equal(Outcome.Inconclusive, Strict(Strip(0.02)).Outcome);
        Assert.Equal(Outcome.Fail, Strict(Strip(0.5)).Outcome);
    }

    [Fact]
    public void An_overhang_that_makes_no_sense_is_inconclusive_and_such_a_limit_is_refused()
    {
        Assert.Equal(Outcome.Inconclusive, Overhangs(0.1, Strip(double.NaN)).Outcome);
        Assert.Equal(Outcome.Inconclusive, Overhangs(0.1, Strip(0.1, reachMm: double.NaN)).Outcome);
        foreach (var angle in (double[])[double.NaN, 0, 91])
            Assert.Throws<ArgumentOutOfRangeException>(() => PartChecks.OverhangAngle((_, _) => [], 0.1, angle, 0.5, 2));
        foreach (var width in (double[])[double.NaN, -1, double.PositiveInfinity])
        {
            Assert.Throws<ArgumentOutOfRangeException>(() => PartChecks.OverhangAngle((_, _) => [], 0.1, 45, width, 2));
            Assert.Throws<ArgumentOutOfRangeException>(() => PartChecks.OverhangAngle((_, _) => [], 0.1, 45, 0.5, width));
        }
    }

    // With 0.5 mm strips allowed, nothing passes above 0.2 mm voxels.
    [Theory]
    [InlineData(1, 0.5, 0.5)] // A step to 0.2 mm would be too large.
    [InlineData(0.8f, 0.5, 0.4)]
    [InlineData(0.6f, 0.5, 0.3)]
    [InlineData(0.5, 0.5, 0.2)]
    [InlineData(0.4, 0.5, 0.2)]
    [InlineData(0.25, 0.5, 0.125)]
    [InlineData(0.2f, 0.5, 0.1)]
    [InlineData(0.5, 1, 0.25)] // 0.4 mm would be enough to pass, but this is too close to call.
    [InlineData(0.5, 0.4, 0.25)] // Needs 0.16 mm, which is also too large a step.
    [InlineData(0.5, 0.1, 0.25)]
    [InlineData(0.5, 0, 0.2)]
    public void An_unsure_overhang_asks_for_voxels_with_which_it_could_pass(double voxelSizeMm, double allowedMm, double next)
    {
        var result = PartChecks.OverhangAngle((_, _) => [Strip(allowedMm + 0.5 * voxelSizeMm, 44)], voxelSizeMm, 45, allowedMm, 0);

        Assert.Equal(Outcome.Inconclusive, result.Outcome);
        Assert.Equal(next, result.FinerVoxelSizeMm!.Value, 1e-6);
    }

    // Half of 0.125 mm took more memory than there was, when 0.1 mm was enough (#296).
    [Theory]
    [InlineData(0.5, 1.4, 0.2)] // A step to 0.1 mm would be too large.
    [InlineData(0.25, 1.4, 0.1)]
    [InlineData(0.25, 1.5, 0.1)] // Too long for these voxels to be sure that it is a bridge at all.
    [InlineData(0.2, 1.4, 0.1)]
    [InlineData(0.125, 1.4, 0.1)]
    [InlineData(0.125, 1.7, 0.1)]
    [InlineData(0.125, 1.8, 0.0625)] // At 0.1 mm a bridge this long couldn't be told from a ledge.
    [InlineData(0.1, 1.8, 0.05)] // A ledge is no longer what is in doubt.
    public void An_unsure_bridge_asks_for_voxels_with_which_it_could_pass(double voxelSizeMm, double spanMm, double next)
    {
        var result = Bridges(voxelSizeMm, spanMm);

        Assert.Equal(Outcome.Inconclusive, result.Outcome);
        Assert.Equal(next, result.FinerVoxelSizeMm!.Value, 1e-6);
    }

    [Fact]
    public void A_bridge_with_something_else_in_doubt_gets_the_smaller_size_of_the_two()
    {
        CheckResult Check(double angle, params Overhang[] others) => PartChecks.OverhangAngle(
            (limit, _) => [.. others.Prepend(new(angle, 1.4, 0.7, 0.25, default)).Where(it => it.AngleDegrees < limit)], 0.125, 45, 0.5, 2);

        Assert.Equal(0.1, Check(0).FinerVoxelSizeMm!.Value, 1e-6);
        Assert.Equal(0.0625, Check(0, Strip(0.5)).FinerVoxelSizeMm!.Value, 1e-6);
        // Near the limit a strip is read less well, so a bridge there needs smaller voxels.
        Assert.Equal(0.0708, Check(35).FinerVoxelSizeMm!.Value, 1e-4);
    }

    [Fact]
    public void A_smaller_voxel_size_is_suggested_only_where_it_could_settle_the_answer()
    {
        // Too close to the limit to tell.
        Assert.Equal(0.25, PartChecks.MinWall(Find(Even(1.3)), 0.5, 1.5).FinerVoxelSizeMm);
        Assert.Equal(0.25, PartChecks.MinWall(Find(Even(1.3), SharpEdge(0.6)), 0.5, 1.5).FinerVoxelSizeMm);
        Assert.Equal(0.05, Overhangs(0.1, Strip(5, 44)).FinerVoxelSizeMm);
        var sliver = new Piece(0.1, new(0, 0, 0), new(2, 0.3f, 0.3f));
        Assert.Equal(0.25, PartChecks.TrappedPowder([sliver], 0.5).FinerVoxelSizeMm);

        // Nothing was found, but the voxels are too large to see it. The size named in the text is the one suggested.
        Assert.Equal(0.466, PartChecks.MinWall(Find(), 0.5, 1.4).FinerVoxelSizeMm);
        Assert.Equal(0.4, PartChecks.MinWall(Find(), 0.5, 1.2).FinerVoxelSizeMm);
        Assert.Equal(Outcome.Pass, PartChecks.MinWall(Find(), 0.4f, 1.2).Outcome);
        Assert.Equal(0.2, Overhangs(0.25).FinerVoxelSizeMm!.Value, 1e-9);
        Assert.InRange(PartChecks.MinWall(Find(), 0.5, 0.002).FinerVoxelSizeMm!.Value, 0.0006, 0.0007);

        // A thin wall beside the edge could be missed.
        var edge = PartChecks.MinWall(Find(SharpEdge(0.6)), 0.5, 1.2);
        Assert.Equal(0.4, edge.FinerVoxelSizeMm);
        Assert.Contains("Use 0.4 mm voxels or smaller", edge.Explanation);

        // Smaller voxels don't change a sharp edge, a missing material or a damaged surface.
        Assert.Null(PartChecks.MinWall(Find(SharpEdge(0.6)), 0.25, 1.5).FinerVoxelSizeMm);
        Assert.Null(PartChecks.Mass(1000, 0.5, null, maxKg: 1).FinerVoxelSizeMm);
        Assert.Null(PartChecks.SingleBody([], 0.5).FinerVoxelSizeMm);
        Assert.Null(PartChecks.TrappedPowder([Cube(double.NaN, 0)], 0.5).FinerVoxelSizeMm);

        // A pass or a fail is already sure.
        Assert.Null(PartChecks.MinWall(Find(), 0.5, 1.5).FinerVoxelSizeMm);
        Assert.Null(PartChecks.MinWall(Find(Even(1)), 0.5, 1.5).FinerVoxelSizeMm);
        Assert.Null(Overhangs(0.1, Strip(5)).FinerVoxelSizeMm);
    }

    [Fact]
    public void Every_sealed_void_fails_except_bubbles_smaller_than_a_voxel()
    {
        Assert.Equal(Outcome.Pass, PartChecks.TrappedPowder([], 0.5).Outcome);

        var bubble = PartChecks.TrappedPowder([Cube(0.01, 0)], 0.5);
        Assert.Equal(Outcome.Pass, bubble.Outcome);
        Assert.Contains("1 bubble smaller than a voxel", bubble.Explanation);

        // 2 mm long, but with less volume than one 0.5 mm voxel.
        var sliver = new Piece(0.1, new(0, 0, 0), new(2, 0.3f, 0.3f));
        Assert.Equal(Outcome.Inconclusive, PartChecks.TrappedPowder([sliver], 0.5).Outcome);
        Assert.Equal(Outcome.Fail, PartChecks.TrappedPowder([sliver, Cube(1, 9)], 0.5).Outcome);

        var sealedIn = PartChecks.TrappedPowder([Cube(0.01, 0), Cube(8, 5), Cube(1, 9)], 0.5);
        Assert.Equal(Outcome.Fail, sealedIn.Outcome);
        Assert.Equal([9], sealedIn.Values);
        Assert.StartsWith("2 spaces are sealed, so powder can't get out: 8 mm³ centred on (5, 0, 0) mm; 1 mm³", sealedIn.Explanation);

        Assert.Equal(Outcome.Inconclusive, PartChecks.TrappedPowder([Cube(double.NaN, 0)], 0.5).Outcome);
    }

    [Fact]
    public void A_failed_result_says_where_and_a_pass_says_nowhere()
    {
        // Loose pieces: every piece but the largest, at the middle of its box, as far as its corners.
        var loose = PartChecks.SingleBody([Cube(8, -20), Cube(1000, 0), Cube(27, 30)], 0.5);
        Assert.Equal([new Vector3(30, 0, 0), new Vector3(-20, 0, 0)], loose.Places.Select(it => it.PositionMm));
        Assert.Equal(Math.Sqrt(3) * 1.5, loose.Places[0].RadiusMm, 5);
        Assert.Empty(PartChecks.SingleBody([Cube(1000, 0)], 0.5).Places);

        // A thin wall: its middle, and half the box around its middle, which is (0, 0, 3) to (9, 9, 3).
        var wall = PartChecks.MinWall(Find(Even(0.5)), 0.25, 1.5);
        Assert.Equal(Outcome.Fail, wall.Outcome);
        var place = Assert.Single(wall.Places);
        Assert.Equal(new Vector3(1, 2, 3), place.PositionMm);
        Assert.Equal(Math.Sqrt(81 + 81) / 2, place.RadiusMm, 5); // Measured in single precision.
        Assert.Empty(PartChecks.MinWall(Find(), 0.25, 1.5).Places);

        // An overhang: half its width, but never less than a voxel.
        var flat = Overhangs(0.5, Strip(10), Strip(0.1));
        Assert.Equal(Outcome.Fail, flat.Outcome);
        Assert.Equal(5, flat.Places[0].RadiusMm, 5);
        Assert.All(flat.Places, it => Assert.True(it.RadiusMm >= 0.5));
    }

    [Fact]
    public void A_sealed_space_is_located_and_at_most_five_places_are_named()
    {
        var voids = PartChecks.TrappedPowder([.. Enumerable.Range(1, 8).Select(it => Cube(it * 100, it * 10))], 0.5);
        Assert.Equal(Outcome.Fail, voids.Outcome);
        Assert.Equal(CheckResult.MostPlaces, voids.Places.Count);
        Assert.Equal(new Vector3(80, 0, 0), voids.Places[0].PositionMm); // The largest first.
    }

    [Fact]
    public void A_place_that_isnt_a_number_is_left_out()
    {
        var nowhere = new ThinPlace(0.5, 0.45, 0.6, new Vector3(float.NaN, 0, 0), Vector3.Zero, Vector3.One, 50, true);
        var wall = PartChecks.MinWall(Find(Even(0.5), nowhere), 0.25, 1.5);
        Assert.All(wall.Places, it => Assert.True(float.IsFinite(it.PositionMm.X)));
    }

    // Two places 30 mm apart along x, with 0.5 mm voxels: anything within 0.5 mm of a limit is open.
    [Theory]
    [InlineData(29.4, null, Outcome.Pass)]
    [InlineData(29.5, null, Outcome.Inconclusive)] // Exactly a voxel clear isn't more than a voxel.
    [InlineData(30.0, null, Outcome.Inconclusive)]
    [InlineData(30.5, null, Outcome.Inconclusive)]
    [InlineData(30.6, null, Outcome.Fail)]
    [InlineData(null, 30.6, Outcome.Pass)]
    [InlineData(null, 30.2, Outcome.Inconclusive)]
    [InlineData(null, 29.4, Outcome.Fail)]
    [InlineData(29.0, 31.0, Outcome.Pass)]
    [InlineData(29.8, 31.0, Outcome.Inconclusive)]
    [InlineData(29.0, 30.2, Outcome.Inconclusive)]
    [InlineData(31.0, 32.0, Outcome.Fail)]
    [InlineData(28.0, 29.0, Outcome.Fail)]
    public void A_distance_needs_a_voxel_of_room_to_be_decided(double? min, double? max, Outcome expected)
    {
        MarkedPlace left = new("left", 10, new(-10, 3, 0)), right = new("right", 20, new(20, 50, 0));
        foreach (var result in new[] { PartChecks.Distance(left, right, 0, 0.5, min, max), PartChecks.Distance(right, left, 0, 0.5, min, max) })
        {
            Assert.Equal(expected, result.Outcome);
            Assert.Equal(30, Assert.Single(result.Values), 6);
            Assert.Equal(expected == Outcome.Inconclusive, result.FinerVoxelSizeMm is > 0 and <= 0.25);
            Assert.Equal(expected == Outcome.Inconclusive ? OpenBecause.Close : null, result.Because);
            Assert.Equal(expected == Outcome.Pass ? 0 : 2, result.Places.Count);
        }
    }

    [Fact]
    public void A_distance_says_where_the_model_marked_the_two_places()
    {
        var result = PartChecks.Distance(new("motor", 480, new(45.9f, 0, 15)), new("holes", 36.2, new(0.6f, -0.004f, 15)), 0, 0.25, 75, null);
        Assert.Equal("The middle of \"motor\" is 45.3 mm from the middle of \"holes\" along x. They are at (45.9, 0, 15) and (0.6, 0, 15) mm. That is 29.7 mm less than the least, 75 mm. Move them further apart.", result.Explanation);
        Assert.Contains("\"motor\" has 480 mm² of surface, and \"holes\" 36.2 mm². It is known to about 0.25 mm.", result.Method);
    }

    [Fact]
    public void A_distance_to_something_without_a_surface_is_not_known()
    {
        var good = new MarkedPlace("a", 1, new(1, 1, 1));
        foreach (var bad in new[] { good with { AreaMm2 = 0 }, good with { MiddleMm = new(float.NaN) }, good with { AreaMm2 = double.NaN } })
            Assert.Equal(Outcome.Inconclusive, PartChecks.Distance(good, bad, 1, 0.5, 1, null).Outcome);
        Assert.Throws<ArgumentException>(() => PartChecks.Distance(good, good, 0, 0.5, null, null));
    }

    private static Piece Cube(double volumeMm3, float x)
    {
        var half = new Vector3((float)Math.Cbrt(volumeMm3) / 2);
        return new(volumeMm3, new Vector3(x, 0, 0) - half, new Vector3(x, 0, 0) + half);
    }
}
