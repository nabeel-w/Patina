using System.Numerics;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Sdk;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Fluids in a block of 30 mm, on channels whose size and place are known (#71).</summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class FluidSpaceTests : IDisposable
{
    private const float Side = 30, Diameter = 8;

    // Off the voxel grid by different amounts, and once exactly on it.
    private static readonly Vector3[] Places = [Vector3.Zero, new(0.13f, 0.07f, 0.21f), new(0.125f, 0.25f, 0.375f), new(-0.049f, 0.31f, -0.177f), new(0.2499f, 0.0001f, 0.5001f)];

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    // The exact distance times a number, which is 1 for a proper shape function.
    private sealed class Function(Func<Vector3, float> distance, float scale) : IImplicit
    {
        public float fSignedDistance(in Vector3 at) => distance(at) * scale;
    }

    private static Voxels Box(Library lib, Vector3 min, Vector3 max, float scale = 1) => new(lib, new Function(at =>
    {
        var q = Vector3.Abs(at - ((min + max) / 2)) - ((max - min) / 2);
        return Vector3.Max(q, Vector3.Zero).Length() + MathF.Min(MathF.Max(q.X, MathF.Max(q.Y, q.Z)), 0);
    }, scale), new BBox3(min - new Vector3(3), max + new Vector3(3)));

    /// <summary>A round bar along x.</summary>
    private static Voxels Bar(Library lib, Vector3 start, float length, float diameter) => new(lib, new Function(at =>
    {
        at -= start;
        var (round, flat) = (new Vector2(at.Y, at.Z).Length() - (diameter / 2), MathF.Abs(at.X - (length / 2)) - (length / 2));
        return new Vector2(MathF.Max(round, 0), MathF.Max(flat, 0)).Length() + MathF.Min(MathF.Max(round, flat), 0);
    }, 1), new BBox3(start - new Vector3(3, diameter, diameter), start + new Vector3(length + 3, diameter, diameter)));

    private static Voxels Block(Library lib, Vector3 at) => Box(lib, at, at + new Vector3(Side));

    /// <summary>The round channel, or one that much wider or narrower all round, from one side of the block to the other.</summary>
    private static Voxels Round(Library lib, Vector3 at, float wider = 0) => Bar(lib, at + new Vector3(0, 8, 15), Side, Diameter + (2 * wider));

    /// <summary>The square-cut channel, 6 × 10 mm.</summary>
    private static Voxels Flat(Library lib, Vector3 at, float wider = 0) =>
        Box(lib, at + new Vector3(0, 18 - wider, 10 - wider), at + new Vector3(Side, 24 + wider, 20 + wider));

    /// <summary>Cuts past both ends, as a hole has to.</summary>
    private static Voxels Drilled(Library lib, Vector3 at)
    {
        var part = Block(lib, at);
        part.BoolSubtract(Bar(lib, at + new Vector3(-1, 8, 15), Side + 2, Diameter));
        part.BoolSubtract(Box(lib, at + new Vector3(-1, 18, 10), at + new Vector3(Side + 1, 24, 20)));
        return part;
    }

    private PartFluids Find(float voxel, Func<Library, Voxels> build, Action<Library, Fluids> mark)
    {
        var (vdb, marks) = (Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb"), Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb"));
        using (var library = KernelLibrary.Open(voxel))
        {
            using var voxels = build(library);
            voxels.SaveToVdbFile(vdb);
            var fluids = new Fluids();
            mark(library, fluids);
            fluids.Save(library, marks);
        }
        using var part = PicoGKPart.Open(vdb, voxel);
        return part.FindFluids(marks);
    }

    private static string? Problem(PartFluids found) => FluidProblems.Find(found, []);

    // The exact volumes are π/4 × 8² × 30 = 1508.0 and 6 × 10 × 30 = 1800 mm³.
    [Theory]
    [InlineData(0.5f)]
    [InlineData(0.25f)]
    public void Channels_have_their_volume_box_and_openings(float voxel)
    {
        foreach (var at in Places)
        {
            var found = Find(voxel, lib => Drilled(lib, at), (lib, fluids) =>
            {
                fluids.Fill("hot", Round(lib, at));
                fluids.Fill("cold", Flat(lib, at));
                fluids.Open("hot_in", "hot", Box(lib, at + new Vector3(-1, 3, 10), at + new Vector3(2, 13, 17)));
                fluids.Open("cold_out", "cold", Box(lib, at + new Vector3(Side - 2, 17, 9), at + new Vector3(Side + 1, 25, 21)));
            });

            Assert.Null(Problem(found));
            var (cold, hot) = (found.Fluids[0], found.Fluids[1]);
            var (round, flat) = (Math.PI * 16 * Side, 6 * 10 * Side);
            TestContext.Current.TestOutputHelper!.WriteLine(FormattableString.Invariant($"{voxel} mm at {at}: round {(hot.VolumeMm3 / round) - 1:P2}, flat {(cold.VolumeMm3 / flat) - 1:P2}"));
            Assert.InRange(hot.VolumeMm3, round * 0.97, round * 1.03);
            Assert.InRange(cold.VolumeMm3, flat * 0.97, flat * 1.03);
            Near(at + new Vector3(0, 4, 11), hot.MinMm);
            Near(at + new Vector3(Side, 12, 19), hot.MaxMm);
            // The opening is lower than the channel, so the box ends with it.
            var (inlet, outlet) = (Assert.Single(hot.Openings), Assert.Single(cold.Openings));
            Near(at + new Vector3(0, 4, 11), inlet.ReachesMm!.Value.MinMm);
            Near(at + new Vector3(2, 12, 17), inlet.ReachesMm!.Value.MaxMm);
            Near(at + new Vector3(Side - 2, 18, 10), outlet.ReachesMm!.Value.MinMm);
            Near(at + new Vector3(Side, 24, 20), outlet.ReachesMm!.Value.MaxMm);
        }

        void Near(Vector3 expected, Vector3 found)
        {
            for (var axis = 0; axis < 3; axis++)
                Assert.InRange(found[axis], expected[axis] - voxel, expected[axis] + voxel);
        }
    }

    [Theory]
    [InlineData(0.5f)]
    [InlineData(0.25f)]
    public void A_space_can_be_off_by_a_voxel_but_not_by_two(float voxel)
    {
        foreach (var at in Places)
        {
            // In a sharp corner, the corner of the wider space is 1.41 times as far away as its sides.
            PartFluids Wider(float voxels, float sharp) => Find(voxel, lib => Drilled(lib, at), (lib, fluids) =>
            {
                fluids.Fill("hot", Round(lib, at, voxels * voxel));
                fluids.Fill("cold", Flat(lib, at, sharp * voxel));
            });

            foreach (var (fits, sharp) in new[] { (-2, -2), (-1, -1), (0, 0), (0.5f, 0.5f), (0.9f, 0.65f) })
            {
                var problem = Problem(Wider(fits, sharp));
                Assert.True(problem is null, $"{fits} voxels at {at}: {problem}");
            }
            var tooWide = Wider(2, 2).Fluids;
            Assert.All(tooWide, it => Assert.NotNull(it.InSolidMm));
            // What is solid isn't counted, so the volume stays that of the channel.
            Assert.InRange(tooWide[0].VolumeMm3, 1800 * 0.97, 1800 * 1.03);
        }
    }

    [Theory]
    [InlineData(0.5f)]
    [InlineData(0.25f)]
    public void A_thin_baffle_in_a_channel_is_found_where_it_is(float voxel)
    {
        foreach (var at in Places)
        {
            var found = Find(voxel, lib =>
            {
                var part = Drilled(lib, at);
                part.BoolAdd(Box(lib, at + new Vector3(12, 1, 9), at + new Vector3(12 + (1.5f * voxel), 15, 21)));
                return part;
            }, (lib, fluids) =>
            {
                fluids.Fill("hot", Round(lib, at));
                fluids.Fill("cold", Flat(lib, at));
            });

            var place = Assert.NotNull(found.Fluids[1].InSolidMm);
            Assert.InRange(place.X, at.X + 12, at.X + 12 + (1.5f * voxel));
            Assert.InRange(new Vector2(place.Y - at.Y - 8, place.Z - at.Z - 15).Length(), 0, Diameter / 2);
            Assert.Null(found.Fluids[0].InSolidMm);
        }
    }

    // The other way round: now the fluid is thin, and the solid is deep around it, further in than PicoGK knows the distance.
    [Theory]
    [InlineData(0.5f)]
    [InlineData(0.25f)]
    public void A_thin_space_inside_the_solid_is_found(float voxel)
    {
        foreach (var at in Places)
        {
            var found = Find(voxel, lib => Block(lib, at), (lib, fluids) =>
                fluids.Fill("hot", Box(lib, at + new Vector3(5, 5, 15), at + new Vector3(25, 25, 15 + (1.5f * voxel)))));

            Assert.InRange(Assert.NotNull(Assert.Single(found.Fluids).InSolidMm).Z, at.Z + 15, at.Z + 15 + (1.5f * voxel));
        }
    }

    [Fact]
    public void Fluids_can_touch_but_not_share_space()
    {
        foreach (var at in Places)
        {
            PartFluids Overlap(float mm) => Find(0.5f, lib => Block(lib, at), (lib, fluids) =>
            {
                fluids.Fill("hot", Box(lib, at + new Vector3(5), at + new Vector3(15, 25, 25)));
                fluids.Fill("cold", Box(lib, at + new Vector3(15 - mm, 5, 5), at + new Vector3(25)));
            });

            Assert.Empty(Overlap(0).Shared);
            // Half a voxel can lie between two points of the grid, but a whole one always has a point in it.
            var (first, second, place) = Assert.Single(Overlap(0.52f).Shared);
            Assert.Equal(("cold", "hot"), (first, second));
            Assert.InRange(place.X, at.X + 14.48f, at.X + 15);
        }
    }

    // A shape function that gives a hundredth of the distance leaves both surfaces where they are. Its numbers would hide that
    // the other shape is deep inside.
    [Theory]
    [InlineData(1f)]
    [InlineData(0.01f)]
    [InlineData(0.0001f)]
    public void An_overlap_cant_be_hidden_by_a_shape_function_with_small_numbers(float scale)
    {
        var found = Find(0.5f, lib => Box(lib, Vector3.Zero, new(Side), scale), (lib, fluids) =>
        {
            fluids.Fill("hot", Box(lib, new(10), new(20), scale));
            fluids.Fill("cold", Box(lib, new(18, 10, 10), new(28, 20, 20), scale));
        });

        Assert.Single(found.Shared);
        Assert.All(found.Fluids, it => Assert.NotNull(it.InSolidMm));
    }

    // The same for a thin overlap and a thin baffle, where no point is deep inside. The baffle blocks the whole channel.
    [Theory]
    [InlineData(4f)]
    [InlineData(1f)]
    [InlineData(0.03f)]
    [InlineData(0.01f)]
    [InlineData(0.001f)]
    public void A_thin_overlap_is_found_whatever_the_scale_of_a_shape_function(float scale)
    {
        const float voxel = 0.5f;
        foreach (var at in Places)
        {
            var found = Find(voxel, lib =>
            {
                var part = Drilled(lib, at);
                part.BoolAdd(Box(lib, at + new Vector3(12, 17, 9), at + new Vector3(12 + (1.5f * voxel), 25, 21), scale));
                return part;
            }, (lib, fluids) =>
            {
                fluids.Fill("cold", Flat(lib, at));
                fluids.Fill("other", Box(lib, at + new Vector3(Side - (1.1f * voxel), 18, 10), at + new Vector3(Side + 5, 24, 20), scale));
            });

            Assert.InRange(Assert.NotNull(found.Fluids[0].InSolidMm).X, at.X + 12, at.X + 12 + (1.5f * voxel));
            Assert.Single(found.Shared);

            // Nothing is refused that fits, or is less than a voxel too large.
            var fits = Find(voxel, lib => Drilled(lib, at), (lib, fluids) =>
            {
                fluids.Fill("cold", Box(lib, at + new Vector3(0, 18, 10), at + new Vector3(Side, 24, 20), scale));
                fluids.Fill("other", Box(lib, at + new Vector3(Side, 17.85f, 9.85f), at + new Vector3(Side + 5, 24.15f, 20.15f), scale));
            });
            Assert.Null(Problem(fits));
        }
    }

    [Theory]
    [InlineData(-0.5f, 0.5f)] // Only half of it is in the channel, and its faces lie on the grid.
    [InlineData(-0.5f, 1)]
    [InlineData(0, 1)]
    public void An_opening_has_to_reach_two_voxels_into_its_fluid(float from, float to)
    {
        var found = Find(0.5f, lib => Drilled(lib, Vector3.Zero), (lib, fluids) =>
        {
            fluids.Fill("hot", Round(lib, Vector3.Zero));
            fluids.Open("hot_in", "hot", Box(lib, new(from, 2, 9), new(to, 14, 21)));
        });

        Assert.Equal(to >= 1, Problem(found) is null);
    }

    [Fact]
    public void A_space_with_nothing_empty_in_it_or_a_hole_in_its_surface_is_refused()
    {
        var none = Find(0.5f, lib => Block(lib, Vector3.Zero), (lib, fluids) => fluids.Fill("hot", new Voxels(lib)));
        Assert.Contains("\"hot\" is empty", Problem(none));

        // The box given for the shape cuts through it.
        var error = Assert.Throws<PartException>(() => Find(0.5f, lib => Block(lib, Vector3.Zero), (lib, fluids) =>
            fluids.Fill("hot", new Voxels(lib, new Function(at => at.Length() - 10, 1), new BBox3(new(-20), new(5))))));
        Assert.Contains("the fluid hot has holes", error.Message);
    }
}
