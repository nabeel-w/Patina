using System.Numerics;
using Patina.Checks;
using Patina.Geometry;
using Patina.Sdk;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

[Collection(typeof(UsesPicoGKDirectly))]
public sealed class GyroidBlockTests : IDisposable
{
    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    // The box is given in cells, inside the rim, and isn't a whole number of half cells.
    [Theory]
    [InlineData(5, 1.4f, 0.1f, 1.3f, 1.1f, 1.2f, 0)]
    [InlineData(6, 1.5f, 0.125f, 1.3f, 1.7f, 1.2f, 1)]
    [InlineData(8, 1.4f, 0.25f, 2, 1, 1.6f, 0)]
    [InlineData(8, 2, 0.25f, 1.3f, 1.7f, 1.2f, 1)]
    [InlineData(10, 1.6f, 0.25f, 2, 1, 1.6f, 0)]
    [InlineData(10, 3, 0.25f, 1.3f, 1.7f, 1.2f, 1)] // Pockets close off when walls are this thick for their cell.
    public void Has_no_thin_wall_loose_piece_or_trapped_powder(
        float cell, float wall, float voxelSizeMm, float x, float y, float z, int drainAxis)
    {
        var inside = cell * new Vector3(x, y, z);
        using var part = Build(new Vector3(3, -2, 1), inside, cell, wall, drainAxis, voxelSizeMm);

        Assert.Single(part.FindPieces());
        Assert.Equal(Outcome.Pass, PartChecks.TrappedPowder(
            [.. part.FindSealedVoids().Select(it => new Piece(it.VolumeMm3, it.MinMm, it.MaxMm))], voxelSizeMm).Outcome);
        Assert.Equal(Outcome.Pass, PartChecks.MinWall(limit => [.. part.FindThinWalls(limit).Select(it => new Checks.ThinPlace(
            it.TypicalMm, it.NarrowMm, it.WideMm, it.PositionMm, it.MinMm, it.MaxMm, it.AreaMm2, it.IsParallel))], voxelSizeMm, 1).Outcome);
        var size = part.Measure();
        var whole = inside + new Vector3(4);
        Assert.InRange(Vector3.Distance(size.MaxMm - size.MinMm, whole), 0, voxelSizeMm);
        // Open inside: well under the full box, but more than its rim.
        double box = whole.X * whole.Y * whole.Z, hollow = inside.X * inside.Y * inside.Z;
        Assert.InRange(size.VolumeMm3, box - (0.9 * hollow), box - (0.1 * hollow));
    }

    // Cells of about 5 mm are small enough that everything flat inside is a short bridge.
    [Fact]
    public void A_small_cell_prints_without_supports()
    {
        const float voxel = 0.08f;
        using var part = Build(Vector3.Zero, new Vector3(6.5f, 5.5f, 6), 5, 1.4f, 0, voxel);

        var result = PartChecks.OverhangAngle((limit, bridge) => [.. part.FindOverhangs(limit, Vector3.UnitZ, bridge).Select(it =>
            new Checks.Overhang(it.AngleDegrees, it.WidthMm, it.ReachMm, it.UnbridgedMm, it.PositionMm))], voxel, 45, 0.5, 2);

        Assert.True(result.Outcome == Outcome.Pass, result.Explanation);
    }

    [Theory]
    [InlineData(10, 8, 0, 2, "Make it larger")]
    [InlineData(28, 8, 1, 2, "at least 1.5 mm thick")]
    [InlineData(700, 8, 2, 2, "too large for 0.5 mm voxels")]
    [InlineData(28, 8, 3, 2, "its channels close")]
    [InlineData(14.2f, 8, 2.4f, 2, "makes them 6.8 mm")] // Under 0.35 of the cell asked for, but over 0.35 of the real one.
    [InlineData(16, 5, 1.6f, 0.5f, "too narrow for 0.5 mm voxels")]
    [InlineData(30, 0, 1, 2, "above 0 mm")]
    [InlineData(30, float.NaN, 1, 2, "above 0 mm")]
    [InlineData(30, 8, 1, 0, "above 0 mm")]
    public void Refuses_sizes_that_cannot_work(float side, float cell, float wall, float drain, string expected)
    {
        using var library = KernelLibrary.Open(0.5f);
        var block = new GyroidBlock(Vector3.Zero, new Vector3(side), cell, wall == 0 ? 1 : wall) { Drain = drain };

        Assert.Contains(expected, Assert.Throws<ArgumentException>(() => block.Build(library)).Message);
    }

    private PicoGKPart Build(Vector3 min, Vector3 inside, float cell, float wall, int drainAxis, float voxelSizeMm)
    {
        var vdb = Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb");
        using (var library = KernelLibrary.Open(voxelSizeMm))
        {
            using var voxels = new GyroidBlock(min, min + inside + new Vector3(4), cell, wall) { DrainAxis = drainAxis }.Build(library);
            voxels.SaveToVdbFile(vdb);
        }
        return PicoGKPart.Open(vdb, voxelSizeMm);
    }
}
