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

    private static Piece Cube(double volumeMm3, float x)
    {
        var half = new Vector3((float)Math.Cbrt(volumeMm3) / 2);
        return new(volumeMm3, new Vector3(x, 0, 0) - half, new Vector3(x, 0, 0) + half);
    }
}
