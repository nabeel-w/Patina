using System.Numerics;

namespace Patina.Geometry;

/// <summary>A finished part, read from saved voxels. Nothing here mentions PicoGK, so the kernel can be replaced.</summary>
public interface IPart : IDisposable
{
    float VoxelSizeMm { get; }

    /// <summary>The volume, and the box around the surface. Throws <see cref="PartException"/> if the part is empty.</summary>
    PartSize Measure();

    /// <summary>Writes the surface as a binary STL in mm.</summary>
    void SaveStl(string path);
}

public sealed record PartSize(double VolumeMm3, Vector3 MinMm, Vector3 MaxMm);

/// <summary>The saved voxels can't be used. The message is written for the user.</summary>
public sealed class PartException(string message, Exception? inner = null) : Exception(message, inner);
