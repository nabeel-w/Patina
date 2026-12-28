using System.Numerics;
using Xunit;

namespace Patina.Checks.Tests;

/// <summary>What passes, given holes with known sizes. Finding them in a real part is tested in HoleTests.</summary>
public class HoleChecksTests
{
    private static RoundHole Hole(float x, double diameter = 4) =>
        new(diameter, diameter, new Vector3(x, 0, 0), Vector3.UnitZ, 5, 1, 360, 0.0005, diameter, IsOpenAtSide: false, IsSealed: false);

    private static CheckResult Check(int count, params RoundHole[] holes) => HoleChecks.ThroughHoles((_, _) => holes, _ => [], 0.25, count, 3.8, 4.2);

    [Theory]
    [InlineData(4, 4, Outcome.Pass)]
    [InlineData(5, 4, Outcome.Pass)] // More is fine.
    [InlineData(3, 4, Outcome.Fail)]
    [InlineData(0, 1, Outcome.Fail)]
    public void The_holes_are_counted(int there, int needed, Outcome expected)
    {
        var result = Check(needed, [.. Enumerable.Range(0, there).Select(i => Hole(i * 10))]);

        Assert.Equal(expected, result.Outcome);
        Assert.Equal(there, Assert.Single(result.Values));
        Assert.Equal("", result.Unit);
    }

    // The error allowed for is 0.15 voxels, so 0.0375 mm here.
    [Theory]
    [InlineData(3.84, Outcome.Pass)]
    [InlineData(4.16, Outcome.Pass)]
    [InlineData(3.83, Outcome.Inconclusive)]
    [InlineData(4.17, Outcome.Inconclusive)]
    [InlineData(3.77, Outcome.Inconclusive)]
    [InlineData(4.23, Outcome.Inconclusive)]
    [InlineData(3.76, Outcome.Fail)]
    [InlineData(4.24, Outcome.Fail)]
    public void The_measuring_error_never_helps_a_hole_to_pass(double diameter, Outcome expected)
    {
        var result = Check(1, Hole(0, diameter) with { OffRound = 0 });

        Assert.Equal(expected, result.Outcome);
        Assert.Equal(expected == Outcome.Inconclusive ? 0.125 : null, result.FinerVoxelSizeMm);
    }

    public static TheoryData<string, RoundHole, Outcome> Doubtful => new()
    {
        { "blind", Hole(0) with { ClearMm = 0.25 }, Outcome.Fail },
        { "blocked further on", Hole(0) with { ClearMm = 2 }, Outcome.Inconclusive },
        { "a hexagon", Hole(0) with { RoundDegrees = 240, OffRound = 0.0165 }, Outcome.Inconclusive },
        { "a short slot", Hole(0) with { RoundDegrees = 220 }, Outcome.Inconclusive },
        { "a teardrop", Hole(0) with { RoundDegrees = 280, OffRound = 0.003 }, Outcome.Pass },
        { "open at the side", Hole(0) with { IsOpenAtSide = true }, Outcome.Inconclusive },
        { "in a thin wall, where the size is less certain", Hole(0, 3.7) with { LengthMm = 1 }, Outcome.Inconclusive },
        { "sealed inside", Hole(0) with { IsSealed = true }, Outcome.Inconclusive },
        { "slightly oval, so too wide one way", Hole(0, 4.14) with { OffRound = 0.008 }, Outcome.Inconclusive },
        { "a very thin wall", Hole(0) with { LengthMm = 1.9 }, Outcome.Inconclusive },
        { "the neck of a lattice pore", Hole(0) with { StraightShare = 0.67 }, Outcome.Inconclusive },
        { "tapered out of the range", Hole(0) with { WidestMm = 4.4 }, Outcome.Inconclusive },
        { "not a number", Hole(0) with { WidestMm = double.NaN }, Outcome.Inconclusive },
    };

    [Theory]
    [MemberData(nameof(Doubtful))]
    public void Only_a_round_hole_that_is_open_at_both_ends_certainly_counts(string what, RoundHole hole, Outcome expected)
    {
        Assert.True(expected == Check(1, hole).Outcome, what);
        // Beside enough good ones it changes nothing, unless it could not be measured.
        Assert.Equal(double.IsNaN(hole.WidestMm) ? Outcome.Inconclusive : Outcome.Pass, Check(1, hole, Hole(20)).Outcome);
    }

    [Fact]
    public void Two_holes_on_one_line_may_be_meant_as_one()
    {
        var other = Hole(0) with { CentreMm = new Vector3(0.1f, 0, 30), Axis = -Vector3.UnitZ };

        Assert.Equal(Outcome.Pass, Check(1, Hole(0), other).Outcome);
        var result = Check(2, Hole(0), other);
        Assert.Equal(Outcome.Inconclusive, result.Outcome);
        Assert.Contains("on the same line as another", result.Explanation);
        Assert.Null(result.FinerVoxelSizeMm); // Smaller voxels wouldn't settle it.
        Assert.Equal(Outcome.Fail, Check(3, Hole(0), other).Outcome);
    }

    [Fact]
    public void Voxels_too_large_for_the_smallest_hole_give_no_answer()
    {
        var result = HoleChecks.ThroughHoles((_, _) => [Hole(0)], _ => [], 0.5, 1, 3.8, 4.2);

        Assert.Equal(Outcome.Inconclusive, result.Outcome);
        Assert.Equal(0.25, result.FinerVoxelSizeMm);
        Assert.Equal(0.475, HoleChecks.ThroughHoles((_, _) => [], _ => [], 1, 1, 3.8, 4.2).FinerVoxelSizeMm);
        // The size it suggests is small enough.
        Assert.Equal(Outcome.Pass, HoleChecks.ThroughHoles((_, _) => [Hole(0)], _ => [], result.FinerVoxelSizeMm!.Value, 1, 3.8, 4.2).Outcome);
    }

    [Fact]
    public void A_wall_too_thin_for_the_voxels_is_built_again_with_smaller_ones()
    {
        // 8 voxels are enough, and 10 leave room for rounding.
        Assert.Equal(0.15, Check(1, Hole(0) with { LengthMm = 1.5 }).FinerVoxelSizeMm!.Value, 9);
        // Smaller voxels don't make a curved wall straight.
        Assert.Null(Check(1, Hole(0) with { StraightShare = 0.5 }).FinerVoxelSizeMm);
    }

    [Theory]
    [InlineData(20, 15, true, Outcome.Inconclusive)]
    [InlineData(20, 3, true, Outcome.Fail)] // A strip too narrow for the hole.
    [InlineData(20, 15, false, Outcome.Fail)] // A sharp edge.
    public void A_hole_is_not_missing_if_a_thin_wall_could_hide_it(float length, float width, bool parallel, Outcome expected)
    {
        var wall = new ThinPlace(0.5, 0.5, 0.5, new Vector3(1, 2, 3), Vector3.Zero, new Vector3(length, width, 0.5f), length * width, parallel);

        var result = HoleChecks.ThroughHoles((_, _) => [Hole(0)], limit => limit == 1 ? [wall] : [], 0.25, 2, 3.8, 4.2);

        Assert.Equal(expected, result.Outcome);
        Assert.Equal(expected == Outcome.Fail ? null : 0.125, result.FinerVoxelSizeMm);
        // It is asked only if something is missing.
        Assert.Equal(Outcome.Pass, HoleChecks.ThroughHoles((_, _) => [Hole(0)], _ => throw new InvalidOperationException(), 0.25, 1, 3.8, 4.2).Outcome);
    }

    [Fact]
    public void It_says_which_holes_it_counted_and_what_is_wrong_with_the_others()
    {
        Assert.Equal(
            "The part has 2 round through holes of the right size, and needs 2: 4 mm at (-12, 0, 0) mm; 4 mm at (12, 0, 0) mm.",
            Check(2, Hole(12), Hole(-12)).Explanation);
        Assert.Equal(
            "The part needs 2 round through holes 3.8 to 4.2 mm wide. 1 certainly fits: 4 mm at (-12, 0, 0) mm. " +
            "These don't count: 4 mm at (12, 0, 0) mm, blocked at one end; 5 mm at (30, 0, 0) mm, too wide. " +
            "Add the missing holes, or ask the user whether they are still needed.",
            Check(2, Hole(-12), Hole(12) with { ClearMm = 0 }, Hole(30, 5)).Explanation);
        Assert.Contains(
            "1 certainly fits: 4 mm at (0, 0, 0) mm. Even with 1 more that is not certain, there are too few: 4.17 mm at (20, 0, 0) mm, too close to a limit.",
            Check(3, Hole(0), Hole(20, 4.17)).Explanation);
        Assert.Contains("Where they are is not checked", Check(1, Hole(0)).Method);
    }

    [Theory]
    [InlineData(0, 3.8, 4.2, 0.25)]
    [InlineData(1, 0, 4.2, 0.25)]
    [InlineData(1, 4.2, 3.8, 0.25)]
    [InlineData(1, 3.8, double.PositiveInfinity, 0.25)]
    [InlineData(1, 3.8, 4.2, 0)]
    public void Numbers_that_make_no_sense_are_refused(int count, double min, double max, double voxel) =>
        Assert.Throws<ArgumentOutOfRangeException>(() => HoleChecks.ThroughHoles((_, _) => [], _ => [], voxel, count, min, max));
}
