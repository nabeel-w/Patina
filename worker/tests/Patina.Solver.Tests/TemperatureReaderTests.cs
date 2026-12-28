using System.Numerics;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>Reads temperatures on a flat wall, whose answer is a straight line (Incropera and DeWitt, chapter 3).</summary>
public sealed class TemperatureReaderTests
{
    private static readonly Vector3 Origin = new(-7, 3, 12);

    [Theory]
    [InlineData(1)]
    [InlineData(0.5)]
    public void The_surface_of_a_flat_wall_reads_the_straight_line(double size)
    {
        var reader = Reader(size, 100, 20);
        // Patches on the top face, from one end to the other, between the corners of the voxels.
        var patches = Enumerable.Range(0, 10)
            .Select(i => new SurfacePatch(Origin + new Vector3(1 + (2 * i) + 0.3f, 4.1f, 4), new Vector3(0, 0, 0.01f))).ToArray();
        var found = reader.Read(patches, TestContext.Current.CancellationToken);
        for (var i = 0; i < patches.Length; i++)
            Assert.Equal(100 - (80 * (patches[i].MiddleMm.X - Origin.X) / 20), found[i], 1e-4);

        var peak = TemperatureReader.Peak(patches, found)!.Value;
        Assert.Equal(found[0], peak.Celsius);
        Assert.Equal(patches[0].MiddleMm, peak.AtMm);
        Assert.Equal(0, peak.UnreadShare);
    }

    [Fact]
    public void A_place_far_from_the_part_has_no_temperature()
    {
        var reader = Reader(1, 60, 20);
        var away = new SurfacePatch(Origin + new Vector3(10, 4, 20), new Vector3(0, 0, 1));
        var on = new SurfacePatch(Origin + new Vector3(10, 4, 4), new Vector3(0, 0, 1));
        Assert.Null(reader.At(away));
        Assert.Null(reader.At(on with { AreaMm2 = Vector3.Zero }));
        var found = reader.Read([away, on], TestContext.Current.CancellationToken);
        Assert.True(double.IsNaN(found[0]));
        Assert.Equal(40, found[1], 1e-6);
        var peak = TemperatureReader.Peak([away, on], found)!.Value;
        Assert.Equal(40, peak.Celsius, 1e-6);
        Assert.Equal(0.5, peak.UnreadShare, 1e-6);
        Assert.Null(TemperatureReader.Peak([away], [double.NaN]));
    }

    private static TemperatureReader Reader(double size, double left, double right)
    {
        var part = Parts.Box((int)(20 / size), (int)(8 / size), (int)(4 / size), size);
        var problem = HeatCase.Create(part, Origin, 15,
            [
                Parts.Flat("left", Origin, new(0, 0, 4), new(0, 8, 0)),
                Parts.Flat("right", Origin + new Vector3(20, 0, 0), new(0, 8, 0), new(0, 0, 4)),
            ],
            [new RegionHeat("left", Celsius: left), new RegionHeat("right", Celsius: right)]);
        return new TemperatureReader(part, Origin, new VoxelHeatSolver().Solve(problem, cancel: TestContext.Current.CancellationToken));
    }
}
