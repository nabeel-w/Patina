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

    // The surface gives an accurate box. Voxels.CalculateProperties can include stray voxels outside the part.
    private Mesh Surface => _surface ??= _voxels.mshAsMesh();

    public PartSize Measure()
    {
        _voxels.CalculateProperties(out var volume, out _);
        if (!float.IsFinite(volume) || volume <= 0 || Surface.nTriangleCount() == 0)
            throw new PartException("The part is empty.");
        var bounds = Surface.oBoundingBox();
        return new PartSize(volume, bounds.vecMin, bounds.vecMax);
    }

    public void SaveStl(string path) => Surface.SaveToStlFile(path, Mesh.EStlUnit.MM);

    public void Dispose()
    {
        _surface?.Dispose();
        _voxels.Dispose();
        _library.Dispose();
    }
}
