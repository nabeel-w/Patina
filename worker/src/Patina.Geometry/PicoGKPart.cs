using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

public sealed class PicoGKPart : IPart
{
    private readonly Library _library;
    private readonly Voxels _voxels;
    private Mesh? _surface;

    private PicoGKPart(Library library, Voxels voxels) => (_library, _voxels) = (library, voxels);

    public static string KernelVersion => Versions.Of(typeof(Library));

    /// <summary>Opens a VDB file, which may come from code we don't trust.</summary>
    public static PicoGKPart Open(string vdbPath, float voxelSizeMm)
    {
        var library = new Library(voxelSizeMm);
        try
        {
            var file = new OpenVdbFile(library, vdbPath);
            if (file.nFieldCount() != 1 || file.eFieldType(0) != OpenVdbFile.EFieldType.Voxels)
                throw new PartException("The voxel file must contain exactly one part.");
            var voxels = file.voxGet(0);
            // PicoGK opens a file of any voxel size without complaint, and keeps the size it was saved with.
            if (voxels.fVoxelSize != voxelSizeMm)
                throw new PartException($"The part was saved with {voxels.fVoxelSize} mm voxels instead of {voxelSizeMm} mm.");
            return new PicoGKPart(library, voxels);
        }
        catch (Exception error)
        {
            library.Dispose();
            throw error as PartException ?? new PartException("The voxel file can't be read.", error);
        }
    }

    public float VoxelSizeMm => _voxels.fVoxelSize;

    // Everything is measured on the surface that goes into the STL. Voxels.CalculateProperties is slow, counts a sealed
    // void as solid, and can include stray voxels outside the part. See "How volume is measured" in docs/verification.md.
    private Mesh Surface => _surface ??= _voxels.mshAsMesh();

    public PartSize Measure()
    {
        if (Surface.nTriangleCount() == 0)
            throw new PartException("The part is empty.");
        var bounds = Surface.oBoundingBox();
        return new PartSize(SurfaceVolume(bounds.vecCenter()), bounds.vecMin, bounds.vecMax);
    }

    /// <summary>
    /// Adds up the volume between each triangle and one point, which is negative where the triangle faces that point. In a
    /// closed surface everything outside cancels out. The point is near the part, to keep rounding errors small.
    /// </summary>
    private double SurfaceVolume(Vector3 point)
    {
        var sixTimes = 0.0;
        var edges = 0L;
        var count = Surface.nTriangleCount();
        for (var i = 0; i < count; i++)
        {
            Surface.GetTriangle(i, out var a, out var b, out var c);
            sixTimes += Vector3.Dot(a - point, Vector3.Cross(b - point, c - point));
            long hashA = a.GetHashCode(), hashB = b.GetHashCode(), hashC = c.GetHashCode();
            edges = unchecked(edges + Edge(hashA, hashB) + Edge(hashB, hashC) + Edge(hashC, hashA));
        }
        if (edges != 0)
        {
            throw new PartException(
                "The part's surface has holes, so its volume can't be measured. Either the bounds given to Voxels cut through " +
                "solid material, or a shape function changes too quickly. Make the bounds larger than the shape, or intersect " +
                "it with a solid. A shape function should return roughly the distance to the surface in mm.");
        }
        // Only a damaged or inside-out part gets here.
        return double.IsFinite(sixTimes) && sixTimes > 0 ? sixTimes / 6 : throw new PartException("The part has no volume.");
    }

    /// <summary>
    /// A number for an edge that changes sign with its direction. Neighbouring triangles use their shared edge in opposite
    /// directions, so the sum over a closed surface is exactly zero.
    /// </summary>
    private static long Edge(long from, long to) => unchecked(from * to * (from - to));

    public void SaveStl(string path) => Surface.SaveToStlFile(path, Mesh.EStlUnit.MM);

    public void Dispose()
    {
        _surface?.Dispose();
        _voxels.Dispose();
        _library.Dispose();
    }
}
