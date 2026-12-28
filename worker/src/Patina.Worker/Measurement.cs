using System.Text.Json;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Runner;

namespace Patina.Worker;

/// <summary>
/// Measures and checks saved voxels in a second, short-lived copy of the worker. The file comes from generated code, so a
/// corrupt one could crash the native library that reads it. Only our own code runs in that copy.
/// </summary>
internal static class Measurement
{
    public const string Command = "measure";

    // A file, because what a program prints is cut off at 64 KB and many requirements could need more. It is in a folder
    // that the model could never write to.
    private const string ReplyFile = "reply.json";

    private sealed record Job(string VdbPath, string StlPath, float VoxelSizeMm, MaxSize MaxSize, Requirements? Requirements);

    private sealed record Reply(double VolumeMm3, Bounds? Bounds, IReadOnlyList<RequirementResult> Checks, string? Error);

    public static async Task<(double VolumeMm3, Bounds Bounds, IReadOnlyList<RequirementResult> Checks)> Run(
        ChildProcess programs, string vdbPath, string stlPath, float voxelSizeMm, MaxSize maxSize, Requirements? requirements,
        double memoryMb, CancellationToken cancel)
    {
        var job = JsonSerializer.Serialize(new Job(vdbPath, stlPath, voxelSizeMm, maxSize, requirements), Wire.Options);
        var folder = Path.GetDirectoryName(stlPath)!;
        var result = await programs.Run("patina-worker", [Command], job, folder, [vdbPath], cancel);
        if (result.OutOfMemory || result.ExitCode == RunnerExitCodes.OutOfMemory)
            throw Builder.OutOfMemory(requirements is null ? "measuring the part" : "measuring and checking the part", maxSize, voxelSizeMm, memoryMb);
        var replyPath = Path.Combine(folder, ReplyFile);
        if (result.ExitCode != 0 || !File.Exists(replyPath)
            || JsonSerializer.Deserialize<Reply>(await File.ReadAllTextAsync(replyPath, cancel), Wire.Options) is not { } reply)
        {
            throw new BuildException(FailureKind.InvalidOutput,
                "The voxels saved by the model can't be read. Build again, and simplify the model if it keeps happening.");
        }
        if (reply.Error is not null || reply.Bounds is null)
            throw new BuildException(FailureKind.InvalidOutput, $"{reply.Error} Change the model or its parameters and build again.");
        return (reply.VolumeMm3, reply.Bounds, reply.Checks);
    }

    /// <summary>What the second copy does.</summary>
    public static int Answer()
    {
        StartMarker.Print();
        var job = JsonSerializer.Deserialize<Job>(Console.In.ReadLine() ?? "null", Wire.Options);
        if (job is null)
            return RunnerExitCodes.BadJob;
        Reply reply;
        try
        {
            using IPrintablePart part = PicoGKPart.Open(job.VdbPath, job.VoxelSizeMm);
            var size = part.Measure();
            var bounds = new Bounds { Min = Point(size.MinMm), Max = Point(size.MaxMm) };
            // The builder refuses a part that is too large. Checking it first could run out of time or memory, which would
            // hide the real reason.
            var checks = SizeLimit.Fits(job.MaxSize, bounds, job.VoxelSizeMm) ? RequirementChecks.Run(part, size, job.Requirements) : [];
            part.SaveStl(job.StlPath);
            reply = new Reply(size.VolumeMm3, bounds, checks, null);
        }
        catch (PartException error)
        {
            reply = new Reply(0, null, [], error.Message);
        }
        catch (Exception error) when (IsOutOfMemory(error))
        {
            return RunnerExitCodes.OutOfMemory;
        }
        File.WriteAllText(Path.Combine(Path.GetDirectoryName(job.StlPath)!, ReplyFile), JsonSerializer.Serialize(reply, Wire.Options));
        return 0;
    }

    // Work that is spread over several threads wraps its errors.
    private static bool IsOutOfMemory(Exception error) =>
        error is OutOfMemoryException || error is AggregateException several && several.Flatten().InnerExceptions.Any(IsOutOfMemory);

    private static Point Point(System.Numerics.Vector3 position) => new() { X = position.X, Y = position.Y, Z = position.Z };
}
