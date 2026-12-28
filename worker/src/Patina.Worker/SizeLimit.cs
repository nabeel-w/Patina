using System.Globalization;
using Patina.Protocol;

namespace Patina.Worker;

/// <summary>The size a model declares with [MaxSize], in mm.</summary>
public sealed record MaxSize(double X, double Y, double Z);

/// <summary>
/// Refuses builds that are far too large, before any generated code runs. Many parts need more memory than this allows
/// for, and the memory limit then stops them. That takes seconds, so a part that might fit is always tried.
/// </summary>
public static class SizeLimit
{
    // Memory for each voxel in the part's largest box, measured with PicoGK 2.4.1 on Apple Silicon. A sphere needs memory
    // for its surface, not its inside: 1.35 bytes at 512 million voxels and 0.64 at 4,096 million, which took 2.5 GB. By
    // the same rule, the largest that fits in 4 GB takes 0.5. A solid block takes 9 to 10.
    // Building four lattices joined together took 41, so a size chosen with 40 suits most detailed parts.
    private const double LeastBytesPerVoxel = 0.5;
    private const double RoomyBytesPerVoxel = 40;

    public static void CheckVoxelCount(MaxSize size, double voxelSizeMm, double memoryMb)
    {
        var voxels = size.X * size.Y * size.Z / Math.Pow(voxelSizeMm, 3);
        var allowed = memoryMb * 1024 * 1024 / LeastBytesPerVoxel;
        if (voxels <= allowed)
            return;
        throw new BuildException(FailureKind.TooLarge,
            $"This could need {Millions(voxels)} million voxels, because the model can be up to {Text(size)} mm and the voxel " +
            $"size is {Number(voxelSizeMm)} mm. The {Number(memoryMb)} MB memory limit allows {Millions(allowed)} million at most, " +
            $"even if most of the part is empty. Use a voxel size of {Number(RoomyVoxelSize(size, memoryMb))} mm or more, or raise the memory limit.");
    }

    /// <summary>What to try after a build ran out of memory. It isn't sure to fit, because nobody knows how much was missing.</summary>
    public static string LargerVoxelSize(MaxSize size, double voxelSizeMm, double memoryMb) =>
        Number(Math.Max(RoomyVoxelSize(size, memoryMb), RoundUp(voxelSizeMm * 1.25)));

    private static double RoomyVoxelSize(MaxSize size, double memoryMb) =>
        RoundUp(Math.Cbrt(size.X * size.Y * size.Z * RoomyBytesPerVoxel / (memoryMb * 1024 * 1024)));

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
