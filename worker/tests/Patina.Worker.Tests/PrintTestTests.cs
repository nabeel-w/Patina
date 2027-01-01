using System.Numerics;
using Patina.Geometry;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// Each piece of examples/print-test alone, measured by Patina's own checks (#271). What a printer makes of them is compared with these sizes,
/// so they have to be right, within the margins that docs/verification.md gives for each check.
/// </summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class PrintTestTests : IDisposable
{
    private const float VoxelMm = 0.1f;
    private static readonly Vector3 Up = Vector3.UnitZ;

    public static TheoryData<float> Slopes => [.. PrintTest.Slopes];
    public static TheoryData<float> Bridges => [.. PrintTest.Bridges];
    public static TheoryData<float> Ledges => [.. PrintTest.Ledges];
    public static TheoryData<float> Walls => [.. PrintTest.Walls];
    public static TheoryData<float> Gaps => [.. PrintTest.Gaps];

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    private T Measure<T>(Func<Library, Voxels> piece, Func<PicoGKPart, T> what)
    {
        var vdb = Path.Combine(_folder, "part.vdb");
        using (var library = KernelLibrary.Open(VoxelMm))
            piece(library).SaveToVdbFile(vdb);
        using var part = PicoGKPart.Open(vdb, VoxelMm);
        return what(part);
    }

    [Theory]
    [MemberData(nameof(Slopes))]
    public void Slopes_have_their_angle(float degrees)
    {
        // Asked for 5° more, so that the slope itself is always found. 98% of readings are within 2°.
        var found = Measure(it => PrintTest.Slope(it, Vector3.Zero, degrees), it => it.FindOverhangs(degrees + 5, Up));
        Assert.Equal(degrees, found.MaxBy(it => it.AreaMm2)!.AngleDegrees, 2.0);
    }

    [Theory]
    [MemberData(nameof(Bridges))]
    public void Bridges_have_their_span(float spanMm)
    {
        var found = Assert.Single(Measure(it => PrintTest.Bridge(it, Vector3.Zero, spanMm), it => it.FindOverhangs(45, Up, 2)));
        // The width is the narrower way across, and the posts are 6 mm deep.
        Assert.Equal(spanMm, found.WidthMm, 2.25 * VoxelMm);
        // The one of exactly 2 mm is on the limit, where the check is always in doubt.
        if (spanMm != 2)
            Assert.Equal(spanMm > 2, found.UnbridgedMm > 0.5);
    }

    [Theory]
    [MemberData(nameof(Ledges))]
    public void Ledges_have_their_reach(float reachMm)
    {
        var found = Assert.Single(Measure(it => PrintTest.Ledge(it, Vector3.Zero, reachMm), it => it.FindOverhangs(45, Up, 2)));
        Assert.Equal(reachMm, found.ReachMm, 2.25 * VoxelMm);
    }

    [Theory]
    [MemberData(nameof(Walls))]
    public void Walls_have_their_thickness(float thickMm)
    {
        var found = Measure(it => PrintTest.Wall(it, Vector3.Zero, thickMm), it => it.FindThinWalls(thickMm + 0.2));
        Assert.Equal(thickMm, Assert.Single(found).TypicalMm, 0.75 * VoxelMm);
    }

    [Theory]
    [MemberData(nameof(Gaps))]
    public void Gaps_have_their_width(float gapMm)
    {
        var found = Measure(it => PrintTest.Fins(it, Vector3.Zero, gapMm), it => it.FindNarrowGaps(gapMm + 0.2));
        Assert.Equal(gapMm, Assert.Single(found).TypicalMm, 0.75 * VoxelMm);
    }
}
