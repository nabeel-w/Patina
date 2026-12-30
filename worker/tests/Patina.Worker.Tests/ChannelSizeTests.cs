using System.Numerics;
using Patina.Checks;
using Patina.Geometry;
using Patina.Sdk;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// The sizes of channels that Patina measures on a finished part, against the exact ones (#72). They have to be within 3%, which the
/// maintainer set before the first result: never raise it.
/// </summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class ChannelSizeTests : IDisposable
{
    private const double Most = 0.03;

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    private static void Near(double expected, double found, string what) =>
        Assert.True(Math.Abs(found / expected - 1) <= Most, $"{what}: {found:0.####} instead of {expected:0.####}, {100 * (found / expected - 1):0.0}% off");

    // Turned and moved, with 8 to 24 voxels across.
    [Theory]
    [InlineData(ChannelOutline.Round, 2, 2, 1)]
    [InlineData(ChannelOutline.Round, 5, 5, 3)]
    [InlineData(ChannelOutline.Rectangular, 3, 3, 1)]
    [InlineData(ChannelOutline.Rectangular, 6, 3, 4)]
    [InlineData(ChannelOutline.Rectangular, 2, 8, 10)]
    public void Straight_channels_have_their_sizes(ChannelOutline outline, float width, float height, int count)
    {
        const float voxel = 0.25f, length = 20;
        var random = new Random((int)((width * 100) + height));
        for (var i = 0; i < 3; i++)
        {
            var turn = i == 0 ? Quaternion.Identity : Quaternion.Normalize(new(random.NextSingle() - 0.5f, random.NextSingle() - 0.5f, random.NextSingle() - 0.5f, random.NextSingle() - 0.5f));
            var move = i == 0 ? Vector3.Zero : new Vector3(random.NextSingle(), random.NextSingle(), random.NextSingle());
            Vector3 At(float x, float y, float z) => Vector3.Transform(new(x, y, z), turn) + move;
            var across = Vector3.Transform(Vector3.UnitY, turn);
            var row = new Channels(At(0, 0, 0), At(length, 0, 0), across, width, height) { Count = count, Wall = 1, Round = outline == ChannelOutline.Round };
            // One large channel is a block here. It reaches two voxels past both ends.
            var block = new Channels(At(2 * voxel, 0, 0), At(length - (2 * voxel), 0, 0), across, (count * width) + count + 5, height + 6);

            var found = Measure(voxel, (lib, fluids) =>
            {
                using var solid = block.Build(lib);
                var part = solid.voxDuplicate();
                var space = row.Build(lib);
                part.BoolSubtract(space);
                space.BoolIntersect(solid);
                fluids.Fill("hot", space);
                fluids.Open("hot_in", "hot", row.StartMouth(lib));
                fluids.Open("hot_out", "hot", row.EndMouth(lib));
                return part;
            });

            var (area, edge) = outline == ChannelOutline.Round ? (Math.PI * width * width / 4, Math.PI * width) : (width * height, 2 * (width + height));
            Assert.Equal((outline, count, ChannelDoubt.None), (found.Outline, found.Count, found.Doubt));
            Near(area, found.FlowAreaMm2, $"{i} flow area");
            Near(edge * length, found.WettedAreaMm2, $"{i} wetted area");
            Near(4 * area / edge, found.HydraulicDiameterMm, $"{i} hydraulic diameter");
            Near(length, found.LengthMm, $"{i} length");
            if (outline == ChannelOutline.Rectangular)
                Near(MathF.Min(width, height) / MathF.Max(width, height), found.ShortSide!.Value, $"{i} short side");
            Assert.True(Vector3.Dot(found.Along, Vector3.Transform(Vector3.UnitX, turn)) > 0.999f);
        }
    }

    private sealed class Shape(Func<Vector3, float> distance) : IImplicit
    {
        public float fSignedDistance(in Vector3 p) => distance(p);
    }

    private const float Voxel = 0.25f, Long = 30;

    /// <summary>A block along x with the channels that a shape gives, which go on past both ends. It is moved off the grid.</summary>
    private ChannelSizes OfShape(Func<Vector3, float> channels, float side = 14)
    {
        var at = new Vector3(0.07f, 0.11f, 0.03f);
        Vector3 min = new Vector3(0, -side, -side) + at, max = new Vector3(Long, side, side) + at;
        return Measure(Voxel, (lib, fluids) =>
        {
            var part = new Plate(min, max).Build(lib);
            var space = new Voxels(lib, new Shape(p => MathF.Max(channels(p - at), MathF.Abs(p.X - at.X - (Long / 2)) - (Long / 2) - 1)), new BBox3(min - new Vector3(3), max + new Vector3(3)));
            using var block = part.voxDuplicate();
            part.BoolSubtract(space);
            space.BoolIntersect(block);
            fluids.Fill("hot", space);
            fluids.Open("hot_in", "hot", new Plate(new Vector3(-1, -side, -side) + at, new Vector3(1, side, side) + at).Build(lib));
            fluids.Open("hot_out", "hot", new Plate(new Vector3(Long - 1, -side, -side) + at, new Vector3(Long + 1, side, side) + at).Build(lib));
            return part;
        });
    }

    private static float Round(Vector3 p, float y, float z, float diameter) => new Vector2(p.Y - y, p.Z - z).Length() - (diameter / 2);

    private static float Flat(Vector3 p, float y, float z, float wide, float high)
    {
        var q = new Vector2(MathF.Abs(p.Y - y) - (wide / 2), MathF.Abs(p.Z - z) - (high / 2));
        return Vector2.Max(q, Vector2.Zero).Length() + MathF.Min(MathF.Max(q.X, q.Y), 0);
    }

    private static float Triangle(Vector3 p, float side)
    {
        var inner = side / (2 * MathF.Sqrt(3));
        return MathF.Max(-p.Z, MathF.Max((p.Y * MathF.Sqrt(3) / 2) + (p.Z / 2), (-p.Y * MathF.Sqrt(3) / 2) + (p.Z / 2))) - inner;
    }

    public static TheoryData<string, double, double> Others => new()
    {
        // Two half circles of 5 with 5 between them.
        { "slot", (Math.PI * 6.25) + 25, (Math.PI * 5) + 10 },
        { "triangle", Math.Sqrt(3) / 4 * 100, 30 },
        // 12 by 5, less three fins of 1 by 4 that stand on one side.
        { "comb", 60 - 12, 34 + (3 * 8) },
        // A round one of 9 around a rod of 4, which is held at one side by a web of 1.
        { "ring", (Math.PI * (20.25 - 4)) - 2.5, (Math.PI * 13) - 2 + 5 },
    };

    [Theory]
    [MemberData(nameof(Others))]
    public void Channels_of_other_shapes_have_their_sizes_but_no_formula(string shape, double area, double edge)
    {
        var found = OfShape(p => shape switch
        {
            "slot" => new Vector2(MathF.Max(MathF.Abs(p.Y) - 2.5f, 0), p.Z).Length() - 2.5f,
            "triangle" => Triangle(p, 10),
            "comb" => MathF.Max(Flat(p, 0, 0, 12, 5), -Enumerable.Range(-1, 3).Min(it => Flat(p, 3.25f * it, -1.5f, 1, 6))),
            _ => MathF.Max(Round(p, 0, 0, 9), -MathF.Min(Round(p, 0, 0, 4), Flat(p, 0, 4, 1, 8))),
        });

        Assert.Equal((ChannelOutline.Other, 1, ChannelDoubt.None), (found.Outline, found.Count, found.Doubt));
        Near(area, found.FlowAreaMm2, "flow area");
        Near(edge * Long, found.WettedAreaMm2, "wetted area");
        Near(4 * area / edge, found.HydraulicDiameterMm, "hydraulic diameter");
    }

    public static TheoryData<string, ChannelOutline?, ChannelDoubt> Doubtful => new()
    {
        { "unequal", ChannelOutline.Round, ChannelDoubt.Unequal },
        { "tapered", ChannelOutline.Other, ChannelDoubt.NotStraight },
        { "wavy", ChannelOutline.Other, ChannelDoubt.NotStraight },
        { "narrow", ChannelOutline.Round, ChannelDoubt.TooNarrow },
        { "gyroid", ChannelOutline.Lattice, ChannelDoubt.NotStraight },
    };

    [Theory]
    [MemberData(nameof(Doubtful))]
    public void What_isnt_a_row_of_equal_straight_channels_is_doubted(string shape, ChannelOutline? outline, ChannelDoubt doubt)
    {
        var found = OfShape(p => shape switch
        {
            "unequal" => MathF.Min(MathF.Min(Round(p, -7, 0, 4), Round(p, 0, 0, 4)), Round(p, 7, 0, 5)),
            "tapered" => Round(p, 0, 0, 5 + (p.X * 0.15f)),
            "wavy" => Round(p, 0, 4 * MathF.Sin(p.X * 0.2f), 5) * 0.75f,
            "narrow" => Round(p, 0, 0, 1.5f),
            // One of its two sides, between two open spaces.
            _ => MathF.Max(MathF.Min(((MathF.Sin(p.X * 0.7f) * MathF.Cos(p.Y * 0.7f)) + (MathF.Sin(p.Y * 0.7f) * MathF.Cos(p.Z * 0.7f)) + (MathF.Sin(p.Z * 0.7f) * MathF.Cos(p.X * 0.7f)) + 0.3f) / 1.2f,
                12 - MathF.Abs(p.X - (Long / 2))), MathF.Max(MathF.Abs(p.Y), MathF.Abs(p.Z)) - 9),
        });

        Assert.Equal((outline, doubt), (found.Outline, found.Doubt));
    }

    private ChannelSizes Measure(float voxel, Func<Library, Fluids, Voxels> build)
    {
        var (vdb, marks) = (Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb"), Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb"));
        using (var library = new Library(voxel))
        {
            var fluids = new Fluids();
            using var solid = build(library, fluids);
            solid.SaveToVdbFile(vdb);
            fluids.Save(library, marks);
        }
        using var part = PicoGKPart.Open(vdb, voxel);
        var found = part.FindFluidPaths(marks, [new("hot", "hot_in", "hot_out")], TestContext.Current.CancellationToken, sizes: true);
        Assert.True(FluidChecks.SeparateFluids(RequirementChecks.Paths(found), voxel).Outcome == Checks.Outcome.Pass, FluidChecks.SeparateFluids(RequirementChecks.Paths(found), voxel).Explanation);
        return Assert.Single(found.Channels!);
    }
}
