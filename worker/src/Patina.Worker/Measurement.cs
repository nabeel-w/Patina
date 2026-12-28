using System.Diagnostics;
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

    // Of the time that is left. A simulation that takes longer is inconclusive, and the other results are kept.
    private const double SimulationShare = 0.8;

    private sealed record Job(string VdbPath, string? RegionsPath, string StlPath, float VoxelSizeMm, MaxSize MaxSize, Requirements? Requirements, double SimulationSeconds, double MemoryMb);

    private sealed record Reply(
        double VolumeMm3, Bounds? Bounds, IReadOnlyList<Region> Regions, IReadOnlyList<RequirementResult> Checks, string? Error, string? RegionError = null);

    public static async Task<(double VolumeMm3, Bounds Bounds, IReadOnlyList<Region> Regions, IReadOnlyList<RequirementResult> Checks)> Run(
        ChildProcess programs, string vdbPath, string? regionsPath, string stlPath, float voxelSizeMm, MaxSize maxSize, Requirements? requirements,
        double secondsLeft, double memoryMb, CancellationToken cancel)
    {
        var job = JsonSerializer.Serialize(new Job(vdbPath, regionsPath, stlPath, voxelSizeMm, maxSize, requirements, secondsLeft * SimulationShare, memoryMb), Wire.Options);
        var folder = Path.GetDirectoryName(stlPath)!;
        var result = await programs.Run("patina-worker", [Command], job, folder, regionsPath is null ? [vdbPath] : [vdbPath, regionsPath], cancel);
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
        if (reply.RegionError is not null)
            throw new BuildException(FailureKind.MissingRegion, reply.RegionError);
        return (reply.VolumeMm3, reply.Bounds, reply.Regions, reply.Checks);
    }

    /// <summary>What the second copy does.</summary>
    public static int Answer()
    {
        StartMarker.Print();
        var clock = Stopwatch.StartNew();
        var job = JsonSerializer.Deserialize<Job>(Console.In.ReadLine() ?? "null", Wire.Options);
        if (job is null)
            return RunnerExitCodes.BadJob;
        Reply reply;
        try
        {
            using var part = PicoGKPart.Open(job.VdbPath, job.VoxelSizeMm);
            var size = part.Measure();
            var bounds = new Bounds { Min = Point(size.MinMm), Max = Point(size.MaxMm) };
            // The builder refuses a part that is too large. Checking it first could run out of time or memory, which would
            // hide the real reason.
            var fits = SizeLimit.Fits(job.MaxSize, bounds, job.VoxelSizeMm);
            var regions = fits && job.RegionsPath is not null ? part.FindRegions(job.RegionsPath) : [];
            using var simulation = new Simulation(part, job.RegionsPath, new SimulationLimits(TimeSpan.FromSeconds(job.SimulationSeconds) - clock.Elapsed, job.MemoryMb));
            // Checks can take much longer than this, and a load on nothing would leave their results without meaning.
            var regionError = fits ? RegionProblems.Find(regions, job.Requirements?.Regions ?? []) : null;
            var checks = fits && regionError is null ? RequirementChecks.Run(part, size, job.Requirements, simulation) : [];
            part.SaveStl(job.StlPath);
            reply = new Reply(size.VolumeMm3, bounds, [.. regions.Select(Region)], checks, null, regionError);
        }
        catch (PartException error)
        {
            reply = new Reply(0, null, [], [], error.Message);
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

    private static Region Region(PartRegion it) => new()
    {
        Name = it.Name,
        AreaMm2 = it.AreaMm2,
        Bounds = new Bounds { Min = Point(it.MinMm), Max = Point(it.MaxMm) },
    };

    private static Point Point(System.Numerics.Vector3 position) => new() { X = position.X, Y = position.Y, Z = position.Z };
}
