// Title: Combine, cut and intersect shapes
// Uses: Voxels.voxSphere, Voxels.BoolAdd, Voxels.BoolSubtract, Voxels.voxBoolIntersect, Voxels.voxDuplicate, Voxels.CalculateProperties
using System.Numerics;
using PicoGK;

namespace Patina.Reference.Examples;

public static class BooleanOperations
{
    /// <summary>
    /// Methods without "vox" change the object they are called on. Methods starting with "vox" return a new one and
    /// leave the original alone. Always pass lib, so nothing depends on a global library.
    /// </summary>
    public static (float Union, float Cut, float Overlap) Run(Library lib)
    {
        var a = Voxels.voxSphere(lib, new Vector3(-4, 0, 0), 6f);
        var b = Voxels.voxSphere(lib, new Vector3(4, 0, 0), 6f);

        var overlap = a.voxBoolIntersect(b); // a is unchanged

        var union = a.voxDuplicate();
        union.BoolAdd(b); // union is changed in place

        var cut = a.voxDuplicate();
        cut.BoolSubtract(b);

        union.CalculateProperties(out var unionVolume, out _);
        cut.CalculateProperties(out var cutVolume, out _);
        overlap.CalculateProperties(out var overlapVolume, out _);
        return (unionVolume, cutVolume, overlapVolume);
    }
}
