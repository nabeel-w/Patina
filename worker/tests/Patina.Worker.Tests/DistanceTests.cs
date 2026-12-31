using Patina.Checks;
using Patina.Protocol;
using Xunit;
using Outcome = Patina.Protocol.Outcome;

namespace Patina.Worker.Tests;

/// <summary>How far one marked region is from another, through a real worker, on parts whose distances are known from their sizes (#256).</summary>
public sealed class DistanceTests
{
    // A wall plate with two holes through it, an arm with a slope under it, and a plate at the arm's end.
    private const string Bracket = """
        [MaxSize(80, 40, 60)]
        public sealed class Test : IDesign
        {
            [Param("Reach", Unit = "mm", Min = 20, Max = 60)] public float Reach = 40f;
            [Param("Wall", Unit = "mm", Min = 2, Max = 8)] public float Wall = 5f;
            [Param("Hole", Unit = "mm", Min = 2, Max = 6)] public float Hole = 4f;
            [Param("Shift", Unit = "mm", Min = 0, Max = 3)] public float Shift = 0f;
            [Param("Speck", Min = 0, Max = 1)] public int Speck = 0;

            public Regions Regions { get; } = new();

            public Voxels Build(Library lib)
            {
                var wall = new Plate(new(Shift, 0, 0), new(Shift + Wall, 30, 50));
                var arm = new Plate(new(Shift + 1, 11, 40), new(Shift + Reach, 19, 45));
                var end = new Plate(new(Shift + Reach - 3, 5, 35), new(Shift + Reach, 25, 50));
                var slope = new Rib(new(Shift + Wall, 15, 40), new(12, 0, 0), new(0, 0, -15), 6);
                var low = new BoltHole(new(Shift, 7.3f, 6.2f), Vector3.UnitX, Hole, Wall);
                var high = new BoltHole(new(Shift, 22.1f, 27.9f), Vector3.UnitX, Hole, Wall);
                var part = wall.Build(lib);
                part.BoolAdd(arm.Build(lib));
                part.BoolAdd(end.Build(lib));
                part.BoolAdd(slope.Build(lib));
                part.BoolSubtract(low.Build(lib));
                part.BoolSubtract(high.Build(lib));

                Regions.Mark("holes", low.Wall(lib));
                Regions.Mark("holes", high.Wall(lib));
                Regions.Mark("low", low.Wall(lib));
                Regions.Mark("face", end.Face(lib, Vector3.UnitX));
                Regions.Mark("slope", slope.Edge(lib));
                // Only the lower half of a hole: its middle is 2r/π under the axis, and not halfway down.
                var half = low.Wall(lib);
                half.BoolIntersect(new Plate(new(Shift - 1, 0, 0), new(Shift + Wall + 1, 30, 6.2f)).Build(lib));
                Regions.Mark("half", half);
                // A claim that the holes are further back than they are, with a speck of surface there.
                var claimed = high.Wall(lib);
                if (Speck == 1)
                    claimed.BoolAdd(new Plate(new(Shift + Reach - 0.5f, 5, 35), new(Shift + Reach + 0.5f, 6.5f, 36.5f)).Build(lib));
                Regions.Mark("claimed", claimed);
                return part;
            }
        }
        """;

    private static Requirement Distance(string region, string from, Axis along, double? min = null, double? max = null) =>
        new() { Check = "distance", Region = region, From = from, Along = along, Min = min is { } least ? [least] : null, Max = max is { } most ? [most] : null };

    private static async Task<IReadOnlyList<RequirementResult>> Check(double voxelSizeMm, (string, double)[] sizes, params Requirement[] list)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = list, Regions = ["holes", "face"] };
        return (await worker.Build(Bracket, voxelSizeMm, sizes)).Checks;
    }

    // Also with sizes that no voxel size divides, so that faces and holes lie between the voxels. The voxel is the limit from row 55
    // in docs/decisions.md. It was set before the first result, so never raise it to make this pass.
    [Theory]
    [InlineData(40, 5, 4, 0)]
    [InlineData(43.37, 5, 4, 0.11)]
    [InlineData(57.62, 3.33, 5.17, 0.23)]
    [InlineData(31.9, 6.71, 2.9, 0.37)]
    public async Task Every_distance_is_known_to_a_voxel(double reach, double wall, double hole, double shift)
    {
        (Requirement Asked, double Mm)[] known =
        [
            (Distance("face", "holes", Axis.X, min: 1), reach - (wall / 2)),
            (Distance("holes", "face", Axis.Y, min: 0.1), 15 - ((7.3 + 22.1) / 2)),
            (Distance("face", "holes", Axis.Z, min: 1), 42.5 - ((6.2 + 27.9) / 2)),
            (Distance("face", "low", Axis.Z, min: 1), 42.5 - 6.2),
            (Distance("slope", "low", Axis.X, min: 1), (wall / 2) + 6),
            (Distance("slope", "low", Axis.Z, min: 1), 40 - 7.5 - 6.2),
            (Distance("face", "half", Axis.Z, min: 1), 42.5 - 6.2 + (hole / Math.PI)),
        ];
        foreach (var voxel in new[] { 0.5, 0.3, 0.2 })
        {
            var found = await Check(voxel, [("Reach", reach), ("Wall", wall), ("Hole", hole), ("Shift", shift)], [.. known.Select(it => it.Asked)]);
            Assert.All(found.Zip(known), it => Assert.True(
                Math.Abs(it.First.Values[0] - it.Second.Mm) <= PartChecks.DistanceErrorVoxels * voxel,
                $"{it.First.Explanation} It should be {it.Second.Mm:0.###} mm, at {voxel} mm voxels."));
        }
    }

    // The middle of the holes is 2.5 mm into the plate, so the face is 37.5 mm from it.
    [Fact]
    public async Task Too_short_fails_and_long_enough_passes()
    {
        var found = await Check(0.25, [], Distance("face", "holes", Axis.X, min: 35), Distance("face", "holes", Axis.X, min: 40), Distance("face", "holes", Axis.X, max: 35),
            Distance("face", "holes", Axis.X, min: 36, max: 39), Distance("holes", "face", Axis.X, min: 37.5));
        Assert.Equal([Outcome.Pass, Outcome.Fail, Outcome.Fail, Outcome.Pass, Outcome.Inconclusive], found.Select(it => it.Outcome));
        Assert.Equal(Protocol.OpenBecause.Close, found[4].Because);
        Assert.NotNull(found[4].FinerVoxelSizeMm);
        Assert.Contains("Move them further apart", found[1].Explanation);
    }

    [Fact]
    public async Task A_speck_of_surface_somewhere_else_hardly_moves_the_middle()
    {
        var found = await Check(0.25, [("Speck", 1)], Distance("claimed", "face", Axis.X, max: 30));
        // The box around the two would have its middle halfway along the arm, 20 mm away.
        Assert.Equal(Outcome.Fail, found[0].Outcome);
        Assert.InRange(found[0].Values[0], 35, 37.4);
    }

    [Fact]
    public async Task A_region_that_broke_its_limits_gives_no_distance()
    {
        await using var worker = await WorkerProcess.Start();
        Requirements Asked(double from) => new()
        {
            List = [Distance("face", "holes", Axis.X, min: 30), Distance("holes", "face", Axis.X, min: 30)],
            Regions = ["holes", "face"],
            Locks = [new RegionLock { Region = "face", MinAreaMm2 = 200, MinMm = new Point { X = from, Y = 0, Z = 0 }, MaxMm = new Point { X = from, Y = 30, Z = 50 } }],
        };
        worker.Requirements = Asked(40);
        Assert.Equal([Outcome.Pass, Outcome.Pass], (await worker.Build(Bracket, 0.5)).Checks.Select(it => it.Outcome));
        worker.Requirements = Asked(50);
        var moved = (await worker.Build(Bracket, 0.5)).Checks;
        Assert.Equal([Outcome.Inconclusive, Outcome.Inconclusive], moved.Select(it => it.Outcome));
        Assert.All(moved, it => Assert.Contains("The region \"face\" reaches from", it.Explanation));
    }

    [Fact]
    public async Task A_distance_that_says_too_little_stops_the_build()
    {
        var good = Distance("face", "holes", Axis.X, min: 30);
        foreach (var bad in new[] { good with { From = null }, good with { Along = null }, good with { Region = null }, good with { From = "face" }, good with { Min = null }, good with { Max = [30] }, good with { Check = "min_wall" } })
            Assert.Contains("has limits that its check can't use", (await Assert.ThrowsAnyAsync<Exception>(() => Check(1, [], bad))).Message);
    }
}
