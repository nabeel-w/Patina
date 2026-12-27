using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace Patina.Worker;

internal sealed record ChildResult(int ExitCode, string Output, string Errors, bool OutOfMemory);

/// <summary>A cancel or a time limit stopped the program. Keeps what it printed, which may show where it got stuck.</summary>
internal sealed class StoppedException(string log, CancellationToken cancel) : OperationCanceledException(cancel)
{
    public string Log { get; } = log;
}

/// <summary>
/// Runs one of our own programs that sits next to the worker. Stops it, and everything it started, when it is cancelled,
/// uses too much memory or ends.
/// </summary>
internal static partial class ChildProcess
{
    /// <summary>
    /// How long to wait for the last output after a process ends. Something it started may still hold the stream open.
    /// </summary>
    private static readonly TimeSpan LastOutput = TimeSpan.FromSeconds(1);

    /// <summary>How often memory is checked. A program can go over the limit by what it can fill in this time.
    /// Less often on Linux, where each check has to look at every process.</summary>
    private static readonly TimeSpan MemoryCheck = TimeSpan.FromMilliseconds(OperatingSystem.IsLinux() ? 100 : 25);

    public static async Task<ChildResult> Run(
        string program, string[] arguments, string input, string folder, double memoryMb, CancellationToken cancel)
    {
        var memoryLimit = (long)(memoryMb * 1024 * 1024);
        cancel.ThrowIfCancellationRequested();
        var file = Path.Combine(AppContext.BaseDirectory, OperatingSystem.IsWindows() ? $"{program}.exe" : program);
        var start = new ProcessStartInfo(file, arguments)
        {
            WorkingDirectory = folder,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = new UTF8Encoding(false),
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        SetEnvironment(start.Environment, folder, memoryLimit);

        using var process = Process.Start(start)!;
        using var stop = cancel.Register(() => Kill(process));
        var output = new CappedText(process.StandardOutput);
        var errors = new CappedText(process.StandardError);
        try
        {
            // Left open: the runner stops when it closes, so it can't outlive the worker.
            await process.StandardInput.WriteLineAsync(input);
            await process.StandardInput.FlushAsync(CancellationToken.None);
        }
        catch (IOException)
        {
            // It ended before reading its input. The exit code says why.
        }
        var outOfMemory = false;
        var ended = process.WaitForExitAsync(CancellationToken.None);
        while (await Task.WhenAny(ended, Task.Delay(MemoryCheck, CancellationToken.None)) != ended)
        {
            if (outOfMemory || ProcessMemory.Used(process) <= memoryLimit)
                continue;
            outOfMemory = true;
            Kill(process);
        }
        KillGroup(process.Id); // Anything it left running.
        await Task.WhenAny(Task.WhenAll(output.Finished, errors.Finished), Task.Delay(LastOutput, CancellationToken.None));
        if (cancel.IsCancellationRequested)
            throw new StoppedException(output.ToString() + errors, cancel);
        return new ChildResult(process.ExitCode, output.ToString(), errors.ToString(), outOfMemory);
    }

    // Starts from nothing, so that a key or token in the worker's environment can never reach generated code.
    private static void SetEnvironment(IDictionary<string, string?> environment, string folder, long memoryLimit)
    {
        var windowsFolder = Environment.GetEnvironmentVariable("SystemRoot");
        environment.Clear();
        // The runtime we are using is in <root>/shared/Microsoft.NETCore.App/<version>.
        environment["DOTNET_ROOT"] = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(typeof(object).Assembly.Location)!, "../../.."));
        environment["DOTNET_EnableDiagnostics"] = "0"; // Otherwise .NET opens a debugging channel.
        // Makes .NET's own memory fail cleanly. Memory used by PicoGK is only caught by watching the process.
        environment["DOTNET_GCHeapHardLimit"] = $"0x{memoryLimit:X}";
        environment["TMPDIR"] = environment["TEMP"] = environment["TMP"] = folder;
        if (windowsFolder is not null)
            environment["SystemRoot"] = windowsFolder;
    }

    private static void Kill(Process process)
    {
        // The tree first. Once the parent has ended, nothing links it to its children any more.
        try
        {
            process.Kill(entireProcessTree: true);
        }
        catch (InvalidOperationException)
        {
            // It has already ended.
        }
        catch (Exception error) when (error is Win32Exception or AggregateException)
        {
            // This runs inside a cancel, where an exception would stop the whole worker.
            Console.Error.WriteLine($"Could not stop everything a build started: {error.Message}");
        }
        KillGroup(process.Id);
    }

    /// <summary>
    /// Stops the group that patina-runner creates for itself. Unlike the process tree, it still holds programs whose
    /// parent has ended. Does nothing if there is no such group.
    /// </summary>
    private static void KillGroup(int id)
    {
        const int sigkill = 9;
        if (!OperatingSystem.IsWindows())
            _ = kill(-id, sigkill);
    }

    [LibraryImport("libc")]
    private static partial int kill(int id, int signal);

    /// <summary>Keeps the start of a stream. The rest is read and thrown away.</summary>
    private sealed class CappedText
    {
        private const int Most = 64 * 1024;

        private readonly StringBuilder _kept = new();

        public CappedText(StreamReader reader) => Finished = Read(reader);

        public Task Finished { get; }

        public override string ToString()
        {
            lock (_kept)
                return _kept.ToString();
        }

        private async Task Read(StreamReader reader)
        {
            var buffer = new char[4096];
            try
            {
                int count;
                while ((count = await reader.ReadAsync(buffer)) > 0)
                {
                    lock (_kept)
                        _kept.Append(buffer, 0, Math.Min(count, Most - _kept.Length));
                }
            }
            catch (Exception error) when (error is IOException or ObjectDisposedException or OperationCanceledException)
            {
                // We stopped waiting for it. What arrived before then is kept.
            }
        }
    }
}
