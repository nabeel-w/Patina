// Title: Make a tapered strut from a beam
// Uses: Lattice.AddBeam, Voxels.RenderLattice, Voxels.oCalculateBoundingBox, BBox3.vecSize
using System.Numerics;
using PicoGK;

namespace Patina.Reference.Examples;

public static class BeamStrut
{
    /// <summary>Returns the size of a 40 mm strut, 4 mm across at one end and 2 mm at the other, with round caps.</summary>
    public static Vector3 Run(Library lib)
    {
        var lattice = new Lattice(lib);
        lattice.AddBeam(new Vector3(0, 0, 0), new Vector3(0, 0, 40), 2f, 1f, bRoundCap: true);

        var strut = new Voxels(lib);
        strut.RenderLattice(lattice);
        return strut.oCalculateBoundingBox().vecSize();
    }
}
