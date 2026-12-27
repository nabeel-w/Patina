using System.Globalization;
using Patina.Protocol;

namespace Patina.Worker;

/// <summary>The size a model declares with [MaxSize], in mm.</summary>
public sealed record MaxSize(double X, double Y, double Z);

/// <summary>Refuses builds that could never fit in memory, before any generated code runs.</summary>
public static class SizeLimit
{
    /// <summary>
    /// Memory for each voxel in the part's largest box. Measured with PicoGK 2.4.1 on 100 mm cubes at 0.25 mm: 9 bytes
    /// for a solid, 14 for a lattice, and 38 for four lattices joined together. This only catches builds that are clearly
    /// too large. A detailed surface can need more later, and the memory limit then stops it.
    /// </summary>
    public const double BytesPerVoxel = 40;

    public static void CheckVoxelCount(MaxSize size, double voxelSizeMm, double memoryMb)
    {
        var volume = size.X * size.Y * size.Z;
        var voxels = volume / Math.Pow(voxelSizeMm, 3);
        var allowed = memoryMb * 1024 * 1024 / BytesPerVoxel;
        if (voxels <= allowed)
            return;
        throw new BuildException(FailureKind.TooLarge,
            $"This could need {Millions(voxels)} million voxels, because the model can be up to {Text(size)} mm and the voxel " +
            $"size is {Number(voxelSizeMm)} mm. The {Number(memoryMb)} MB memory limit allows about {Millions(allowed)} million. " +
            $"Use a voxel size of {Number(RoundUp(Math.Cbrt(volume / allowed)))} mm or more, or raise the memory limit.");
    }

    public static void CheckPart(MaxSize size, Bounds bounds, double voxelSizeMm)
    {
        var part = new MaxSize(bounds.Max.X - bounds.Min.X, bounds.Max.Y - bounds.Min.Y, bounds.Max.Z - bounds.Min.Z);
        // The surface can sit up to about half a voxel outside the exact shape on each side.
        if (part.X <= size.X + voxelSizeMm && part.Y <= size.Y + voxelSizeMm && part.Z <= size.Z + voxelSizeMm)
            return;
        throw new BuildException(FailureKind.TooLarge,
            $"The part is {Text(part)} mm, which is larger than the [MaxSize] of {Text(size)} mm that the model declares. " +
            "Make the part smaller, or correct [MaxSize].");
    }

    /// <summary>To two figures, upwards, so that the suggested size always fits.</summary>
    private static double RoundUp(double value)
    {
        var step = Math.Pow(10, Math.Floor(Math.Log10(value)) - 1);
        return Math.Ceiling(value / step) * step;
    }

    private static string Text(MaxSize size) => $"{Number(size.X)} × {Number(size.Y)} × {Number(size.Z)}";

    private static string Number(double value) => value.ToString("#,0.####", CultureInfo.InvariantCulture);

    private static string Millions(double count) => (count / 1e6).ToString("#,0", CultureInfo.InvariantCulture);
}
