using System.Diagnostics;
using System.Text.Json;
using Patina.Protocol;
using Patina.Runner;

namespace Patina.Worker;

/// <summary>Compiles a model, runs it in a new process, then measures and checks what it saved.</summary>
public static class Builder
{
    // A timer can't be set for longer than about 49 days.
    private const double LongestSeconds = 7 * 24 * 60 * 60;

    public static async Task<BuildResult> Build(ISandbox sandbox, bool screen, BuildParams request, Action<Stage> progress, CancellationToken cancel)
    {
        sandbox.EnsureAvailable();
        return await Within(request.Limits, "The build", deadline => BuildWithin(sandbox, screen, request, progress, deadline), cancel,
            "Look for a loop that never ends, use a larger voxel size, or raise the project's time limit.");
    }

    /// <summary>Stops the work when its time is up. Whoever does the work has to keep to the memory limit.</summary>
    internal static async Task<T> Within<T>(Limits limits, string what, Func<CancellationToken, Task<T>> work, CancellationToken cancel, string advice = "Raise the project's time limit and try again.")
    {
        if (!(limits.TimeSeconds is > 0 and <= LongestSeconds))
            throw new BuildException(FailureKind.InvalidParameter, "The time limit must be more than 0 s and at most 7 days.");
        if (!(limits.MemoryMb is >= 256 and <= 1024 * 1024))
            throw new BuildException(FailureKind.InvalidParameter, "The memory limit must be from 256 MB to 1,048,576 MB.");

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(TimeSpan.FromSeconds(limits.TimeSeconds));
        try
        {
            return await work(deadline.Token);
        }
        catch (OperationCanceledException error) when (!cancel.IsCancellationRequested)
        {
            throw new BuildException(FailureKind.TimedOut,
                $"{what} was stopped because it took longer than {limits.TimeSeconds} s. {advice}")
            {
                Log = (error as StoppedException)?.Log,
            };
        }
    }

    internal static BuildException OutOfMemory(string activity, MaxSize size, double voxelSizeMm, double memoryMb, string? log = null) => new(FailureKind.OutOfMemory,
        $"The build was stopped because {activity} needed more than {memoryMb} MB of memory. Try a voxel size of " +
        $"{SizeLimit.LargerVoxelSize(size, voxelSizeMm, memoryMb)} mm or more, simplify the model, or raise the project's memory limit.")
    {
        Log = log,
    };

    private static async Task<BuildResult> BuildWithin(ISandbox sandbox, bool screen, BuildParams request, Action<Stage> progress, CancellationToken cancel)
    {
        var memoryMb = request.Limits.MemoryMb;
        var programs = new ChildProcess(sandbox, memoryMb);
        var voxelSize = (float)request.VoxelSizeMm;
        if (!float.IsFinite(voxelSize) || voxelSize <= 0)
            throw new BuildException(FailureKind.InvalidParameter, "The voxel size must be more than 0 mm. Try 0.5.");

        RequirementChecks.EnsureValid(request.Requirements);

        progress(Stage.Compile);
        var (clock, all) = (Stopwatch.StartNew(), Stopwatch.StartNew());
        var model = ModelCompiler.Compile(await ReadModel(request.ModelPath, cancel), screen, cancel);
        var parameters = ParameterValues.Resolve(model.Parameters, request.Parameters);
        SizeLimit.CheckVoxelCount(model.MaxSize, voxelSize, memoryMb);
        var compileSeconds = Lap(clock);

        // Generated code only ever writes to its own folder inside this one. Finished files are moved out of it.
        var temporary = Directory.CreateDirectory(
            Path.Combine(request.OutputFolder, $".build-{Guid.NewGuid():N}")).FullName;
        try
        {
            progress(Stage.Build);
            var assembly = Path.Combine(Directory.CreateDirectory(Path.Combine(temporary, "model")).FullName, "PatinaModel.dll");
            await File.WriteAllBytesAsync(assembly, model.Assembly, cancel);
            var run = Directory.CreateDirectory(Path.Combine(temporary, "run")).FullName;
            var (vdb, regions, fluids) = (Path.Combine(run, "part.vdb"), Path.Combine(run, "regions.vdb"), Path.Combine(run, "fluids.vdb"));
            var log = await RunModel(
                programs,
                new Job(assembly, model.TypeName, vdb, regions, fluids, voxelSize, parameters.ToDictionary(it => it.Name, it => it.Value)), run, model.MaxSize, memoryMb, cancel);
            var buildSeconds = Lap(clock);

            progress(Stage.Measure);
            var measured = Directory.CreateDirectory(Path.Combine(temporary, "measured")).FullName;
            var stl = Path.Combine(measured, "part.stl");
            var found = await Measurement.Run(programs, vdb, File.Exists(regions) ? regions : null, File.Exists(fluids) ? fluids : null, stl, voxelSize, model.MaxSize, request.Requirements,
                Math.Max(0, request.Limits.TimeSeconds - all.Elapsed.TotalSeconds), memoryMb, request.KeepFields == true, request.AlwaysSimulate == true, request.LargestSimulationVoxelMm, cancel);
            SizeLimit.CheckPart(model.MaxSize, found.Bounds, voxelSize);

            var (vdbPath, stlPath) = Publish(vdb, stl, request.OutputFolder);
            var stressFields = PublishFields(found.Fields, measured, request.OutputFolder);
            var simulations = PublishSimulations(found.Simulations, measured, request.OutputFolder);
            var temperatures = PublishTemperatures(found.Temperatures, measured, request.OutputFolder);
            return new BuildResult
            {
                VolumeMm3 = found.VolumeMm3,
                Bounds = found.Bounds,
                VoxelSizeMm = request.VoxelSizeMm,
                Parameters = parameters,
                VdbPath = vdbPath,
                StlPath = stlPath,
                Timings = new Timings
                {
                    CompileSeconds = compileSeconds,
                    BuildSeconds = buildSeconds,
                    MeasureSeconds = Lap(clock),
                },
                Regions = found.Regions,
                Fluids = found.Fluids.Count == 0 ? null : found.Fluids,
                Checks = found.Checks,
                Material = MaterialRecord.Of(request.Requirements?.Material),
                StressFields = stressFields.Count == 0 ? null : stressFields,
                Simulations = simulations.Count == 0 ? null : simulations,
                TemperatureField = temperatures,
                Heat = found.Heat,
                Log = log,
            };
        }
        finally
        {
            Delete(temporary);
        }
    }

    private static async Task<string> ReadModel(string path, CancellationToken cancel)
    {
        try
        {
            return await File.ReadAllTextAsync(path, cancel);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new BuildException(FailureKind.ModelNotFound, $"The model {path} can't be read. Check the path and try again.");
        }
    }

    /// <summary>Returns what the model printed. Nothing in it is trusted.</summary>
    private static async Task<string> RunModel(
        ChildProcess programs, Job job, string folder, MaxSize size, double memoryMb, CancellationToken cancel)
    {
        var result = await programs.Run("patina-runner", [], JsonSerializer.Serialize(job), folder, [job.AssemblyPath], cancel);
        if (result.OutOfMemory || result.ExitCode == RunnerExitCodes.OutOfMemory)
            throw OutOfMemory("the model", size, job.VoxelSizeMm, memoryMb, result.Output + result.Errors);
        if (result.ExitCode == RunnerExitCodes.ModelError)
        {
            throw new BuildException(FailureKind.ModelError, $"The model stopped with an error.\n{result.Errors.TrimEnd()}")
            {
                Log = result.Output,
            };
        }
        var saved = new FileInfo(job.VdbPath);
        // A link, or a folder replaced by a link, could make us read or publish a file from somewhere else.
        var linked = saved.LinkTarget is not null || new FileInfo(job.RegionsPath).LinkTarget is not null
            || new FileInfo(job.FluidsPath).LinkTarget is not null || new DirectoryInfo(folder).LinkTarget is not null;
        if (result.ExitCode != 0 || !saved.Exists || linked)
        {
            throw new BuildException(FailureKind.Crashed,
                $"The model ended its process before saving a part (exit code {result.ExitCode}). " +
                "Look for code that exits, recurses without end or passes invalid sizes to PicoGK.")
            {
                Log = result.Output + result.Errors,
            };
        }
        return result.Output;
    }

    /// <summary>
    /// Moves the finished files into the version folder. Both old files go first, so if one is locked, the folder never
    /// ends up with files from two different builds.
    /// </summary>
    private static (string Vdb, string Stl) Publish(string vdb, string stl, string folder)
    {
        var (vdbTarget, stlTarget) = (Path.Combine(folder, "part.vdb"), Path.Combine(folder, "part.stl"));
        File.Delete(stlTarget);
        File.Delete(vdbTarget);
        File.Move(vdb, vdbTarget);
        File.Move(stl, stlTarget);
        return (vdbTarget, stlTarget);
    }

    /// <summary>Moves each stress file beside the part, replacing any from an earlier build in the same folder.</summary>
    private static List<StressFieldFile> PublishFields(IReadOnlyList<Measurement.FieldFile> fields, string from, string folder)
    {
        foreach (var old in Directory.EnumerateFiles(folder, "stress-*.bin"))
            File.Delete(old);
        return [.. fields.Select(it =>
        {
            var target = Path.Combine(folder, it.FileName);
            File.Move(Path.Combine(from, it.FileName), target);
            return new StressFieldFile { Load = it.Load, Path = target, Triangles = it.Triangles, HighestMpa = it.HighestMpa };
        })];
    }

    /// <summary>Moves the temperatures beside the part, replacing any from an earlier build in the same folder.</summary>
    private static TemperatureFieldFile? PublishTemperatures(Measurement.TemperatureFile? found, string from, string folder)
    {
        var target = Path.Combine(folder, Measurement.TemperatureName);
        File.Delete(target);
        if (found is null)
            return null;
        File.Move(Path.Combine(from, Measurement.TemperatureName), target);
        return new TemperatureFieldFile
        {
            Path = target,
            Triangles = found.Triangles,
            LowestCelsius = found.LowestCelsius,
            HighestCelsius = found.HighestCelsius,
        };
    }

    private static List<SimulationRun> PublishSimulations(IReadOnlyList<SimulationRun> runs, string from, string folder)
    {
        foreach (var old in Directory.EnumerateFiles(folder, "simulation-*.vdb"))
            File.Delete(old);
        return [.. runs.Select(it =>
        {
            if (it.VdbPath is not { } name)
                return it;
            var target = Path.Combine(folder, name);
            File.Move(Path.Combine(from, name), target);
            return it with { VdbPath = target };
        })];
    }

    internal static void Delete(string folder)
    {
        try
        {
            Directory.Delete(folder, recursive: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // Losing a temporary folder must not hide the result of the build.
            Console.Error.WriteLine($"Could not delete {folder}: {error.Message}");
        }
    }

    private static double Lap(Stopwatch clock)
    {
        var seconds = clock.Elapsed.TotalSeconds;
        clock.Restart();
        return Math.Round(seconds, 3);
    }
}
