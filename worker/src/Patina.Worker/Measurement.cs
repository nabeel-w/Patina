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
internal static partial class Measurement
{
    public const string Command = "measure";

    // A file, because what a program prints is cut off at 64 KB and many requirements could need more. It is in a folder
    // that the model could never write to.
    private const string ReplyFile = "reply.json";

    // Of the time that is left. A simulation that takes longer is inconclusive, and the other results are kept.
    private const double SimulationShare = 0.8;

    private sealed record Job(string VdbPath, string? RegionsPath, string? FluidsPath, string StlPath, float VoxelSizeMm, MaxSize MaxSize, Requirements? Requirements, double SimulationSeconds, double MemoryMb, bool KeepFields, bool AlwaysSimulate, double? LargestSimulationVoxelMm);

    private sealed record Reply(
        double VolumeMm3, Bounds? Bounds, IReadOnlyList<Region> Regions, IReadOnlyList<RequirementResult> Checks, string? Error, string? RegionError = null,
        IReadOnlyList<FieldFile>? Fields = null, IReadOnlyCollection<SimulationRun>? Simulations = null, TemperatureFile? Temperatures = null,
        HeatSimulation? Heat = null, IReadOnlyList<FluidSpace>? Fluids = null, string? FluidError = null);

    /// <summary>What measuring found.</summary>
    /// <param name="Simulations">Their paths are names of files beside part.stl.</param>
    public sealed record Found(
        double VolumeMm3, Bounds Bounds, IReadOnlyList<Region> Regions, IReadOnlyList<FluidSpace> Fluids, IReadOnlyList<RequirementResult> Checks, IReadOnlyList<FieldFile> Fields,
        IReadOnlyList<SimulationRun> Simulations, TemperatureFile? Temperatures = null, HeatSimulation? Heat = null);

    /// <summary>A stress field written beside part.stl. Its name is made here, never from a load's name.</summary>
    public sealed record FieldFile(string Load, string FileName, int Triangles, double HighestMpa);

    /// <summary>The temperatures written beside part.stl, always as <see cref="TemperatureName"/>.</summary>
    public sealed record TemperatureFile(int Triangles, double LowestCelsius, double HighestCelsius);

    public const string TemperatureName = "temperature.bin";

    public static async Task<Found> Run(
        ChildProcess programs, string vdbPath, string? regionsPath, string? fluidsPath, string stlPath, float voxelSizeMm, MaxSize maxSize, Requirements? requirements,
        double secondsLeft, double memoryMb, bool keepFields, bool alwaysSimulate, double? largestSimulationVoxelMm, CancellationToken cancel)
    {
        var job = JsonSerializer.Serialize(new Job(vdbPath, regionsPath, fluidsPath, stlPath, voxelSizeMm, maxSize, requirements, secondsLeft * SimulationShare, memoryMb, keepFields, alwaysSimulate, largestSimulationVoxelMm), Wire.Options);
        var folder = Path.GetDirectoryName(stlPath)!;
        var result = await programs.Run("patina-worker", [Command], job, folder, [.. new[] { vdbPath, regionsPath, fluidsPath }.OfType<string>()], cancel);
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
        if (reply.FluidError is not null)
            throw new BuildException(FailureKind.InvalidFluids, reply.FluidError);
        // Only names this code makes, and only files that are there, so that nothing outside the folder can be named.
        var fields = (reply.Fields ?? []).Where(it => FieldName().IsMatch(it.FileName) && File.Exists(Path.Combine(folder, it.FileName))).ToList();
        var simulations = (reply.Simulations ?? []).Select(it => it.VdbPath is { } name && SimulationName().IsMatch(name) && File.Exists(Path.Combine(folder, name))
            ? it : it with { VdbPath = null });
        var temperatures = reply.Temperatures is not null && File.Exists(Path.Combine(folder, TemperatureName)) ? reply.Temperatures : null;
        return new Found(reply.VolumeMm3, reply.Bounds, reply.Regions, reply.Fluids ?? [], reply.Checks, fields, [.. simulations], temperatures, reply.Heat);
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
            using var simulation = new Simulation(
                part, job.RegionsPath, new SimulationLimits(TimeSpan.FromSeconds(job.SimulationSeconds) - clock.Elapsed, job.MemoryMb),
                job.KeepFields ? Path.GetDirectoryName(job.StlPath) : null, job.LargestSimulationVoxelMm);
            // Checks can take much longer than this, and a load on nothing would leave their results without meaning.
            var regionError = fits ? RegionProblems.Find(regions, job.Requirements?.Regions ?? []) : null;
            var fluids = fits && regionError is null && job.FluidsPath is not null ? part.FindFluids(job.FluidsPath) : new PartFluids([], []);
            var fluidError = fits && regionError is null ? FluidProblems.Find(fluids, job.Requirements?.Fluids ?? []) : null;
            var checks = fits && regionError is null && fluidError is null ? RequirementChecks.Run(part, size, job.Requirements, simulation, job.RegionsPath, regions, job.FluidsPath, job.AlwaysSimulate) : [];
            // The solver has already read the whole surface for these, so this takes little more time. They show what the user could
            // hold each region to.
            if (simulation.Runs.Count > 0 || simulation.Heat is not null || simulation.HasShaken)
            {
                var carrying = RegionLocks.Carrying(job.Requirements!).ToHashSet();
                regions = [.. regions.Select(it => carrying.Contains(it.Name) ? it with { WholeAreaMm2 = simulation.WholeAreaMm2(it.Name) } : it)];
            }
            part.SaveStl(job.StlPath);
            var folder = Path.GetDirectoryName(job.StlPath)!;
            reply = new Reply(
                size.VolumeMm3, bounds, [.. regions.Select(Region)], checks, null, regionError, WriteFields(simulation, folder), simulation.Runs,
                WriteTemperatures(simulation, folder), simulation.Heat, [.. fluids.Fluids.Select(Fluid)], fluidError);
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

    /// <summary>Writes each load's stress beside part.stl, in the order of the loads' names.</summary>
    private static List<FieldFile> WriteFields(Simulation simulation, string folder)
    {
        var written = new List<FieldFile>();
        foreach (var (load, field) in simulation.Fields.OrderBy(it => it.Key, StringComparer.Ordinal))
        {
            var name = $"stress-{written.Count + 1}.bin";
            File.WriteAllBytes(Path.Combine(folder, name), field.ToBytes());
            written.Add(new FieldFile(load, name, field.VonMisesMPa.Length, field.HighestMPa));
        }
        return written;
    }

    private static TemperatureFile? WriteTemperatures(Simulation simulation, string folder)
    {
        if (simulation.Temperatures is not { } field)
            return null;
        File.WriteAllBytes(Path.Combine(folder, TemperatureName), field.ToBytes());
        return new TemperatureFile(field.Celsius.Length, field.LowestCelsius, field.HighestCelsius);
    }

    [System.Text.RegularExpressions.GeneratedRegex("^stress-[0-9]{1,3}\\.bin$")]
    internal static partial System.Text.RegularExpressions.Regex FieldName();

    [System.Text.RegularExpressions.GeneratedRegex("^simulation-[0-9]{1,3}\\.vdb$")]
    private static partial System.Text.RegularExpressions.Regex SimulationName();

    // Work that is spread over several threads wraps its errors.
    internal static bool IsOutOfMemory(Exception error) =>
        error is OutOfMemoryException || error is AggregateException several && several.Flatten().InnerExceptions.Any(IsOutOfMemory);

    private static Region Region(PartRegion it) => new()
    {
        Name = it.Name,
        AreaMm2 = it.AreaMm2,
        WholeAreaMm2 = it.WholeAreaMm2,
        Bounds = new Bounds { Min = Point(it.MinMm), Max = Point(it.MaxMm) },
    };

    private static FluidSpace Fluid(PartFluid it) => new()
    {
        Name = it.Name,
        VolumeMm3 = it.VolumeMm3,
        Bounds = new Bounds { Min = Point(it.MinMm), Max = Point(it.MaxMm) },
        // One that reaches nothing has already stopped the build.
        Openings = [.. it.Openings.Where(opening => opening.ReachesMm is not null).Select(opening => new FluidOpening
        {
            Name = opening.Name,
            Bounds = new Bounds { Min = Point(opening.ReachesMm!.Value.MinMm), Max = Point(opening.ReachesMm.Value.MaxMm) },
        })],
    };

    private static Point Point(System.Numerics.Vector3 position) => new() { X = position.X, Y = position.Y, Z = position.Z };
}
