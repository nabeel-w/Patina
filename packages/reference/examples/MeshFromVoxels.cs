// Title: Turn voxels into a mesh
// Uses: Voxels.mshAsMesh, Mesh.nTriangleCount, Mesh.oBoundingBox
using System.Numerics;
using PicoGK;

namespace Patina.Reference.Examples;

public static class MeshFromVoxels
{
    /// <summary>Returns the triangle count and bounding box of a sphere's surface mesh.</summary>
    public static (int Triangles, BBox3 Bounds) Run(Library lib)
    {
        var sphere = Voxels.voxSphere(lib, Vector3.Zero, 10f);
        var mesh = sphere.mshAsMesh();
        return (mesh.nTriangleCount(), mesh.oBoundingBox());
    }
}
