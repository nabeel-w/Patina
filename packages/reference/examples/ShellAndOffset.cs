// Title: Grow a part, hollow it out, and measure a hollow part correctly
// Uses: Voxels.voxOffset, Voxels.voxShell, Voxels.voxBoolSubtract, Voxels.BoolSubtract, Voxels.bIsInside, Voxels.CalculateProperties
using System.Numerics;
using PicoGK;

namespace Patina.Reference.Examples;

public static class ShellAndOffset
{
    /// <summary>
    /// Offsets are in mm: positive grows the part, negative shrinks it. voxShell with a negative value keeps the
    /// outside and leaves a void inside.
    ///
    /// CalculateProperties counts a sealed void as solid, although bIsInside is false there. So a sealed shell
    /// measures about the same as the full part. Open the void before measuring the material's volume.
    /// </summary>
    public static (float Grown, float Sealed, bool CentreInside, float Subtracted, float Opened) Run(Library lib)
    {
        var sphere = Voxels.voxSphere(lib, Vector3.Zero, 10f);

        var grown = sphere.voxOffset(2f);
        grown.CalculateProperties(out var grownVolume, out _);

        var shell = sphere.voxShell(-2f); // 2 mm wall
        shell.CalculateProperties(out var sealedVolume, out _);
        var centreInside = shell.bIsInside(Vector3.Zero);

        // A void made by subtracting a smaller sphere is counted as solid in the same way.
        var subtracted = sphere.voxBoolSubtract(Voxels.voxSphere(lib, Vector3.Zero, 8f));
        subtracted.CalculateProperties(out var subtractedVolume, out _);

        var opened = shell.voxDuplicate();
        opened.BoolSubtract(Voxels.voxSphere(lib, new Vector3(10, 0, 0), 3f)); // a hole through the wall
        opened.CalculateProperties(out var openedVolume, out _);
        return (grownVolume, sealedVolume, centreInside, subtractedVolume, openedVolume);
    }
}
