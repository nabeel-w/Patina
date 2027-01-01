using System.Numerics;
using Patina.Checks;
using Patina.Geometry;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// The space that supports would fill, against volumes worked out by hand (row 62 in docs/decisions.md): 5% below level shelves, and 10% below
/// round shapes, with 0.25 mm voxels. Never raise either.
/// </summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class SupportSpaceTests : IDisposable
{
    private const float VoxelMm = 0.25f;
    private const double Level = 0.05, Round = 0.10;

    // As "patina print-estimate" asks for a limit of 45°.
    private static readonly double TooFlat = PartChecks.TooFlatDegrees(45);

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => Directory.Delete(_folder, recursive: true);

    private PicoGKPart Part(Func<Vector3, float> distance, float reach = 30, float voxelMm = VoxelMm)
    {
        var vdb = Path.Combine(_folder, "part.vdb");
        using (var library = KernelLibrary.Open(voxelMm))
            new Voxels(library, new Implicit(distance), new BBox3(new Vector3(-reach), new Vector3(reach))).SaveToVdbFile(vdb);
        return PicoGKPart.Open(vdb, voxelMm);
    }

    private sealed class Implicit(Func<Vector3, float> distance) : IImplicit
    {
        public float fSignedDistance(in Vector3 p) => distance(p);
    }

    /// <summary>A box from its lowest to its highest corner.</summary>
    private static float Box(Vector3 p, float x, float y, float z, float toX, float toY, float toZ)
    {
        Vector3 low = new(x, y, z), high = new(toX, toY, toZ);
        var q = Vector3.Abs(p - (low + high) / 2) - (high - low) / 2;
        return Vector3.Max(q, Vector3.Zero).Length() + MathF.Min(MathF.Max(q.X, MathF.Max(q.Y, q.Z)), 0);
    }

    private static float Any(params float[] shapes) => shapes.Min();

    // A block 10 mm deep with a shelf that reaches 12 mm out, 8 mm above the plate: 12 × 10 × 8.
    private static float Shelf(Vector3 p) => Any(Box(p, -6, -5, 0, 2, 5, 12), Box(p, 0, -5, 8, 14, 5, 12));

    // A top of 24 × 20 mm, 10 mm above the plate, on four legs of 4 × 4 mm: (480 − 64) × 10.
    private static float Table(Vector3 p) => Any(
        Box(p, -12, -10, 10, 12, 10, 13), Box(p, -12, -10, 0, -8, -6, 11), Box(p, 8, -10, 0, 12, -6, 11), Box(p, -12, 6, 0, -8, 10, 11), Box(p, 8, 6, 0, 12, 10, 11));

    // The same shelf above a step 3 mm high, which goes 6 mm out: 6 × 10 × 5 + 6 × 10 × 8.
    private static float AboveStep(Vector3 p) => Any(Shelf(p), Box(p, 0, -5, 0, 8, 5, 3));

    // A box of 20 × 20 × 20 mm with a sealed space of 12 × 12 × 9 mm inside. A support would be shut in there, but it would be needed.
    private static float Sealed(Vector3 p) => MathF.Max(Box(p, -10, -10, 0, 10, 10, 20), -Box(p, -6, -6, 5, 6, 6, 14));

    [Theory]
    [InlineData("shelf", 12 * 10 * 8, 12 * 10, 1)]
    [InlineData("table", 416 * 10, 416, 1)]
    [InlineData("above a step", 6 * 10 * 5 + 6 * 10 * 8, 12 * 10, 1)]
    [InlineData("sealed", 12 * 12 * 9, 12 * 12, 1)]
    public void Below_a_level_shelf(string shape, double volumeMm3, double areaMm2, int places)
    {
        using var part = Part(shape switch { "shelf" => Shelf, "table" => Table, "above a step" => AboveStep, _ => Sealed });

        var space = part.FindSupportSpace(TooFlat, Vector3.UnitZ, 0.5, 2);

        Assert.InRange(space.VolumeMm3 / volumeMm3, 1 - Level, 1 + Level);
        Assert.InRange(space.AreaMm2 / areaMm2, 1 - Level, 1 + Level);
        Assert.Equal(places, space.Places);
    }

    // Below the circle where the surface is 45° steep, out to R·sin 45°, the space under a ball that touches the plate is
    // π·R³·(1/2 − 2/3·(1 − cos³ 45°)). Under a level bar it is R²·(2·sin 45° − π/4 − 1/2) for each mm.
    [Theory]
    [InlineData("ball")]
    [InlineData("ball above a slab")]
    [InlineData("bar")]
    public void Below_something_round(string shape)
    {
        const float r = 10, length = 20;
        var cos = Math.Sqrt(0.5);
        var ball = Math.PI * r * r * r * (0.5 - 2.0 / 3 * (1 - cos * cos * cos));
        var disc = Math.PI * r * r / 2;
        var bar = r * r * (2 * cos - Math.PI / 4 - 0.5) * length;
        // A slab 3 mm thick, 4 mm below the ball, joined by a post beside it.
        var (volume, distance) = shape switch
        {
            "ball" => (ball, (Func<Vector3, float>)(p => (p - new Vector3(0, 0, r)).Length() - r)),
            "ball above a slab" => (ball + disc * 4, p => Any((p - new Vector3(0, 0, r + 7)).Length() - r, Box(p, -12, -12, 0, 15, 12, 3), Box(p, 9, -2, 0, 14, 2, 17))),
            _ => (bar, p => MathF.Max(new Vector2(p.Y, p.Z - r).Length() - r, MathF.Abs(p.X) - length / 2)),
        };
        using var part = Part(distance);

        var space = part.FindSupportSpace(TooFlat, Vector3.UnitZ, 0.5, 2);

        Assert.InRange(space.VolumeMm3 / volume, 1 - Round, 1 + Round);
    }

    [Fact]
    public void Nothing_below_what_prints_without_supports()
    {
        // A cone that widens at 60°, a strip of 0.4 mm and a bridge of 1.5 mm.
        using var cone = Part(p => MathF.Max(MathF.Max((new Vector2(p.X, p.Y).Length() - 4) * 0.866f - p.Z * 0.5f, -p.Z), p.Z - 12));
        using var bridge = Part(p => MathF.Max(Box(p, -8, -5, 0, 8, 5, 12), -Box(p, -0.75f, -9, -1, 0.75f, 9, 6)));

        Assert.Equal(new SupportSpace(0, 0, 0), cone.FindSupportSpace(TooFlat, Vector3.UnitZ, 0.5, 2));
        Assert.Equal(new SupportSpace(0, 0, 0), bridge.FindSupportSpace(TooFlat, Vector3.UnitZ, 0.5, 2));
        // Without bridges, the ceiling needs 1.5 × 10 × 6 mm³.
        Assert.InRange(bridge.FindSupportSpace(TooFlat, Vector3.UnitZ, 0.5, 0).VolumeMm3, 90 * (1 - Level), 90 * (1 + Level));
    }

    // Voxels make such a slope read as 44.99° in places, which the overhang check allows for. Without that, the estimate found up to 1,218 mm³
    // here.
    [Theory]
    [InlineData(0.1f, 0.11f)]
    [InlineData(0.2f, 0.03f)]
    [InlineData(0.25f, 0f)]
    public void Nothing_below_a_slope_at_exactly_the_limit(float voxelMm, float raisedMm)
    {
        // A block with a shelf 14 mm out, held up by a slope of 45° all the way.
        using var part = Part(
            p => Any(Box(p, -6, -5, 0, 0.1f, 5, 20), MathF.Max(Box(p, 0, -5, 0, 14, 5, 20), (p.X + 4 + raisedMm - p.Z) * MathF.Sqrt(0.5f))), 22, voxelMm);

        Assert.Equal(new SupportSpace(0, 0, 0), part.FindSupportSpace(TooFlat, Vector3.UnitZ, 0.5, 2));
    }

    [Fact]
    public void Follows_the_build_direction()
    {
        using var part = Part(Shelf);

        // Upside down, the shelf lies on the plate. On its back, the block stands on the wall it had.
        Assert.Equal(0, part.FindSupportSpace(TooFlat, -Vector3.UnitZ, 0.5, 2).VolumeMm3);
        Assert.Equal(0, part.FindSupportSpace(TooFlat, Vector3.UnitX * 3, 0.5, 2).VolumeMm3);
        // Standing on the end of the shelf, 12 mm are free below the block: 8 × 10 × 12 again.
        Assert.InRange(part.FindSupportSpace(TooFlat, -Vector3.UnitX, 0.5, 2).VolumeMm3, 960 * (1 - Level), 960 * (1 + Level));
        Assert.Equal((20, 20, 12), (Math.Round(part.HeightAlong(Vector3.UnitX)), Math.Round(part.HeightAlong(-Vector3.UnitX)), Math.Round(part.HeightAlong(Vector3.UnitZ * 9))));
    }

    [Fact]
    public void Refuses_what_makes_no_sense()
    {
        using var part = Part(Shelf);

        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindSupportSpace(TooFlat, Vector3.Zero, 0.5, 2));
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindSupportSpace(0, Vector3.UnitZ, 0.5, 2));
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindSupportSpace(TooFlat, Vector3.UnitZ, -1, 2));
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindSupportSpace(TooFlat, Vector3.UnitZ, 0.5, double.NaN));
        Assert.Throws<ArgumentOutOfRangeException>(() => part.HeightAlong(new(float.NaN, 0, 1)));
    }
}
