// Title: Fill a region with a gyroid lattice
// Uses: IImplicit.fSignedDistance, Voxels.voxSphere, Voxels.IntersectImplicit, Voxels.CalculateProperties
using System.Numerics;
using PicoGK;

namespace Patina.Reference.Examples;

/// <summary>
/// A gyroid with the given cell size and wall thickness, in mm. This is an approximate distance, which is usual for
/// gyroids and good enough for walls a few voxels thick.
/// </summary>
public sealed class GyroidShape(float cell, float wall) : IImplicit
{
    public float fSignedDistance(in Vector3 vec)
    {
        var k = 2f * MathF.PI / cell;
        var x = vec.X * k;
        var y = vec.Y * k;
        var z = vec.Z * k;
        var value = (MathF.Sin(x) * MathF.Cos(y)) + (MathF.Sin(y) * MathF.Cos(z)) + (MathF.Sin(z) * MathF.Cos(x));
        return (MathF.Abs(value) / k) - (wall / 2f);
    }
}

public static class GyroidInfill
{
    /// <summary>Returns the volumes in mm³ of a solid sphere and of the same sphere filled with gyroid only.</summary>
    public static (float Solid, float Infill) Run(Library lib)
    {
        var solid = Voxels.voxSphere(lib, Vector3.Zero, 15f);
        solid.CalculateProperties(out var solidVolume, out _);

        var infill = solid.voxDuplicate();
        infill.IntersectImplicit(new GyroidShape(cell: 10f, wall: 1.6f));
        infill.CalculateProperties(out var infillVolume, out _);
        return (solidVolume, infillVolume);
    }
}
