using System.Numerics;
using Patina.Geometry;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// For tests that use PicoGK inside the test process. They run while no other test does, because the others start worker
/// processes. On Windows a new process inherits any file PicoGK has open at that moment, and the file can't be deleted
/// until that process ends.
/// </summary>
[CollectionDefinition(DisableParallelization = true)]
public class UsesPicoGKDirectly;

[Collection(typeof(UsesPicoGKDirectly))]
public sealed class GeometryTests : IDisposable
{
    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => Directory.Delete(_folder, recursive: true);

    [Fact]
    public void Uses_the_pinned_version_of_PicoGK()
    {
        Assert.Equal("2.4.1", PicoGKPart.KernelVersion);
    }

    // Exact volume is 4/3 π r³. One percent allows for 0.5 mm voxels on a 10 mm radius.
    [Fact]
    public void Measures_a_saved_sphere_without_opening_a_window()
    {
        var vdb = Path.Combine(_folder, "sphere.vdb");
        using (var library = new Library(0.5f))
            Voxels.voxSphere(library, new Vector3(5, 0, 0), 10f).SaveToVdbFile(vdb);

        using var part = PicoGKPart.Open(vdb, 0.5f);
        var size = part.Measure();

        var exact = 4.0 / 3.0 * Math.PI * 1000.0;
        Assert.InRange(size.VolumeMm3, exact * 0.99, exact * 1.01);
        Assert.InRange(Vector3.Distance(size.MinMm, new Vector3(-5, -10, -10)), 0, 0.5);
        Assert.InRange(Vector3.Distance(size.MaxMm, new Vector3(15, 10, 10)), 0, 0.5);
    }

    [Fact]
    public void Refuses_voxels_of_another_size()
    {
        var vdb = Path.Combine(_folder, "sphere.vdb");
        using (var library = new Library(1f))
            Voxels.voxSphere(library, Vector3.Zero, 10f).SaveToVdbFile(vdb);

        Assert.Throws<PartException>(() => PicoGKPart.Open(vdb, 0.5f));
    }

    [Fact]
    public void Refuses_a_corrupt_file()
    {
        var vdb = Path.Combine(_folder, "corrupt.vdb");
        File.WriteAllText(vdb, "this is not a voxel file");

        Assert.Throws<PartException>(() => PicoGKPart.Open(vdb, 0.5f));
    }
}
