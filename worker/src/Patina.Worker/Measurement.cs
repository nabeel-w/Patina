using System.Text.Json;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Runner;

namespace Patina.Worker;

/// <summary>
/// Measures saved voxels in a second, short-lived copy of the worker. The file comes from generated code, so a corrupt
/// one could crash the native library that reads it. Only our own code runs in that copy.
/// </summary>
internal static class Measurement
{
    public const string Command = "measure";

    private sealed record Job(string VdbPath, string StlPath, float VoxelSizeMm);

    private sealed record Reply(double VolumeMm3, Bounds? Bounds, string? Error);

    public static async Task<(double VolumeMm3, Bounds Bounds)> Run(
        ChildProcess programs, string vdbPath, string stlPath, float voxelSizeMm, double memoryMb, CancellationToken cancel)
    {
        var job = JsonSerializer.Serialize(new Job(vdbPath, stlPath, voxelSizeMm));
        var result = await programs.Run("patina-worker", [Command], job, Path.GetDirectoryName(stlPath)!, [vdbPath], cancel);
        if (result.OutOfMemory)
            throw Builder.OutOfMemory("measuring the part", memoryMb);
        // The reply is the last line, in case the native library prints something.
        var last = result.Output.TrimEnd().Split('\n')[^1];
        if (result.ExitCode != 0 || JsonSerializer.Deserialize<Reply>(last) is not { } reply)
        {
            throw new BuildException(FailureKind.InvalidOutput,
                "The voxels saved by the model can't be read. Build again, and simplify the model if it keeps happening.");
        }
        if (reply.Error is not null || reply.Bounds is null)
            throw new BuildException(FailureKind.InvalidOutput, $"{reply.Error} Change the model or its parameters and build again.");
        return (reply.VolumeMm3, reply.Bounds);
    }

    /// <summary>What the second copy does.</summary>
    public static int Answer()
    {
        StartMarker.Print();
        var job = JsonSerializer.Deserialize<Job>(Console.In.ReadLine() ?? "null");
        if (job is null)
            return 2;
        Reply reply;
        try
        {
            using IPart part = PicoGKPart.Open(job.VdbPath, job.VoxelSizeMm);
            var size = part.Measure();
            part.SaveStl(job.StlPath);
            reply = new Reply(size.VolumeMm3, new Bounds { Min = Point(size.MinMm), Max = Point(size.MaxMm) }, null);
        }
        catch (PartException error)
        {
            reply = new Reply(0, null, error.Message);
        }
        Console.WriteLine($"\n{JsonSerializer.Serialize(reply)}");
        return 0;
    }

    private static Point Point(System.Numerics.Vector3 position) => new() { X = position.X, Y = position.Y, Z = position.Z };
}
