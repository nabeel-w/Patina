using System.Globalization;
using Patina.Protocol;

namespace Patina.Worker;

/// <summary>The size a model declares with [MaxSize], in mm.</summary>
public sealed record MaxSize(double X, double Y, double Z);

/// <summary>
/// Refuses builds that are clearly too large, before any generated code runs. Many parts need more memory than this
/// allows for, and the memory limit then stops them.
/// </summary>
public static class SizeLimit
{
    // Memory for each voxel in the part's largest box, measured with PicoGK 2.4.1 on 100 mm cubes at 0.25 mm. Building and
    // measuring a plain solid took 12 bytes, so nothing that needs more voxels than that allows could ever fit.
    // Building four lattices joined together took 38, so a size chosen with 40 leaves room for a detailed part.
    private const double LeastBytesPerVoxel = 12;
    private const double RoomyBytesPerVoxel = 40;

    public static void CheckVoxelCount(MaxSize size, double voxelSizeMm, double memoryMb)
    {
        var volume = size.X * size.Y * size.Z;
        var voxels = volume / Math.Pow(voxelSizeMm, 3);
        var memory = memoryMb * 1024 * 1024;
        var allowed = memory / LeastBytesPerVoxel;
        if (voxels <= allowed)
            return;
        throw new BuildException(FailureKind.TooLarge,
            $"This could need {Millions(voxels)} million voxels, because the model can be up to {Text(size)} mm and the voxel " +
            $"size is {Number(voxelSizeMm)} mm. The {Number(memoryMb)} MB memory limit allows {Millions(allowed)} million at most. " +
            $"Use a voxel size of {Number(RoundUp(Math.Cbrt(volume * RoomyBytesPerVoxel / memory)))} mm or more, or raise the memory limit.");
    }

    // The surface can sit up to about half a voxel outside the exact shape on each side.
    public static bool Fits(MaxSize size, Bounds bounds, double voxelSizeMm) =>
        PartSize(bounds) is var part && part.X <= size.X + voxelSizeMm && part.Y <= size.Y + voxelSizeMm && part.Z <= size.Z + voxelSizeMm;

    private static MaxSize PartSize(Bounds bounds) =>
        new(bounds.Max.X - bounds.Min.X, bounds.Max.Y - bounds.Min.Y, bounds.Max.Z - bounds.Min.Z);

    public static void CheckPart(MaxSize size, Bounds bounds, double voxelSizeMm)
    {
        if (Fits(size, bounds, voxelSizeMm))
            return;
        throw new BuildException(FailureKind.TooLarge,
            $"The part is {Text(PartSize(bounds))} mm, which is larger than the [MaxSize] of {Text(size)} mm that the model declares. " +
            "Make the part smaller, or correct [MaxSize].");
    }

    /// <summary>To two figures, upwards, so that the suggested size always fits.</summary>
    private static double RoundUp(double value)
    {
        var step = Math.Pow(10, Math.Floor(Math.Log10(value)) - 1);
        return Math.Ceiling(value / step) * step;
    }

    private static string Text(MaxSize size) => $"{Number(size.X)} × {Number(size.Y)} × {Number(size.Z)}";

    // Seven figures, which is all a voxel size has, and never in the form 1E-05.
    private static string Number(double value) =>
        decimal.Parse(value.ToString("G7", CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture)
            .ToString("#,0.####################", CultureInfo.InvariantCulture);

    private static string Millions(double count) => (count / 1e6).ToString("#,0", CultureInfo.InvariantCulture);
}
