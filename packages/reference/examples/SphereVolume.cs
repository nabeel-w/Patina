// Title: Make a sphere from a lattice and measure its volume
// Uses: Lattice.Lattice, Lattice.AddSphere, Voxels.Voxels, Voxels.RenderLattice, Voxels.CalculateProperties
using System.Numerics;
using PicoGK;

namespace Patina.Reference.Examples;

public static class SphereVolume
{
    /// <summary>Returns the volume in mm³ of a 10 mm radius sphere. Exact is 4188.8 mm³.</summary>
    public static float Run(Library lib)
    {
        var lattice = new Lattice(lib);
        lattice.AddSphere(Vector3.Zero, 10f);

        var sphere = new Voxels(lib);
        sphere.RenderLattice(lattice);
        sphere.CalculateProperties(out var volume, out _);
        return volume;
    }
}
