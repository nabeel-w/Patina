using System.Numerics;
using Xunit;

namespace Patina.Checks.Tests;

/// <summary>What passes and fails when the fluids have been followed (#74). FluidPathTests, in the tests of the worker, follow them.</summary>
public sealed class FluidChecksTests
{
    private const double Voxel = 0.2;

    private static readonly Vector3 Place = new(1, 2, 3);
    private static readonly FluidMouth[] Mouths = [new("hot_in", 28.3, new(0, 1, 2)), new("hot_out", 12, Place), new("hot_out", 11, Place)];
    private static readonly FluidWall Wall = new("cold", "hot", 1.5, new(4, 5, 6));

    private static CheckResult Separate(params FluidFinding[] findings) => FluidChecks.SeparateFluids(new(findings, Mouths, Wall), Voxel);

    private static FluidFinding Found(FluidTrouble trouble, bool isCertain = true, double? wide = null, double? length = null, double? volume = null, double? through = null) =>
        new(trouble, "hot", trouble == FluidTrouble.ReachesFluid ? "cold" : "hot_in", isCertain, Place, wide, length, 2, volume, through);

    [Fact]
    public void A_pass_names_the_thinnest_wall_and_the_mouths_and_says_what_it_cant_see()
    {
        var it = Separate();

        Assert.Equal(Outcome.Pass, it.Outcome);
        Assert.Equal([0], it.Values);
        Assert.Empty(it.Places);
        Assert.Contains("The thinnest wall is 1.5 mm, between \"cold\" and \"hot\" at (4, 5, 6) mm.", it.Explanation);
        Assert.Contains("28.3 mm² at hot_in, 2 holes of 11 to 12 mm² at hot_out", it.Explanation);
        // 1.75 and 2 voxels of 0.2 mm.
        Assert.Contains("Not seen: a hole under 0.35 mm wide, a larger one within 0.4 mm of the edge of a mouth,", it.Explanation);
        Assert.Contains("a blocked piece up to 3.5 times as long as it is wide", it.Explanation);
        Assert.Contains("test the printed part for leaks", it.Explanation);
        // With one fluid there is no wall between two.
        Assert.DoesNotContain("thinnest", FluidChecks.SeparateFluids(new([], Mouths, null), Voxel).Explanation);
    }

    public static TheoryData<FluidTrouble, bool, Outcome> Findings => new()
    {
        { FluidTrouble.ReachesFluid, true, Outcome.Fail },
        { FluidTrouble.ReachesFluid, false, Outcome.Inconclusive },
        { FluidTrouble.ReachesOutside, true, Outcome.Fail },
        { FluidTrouble.ReachesOutside, false, Outcome.Inconclusive },
        { FluidTrouble.Closed, true, Outcome.Fail },
        { FluidTrouble.Closed, false, Outcome.Inconclusive },
        { FluidTrouble.ReachesUnmarked, true, Outcome.Inconclusive },
        { FluidTrouble.SecondHole, false, Outcome.Inconclusive },
        { FluidTrouble.HoleBeside, false, Outcome.Inconclusive },
        { FluidTrouble.SameMouth, false, Outcome.Inconclusive },
        { FluidTrouble.MeetInFront, false, Outcome.Inconclusive },
        { FluidTrouble.NoChannel, false, Outcome.Inconclusive },
    };

    [Theory]
    [MemberData(nameof(Findings))]
    public void Nothing_that_was_found_passes(FluidTrouble trouble, bool isCertain, Outcome expected)
    {
        var it = Separate(Found(trouble, isCertain, wide: 1, length: 1, volume: 5));

        Assert.Equal(expected, it.Outcome);
        Assert.Equal(Place, Assert.Single(it.Places).PositionMm);
        Assert.Contains("(1, 2, 3) mm", trouble == FluidTrouble.NoChannel ? "(1, 2, 3) mm" : it.Explanation);
        // Smaller voxels help only where points meet at corners.
        Assert.Equal(expected == Outcome.Inconclusive && trouble is FluidTrouble.ReachesFluid or FluidTrouble.ReachesOutside or FluidTrouble.Closed && !isCertain, it.FinerVoxelSizeMm is not null);
    }

    [Fact]
    public void What_is_certain_is_said_first_and_more_than_five_are_counted()
    {
        var it = Separate([Found(FluidTrouble.SecondHole, false), .. Enumerable.Range(0, 7).Select(_ => Found(FluidTrouble.ReachesFluid, wide: 0.5))]);

        Assert.Equal(Outcome.Fail, it.Outcome);
        Assert.StartsWith("\"hot\" leaks into \"cold\" through a hole about 0.5 mm wide at (1, 2, 3) mm.", it.Explanation);
        Assert.EndsWith("And 2 more like these.", it.Explanation);
        Assert.Equal([7], it.Values);
        Assert.Equal(CheckResult.MostPlaces, it.Places.Count);
    }

    // A pocket 2 mm wide, beside a way through that is 2 mm wide or 5.
    [Theory]
    [InlineData(3.4, 2, Outcome.Pass)]
    [InlineData(3.6, 2, Outcome.Inconclusive)]
    [InlineData(5.9, 2, Outcome.Inconclusive)]
    [InlineData(6.1, 2, Outcome.Fail)]
    [InlineData(5.9, 5, Outcome.Pass)]
    [InlineData(6.1, 5, Outcome.Inconclusive)]
    public void A_dead_end_is_judged_by_its_length_and_the_width_of_the_channel(double length, double through, Outcome expected)
    {
        var it = Separate(Found(FluidTrouble.DeadEnd, wide: 2, length: length, volume: 9, through: through));

        Assert.Equal(expected, it.Outcome);
        Assert.Contains(expected == Outcome.Pass ? "1 small pocket without a flow was left out" : "leads nowhere", it.Explanation);
        // Open over corners at its end, it is in doubt.
        Assert.NotEqual(Outcome.Fail, Separate(Found(FluidTrouble.DeadEnd, false, 2, length, 9, through)).Outcome);
    }

    [Theory]
    [InlineData(0.05, 0, true, Outcome.Fail)] // There is no way through at all.
    [InlineData(0.05, 0, false, Outcome.Inconclusive)]
    [InlineData(8.1, 2, true, Outcome.Fail)]
    [InlineData(7.9, 2, true, Outcome.Inconclusive)]
    [InlineData(0.81, 2, true, Outcome.Inconclusive)]
    [InlineData(0.79, 2, true, Outcome.Pass)] // What a wall that cuts a lattice leaves.
    public void What_is_cut_off_is_judged_by_its_volume(double volume, double through, bool isCertain, Outcome expected) =>
        Assert.Equal(expected, Separate(Found(FluidTrouble.Blocked, isCertain, wide: 1, length: 1, volume: volume, through: through)).Outcome);

    [Fact]
    public void Nothing_that_isnt_a_number_or_wasnt_found_passes()
    {
        Assert.Equal(Outcome.Inconclusive, Separate(Found(FluidTrouble.DeadEnd, wide: double.NaN, length: 1)).Outcome);
        Assert.Equal(Outcome.Inconclusive, Separate(Found(FluidTrouble.DeadEnd, wide: 0, length: 1)).Outcome);
        Assert.Equal(Outcome.Inconclusive, Separate(Found(FluidTrouble.DeadEnd)).Outcome);
        Assert.Equal(Outcome.Inconclusive, Separate(Found(FluidTrouble.Blocked)).Outcome);
        Assert.Equal(Outcome.Inconclusive, Separate(Found(FluidTrouble.Blocked, volume: 0.001, through: double.NaN)).Outcome);
        Assert.Equal(Outcome.Inconclusive, FluidChecks.SeparateFluids(new([], [], Wall), Voxel).Outcome);
        foreach (var thick in new[] { double.NaN, double.PositiveInfinity, -1 })
            Assert.Equal(Outcome.Inconclusive, FluidChecks.MinFluidWall(new([], Mouths, Wall with { ThicknessMm = thick }), Voxel, 1).Outcome);
        foreach (var limit in new[] { 0, -1, double.NaN, double.PositiveInfinity })
            Assert.Throws<ArgumentOutOfRangeException>(() => FluidChecks.MinFluidWall(new([], Mouths, Wall), Voxel, limit));
    }

    // The reading is off by up to 0.15 voxels of 0.2 mm, so 0.03 mm, and needs at least 3 voxels, so 0.6 mm.
    [Theory]
    [InlineData(1.031, 1, Outcome.Pass)]
    [InlineData(1.029, 1, Outcome.Inconclusive)]
    [InlineData(1, 1, Outcome.Inconclusive)]
    [InlineData(0.971, 1, Outcome.Inconclusive)]
    [InlineData(0.969, 1, Outcome.Fail)]
    [InlineData(0.6, 0.3, Outcome.Pass)]
    [InlineData(0.59, 0.3, Outcome.Inconclusive)]
    [InlineData(0.2, 0.3, Outcome.Fail)]
    public void A_wall_has_to_be_thicker_than_the_limit_by_the_error(double thick, double limit, Outcome expected)
    {
        var it = FluidChecks.MinFluidWall(new([], Mouths, Wall with { ThicknessMm = thick }), Voxel, limit);

        Assert.Equal(expected, it.Outcome);
        Assert.Equal([thick], it.Values);
        Assert.Contains("at (4, 5, 6) mm", it.Explanation);
        Assert.Equal(expected == Outcome.Pass ? 0 : 1, it.Places.Count);
    }

    [Fact]
    public void Smaller_voxels_are_only_asked_for_if_they_could_help()
    {
        double? Finer(double thick) => FluidChecks.MinFluidWall(new([], Mouths, Wall with { ThicknessMm = thick }), Voxel, 1).FinerVoxelSizeMm;

        Assert.Equal(0.1, Finer(1.02)!.Value, 9);
        // It would stay at the limit whatever the voxels.
        Assert.Null(Finer(1));
        // 3 voxels have to fit across 0.3 mm.
        Assert.Equal(0.1, FluidChecks.MinFluidWall(new([], Mouths, Wall with { ThicknessMm = 0.3 }), Voxel, 0.2).FinerVoxelSizeMm!.Value, 9);
    }

    [Fact]
    public void Where_there_is_a_hole_there_is_no_wall()
    {
        CheckResult Thin(FluidFinding finding, FluidWall? wall = null) => FluidChecks.MinFluidWall(new([finding], Mouths, wall), Voxel, 1);

        var leak = Thin(Found(FluidTrouble.ReachesFluid), Wall);
        Assert.Equal((Outcome.Fail, 0), (leak.Outcome, leak.Values[0]));
        Assert.Equal(Outcome.Inconclusive, Thin(Found(FluidTrouble.ReachesFluid, false), Wall).Outcome);
        Assert.Equal(Outcome.Inconclusive, Thin(Found(FluidTrouble.ReachesOutside)).Outcome);
        Assert.Equal(Outcome.Inconclusive, FluidChecks.MinFluidWall(new([], Mouths, null), Voxel, 1).Outcome);
        // Nor can a wall count that a second hole may go through.
        foreach (var trouble in new[] { FluidTrouble.SecondHole, FluidTrouble.HoleBeside, FluidTrouble.MeetInFront, FluidTrouble.NoChannel })
            Assert.Equal(Outcome.Inconclusive, Thin(Found(trouble, false), Wall).Outcome);
        // A blocked channel doesn't change how thick the walls are.
        Assert.Equal(Outcome.Pass, Thin(Found(FluidTrouble.Blocked, wide: 1, length: 9, volume: 9, through: 1), Wall).Outcome);
    }

    // A wall of 1.5 mm, which passes a limit of 1, and less somewhere else. The error is 0.03 mm, and at an edge up to 3.5 voxels, so 0.7 mm.
    [Theory]
    [InlineData("hollow", 1.04, Outcome.Pass)]
    [InlineData("hollow", 1.02, Outcome.Inconclusive)]
    [InlineData("mouth", 1.04, Outcome.Pass)]
    [InlineData("mouth", 1.02, Outcome.Inconclusive)]
    [InlineData("edge", 1.02, Outcome.Pass)] // The wall there may well be as thick as further in.
    [InlineData("edge", 0.81, Outcome.Pass)]
    [InlineData("edge", 0.79, Outcome.Inconclusive)]
    [InlineData("edge", 0, Outcome.Inconclusive)]
    public void A_thinner_place_that_cant_fail_is_never_hidden(string where, double thick, Outcome expected)
    {
        var less = new FluidWall("hot", "oil", thick, Place);
        var it = FluidChecks.MinFluidWall(new([], Mouths, Wall, where == "mouth" ? less : null, where == "edge" ? less : null, where == "hollow" ? less : null), Voxel, 1);

        Assert.Equal(expected, it.Outcome);
        if (expected != Outcome.Pass)
        {
            Assert.Equal([thick], it.Values);
            Assert.Contains("\"hot\" and \"oil\"", it.Explanation);
            Assert.Equal(Place, Assert.Single(it.Places).PositionMm);
        }
        // Between countersunk mouths, the edge isn't thinner only because of rounding.
        if (where == "edge")
            Assert.NotEqual(Outcome.Pass, FluidChecks.MinFluidWall(new([], Mouths, Wall, null, less, null, GetsThinner: true), Voxel, 1).Outcome);
        // Without any other wall, it isn't enough to pass.
        if (where != "hollow")
            Assert.NotEqual(Outcome.Pass, FluidChecks.MinFluidWall(new([], Mouths, null, less with { ThicknessMm = 9 }), Voxel, 1).Outcome);
    }

    // Cut off at both ends, 1 mm wide, beside a way through that is 5 mm wide. By volume alone, it would be a small pocket.
    [Theory]
    [InlineData(2.9, 5, true, Outcome.Pass)]
    [InlineData(3.1, 5, true, Outcome.Inconclusive)]
    [InlineData(3.1, 1.9, true, Outcome.Fail)]
    [InlineData(3.1, 1.9, false, Outcome.Inconclusive)]
    public void What_is_cut_off_is_judged_by_its_length_too(double length, double through, bool isCertain, Outcome expected) =>
        Assert.Equal(expected, Separate(Found(FluidTrouble.Blocked, isCertain, wide: 1, length: length, volume: 0.01, through: through)).Outcome);
}
