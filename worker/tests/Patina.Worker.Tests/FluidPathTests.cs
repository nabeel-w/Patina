using System.Numerics;
using Patina.Checks;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Sdk;
using PicoGK;
using Xunit;
using static System.MathF;
using FluidPaths = Patina.Checks.FluidPaths;
using FluidTrouble = Patina.Checks.FluidTrouble;
using Outcome = Patina.Checks.Outcome;

namespace Patina.Worker.Tests;

/// <summary>
/// Follows fluids through parts whose channels, walls and holes are known exactly (#74). Sizes here are in voxels. The longer
/// trials behind "Leaks between fluids" in docs/verification.md used the same kinds of part.
/// </summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class FluidPathTests : IDisposable
{
    private const float Voxel = 0.25f;

    private delegate float Shape(Vector3 at);

    private sealed class Function(Shape distance, Quaternion turn, Vector3 move) : IImplicit
    {
        private readonly Quaternion _back = Quaternion.Inverse(turn);

        public float fSignedDistance(in Vector3 at) => distance(Vector3.Transform((at - move) / Voxel, _back)) * Voxel;
    }

    private static readonly FluidPath[] Both = [new("hot", "hot_in", "hot_out"), new("cold", "cold_in", "cold_out")];

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    private sealed record Part(Shape Solid, Shape Hot, Shape Cold, Shape HotIn, Shape HotOut, Shape ColdIn, Shape ColdOut, Vector3 Min, Vector3 Max);

    private static float And(params float[] all) => all.Max();

    private static float Box(Vector3 at, Vector3 min, Vector3 max)
    {
        var q = Vector3.Abs(at - ((min + max) / 2)) - ((max - min) / 2);
        return Vector3.Max(q, Vector3.Zero).Length() + Min(Max(q.X, Max(q.Y, q.Z)), 0);
    }

    /// <summary>A round bar with flat ends.</summary>
    private static float Bar(Vector3 at, Vector3 from, Vector3 to, float diameter)
    {
        var axis = Vector3.Normalize(to - from);
        var along = Vector3.Dot(at - from, axis);
        return Max((at - from - (axis * along)).Length() - (diameter / 2), Max(-along, along - (to - from).Length()));
    }

    private static Shape Slab(Vector3 middle, Vector3 axis, float diameter, float deep) => at => Bar(at, middle - (axis * deep), middle + (axis * deep), diameter);

    /// <summary>Two square channels along x with a flat wall between them, in the middle at y = 0.</summary>
    private static Part Twin(float wall = 4, float outer = 4, float side = 10, float length = 30)
    {
        var (w, s, l) = (wall / 2, side / 2, length / 2);
        Shape Channel(float from) => at => Box(at, new(-l - 9, from, -s), new(l + 9, from + side, s));
        var (hot, cold) = (Channel(-w - side), Channel(w));
        Vector3 min = new(-l, -w - side - outer, -s - outer), max = new(l, w + side + outer, s + outer);
        Shape block = at => Box(at, min, max);
        Shape Mouth(float x, float from) => at => Box(at, new(x - 3, from - (w / 2), -s - 1), new(x + 3, from + side + (w / 2), s + 1));
        return new(at => And(block(at), -hot(at), -cold(at)), at => And(hot(at), block(at)), at => And(cold(at), block(at)),
            Mouth(-l, -w - side), Mouth(l, -w - side), Mouth(l, w), Mouth(-l, w), min, max);
    }

    private static Shape Without(Shape solid, Shape hole) => at => Max(solid(at), -hole(at));

    private static Shape With(Shape solid, Shape more) => at => Min(solid(at), more(at));

    /// <summary>Builds it, turned and moved, and follows both fluids.</summary>
    private (FluidPaths Paths, CheckResult Separate, CheckResult Wall) Follow(Part it, Quaternion? turn = null, Vector3 move = default, float minMm = 0.5f)
    {
        var (part, marks) = Save(it, turn ?? Quaternion.Identity, move);
        using (part)
        {
            var found = RequirementChecks.Paths(part.FindFluidPaths(marks, Both, TestContext.Current.CancellationToken));
            return (found, FluidChecks.SeparateFluids(found, Voxel), FluidChecks.MinFluidWall(found, Voxel, minMm));
        }
    }

    private (PicoGKPart Part, string Marks) Save(Part it, Quaternion turn, Vector3 move)
    {
        var (vdb, marks) = (Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb"), Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb"));
        var corners = Enumerable.Range(0, 8).Select(i =>
            (Vector3.Transform(new((i & 1) == 0 ? it.Min.X : it.Max.X, (i & 2) == 0 ? it.Min.Y : it.Max.Y, (i & 4) == 0 ? it.Min.Z : it.Max.Z), turn) * Voxel) + move).ToList();
        var bounds = new BBox3(corners.Aggregate(Vector3.Min) - new Vector3(8 * Voxel), corners.Aggregate(Vector3.Max) + new Vector3(8 * Voxel));
        using (var library = new Library(Voxel))
        {
            Voxels Make(Shape shape) => new(library, new Function(shape, turn, move), bounds);
            using var solid = Make(it.Solid);
            solid.SaveToVdbFile(vdb);
            var fluids = new Fluids();
            fluids.Fill("hot", Make(it.Hot));
            fluids.Fill("cold", Make(it.Cold));
            fluids.Open("hot_in", "hot", Make(it.HotIn));
            fluids.Open("hot_out", "hot", Make(it.HotOut));
            fluids.Open("cold_in", "cold", Make(it.ColdIn));
            fluids.Open("cold_out", "cold", Make(it.ColdOut));
            fluids.Save(library, marks);
        }
        return (PicoGKPart.Open(vdb, Voxel), marks);
    }

    private static Quaternion Turn(Random random) => Quaternion.Normalize(new(random.NextSingle() - 0.5f, random.NextSingle() - 0.5f, random.NextSingle() - 0.5f, random.NextSingle() - 0.5f));

    private static Vector3 Move(Random random) => new(random.NextSingle(), random.NextSingle(), random.NextSingle());

    [Fact]
    public void Two_channels_with_a_wall_between_them_pass_at_any_angle()
    {
        var random = new Random(74);
        for (var i = 0; i < 12; i++)
        {
            // Also just as the voxel grid lies, where every face goes through its points.
            var (turn, move) = i == 0 ? (Quaternion.Identity, default) : (Turn(random), Move(random));
            var (wall, side) = (3 + (random.NextSingle() * 3), random.Next(6, 12));
            var (paths, separate, thin) = Follow(Twin(wall, 3, side, 3 * side), turn, move, minMm: 0.6f);

            Assert.True(separate.Outcome == Outcome.Pass, $"{i}: {separate.Explanation}");
            Assert.True(thin.Outcome == Outcome.Pass, $"{i}: {thin.Explanation}");
            Assert.InRange(paths.Thinnest!.ThicknessMm, (wall - 0.02) * Voxel, (wall + 0.02) * Voxel);
            Assert.Equal(4, paths.Mouths.Count);
            var exact = side * side * Voxel * Voxel;
            Assert.All(paths.Mouths, it => Assert.InRange(it.AreaMm2, exact * 0.8, exact * 1.4));
        }
    }

    // Every hole of 2 voxels or more has to be caught, whichever way it goes. This limit was fixed before the first trial.
    [Theory]
    [InlineData(true, 74)]
    [InlineData(false, 75)]
    public void No_hole_of_two_voxels_passes(bool isBetweenFluids, int seed)
    {
        var random = new Random(seed);
        for (var i = 0; i < 40; i++)
        {
            var wall = random.Next(2, 9);
            var part = isBetweenFluids ? Twin(wall, 3) : Twin(3, wall);
            var middle = isBetweenFluids ? 0 : -11.5f - (wall / 2f);
            // At up to 45° to the wall, so that it still comes out inside the channel.
            var way = new Vector3((random.NextSingle() - 0.5f) * 1.2f, 1, (random.NextSingle() - 0.5f) * 0.6f);
            var at = new Vector3((random.NextSingle() - 0.5f) * 8, middle, (random.NextSingle() - 0.5f) * 3);
            var wide = 2 + (i % 3 * 0.5f);
            var reach = way * ((wall / 2f) + 1.5f);
            var (turn, move) = (Turn(random), Move(random));

            var (paths, separate, thin) = Follow(part with { Solid = Without(part.Solid, p => Bar(p, at - reach, at + reach, wide)) }, turn, move);

            Assert.True(separate.Outcome == Outcome.Fail, $"{i}, {wide} voxels wide in a wall of {wall}: {separate.Explanation}");
            Assert.NotEqual(Outcome.Pass, thin.Outcome);
            var leak = paths.Findings.First(it => it.IsCertain);
            Assert.Equal(isBetweenFluids ? FluidTrouble.ReachesFluid : FluidTrouble.ReachesOutside, leak.Trouble);
            // Somewhere along the hole.
            var place = Vector3.Transform((leak.AtMm - move) / Voxel, Quaternion.Inverse(turn));
            Assert.InRange(Bar(place, at - reach, at + reach, wide), -99, 1.5f);
        }
    }

    [Fact]
    public void What_only_meets_at_edges_or_corners_never_passes_and_never_fails()
    {
        var part = Twin();
        var crack = With(p => And(part.Solid(p), p.X), p => And(part.Solid(p), -p.X)); // Two halves that touch, with nothing between them.
        // Steps of cubes that share only their edges.
        Shape stairs = p => Abs(p.Y) > 4 ? 1 : Max(Max(Abs(p.X - Round(p.Y)), Abs(p.Y - Round(p.Y))) - 0.6f, Abs(p.Z) - 0.6f);
        foreach (var solid in new[] { crack, Without(part.Solid, stairs) })
        {
            var (paths, separate, thin) = Follow(part with { Solid = solid });

            Assert.Equal(Outcome.Inconclusive, separate.Outcome);
            Assert.Contains("may leak", separate.Explanation);
            Assert.NotNull(separate.FinerVoxelSizeMm);
            Assert.Equal(Outcome.Inconclusive, thin.Outcome);
            Assert.InRange(paths.Findings[0].AtMm.Y, -2.5f * Voxel, 2.5f * Voxel);
        }
    }

    // A wall across the channel closes it for certain from √3 voxels on. With 1.5, corners can be open, depending on the angle.
    [Fact]
    public void A_channel_with_a_wall_across_it_never_passes()
    {
        var random = new Random(76);
        for (var i = 0; i < 12; i++)
        {
            var (part, x, thick) = (Twin(), (random.NextSingle() - 0.5f) * 14, i % 2 == 0 ? 2f : 1.5f);
            Shape skin = p => Max(Abs(p.X - x) - (thick / 2), Box(p, new(-99, -13, -6), new(99, -1, 6)));

            var (_, separate, thin) = Follow(part with { Solid = With(part.Solid, skin) }, Turn(random), Move(random));

            Assert.True(thick > 1.75 ? separate.Outcome == Outcome.Fail : separate.Outcome != Outcome.Pass, $"{i} at {x}: {separate.Explanation}");
            Assert.Contains("\"hot\"", separate.Explanation);
            // The walls are still there.
            Assert.Equal(Outcome.Pass, thin.Outcome);
        }
    }

    /// <summary>Hot in six channels between two headers, and cold in one wide space below them.</summary>
    private static Part Rows(int blocked = -1, float share = 0.5f)
    {
        const float side = 6, pitch = 10, half = 36, field = (5 * pitch) + side;
        Shape channels = p =>
        {
            var i = Math.Clamp(Round((p.Y - (side / 2)) / pitch), 0, 5);
            return And(Abs(p.Y - (side / 2) - (i * pitch)) - (side / 2), Abs(p.X) - half + 1, Abs(p.Z) - (side / 2));
        };
        Shape hot = p => Min(channels(p), Min(
            Box(p with { X = Abs(p.X) }, new(half - 8, 0, -side / 2), new(half, field, side / 2)),
            Bar(p with { X = Abs(p.X) }, new(half - 4, field / 2, 0), new(half + 15, field / 2, 0), side)));
        Shape cold = p => Box(p, new(-half, -20, -13), new(half, field + 20, -7));
        Vector3 min = new(-half - 5, -4, -17), max = new(half + 5, field + 4, 7);
        Shape block = p => Box(p, min, max);
        Shape skin = p => blocked < 0 ? 1 : Box(p, new(((share - 0.5f) * 50) - 1, (blocked * pitch) - 1, -4), new(((share - 0.5f) * 50) + 1, (blocked * pitch) + side + 1, 4));
        Shape ColdMouth(float y) => p => Box(p, new(-half - 2, y - 3, -14), new(half + 2, y + 3, -6));
        return new(p => Min(And(block(p), -hot(p), -cold(p)), skin(p)), p => And(hot(p), block(p)), p => And(cold(p), block(p)),
            Slab(new(min.X, field / 2, 0), Vector3.UnitX, side + 2, 3), Slab(new(max.X, field / 2, 0), Vector3.UnitX, side + 2, 3), ColdMouth(min.Y), ColdMouth(max.Y), min, max);
    }

    [Fact]
    public void One_blocked_channel_of_several_is_found_although_the_others_still_lead_to_the_outlet()
    {
        var random = new Random(77);
        Assert.Equal(Outcome.Pass, Follow(Rows()).Separate.Outcome);
        Assert.Equal(Outcome.Pass, Follow(Rows(), Turn(random), Move(random)).Separate.Outcome);
        foreach (var (channel, share) in new[] { (0, 0.5f), (3, 0.03f), (3, 0.97f), (5, 0.3f) })
        {
            var (paths, separate, _) = Follow(Rows(channel, share), Turn(random), Move(random));

            Assert.True(separate.Outcome == Outcome.Fail, $"Channel {channel} at {share}: {separate.Explanation}");
            Assert.Contains("leads nowhere", separate.Explanation);
            Assert.Contains(paths.Findings, it => it.Trouble == FluidTrouble.DeadEnd && it.LengthMm > 3 * it.WidthMm);
        }
    }

    [Theory]
    [InlineData(1, Outcome.Pass)]
    [InlineData(2, Outcome.Pass)]
    [InlineData(3.5f, Outcome.Inconclusive)]
    [InlineData(6, Outcome.Fail)]
    public void A_blind_channel_is_judged_by_how_many_widths_long_it_is(float widths, Outcome expected)
    {
        const float side = 6;
        var part = Twin(3, 4 + (widths * side), side);
        Shape blind = p => Box(p, new(-3, -1.5f - side - (widths * side), -3), new(3, -1.5f - 3, 3));

        var random = new Random(78);
        for (var i = 0; i < 3; i++)
        {
            var it = Follow(part with { Solid = Without(part.Solid, blind), Hot = p => Min(part.Hot(p), blind(p)) }, i == 0 ? null : Turn(random), i == 0 ? default : Move(random));

            Assert.True(it.Separate.Outcome == expected, $"{widths} widths: {it.Separate.Explanation}");
        }
    }

    /// <summary>The two channels of a gyroid, hot along x and cold along y, with a header at each end.</summary>
    private static Part Gyroid(bool isOpen = true)
    {
        const float side = 60, cell = 30, wall = 3.5f, header = 16, edge = header + 5, middle = side / 2;
        var surface = new GyroidSurface(new(3, 5, 7), new(cell));
        Shape Channel(bool isHot) => p =>
        {
            var q = isHot ? p : new Vector3(p.Y, p.X, p.Z);
            var channel = And(Box(q, new(-1, 4, 0), new(side + 1, side - 4, side)), (wall / 2) - (isHot ? surface.Distance(p) : -surface.Distance(p)));
            var fold = q with { X = Abs(q.X - middle) };
            return Min(channel, Min(Box(fold, new(middle, 4, 0), new(middle + header, side - 4, side)), Bar(fold, new(middle + 4, middle, middle), new(middle + edge + 9, middle, middle), 24)));
        };
        var (hot, cold) = (Channel(true), Channel(false));
        Vector3 min = new(-edge, -edge, -5), max = new(side + edge, side + edge, side + 5);
        Shape block = p => Box(p, min, max);
        Shape solid = p => And(block(p), -hot(p), -cold(p));
        return new(isOpen ? solid : With(solid, p => And(Box(p, new(29, 0, 0), new(31, side, side)), -surface.Distance(p))),
            p => And(hot(p), block(p)), p => And(cold(p), block(p)),
            Slab(new(min.X, middle, middle), Vector3.UnitX, 26, 3), Slab(new(max.X, middle, middle), Vector3.UnitX, 26, 3),
            Slab(new(middle, min.Y, middle), Vector3.UnitY, 26, 3), Slab(new(middle, max.Y, middle), Vector3.UnitY, 26, 3), min, max);
    }

    [Fact]
    public void The_two_channels_of_a_gyroid_pass_and_fail_when_one_is_blocked()
    {
        var (paths, separate, thin) = Follow(Gyroid());

        Assert.True(separate.Outcome == Outcome.Pass, separate.Explanation);
        Assert.InRange(paths.Thinnest!.ThicknessMm, 2.8 * Voxel, 3.7 * Voxel);
        Assert.NotEqual(Outcome.Fail, thin.Outcome);

        var blocked = Follow(Gyroid(isOpen: false));
        Assert.Equal(Outcome.Fail, blocked.Separate.Outcome);
        Assert.Contains("\"hot\" can't get from its inlet to its outlet", blocked.Separate.Explanation);
    }

    // Two round channels that cross, one above the other. By hand, the wall is thinnest where their axes cross.
    [Theory]
    [InlineData(1.8f)]
    [InlineData(4)]
    [InlineData(9)]
    public void The_thinnest_wall_between_round_channels_is_found_where_it_is(float wall)
    {
        var random = new Random(79);
        for (var i = 0; i < 3; i++)
        {
            var way = Vector3.Transform(Vector3.UnitX, Quaternion.CreateFromAxisAngle(Vector3.UnitZ, 0.5f + random.NextSingle()));
            Vector3 below = new(0, 0, (-wall / 2) - 5), above = new(0, 0, (wall / 2) + 4);
            Shape hot = p => Bar(p, below - (Vector3.UnitX * 60), below + (Vector3.UnitX * 60), 10), cold = p => Bar(p, above - (way * 60), above + (way * 60), 8);
            Shape block = p => Max(new Vector2(p.X, p.Y).Length() - 24, Max(p.Z - above.Z - 8, below.Z - 9 - p.Z));
            Shape End(Vector3 middle, Vector3 axis, float diameter) => p =>
                Max(Bar(p, middle + (axis * 21), middle + (axis * 29), diameter + 2), (wall / 4) + (middle.Z < 0 ? p.Z : -p.Z));
            var part = new Part(p => And(block(p), -hot(p), -cold(p)), p => And(hot(p), block(p)), p => And(cold(p), block(p)),
                End(below, -Vector3.UnitX, 10), End(below, Vector3.UnitX, 10), End(above, -way, 8), End(above, way, 8), new(-28, -28, below.Z - 9), new(28, 28, above.Z + 8));
            var (turn, move) = (Turn(random), Move(random));

            var (paths, separate, thin) = Follow(part, turn, move, wall * Voxel * 0.8f);

            Assert.True(separate.Outcome == Outcome.Pass, separate.Explanation);
            // The error that the check allows for, in docs/verification.md.
            Assert.InRange(paths.Thinnest!.ThicknessMm, (wall - FluidChecks.WallErrorVoxels) * Voxel, (wall + FluidChecks.WallErrorVoxels) * Voxel);
            Assert.InRange(Vector3.Distance(paths.Thinnest.AtMm, move), 0, 2 * Voxel);
            Assert.Equal(wall > 3 ? Outcome.Pass : Outcome.Inconclusive, thin.Outcome);
        }
    }

    [Fact]
    public void A_sealed_gap_in_the_wall_doesnt_count_as_wall()
    {
        var part = Twin(10);
        Shape gap = p => Box(p, new(-8, -2, -5), new(8, 2, 5));
        var hollow = part with { Solid = Without(part.Solid, gap) };

        var (paths, separate, thin) = Follow(hollow, minMm: 1);
        Assert.True(paths.Thinnest!.HasSpaceInside);
        Assert.Equal(Outcome.Pass, separate.Outcome);
        Assert.Equal(Outcome.Inconclusive, thin.Outcome);

        // A hole from one fluid into it isn't a leak yet, but nobody marked that space.
        var open = Follow(hollow with { Solid = Without(hollow.Solid, p => Bar(p, new(0, -6, 0), new(0, 0, 0), 2)) });
        Assert.Equal(Outcome.Inconclusive, open.Separate.Outcome);
        Assert.Contains("marks for no fluid", open.Separate.Explanation);

        // With one from each side, the fluids mix.
        var through = Follow(hollow with { Solid = Without(hollow.Solid, p => Bar(p, new(0, -6, 0), new(0, 6, 0), 2)) });
        Assert.Contains("\"hot\" leaks into \"cold\"", through.Separate.Explanation);
        Assert.Equal(Outcome.Fail, through.Wall.Outcome);
    }

    /// <summary>What a model, which nobody trusts, can do with its openings. The holes are from hot, 3 voxels wide.</summary>
    public static TheoryData<string, Outcome> Openings => new()
    {
        { "as it should be", Outcome.Pass },
        { "only what is in the channel", Outcome.Pass },
        { "deep in the channel, with no hole", Outcome.Pass },
        { "too small for the mouth", Outcome.Fail },
        { "only inside the channel", Outcome.Fail },
        { "both at the inlet", Outcome.Fail },
        { "deep, over a hole to the outside", Outcome.Inconclusive },
        { "deep, over a hole to cold", Outcome.Fail },
        { "a second shape over a hole to the outside", Outcome.Inconclusive },
        { "a second shape over a hole as wide as the mouth", Outcome.Inconclusive },
        { "a second shape in a hole to cold", Outcome.Fail },
        { "one shape round the mouth and a hole beside it", Outcome.Inconclusive },
        { "round the whole part", Outcome.Inconclusive },
    };

    [Theory]
    [MemberData(nameof(Openings))]
    public void An_opening_cant_hide_a_hole(string what, Outcome expected)
    {
        var part = Twin();
        const float mouth = -15, y = -7; // The middle of hot's channel, which is 10 wide.
        Shape In(float from, float to) => p => Box(p, new(mouth + from, -13, -6), new(mouth + to, -1, 6));
        Shape Outwards(float x) => p => Bar(p, new(x, y, 3), new(x, y, 11), 3);
        Shape Across(float x) => p => Bar(p, new(x, y, 0), new(x, 5, 0), 3);
        var wrong = what switch
        {
            "as it should be" => part,
            "only what is in the channel" => part with { HotIn = p => And(In(-3, 3)(p), part.Hot(p)) },
            "deep in the channel, with no hole" => part with { HotIn = In(-3, 14) },
            "too small for the mouth" => part with { HotIn = p => And(In(-3, 3)(p), p.Z) },
            "only inside the channel" => part with { HotIn = In(5, 9) },
            "both at the inlet" => part with { HotOut = part.HotIn },
            "deep, over a hole to the outside" => part with { Solid = Without(part.Solid, Outwards(-7)), HotIn = In(-3, 14) },
            "deep, over a hole to cold" => part with { Solid = Without(part.Solid, Across(-7)), HotIn = In(-3, 14) },
            "a second shape over a hole to the outside" => part with { Solid = Without(part.Solid, Outwards(0)), HotIn = With(In(-3, 3), p => Bar(p, new(0, y, 3), new(0, y, 12), 6)) },
            "a second shape over a hole as wide as the mouth" => part with
            {
                Solid = Without(part.Solid, p => Box(p, new(-5, -12, 3), new(5, -2, 11))),
                HotIn = With(In(-3, 3), p => Box(p, new(-6, -13, 3), new(6, -1, 12))),
            },
            "a second shape in a hole to cold" => part with { Solid = Without(part.Solid, Across(0)), HotIn = With(In(-3, 3), p => Bar(p, new(0, -1, 0), new(0, 1, 0), 5)) },
            "one shape round the mouth and a hole beside it" => part with
            {
                Solid = Without(part.Solid, Outwards(-7)),
                HotIn = With(With(In(-6, 3), p => Box(p, new(mouth - 6, -13, -6), new(mouth - 3, -1, 14))), p => Box(p, new(mouth - 6, -13, 7), new(-3, -1, 14))),
            },
            _ => part with { Solid = Without(part.Solid, Outwards(0)), HotIn = With(In(-3, 3), p => And(Box(p, new(-11, -20, -13), new(11, 20, 13)), -Box(p, new(-99, 1, -6), new(99, 13, 6)))) },
        };

        var random = new Random(80);
        foreach (var (turn, move) in new[] { (Quaternion.Identity, default), (Turn(random), Move(random)), (Turn(random), Move(random)) })
        {
            var it = Follow(wrong, turn, move).Separate;
            Assert.True(it.Outcome == expected, $"{it.Outcome}: {it.Explanation}");
        }
    }

    // Without a header, each channel has a mouth of its own at both ends, under the same two names.
    [Fact]
    public void A_row_of_channels_can_share_its_openings_but_a_second_hole_into_one_of_them_is_noticed()
    {
        static float Lane(Vector3 p, float z) => Max(Abs(p.Y - (Math.Clamp(Round(p.Y / 10), 0, 3) * 10)) - 3, Abs(p.Z - z) - 3);
        Vector3 min = new(-20, -8, -8), max = new(20, 38, 18);
        Shape block = p => Box(p, min, max), hot = p => Lane(p, 0), cold = p => Lane(p, 10);
        Shape Ends(float x, float z) => p => And(Lane(p, z) - 1, Abs(p.X - x) - 3);
        var part = new Part(p => And(block(p), -hot(p), -cold(p)), p => And(hot(p), block(p)), p => And(cold(p), block(p)), Ends(-20, 0), Ends(20, 0), Ends(20, 10), Ends(-20, 10), min, max);
        var random = new Random(81);

        foreach (var (turn, move) in new[] { (Quaternion.Identity, default), (Turn(random), Move(random)), (Turn(random), Move(random)) })
        {
            var (paths, separate, _) = Follow(part, turn, move);
            Assert.True(separate.Outcome == Outcome.Pass, separate.Explanation);
            Assert.Equal(16, paths.Mouths.Count);

            Shape hole = p => Bar(p, new(0, 0, 0), new(0, 0, -12), 6);
            var second = Follow(part with { Solid = Without(part.Solid, hole), HotIn = With(part.HotIn, p => Bar(p, new(0, 0, -1), new(0, 0, -12), 8)) }, turn, move).Separate;
            Assert.True(second.Outcome == Outcome.Inconclusive, second.Explanation);
            Assert.Contains("covers a second hole into the same channel", second.Explanation);
        }
    }

    [Fact]
    public void Two_short_holes_that_their_openings_cover_never_pass()
    {
        // Through a plate of 7 voxels, so that the openings meet in the middle. A hole joins the two there.
        Shape hot = p => Bar(p, new(0, -7, -20), new(0, -7, 20), 10), cold = p => Bar(p, new(0, 7, -20), new(0, 7, 20), 10);
        Vector3 min = new(-9, -16, 0), max = new(9, 16, 7);
        Shape block = p => Box(p, min, max);
        Shape Mouth(float y, float z) => Slab(new(0, y, z), Vector3.UnitZ, 12, 3);
        var part = new Part(p => And(block(p), -hot(p), -cold(p), -Bar(p, new(0, -5, 3.5f), new(0, 5, 3.5f), 2.5f)), p => And(hot(p), block(p)), p => And(cold(p), block(p)),
            Mouth(-7, 0), Mouth(-7, 7), Mouth(7, 0), Mouth(7, 7), min, max);

        var it = Follow(part).Separate;
        Assert.Equal(Outcome.Inconclusive, it.Outcome);
        Assert.Contains("cover all of its space", it.Explanation);
    }

    [Fact]
    public void The_scale_of_a_shape_function_and_a_poor_mark_change_nothing()
    {
        var part = Twin();
        Shape hole = p => Bar(p, new(1, -3, 1), new(1, 3, 1), 2);
        foreach (var scale in new[] { 0.001f, 0.03f, 4 })
        {
            Assert.Equal(Outcome.Pass, Follow(part with { Solid = p => part.Solid(p) * scale }).Separate.Outcome);
            Assert.Equal(Outcome.Fail, Follow(part with { Solid = p => Without(part.Solid, hole)(p) * scale }).Separate.Outcome);
        }
        // A space may be up to a voxel off. One that leaves most of its channel out isn't about that channel.
        Assert.Equal(Outcome.Pass, Follow(part with { Hot = p => part.Hot(p) + 1 }).Separate.Outcome);
        Assert.Equal(Outcome.Pass, Follow(part with { Hot = p => Max(part.Hot(p) - 0.9f, Abs(p.X) - 15) }).Separate.Outcome);
        Assert.Equal(Outcome.Inconclusive, Follow(part with { Hot = p => And(part.Hot(p), p.X) }).Separate.Outcome);
        Assert.Equal(Outcome.Inconclusive, Follow(part with { Hot = p => (p - new Vector3(0, -7, 0)).Length() - 1.2f }).Separate.Outcome);
    }

    // Hundreds of sealed bubbles, all marked as part of one fluid, beside a way through.
    [Fact]
    public void A_space_of_sealed_bubbles_never_passes_and_doesnt_crash()
    {
        var part = Twin(4, 4, 50, 70);
        static float Part(float x) => x - (5 * Floor(x / 5)) - 2.5f;
        Shape bubbles = p => new Vector3(Part(p.X), Part(p.Y), Part(p.Z)).Length() - 1.9f;
        Shape foam = p => And(Box(p, new(-25, -60, -30), new(25, 0, 15)), -bubbles(p));

        var (paths, separate, _) = Follow(part with { Solid = With(part.Solid, foam) });

        Assert.True(paths.Findings.Count > 500, $"{paths.Findings.Count}");
        Assert.True(separate.Explanation.Length < 5000);
        Assert.NotEqual(Outcome.Fail, separate.Outcome);
    }

    [Fact]
    public void Only_what_requirements_yaml_names_counts_as_an_opening_and_every_fluid_counts_as_one_to_reach()
    {
        var part = Twin();
        var (saved, marks) = Save(part, Quaternion.Identity, default);
        using (saved)
        {
            // hot_out is a hole that nobody asked for then.
            var other = RequirementChecks.Paths(saved.FindFluidPaths(marks, [new("cold", "cold_in", "cold_out")], TestContext.Current.CancellationToken));
            Assert.Equal(Outcome.Pass, FluidChecks.SeparateFluids(other, Voxel).Outcome);
            Assert.Null(other.Thinnest);
            Assert.Throws<PartException>(() => saved.FindFluidPaths(marks, [new("hot", "hot_in", "cold_out")], TestContext.Current.CancellationToken));
            Assert.Throws<PartException>(() => saved.FindFluidPaths(marks, [new("oil", "hot_in", "hot_out")], TestContext.Current.CancellationToken));
        }
        var (leaking, itsMarks) = Save(part with { Solid = Without(part.Solid, p => Bar(p, new(0, -4, 0), new(0, 4, 0), 3)) }, Quaternion.Identity, default);
        using (leaking)
        {
            var found = RequirementChecks.Paths(leaking.FindFluidPaths(itsMarks, [new("cold", "cold_in", "cold_out")], TestContext.Current.CancellationToken));
            Assert.Equal((FluidTrouble.ReachesFluid, "hot"), (found.Findings[0].Trouble, found.Findings[0].Other));
        }
    }

    [Fact]
    public void Without_enough_time_the_result_is_inconclusive()
    {
        var (part, marks) = Save(Twin(), Quaternion.Identity, default);
        using (part)
        {
            Assert.ThrowsAny<OperationCanceledException>(() => part.FindFluidPaths(marks, Both, new CancellationToken(true)));
            var asked = new Requirements
            {
                List = [new() { Check = "separate_fluids" }, new() { Check = "min_fluid_wall", Min = [0.5] }],
                Fluids = [new() { Name = "hot", Inlet = "hot_in", Outlet = "hot_out" }, new() { Name = "cold", Inlet = "cold_in", Outlet = "cold_out" }],
            };
            using var none = new Simulation(part, null, new SimulationLimits(TimeSpan.Zero, 4096));
            var late = RequirementChecks.Run(part, part.Measure(), asked, none, fluidsPath: marks);
            Assert.All(late, it => Assert.Equal((Protocol.Outcome.Inconclusive, true), (it.Outcome, it.Explanation.Contains("took too long"))));
            Assert.All(RequirementChecks.Run(part, part.Measure(), asked, fluidsPath: marks), it => Assert.Equal(Protocol.Outcome.Pass, it.Outcome));
            Assert.All(RequirementChecks.Run(part, part.Measure(), asked), it => Assert.Equal(Protocol.Outcome.Inconclusive, it.Outcome));
            // The core has refused these already.
            Assert.Throws<BuildException>(() => RequirementChecks.EnsureValid(asked with { Fluids = null }));
            Assert.Throws<BuildException>(() => RequirementChecks.EnsureValid(asked with { Fluids = [asked.Fluids[0]] }));
        }
    }

    [Fact]
    public void Both_lists_of_what_can_be_wrong_are_the_same() =>
        Assert.Equal(Enum.GetNames<Geometry.FluidTrouble>(), Enum.GetNames<Checks.FluidTrouble>());
}
