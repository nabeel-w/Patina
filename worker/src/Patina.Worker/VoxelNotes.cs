using System.Text.Json;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Runner;

namespace Patina.Worker;

/// <summary>
/// Copies saved voxels with text beside them, in a second, short-lived copy of the worker. As in <see cref="Measurement"/>,
/// the file comes from generated code and is read by native code, so it is never opened in the worker itself.
/// </summary>
internal static class VoxelNotes
{
    public const string Command = "annotate";

    // Far more than a version's results need. It stops a mistake from filling the file or the pipe to the other process.
    private const int MostText = 1024 * 1024;

    private const string FileName = "part.vdb";

    private sealed record Job(string VdbPath, string Target, float VoxelSizeMm, IReadOnlyDictionary<string, string> Notes);

    public static async Task<AnnotateResult> Write(ISandbox sandbox, AnnotateParams request, CancellationToken cancel)
    {
        sandbox.EnsureAvailable();
        if (!File.Exists(request.VdbPath))
            throw new BuildException(FailureKind.InvalidParameter, $"There is no voxel file at {request.VdbPath}. Build the part again.");
        if (request.Notes.Sum(it => (long)it.Key.Length + it.Value.Length) > MostText)
            throw new BuildException(FailureKind.InvalidParameter, "The text to store with the voxels is too long. It can have 1,048,576 characters.");

        var temporary = Directory.CreateDirectory(Path.Combine(request.OutputFolder, $".annotate-{Guid.NewGuid():N}")).FullName;
        try
        {
            var target = Path.Combine(temporary, FileName);
            var job = JsonSerializer.Serialize(new Job(request.VdbPath, target, (float)request.VoxelSizeMm, request.Notes), Wire.Options);
            var result = await Builder.Within(request.Limits, "Writing the voxels",
                deadline => new ChildProcess(sandbox, request.Limits.MemoryMb).Run("patina-worker", [Command], job, temporary, [request.VdbPath], deadline), cancel);
            if (result.OutOfMemory || result.ExitCode == RunnerExitCodes.OutOfMemory)
                throw new BuildException(FailureKind.OutOfMemory, $"Writing the voxels needed more than {request.Limits.MemoryMb} MB of memory. Raise the project's memory limit and try again.");
            var written = new FileInfo(target);
            if (result.ExitCode == RunnerExitCodes.ModelError)
                throw new BuildException(FailureKind.InvalidOutput, "The saved voxels can't be read. Run \"patina rebuild\" for this version, then try again.");
            if (result.ExitCode != 0 || !written.Exists || written.LinkTarget is not null)
            {
                throw new BuildException(FailureKind.InvalidOutput,
                    "The copy of the voxels could not be written. Check that there is free disk space, then try again. If there is, run \"patina rebuild\" for this version first.")
                { Log = result.Errors };
            }
            var final = Path.Combine(request.OutputFolder, FileName);
            File.Move(target, final, overwrite: true);
            return new AnnotateResult { VdbPath = final };
        }
        finally
        {
            Builder.Delete(temporary);
        }
    }

    /// <summary>What the second copy does.</summary>
    public static int Answer()
    {
        StartMarker.Print();
        if (JsonSerializer.Deserialize<Job>(Console.In.ReadLine() ?? "null", Wire.Options) is not { } job)
            return RunnerExitCodes.BadJob;
        try
        {
            using var part = PicoGKPart.Open(job.VdbPath, job.VoxelSizeMm);
            part.SaveVdb(job.Target, job.Notes);
            return 0;
        }
        catch (PartException error)
        {
            Console.Error.WriteLine(error.Message);
            return RunnerExitCodes.ModelError;
        }
        catch (OutOfMemoryException)
        {
            return RunnerExitCodes.OutOfMemory;
        }
    }
}
