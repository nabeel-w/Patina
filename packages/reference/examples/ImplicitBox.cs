// Title: Build a box from an implicit shape
// Uses: IImplicit.fSignedDistance, IBoundedImplicit.oBounds, BBox3.BBox3, Voxels.Voxels, Voxels.CalculateProperties
using System.Numerics;
using PicoGK;

namespace Patina.Reference.Examples;

/// <summary>A box given by its two corners. The signed distance is negative inside and positive outside.</summary>
public sealed class ImplicitBoxShape(Vector3 min, Vector3 max) : IBoundedImplicit
{
    public BBox3 oBounds { get; } = new(min, max);

    public float fSignedDistance(in Vector3 vec)
    {
        var centre = (min + max) / 2f;
        var half = (max - min) / 2f;
        var q = Vector3.Abs(vec - centre) - half;
        return Vector3.Max(q, Vector3.Zero).Length() + MathF.Min(MathF.Max(q.X, MathF.Max(q.Y, q.Z)), 0f);
    }
}

public static class ImplicitBox
{
    /// <summary>Returns the volume in mm³ of a 20 × 10 × 5 mm box. Exact is 1000 mm³.</summary>
    public static float Run(Library lib)
    {
        var box = new Voxels(lib, new ImplicitBoxShape(Vector3.Zero, new Vector3(20, 10, 5)));
        box.CalculateProperties(out var volume, out _);
        return volume;
    }
}
