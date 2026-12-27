using System.Diagnostics;
using System.Text.Json;
using Patina.Protocol;
using Patina.Runner;

namespace Patina.Worker;

/// <summary>Compiles a model, runs it in a new process, then measures what it saved.</summary>
public static class Builder
{
    public static async Task<BuildResult> Build(BuildParams request, Action<Stage> progress, CancellationToken cancel)
    {
        var voxelSize = (float)request.VoxelSizeMm;
        if (!float.IsFinite(voxelSize) || voxelSize <= 0)
            throw new BuildException(FailureKind.InvalidParameter, "The voxel size must be more than 0 mm. Try 0.5.");

        progress(Stage.Compile);
        var clock = Stopwatch.StartNew();
        var model = ModelCompiler.Compile(await ReadModel(request.ModelPath, cancel), cancel);
        var parameters = ParameterValues.Resolve(model.Parameters, request.Parameters);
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
            var vdb = Path.Combine(run, "part.vdb");
            var log = await RunModel(
                new Job(assembly, model.TypeName, vdb, voxelSize, parameters.ToDictionary(it => it.Name, it => it.Value)), run, cancel);
            var buildSeconds = Lap(clock);

            progress(Stage.Measure);
            var measured = Directory.CreateDirectory(Path.Combine(temporary, "measured")).FullName;
            var stl = Path.Combine(measured, "part.stl");
            var (volume, bounds) = await Measurement.Run(vdb, stl, voxelSize, measured, cancel);

            return new BuildResult
            {
                VolumeMm3 = volume,
                Bounds = bounds,
                VoxelSizeMm = request.VoxelSizeMm,
                Parameters = parameters,
                VdbPath = Keep(vdb, request.OutputFolder),
                StlPath = Keep(stl, request.OutputFolder),
                Timings = new Timings
                {
                    CompileSeconds = compileSeconds,
                    BuildSeconds = buildSeconds,
                    MeasureSeconds = Lap(clock),
                },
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
    private static async Task<string> RunModel(Job job, string folder, CancellationToken cancel)
    {
        var result = await ChildProcess.Run("patina-runner", [], JsonSerializer.Serialize(job), folder, cancel);
        if (result.ExitCode == RunnerExitCodes.ModelError)
        {
            throw new BuildException(FailureKind.ModelError, $"The model stopped with an error.\n{result.Errors.TrimEnd()}")
            {
                Log = result.Output,
            };
        }
        var saved = new FileInfo(job.VdbPath);
        // A link could make us read or publish a file from somewhere else.
        if (result.ExitCode != 0 || !saved.Exists || saved.LinkTarget is not null)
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

    // Moving replaces whatever was there, even a link, instead of writing through it.
    private static string Keep(string file, string folder)
    {
        var target = Path.Combine(folder, Path.GetFileName(file));
        File.Move(file, target, overwrite: true);
        return target;
    }

    private static void Delete(string folder)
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
