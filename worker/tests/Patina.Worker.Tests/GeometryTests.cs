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

    private const double Sphere = 4.0 / 3.0 * Math.PI;

    // The surface cuts corners, so parts measure slightly low. The limits are just above the errors listed under "How volume
    // is measured" in docs/verification.md.
    [Theory]
    [InlineData("sphere", 0.5f, Sphere * 1000, 0.4)]
    [InlineData("sphere", 0.25f, Sphere * 1000, 0.1)]
    [InlineData("cube", 0.5f, 8000, 0.7)]
    [InlineData("cube", 0.25f, 8000, 0.2)]
    [InlineData("plate", 0.5f, 3200, 2)]
    [InlineData("plate", 0.25f, 3200, 0.6)]
    [InlineData("sealed void", 0.5f, Sphere * (1000 - 216), 0.4)]
    [InlineData("sealed void", 0.25f, Sphere * (1000 - 216), 0.1)]
    [InlineData("two bodies", 0.25f, Sphere * 250, 0.4)]
    [InlineData("tenth of the distance", 0.25f, Sphere * 1000, 0.1)]
    [InlineData("three times the distance", 0.25f, Sphere * 1000, 0.1)]
    public void Measures_shapes_with_an_exact_volume(string shape, float voxelSizeMm, double exactMm3, double percent)
    {
        using var part = Reopen(voxelSizeMm, library => shape switch
        {
            "sphere" => Voxels.voxSphere(library, Vector3.Zero, 10),
            "cube" => Box(library, new Vector3(20)),
            "plate" => Box(library, new Vector3(40, 40, 2)),
            "sealed void" => Hollow(library),
            "two bodies" => Voxels.voxSphere(library, Vector3.Zero, 5).voxBoolAdd(Voxels.voxSphere(library, new Vector3(60, 0, 0), 5)),
            "tenth of the distance" => Shape(library, 12, p => (p.Length() - 10) * 0.1f),
            _ => Shape(library, 12, p => (p.Length() - 10) * 3),
        });

        Assert.InRange((part.Measure().VolumeMm3 / exactMm3 - 1) * 100, -percent, percent);
    }

    // The holes in the steep sphere are the same on every side, so their areas cancel out. Only the edges show them.
    [Theory]
    [InlineData("steep")]
    [InlineData("cut by its bounds")]
    public void Refuses_a_surface_with_holes(string shape)
    {
        using var part = Reopen(0.5f, library => shape == "steep"
            ? Shape(library, 12, p => (p.Length() - 10) * 10)
            : Shape(library, 8, p => p.Z));

        var error = Assert.Throws<PartException>(() => part.Measure());
        Assert.Contains("has holes", error.Message);
    }

    /// <summary>Saves a shape and opens it again, as a build does.</summary>
    private PicoGKPart Reopen(float voxelSizeMm, Func<Library, Voxels> create)
    {
        var vdb = Path.Combine(_folder, "part.vdb");
        using (var library = new Library(voxelSizeMm))
            create(library).SaveToVdbFile(vdb);
        return PicoGKPart.Open(vdb, voxelSizeMm);
    }

    private static Voxels Hollow(Library library)
    {
        var part = Voxels.voxSphere(library, Vector3.Zero, 10);
        part.BoolSubtract(Voxels.voxSphere(library, Vector3.Zero, 6));
        return part;
    }

    private static Voxels Box(Library library, Vector3 size) => Shape(library, size.X / 2 + 2, p =>
    {
        var outside = Vector3.Abs(p) - size / 2;
        return Vector3.Max(outside, Vector3.Zero).Length() + Math.Min(Math.Max(outside.X, Math.Max(outside.Y, outside.Z)), 0);
    });

    private static Voxels Shape(Library library, float reach, Func<Vector3, float> distance) =>
        new(library, new Implicit(distance), new BBox3(new Vector3(-reach), new Vector3(reach)));

    private sealed class Implicit(Func<Vector3, float> distance) : IImplicit
    {
        public float fSignedDistance(in Vector3 p) => distance(p);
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
