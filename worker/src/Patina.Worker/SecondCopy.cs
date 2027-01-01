using System.Text.Json;
using Patina.Protocol;
using Patina.Runner;

namespace Patina.Worker;

/// <summary>
/// Work on files that nobody vouches for, in a second, short-lived copy of the worker, in the sandbox and with the project's limits. Only our own
/// code runs there, but a file made to break it can't reach anything else.
/// </summary>
internal static class SecondCopy
{
    private const string ReplyFile = "reply.json";

    /// <summary>What the copy has to do. It may only write in its folder.</summary>
    private sealed record Job<T>(string Folder, T Ask);

    private sealed record Answer<T>(T? Found, string? Error);

    /// <param name="outputFolder">Where a folder for the work is made, which is gone again at the end.</param>
    /// <param name="files">The only files that the copy may read.</param>
    /// <param name="what">What it does, in the messages, such as "Measuring the part".</param>
    /// <param name="broken">What to say if it ends without an answer.</param>
    /// <param name="take">Takes what was found, and the files that were written beside it, before they are gone.</param>
    public static async Task<TResult> Run<TAsk, TFound, TResult>(
        ISandbox sandbox, string command, string outputFolder, TAsk ask, string[] files, Limits limits, string what, string broken,
        Func<TFound, string, TResult> take, CancellationToken cancel) where TFound : class
    {
        var folder = Directory.CreateDirectory(Path.Combine(outputFolder, $".work-{Guid.NewGuid():N}")).FullName;
        try
        {
            var job = JsonSerializer.Serialize(new Job<TAsk>(folder, ask), Wire.Options);
            var result = await Builder.Within(limits, what,
                deadline => new ChildProcess(sandbox, limits.MemoryMb).Run("patina-worker", [command], job, folder, files, deadline), cancel);
            if (result.OutOfMemory || result.ExitCode == RunnerExitCodes.OutOfMemory)
                throw new BuildException(FailureKind.OutOfMemory, $"{what} needed more than {limits.MemoryMb} MB of memory. Raise the project's memory limit and try again.");
            var path = Path.Combine(folder, ReplyFile);
            if (result.ExitCode != 0 || !File.Exists(path)
                || JsonSerializer.Deserialize<Answer<TFound>>(await File.ReadAllTextAsync(path, cancel), Wire.Options) is not { } answer
                || (answer.Found is null && answer.Error is null))
            {
                throw new BuildException(FailureKind.InvalidOutput, broken) { Log = result.Errors };
            }
            return answer.Found is { } found ? take(found, folder) : throw new BuildException(FailureKind.InvalidOutput, answer.Error!);
        }
        finally
        {
            Builder.Delete(folder);
        }
    }

    /// <summary>What the second copy itself does.</summary>
    /// <param name="work">Gets its folder too. An error that says what is wrong with a file is passed on with <paramref name="explain"/>.</param>
    public static int Do<TAsk, TFound>(Func<TAsk, string, TFound> work, Func<Exception, string?> explain) where TFound : class
    {
        StartMarker.Print();
        if (JsonSerializer.Deserialize<Job<TAsk>>(Console.In.ReadLine() ?? "null", Wire.Options) is not { } job)
            return RunnerExitCodes.BadJob;
        Answer<TFound> answer;
        try
        {
            answer = new(work(job.Ask, job.Folder), null);
        }
        catch (Exception error) when (Measurement.IsOutOfMemory(error))
        {
            return RunnerExitCodes.OutOfMemory;
        }
        catch (Exception error) when (explain(error) is { } message)
        {
            answer = new(null, message);
        }
        File.WriteAllText(Path.Combine(job.Folder, ReplyFile), JsonSerializer.Serialize(answer, Wire.Options));
        return 0;
    }
}
