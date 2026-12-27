using System.Numerics;
using Patina.Reference.Examples;
using PicoGK;
using Xunit;

namespace Patina.ApiReference.Tests;

// Runs every example in packages/reference/examples at 0.5 mm voxels. These prove the examples work as described.
// They are not checks: tolerances allow for voxel size, and exact answers are quoted where there is one.
public sealed class ExampleTests : IDisposable
{
    private readonly Library _lib = new(0.5f);

    public void Dispose() => _lib.Dispose();

    private static float Sphere(float radius) => 4f / 3f * MathF.PI * radius * radius * radius;

    private static void Near(float expected, float actual, float relative) =>
        Assert.InRange(actual, expected * (1 - relative), expected * (1 + relative));

    private static void Near(Vector3 expected, Vector3 actual, float tolerance) =>
        Assert.True(Vector3.Distance(expected, actual) <= tolerance, $"Expected {expected}, got {actual}.");

    [Fact]
    public void Sphere_volume() => Near(Sphere(10f), SphereVolume.Run(_lib), 0.01f);

    // Round caps add each end's radius: 40 + 2 + 1 = 43 mm long, and 4 mm across at the wide end.
    [Fact]
    public void Beam_strut() => Near(new Vector3(4, 4, 43), BeamStrut.Run(_lib), 1f);

    // Two 6 mm spheres 8 mm apart. Their overlap is a lens of volume π (4R + d)(2R − d)² / 12 = 134.04 mm³.
    [Fact]
    public void Boolean_operations()
    {
        var (union, cut, overlap) = BooleanOperations.Run(_lib);
        var lens = MathF.PI * (24f + 8f) * 16f / 12f;
        Near(lens, overlap, 0.05f);
        Near((2 * Sphere(6f)) - lens, union, 0.02f);
        Near(Sphere(6f) - lens, cut, 0.02f);
    }

    [Fact]
    public void Implicit_box() => Near(1000f, ImplicitBox.Run(_lib), 0.02f);

    // A gyroid's walls fill part of the space; the exact share depends on the approximate distance used.
    [Fact]
    public void Gyroid_infill()
    {
        var (solid, infill) = GyroidInfill.Run(_lib);
        Near(Sphere(15f), solid, 0.01f);
        Assert.InRange(infill / solid, 0.15f, 0.6f);
    }

    // Measured on PicoGK 2.4.1: a sealed shell reports about the volume of the full sphere, while an opened one
    // reports roughly the wall, 4/3 π (10³ − 8³) = 2044 mm³, less the material the hole removes.
    [Fact]
    public void Shell_and_offset()
    {
        var (grown, sealedVolume, centreInside, subtracted, opened) = ShellAndOffset.Run(_lib);
        Near(Sphere(12f), grown, 0.02f);
        Assert.False(centreInside);
        Near(Sphere(10f), sealedVolume, 0.02f);
        Near(Sphere(10f), subtracted, 0.02f);
        Assert.InRange(opened, Sphere(10f) - Sphere(8f) - 200f, Sphere(10f) - Sphere(8f));
    }

    [Fact]
    public void Surface_queries()
    {
        var (centreInside, farInside, hit, normal, closest) = SurfaceQueries.Run(_lib);
        Assert.True(centreInside);
        Assert.False(farInside);
        Near(new Vector3(10, 0, 0), hit, 0.5f);
        Assert.True(Vector3.Dot(Vector3.Normalize(normal), Vector3.UnitX) > 0.99f, $"Normal was {normal}.");
        Near(new Vector3(0, 0, 10), closest, 0.5f);
    }

    [Fact]
    public void Mesh_from_voxels()
    {
        var (triangles, bounds) = MeshFromVoxels.Run(_lib);
        Assert.True(triangles > 1000, $"Only {triangles} triangles.");
        Near(new Vector3(-10), bounds.vecMin, 0.75f);
        Near(new Vector3(10), bounds.vecMax, 0.75f);
    }
}
