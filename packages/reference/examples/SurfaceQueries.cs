// Title: Ask whether a point is inside, and find the surface and its normal
// Uses: Voxels.bIsInside, Voxels.bRayCastToSurface, Voxels.vecSurfaceNormal, Voxels.vecClosestPointOnSurface
using System.Numerics;
using PicoGK;

namespace Patina.Reference.Examples;

public static class SurfaceQueries
{
    /// <summary>Queries a 10 mm radius sphere at the origin.</summary>
    public static (bool CentreInside, bool FarInside, Vector3 Hit, Vector3 Normal, Vector3 Closest) Run(Library lib)
    {
        var sphere = Voxels.voxSphere(lib, Vector3.Zero, 10f);

        var centreInside = sphere.bIsInside(Vector3.Zero);
        var farInside = sphere.bIsInside(new Vector3(20, 0, 0));

        sphere.bRayCastToSurface(Vector3.Zero, Vector3.UnitX, out var hit);
        var normal = sphere.vecSurfaceNormal(hit);
        var closest = sphere.vecClosestPointOnSurface(new Vector3(0, 0, 30));
        return (centreInside, farInside, hit, normal, closest);
    }
}
