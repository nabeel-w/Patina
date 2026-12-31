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

    private sealed record Part(Shape Solid, Shape Hot, Shape Cold, Shape HotIn, Shape HotOut, Shape ColdIn, Shape ColdOut, Vector3 Min, Vector3 Max)
    {
        /// <summary>A third fluid, with its openings.</summary>
        public (Shape Space, Shape In, Shape Out)? Oil { get; init; }
    }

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
            var found = RequirementChecks.Paths(part.FindFluidPaths(marks, it.Oil is null ? Both : [.. Both, new("oil", "oil_in", "oil_out")], TestContext.Current.CancellationToken));
            return (found, FluidChecks.SeparateFluids(found, Voxel), FluidChecks.MinFluidWall(found, Voxel, minMm));
        }
    }

    private (PicoGKPart Part, string Marks) Save(Part it, Quaternion turn, Vector3 move)
    {
        var (vdb, marks) = (Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb"), Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb"));
        var corners = Enumerable.Range(0, 8).Select(i =>
            (Vector3.Transform(new((i & 1) == 0 ? it.Min.X : it.Max.X, (i & 2) == 0 ? it.Min.Y : it.Max.Y, (i & 4) == 0 ? it.Min.Z : it.Max.Z), turn) * Voxel) + move).ToList();
        var bounds = new BBox3(corners.Aggregate(Vector3.Min) - new Vector3(8 * Voxel), corners.Aggregate(Vector3.Max) + new Vector3(8 * Voxel));
        using (var library = KernelLibrary.Open(Voxel))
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
            if (it.Oil is { } oil)
            {
                fluids.Fill("oil", Make(oil.Space));
                fluids.Open("oil_in", "oil", Make(oil.In));
                fluids.Open("oil_out", "oil", Make(oil.Out));
            }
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

    // The same where openings cover both sides of it, so that only the search within them can see it, and to the outside.
    [Fact]
    public void A_way_over_edges_is_noticed_under_an_opening_and_in_the_outer_wall()
    {
        var part = Twin();
        static Shape Stairs(float x, float y) => p => Abs(p.Y - y) > 4 ? 1 : Max(Max(Abs(p.X - x - Round(p.Y - y)), Abs(p.Y - y - Round(p.Y - y))) - 0.6f, Abs(p.Z) - 0.6f);
        static Shape Deep(float from) => p => Box(p, new(-18, from, -6), new(-1, from + 12, 6));

        var under = Follow(part with { Solid = Without(part.Solid, Stairs(-8, 0)), HotIn = Deep(-13), ColdOut = Deep(1) });
        Assert.Equal(Outcome.Inconclusive, under.Separate.Outcome);
        Assert.Contains("may leak into", under.Separate.Explanation);
        Assert.Equal(Outcome.Inconclusive, under.Wall.Outcome);

        var outer = Follow(part with { Solid = Without(part.Solid, Stairs(0, -14)) });
        Assert.Equal(Outcome.Inconclusive, outer.Separate.Outcome);
        Assert.Contains("may leak out of the part", outer.Separate.Explanation);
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
        Assert.InRange(paths.ThinnestHollow!.ThicknessMm, 5.9 * Voxel, 6.1 * Voxel);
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
        { "over the mouth of cold beside it as well", Outcome.Pass },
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
        { "over a hole beside the mouth that leads round the edge of the part", Outcome.Inconclusive },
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
            "over the mouth of cold beside it as well" => part with { HotIn = p => Box(p, new(mouth - 3, -13, -6), new(mouth + 3, 13, 6)), ColdOut = p => Box(p, new(mouth - 3, 3, -6), new(mouth + 3, 13, 6)) },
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
            // It comes out on top, further back than the opening reaches.
            "over a hole beside the mouth that leads round the edge of the part" => Twin(outer: 10) with
            {
                Solid = Without(Twin(outer: 10).Solid, p => Bar(p, new(mouth - 1, y, 9), new(mouth + 13, y, 18), 3)),
                HotIn = p => Box(p, new(mouth - 3, -13, -7), new(mouth + 3, -1, 13)),
            },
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

    // A model can cut a channel to the part first, and subtract it then. If the face lies on the grid, that leaves points there with a
    // distance of 0, which the exported surface leaves open. Rounding can leave a bit less, which closes it with a skin of no thickness.
    [Theory]
    [InlineData(4, 0, Outcome.Pass)]
    [InlineData(8, 0, Outcome.Pass)]
    [InlineData(14, 0, Outcome.Pass)]
    [InlineData(4, 0.0001f, Outcome.Inconclusive)]
    [InlineData(8, 0.0001f, Outcome.Inconclusive)]
    public void A_channel_that_was_cut_to_the_part_before_it_was_subtracted_isnt_blocked(float side, float skin, Outcome expected)
    {
        var part = Twin(side: side);
        Shape block = p => Box(p, part.Min, part.Max);

        var it = Follow(part with { Solid = p => And(block(p), -part.Hot(p), -part.Cold(p)) - skin }).Separate;

        Assert.True(it.Outcome == expected, it.Explanation);
        if (expected == Outcome.Inconclusive)
            Assert.Contains("may be closed", it.Explanation);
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
        // Through a plate of 7 voxels, less than the holes are wide, so that the middle of each is open air. A small hole joins the two.
        Shape hot = p => Bar(p, new(0, -7, -20), new(0, -7, 20), 10), cold = p => Bar(p, new(0, 7, -20), new(0, 7, 20), 10);
        Vector3 min = new(-9, -16, 0), max = new(9, 16, 7);
        Shape block = p => Box(p, min, max);
        Shape Mouth(float y, float z) => Slab(new(0, y, z), Vector3.UnitZ, 12, 3);
        var part = new Part(p => And(block(p), -hot(p), -cold(p), -Bar(p, new(0, -5, 3.5f), new(0, 5, 3.5f), 2.5f)), p => And(hot(p), block(p)), p => And(cold(p), block(p)),
            Mouth(-7, 0), Mouth(-7, 7), Mouth(7, 0), Mouth(7, 7), min, max);

        var random = new Random(82);
        foreach (var solid in new[] { part.Solid, p => And(block(p), -hot(p), -cold(p)) })
        {
            foreach (var (turn, move) in new[] { (Quaternion.Identity, default), (Turn(random), Move(random)), (Turn(random), Move(random)) })
            {
                var it = Follow(part with { Solid = solid }, turn, move).Separate;
                Assert.True(it.Outcome == Outcome.Fail ? solid == part.Solid : it.Outcome == Outcome.Inconclusive, it.Explanation);
            }
        }
    }

    /// <summary>
    /// Two round channels, 8 wide, side by side along x, each with a port at x = -30. The solid between the ports is as thick as said
    /// where it is thinnest.
    /// </summary>
    /// <param name="deep">How far the port goes in. A countersink or a bowl has a depth of its own.</param>
    /// <param name="isMarked">Whether the port is marked with its channel. Otherwise the marks and the openings start at its bottom.</param>
    private static Part Ports(string shape, float wide, float deep, float wall, float outer = 4, bool isMarked = true, float openingDeep = 3)
    {
        const float half = 30;
        var (big, y) = (wide / 2, (wide + wall) / 2);
        deep = shape switch { "sink" => big - 4, "flat sink" => (big - 4) / Sqrt(3), "bowl" => big, _ => deep };
        Shape Port(float at) => p =>
        {
            var (x, round) = (p.X + half, new Vector2(p.Y - at, p.Z).Length());
            return shape switch
            {
                "bore" => Max(round - big, x - deep),
                "square" => And(Abs(p.Y - at) - big, Abs(p.Z) - big, x - deep),
                "taper" => Max(round - big + (Max(x, 0) * 0.15f), x - deep),
                "sink" => (round - big + Max(x, 0)) * Sqrt(0.5f),
                "flat sink" => (round - big + (Max(x, 0) * Sqrt(3))) / 2,
                "chamfer" => Max((round - big + Max(x, 0)) * Sqrt(0.5f), x - deep),
                _ => new Vector3(Max(x, 0), p.Y - at, p.Z).Length() - big,
            };
        };
        Shape Channel(float at) => p => Min(Port(at)(p), Bar(p, new(-half - 40, at, 0), new(half + 40, at, 0), 8));
        var (hot, cold) = (Channel(-y), Channel(y));
        Vector3 min = new(-half, -y - big - outer, -big - outer), max = new(half, y + big + outer, big + outer);
        Shape block = p => Box(p, min, max);
        var front = isMarked ? -half : -half + deep;
        Shape Space(Shape channel) => p => And(channel(p), block(p), front - p.X);
        Shape Side(float at, Shape shape) => p => Max(shape(p), at > 0 ? -p.Y : p.Y); // The openings of the two don't share a point.
        Shape In(float at) => Side(at, p => Max(new Vector3(0, p.Y - at, p.Z).Length() - (wide * 0.72f), Abs(p.X - front) - openingDeep));
        Shape Out(float at) => Side(at, Slab(new(half, at, 0), Vector3.UnitX, 10, 3));
        return new(p => And(block(p), -hot(p), -cold(p)), Space(hot), Space(cold), In(-y), Out(-y), Out(y), In(y), min, max);
    }

    // What the first version of this check got wrong: it took the inside of a port for a place outside the part (#74).
    [Theory]
    [InlineData("bore", 20, 14)]
    [InlineData("square", 16, 5)]
    [InlineData("taper", 22, 12)]
    [InlineData("sink", 20, 0)]
    [InlineData("flat sink", 24, 0)]
    [InlineData("bowl", 18, 0)]
    [InlineData("chamfer", 23, 3)]
    public void Ports_that_are_wider_than_their_channels_pass_and_the_wall_between_them_counts(string shape, float wide, float deep)
    {
        var random = new Random(83);
        const float wall = 4;
        for (var i = 0; i < 3; i++)
        {
            var (turn, move) = i == 0 ? (Quaternion.Identity, default) : (Turn(random), Move(random));
            var part = Ports(shape, wide, deep, wall, openingDeep: i == 2 ? 12 : 3);
            var (paths, separate, thin) = Follow(part, turn, move, (wall - 0.5f) * Voxel);
            Assert.True(separate.Outcome == Outcome.Pass, $"{i}: {separate.Explanation}");
            Assert.Equal(4, paths.Mouths.Count);
            // Where the ports are straight, the wall is as thick everywhere. The others are thinnest right at the face, where voxels round it.
            var isStraight = shape is "bore" or "square";
            Assert.True(isStraight ? thin.Outcome == Outcome.Pass : thin.Outcome != Outcome.Fail, $"{i}: {thin.Explanation}");
            if (isStraight)
                Assert.InRange(paths.Thinnest!.ThicknessMm, (wall - FluidChecks.WallErrorVoxels) * Voxel, (wall + FluidChecks.WallErrorVoxels) * Voxel);

            var tooThin = Follow(part, turn, move, (wall + 1) * Voxel).Wall;
            Assert.True(isStraight ? tooThin.Outcome == Outcome.Fail : tooThin.Outcome != Outcome.Pass, $"{i}: {tooThin.Explanation}");
            // Also if the model marks only the channel behind it. Then less is certain.
            var unmarked = Follow(Ports(shape, wide, deep, wall, isMarked: false), turn, move, (wall + 1.5f) * Voxel);
            Assert.True(unmarked.Separate.Outcome == Outcome.Pass, $"{i}: {unmarked.Separate.Explanation}");
            Assert.True(unmarked.Wall.Outcome == Outcome.Inconclusive, $"{i}: {unmarked.Wall.Explanation}");
            if (isStraight)
                Assert.InRange(unmarked.Paths.ThinnestAtMouth!.ThicknessMm, (wall - FluidChecks.WallErrorVoxels) * Voxel, (wall + FluidChecks.WallErrorVoxels) * Voxel);
        }
    }

    [Theory]
    [InlineData("bore", 2, 3)]
    [InlineData("bore", 14, 3)]
    [InlineData("square", 6, 2)]
    [InlineData("taper", 3, 2)]
    [InlineData("sink", 2, 3)]
    [InlineData("bowl", 3, 2)]
    [InlineData("bowl", 9, 2)]
    public void A_hole_between_two_ports_never_passes(string shape, float hole, float wall)
    {
        var random = new Random(84);
        for (var i = 0; i < 3; i++)
        {
            var isMarked = i % 3 != 2;
            var part = Ports(shape, 20, 18, wall, isMarked: isMarked, openingDeep: i % 2 == 0 ? 3 : 14);
            // 2 voxels of solid are left before the face.
            var x = -30 + 2 + (hole / 2);
            var (turn, move) = i == 0 ? (Quaternion.Identity, default) : (Turn(random), Move(random));

            var (paths, separate, thin) = Follow(part with { Solid = Without(part.Solid, p => Bar(p, new(x, -7, 0), new(x, 7, 0), hole)) }, turn, move);

            // In wide open ports, or where nobody marked them, it can look like two channels that meet in one recess.
            Assert.True(isMarked && shape != "sink" ? separate.Outcome == Outcome.Fail : separate.Outcome != Outcome.Pass, $"{i}: {separate.Explanation}");
            Assert.NotEqual(Outcome.Pass, thin.Outcome);
            if (separate.Outcome == Outcome.Fail)
                Assert.Contains(paths.Findings, it => it.Trouble == FluidTrouble.ReachesFluid);
        }
    }

    [Theory]
    [InlineData("bore", 2, 4)]
    [InlineData("bore", 16, 2)]
    [InlineData("square", 8, 2)]
    [InlineData("taper", 3, 3)]
    [InlineData("sink", 3, 4)]
    [InlineData("bowl", 2, 2)]
    [InlineData("bowl", 12, 2)]
    public void A_hole_from_a_port_to_the_outside_never_passes(string shape, float hole, float outer)
    {
        var random = new Random(85);
        for (var i = 0; i < 3; i++)
        {
            var part = Ports(shape, 20, 20, 5, outer, isMarked: i % 3 != 2, openingDeep: i % 2 == 0 ? 3 : 16);
            var x = -30 + 2 + (hole / 2);
            var solid = Without(part.Solid, p => Bar(p, new(x, -12.5f, 0), new(x, -12.5f, 30), hole));

            var (_, separate, thin) = Follow(part with { Solid = solid }, i == 0 ? null : Turn(random), i == 0 ? default : Move(random));

            Assert.True(separate.Outcome != Outcome.Pass, $"{i}: {separate.Explanation}");
            Assert.NotEqual(Outcome.Pass, thin.Outcome);
        }
    }

    // So wide, and in so thin a wall, that the hole and the mouth are one open space, with a bridge of solid through it.
    [Fact]
    public void A_window_that_leaves_only_a_bridge_across_the_mouth_is_noticed()
    {
        var random = new Random(86);
        for (var i = 0; i < 2; i++)
        {
            var part = Ports("square", 20, 16, 5, 1.8f, openingDeep: 14);
            var solid = Without(part.Solid, p => Box(p, new(-28, -20.5f, 0), new(-16, -4.5f, 30)));

            var (paths, separate, _) = Follow(part with { Solid = solid }, i == 0 ? null : Turn(random), i == 0 ? default : Move(random));

            Assert.True(separate.Outcome == Outcome.Inconclusive, $"{i}: {separate.Explanation}");
            Assert.Contains(paths.Findings, it => it.Trouble == FluidTrouble.HoleBeside);
            Assert.Contains("with a bridge of solid between them", separate.Explanation);
        }
    }

    // Such a recess is so wide and shallow that it counts as outside. If nobody marks it, the hole is in no fluid's space. In the wider
    // one, it isn't close to a mouth or an opening either.
    [Theory]
    [InlineData(30, 4)]
    [InlineData(90, 4.5f)]
    public void A_hole_between_two_shallow_recesses_that_nobody_marked_never_passes(float wide, float deep)
    {
        var random = new Random(90);
        for (var i = 0; i < (wide > 50 ? 2 : 3); i++)
        {
            var (part, y) = (Ports("bore", wide, deep, 3, isMarked: false), (wide + 3) / 2);
            part = part with { HotIn = Slab(new(-30 + deep, -y, 0), Vector3.UnitX, 10, 2), ColdOut = Slab(new(-30 + deep, y, 0), Vector3.UnitX, 10, 2) };
            var (turn, move) = i == 0 ? (Quaternion.Identity, new Vector3(0.03f, 0.05f, 0.07f)) : (Turn(random), Move(random));
            var good = Follow(part, turn, move, minMm: 4.5f * Voxel);
            Assert.True(good.Separate.Outcome == Outcome.Pass, $"{i}: {good.Separate.Explanation}");
            Assert.True(good.Wall.Outcome == Outcome.Inconclusive, $"{i}: {good.Wall.Explanation}"); // It is only 3 thick.

            var (paths, separate, thin) = Follow(part with { Solid = Without(part.Solid, p => Bar(p, new(-31.5f + deep, -5, 0), new(-31.5f + deep, 5, 0), 2)) }, turn, move);
            Assert.True(separate.Outcome == Outcome.Inconclusive, $"{i}: {separate.Explanation}");
            Assert.Contains(paths.Findings, it => it.Trouble == FluidTrouble.HoleBeside);
            Assert.Equal(Outcome.Inconclusive, thin.Outcome);
        }
    }

    // At its foot as little of the sky is free as in a hole through a thin wall. That isn't a doubt about the part.
    [Theory]
    [InlineData("bore", 18, 10, 12)]
    [InlineData("square", 20, 5, 14)]
    [InlineData("chamfer", 22, 3, 18)]
    public void A_wall_that_stands_beside_the_ports_changes_nothing(string shape, float wide, float deep, float beside)
    {
        var part = Ports(shape, wide, deep, 4, outer: beside + 6);
        var from = (wide / 2) + beside;
        part = part with { Solid = With(part.Solid, p => Box(p, new(-44, part.Min.Y, -from - 5), new(-29, part.Max.Y, -from))), Min = part.Min with { X = -45 } };
        var random = new Random(95);
        for (var i = 0; i < 4; i++)
        {
            var separate = Follow(part, i == 0 ? null : Turn(random), i == 0 ? default : Move(random)).Separate;
            Assert.True(separate.Outcome == Outcome.Pass, $"{i}: {separate.Explanation}");
        }
    }

    // Exactly on the grid, the middle of the hole sees more of the sky than anywhere else that we found (second review of #74).
    [Theory]
    [InlineData(60, 3.5f, 1.5f)]
    [InlineData(80, 4.5f, 2.5f)]
    public void A_hole_through_a_thin_wall_between_shallow_recesses_never_passes_on_the_grid(float wide, float deep, float bridge)
    {
        const float wall = 2;
        var (part, y) = (Ports("bore", wide, deep, wall, isMarked: false), (wide + wall) / 2);
        part = part with { HotIn = Slab(new(-30 + deep, -y, 0), Vector3.UnitX, 10, 2), ColdOut = Slab(new(-30 + deep, y, 0), Vector3.UnitX, 10, 2) };
        Assert.Equal(Outcome.Pass, Follow(part).Separate.Outcome);

        var (_, separate, thin) = Follow(part with { Solid = Without(part.Solid, p => Bar(p, new(-29 + bridge, -6, 0), new(-29 + bridge, 6, 0), 2)) }, minMm: 4 * Voxel);

        Assert.True(separate.Outcome == Outcome.Inconclusive, separate.Explanation);
        Assert.Equal(Outcome.Inconclusive, thin.Outcome);
    }

    [Theory]
    [InlineData(8, 2.5f)]
    [InlineData(12, 3)]
    public void Marks_in_the_open_air_cant_hide_a_hole(float hole, float bridge)
    {
        var part = Ports("bore", 22, 18, 5, 3, isMarked: false, openingDeep: 6);
        // In front of the port of the other fluid, and over the place where the hole comes out.
        Shape above = p => Box(p, new(-40, -20, 14.05f), new(-10, -7, 22)), before = p => Box(p, new(-40, -20, 10), new(-30.05f, -7, 22));
        part = part with { Cold = With(With(part.Cold, above), before), Min = part.Min - new Vector3(8), Max = part.Max + new Vector3(8) };
        Assert.Equal(Outcome.Pass, Follow(part).Separate.Outcome);
        var x = -30 + bridge + (hole / 2);

        var (_, separate, _) = Follow(part with { Solid = Without(part.Solid, p => Bar(p, new(x, -13.5f, 0), new(x, -13.5f, 40), hole)) });

        Assert.True(separate.Outcome == Outcome.Inconclusive, separate.Explanation);
    }

    // None of these has a hole. A straight line from one mouth to the other can lead through the open air, and between two flanges little of the sky is free.
    [Theory]
    [InlineData("between flanges")]
    [InlineData("in a pocket")]
    [InlineData("in a corner of two walls")]
    [InlineData("in a corner of three walls")]
    public void Two_mouths_in_a_place_that_the_part_half_encloses_never_fail(string where)
    {
        var part = where switch { "between flanges" => Spool(), "in a pocket" => Pocket(), _ => Corner(where.Contains("three")) };
        var random = new Random(94);
        for (var i = 0; i < (where.Contains("corner") ? 8 : 2); i++)
        {
            var (paths, separate, thin) = Follow(part, i == 0 ? null : Turn(random), i == 0 ? default : Move(random));

            Assert.True(separate.Outcome == Outcome.Inconclusive, separate.Explanation);
            Assert.All(paths.Findings, it => Assert.Equal(FluidTrouble.MeetInFront, it.Trouble));
            Assert.Equal(Outcome.Inconclusive, thin.Outcome);
        }

        // A real hole is still one, also there.
        if (where == "in a pocket")
            Assert.Equal(Outcome.Fail, Follow(part with { Solid = Without(part.Solid, p => Bar(p, new(-26, -7, 0), new(-26, 7, 0), 2)) }).Separate.Outcome);
    }

    /// <summary>A part whose mouths are 6 to 8 wide, at the places given.</summary>
    private static Part Of(Shape body, Shape hot, Shape cold, (Vector3 In, Vector3 Out) hots, (Vector3 In, Vector3 Out) colds, float open, Vector3 min, Vector3 max)
    {
        Shape Ball(Vector3 middle) => p => (p - middle).Length() - open;
        return new(p => And(body(p), -hot(p), -cold(p)), p => And(hot(p), body(p)), p => And(cold(p), body(p)), Ball(hots.In), Ball(hots.Out), Ball(colds.In), Ball(colds.Out), min, max);
    }

    /// <summary>A drum between two flanges. The channels come in on opposite sides of the drum, and leave through its ends.</summary>
    private static Part Spool()
    {
        const float gap = 12, flange = 40, top = (gap / 2) + 6;
        Shape body = p =>
        {
            var round = new Vector2(p.X, p.Y).Length();
            return Min(Max(round - 15, Abs(p.Z) - (gap / 2) - 1), Max(round - flange, Abs(Abs(p.Z) - (gap / 2) - 3) - 3));
        };
        Shape Channel(float way) => p => Min(Bar(p, new(way * 6, 0, 0), new(way * 22, 0, 0), 6), Bar(p, new(way * 6, 0, -3 * way), new(way * 6, 0, 60 * way), 6));
        return Of(body, Channel(1), Channel(-1), (new(15, 0, 0), new(6, 0, top)), (new(-15, 0, 0), new(-6, 0, -top)), 4.6f, new(-flange, -flange, -top), new(flange, flange, top));
    }

    /// <summary>Two straight channels, whose mouths at x = -30 are at the bottom of one pocket.</summary>
    private static Part Pocket()
    {
        Vector3 min = new(-42, -19, -12), max = new(30, 19, 12);
        Shape body = p => Max(Box(p, min, max), -Box(p, new(-99, -15, -8), new(-30, 15, 8)));
        Shape Channel(float at) => p => Max(Bar(p, new(-99, at, 0), new(99, at, 0), 8), -30 - p.X);
        return Of(body, Channel(-7), Channel(7), (new(-30, -7, 0), new(30, -7, 0)), (new(30, 7, 0), new(-30, 7, 0)), 5.5f, min, max);
    }

    /// <summary>A mouth on each of two walls that meet in an inner corner, 2 from it.</summary>
    private static Part Corner(bool hasThird)
    {
        Shape body = p => Max(Box(p, new(-30, -30, -20), new(30, 30, 24)), -Box(p, new(0, 0, hasThird ? -4 : -99), new(99, 99, 99)));
        return Of(body, p => Bar(p, new(-60, 5, 0), new(0.5f, 5, 0), 6), p => Bar(p, new(5, -60, 0), new(5, 0.5f, 0), 6),
            (new(0, 5, 0), new(-30, 5, 0)), (new(5, 0, 0), new(5, -30, 0)), 4.2f, new(-30, -30, -20), new(30, 30, 24));
    }

    [Fact]
    public void Fluids_that_meet_only_in_front_of_the_part_are_inconclusive()
    {
        // A wall stands on the face, right beside both mouths.
        var part = Ports("square", 14, 6, 4);
        Shape ledge = p => Box(p, new(-45, -22, -30), new(-29, 22, -9));
        var random = new Random(87);
        foreach (var (turn, move) in new[] { (Quaternion.Identity, default), (Turn(random), Move(random)) })
        {
            var (paths, separate, thin) = Follow(part with { Solid = With(part.Solid, ledge), Min = new(-46, -30, -31) }, turn, move);

            Assert.True(separate.Outcome == Outcome.Inconclusive, separate.Explanation);
            Assert.Equal(FluidTrouble.MeetInFront, paths.Findings[0].Trouble);
            Assert.Contains("both open into the same recess in front of the part", separate.Explanation);
            Assert.Equal(Outcome.Inconclusive, thin.Outcome);
        }
    }

    // Beside a wide way through, its volume is that of a small pocket. It is 3 wide, and closed by 2 voxels at both ends.
    [Theory]
    [InlineData(12)]
    [InlineData(20)]
    [InlineData(50)]
    public void A_narrow_channel_that_is_closed_at_both_ends_is_noticed_beside_a_wide_one(float length)
    {
        var half = length / 2;
        Shape hot = p => Min(Box(p, new(-half - 60, -7, -7), new(half + 60, 7, 7)), Box(p with { X = Abs(p.X) }, new(half + 2, -7, -7), new(half + 14, 26, 7)));
        Shape narrow = p => Box(p, new(-half, 18, -1.5f), new(half, 21, 1.5f)), cold = p => Box(p, new(-half - 60, -21, -4), new(half + 60, -12, 4));
        Vector3 min = new(-half - 20, -25, -11), max = new(half + 20, 30, 11);
        Shape block = p => Box(p, min, max);
        Shape Mouth(float x, float from, float to) => p => Box(p, new(x - 3, from - 1, -8), new(x + 3, to + 1, 8));
        var part = new Part(p => And(block(p), -hot(p), -cold(p), -narrow(p)), p => And(Min(hot(p), narrow(p)), block(p)), p => And(cold(p), block(p)),
            Mouth(min.X, -7, 7), Mouth(max.X, -7, 7), Mouth(max.X, -21, -12), Mouth(min.X, -21, -12), min, max);
        var random = new Random(88);
        foreach (var (turn, move) in new[] { (Quaternion.Identity, new Vector3(0.05f, 0.075f, 0.1f)), (Turn(random), Move(random)), (Turn(random), Move(random)) })
        {
            var it = Follow(part, turn, move).Separate;
            Assert.True(it.Outcome == Outcome.Inconclusive, $"{it.Outcome}: {it.Explanation}");
            Assert.Contains("cut off", it.Explanation);
        }
    }

    [Fact]
    public void A_sealed_gap_counts_between_any_two_fluids_and_not_only_the_closest()
    {
        // Hot in the middle, 4 from cold and 10 from oil, with a gap of 8.2 between hot and oil.
        static Shape Channel(float at, float from = -60) => p => Box(p, new(from, at - 5, -5), new(60, at + 5, 5));
        Vector3 min = new(-20, -30, -10), max = new(20, 24, 10);
        Shape block = p => Box(p, min, max), gap = p => Box(p, new(-10, -14.1f, -4), new(10, -5.9f, 4));
        Shape Inside(Shape it) => p => And(it(p), block(p));
        Shape Mouth(float x, float at) => p => Box(p, new(x - 3, at - 6, -6), new(x + 3, at + 6, 6));
        var (hot, cold, oil) = (Channel(0), Channel(14), Channel(-20));
        var solid = Without(Without(Without(block, hot), cold), oil);
        var part = new Part(solid, Inside(hot), Inside(cold), Mouth(-20, 0), Mouth(20, 0), Mouth(20, 14), Mouth(-20, 14), min, max) { Oil = (Inside(oil), Mouth(-20, -20), Mouth(20, -20)) };
        Vector3 move = new(0.11f, 0.13f, 0.09f);

        Assert.Equal(Outcome.Pass, Follow(part, move: move, minMm: 3 * Voxel).Wall.Outcome);
        var (paths, _, thin) = Follow(part with { Solid = Without(solid, gap) }, move: move, minMm: 3 * Voxel);
        Assert.InRange(paths.Thinnest!.ThicknessMm, 3.9 * Voxel, 4.1 * Voxel);
        Assert.InRange(paths.ThinnestHollow!.ThicknessMm, 1.6 * Voxel, 2 * Voxel);
        Assert.Equal(("hot", "oil"), (paths.ThinnestHollow.First, paths.ThinnestHollow.Second));
        Assert.Equal(Outcome.Inconclusive, thin.Outcome);
    }

    // The build allows for a hundredth of a voxel, which is all that rounding can explain.
    [Fact]
    public void Marks_that_overlap_by_less_than_rounding_explains_dont_confuse_which_fluid_is_which()
    {
        Vector3 min = new(-20, -12, -9), max = new(20, 19, 9);
        Shape block = p => Box(p, min, max);
        Shape Mouth(float x, float from, float to) => p => Box(p, new(x - 3, from, -6), new(x + 3, to, 6));
        // Nothing is between the two, so it is one space.
        var part = new Part(p => Max(block(p), -Box(p, new(-60, -8, -5), new(60, 15, 5))), p => Max(Box(p, new(-60, -8, -5), new(60, 5.004f, 5)), block(p)), p => Max(Box(p, new(-60, 4.5f, -5), new(60, 15, 5)), block(p)),
            Mouth(-20, -9, 3), Mouth(20, -9, 3), Mouth(20, 7, 16), Mouth(-20, 7, 16), min, max);

        var (_, separate, thin) = Follow(part);

        Assert.True(separate.Outcome == Outcome.Fail, separate.Explanation);
        Assert.Equal(Outcome.Fail, thin.Outcome);
    }

    // By hand, the middle of a round hole sees the share (1 - deep / √(deep² + radius²)) / 2 of all directions.
    [Fact]
    public void How_much_of_the_sky_a_point_sees_is_right()
    {
        const float radius = 20;
        var random = new Random(89);
        foreach (var turn in new[] { Quaternion.Identity, Turn(random), Turn(random) })
        {
            var path = Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb");
            Shape solid = p => Max(Box(p, new(-40, -40, -60), new(40, 40, 0)), -Bar(p, new(0, 0, -50), new(0, 0, 9), 2 * radius));
            using (var library = KernelLibrary.Open(Voxel))
            using (var voxels = new Voxels(library, new Function(solid, turn, default), new BBox3(new Vector3(-95 * Voxel), new Vector3(95 * Voxel))))
                voxels.SaveToVdbFile(path);
            using var part = PicoGKPart.Open(path, Voxel);
            var field = part.Field;
            var grid = new FluidGrid(field, [], TestContext.Current.CancellationToken);
            var sky = new FluidSky(grid, field);
            int Seen(Vector3 at)
            {
                var (x, y, z) = grid.Nearest(Vector3.Transform(at, turn) * Voxel);
                return sky.Count(grid.Number(x, y, z));
            }

            foreach (var deep in new[] { 5f, 10, 20, 40 })
                Assert.InRange(Seen(new(0, 0, -deep)), (50 * (1 - (deep / MathF.Sqrt((deep * deep) + (radius * radius))))) - 4, (50 * (1 - (deep / MathF.Sqrt((deep * deep) + (radius * radius))))) + 4);
            Assert.InRange(Seen(new(30, 0, 1.5f)), 49, 54); // Beside the flat face.
            Assert.InRange(Seen(new(radius - 1.5f, 0, -20)), 5, 15); // At the wall, half of what the middle sees and more.
            Assert.Equal(sky.Count(grid.Number(20, 20, 20)) >= 35, sky.Sees(grid.Number(20, 20, 20), 35));
        }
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
