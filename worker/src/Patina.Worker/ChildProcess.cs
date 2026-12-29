using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Patina.Runner;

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
internal sealed partial class ChildProcess(ISandbox sandbox, double memoryMb)
{
    /// <summary>
    /// How long to wait for the last output after a process ends. Something it started may still hold the stream open.
    /// </summary>
    private static readonly TimeSpan LastOutput = TimeSpan.FromSeconds(1);

    /// <summary>How often memory is checked. A program can go over the limit by what it can fill in this time.
    /// Less often on Linux, where each check has to look at every process.</summary>
    private static readonly TimeSpan MemoryCheck = TimeSpan.FromMilliseconds(OperatingSystem.IsLinux() ? 100 : 25);

    // STATUS_DLL_INIT_FAILED, from ntstatus.h: Windows stopped the program before any of its own code ran.
    private const int CouldNotStart = unchecked((int)0xC0000142);

    // The runtime we are using is in <root>/shared/Microsoft.NETCore.App/<version>.
    private static readonly string DotnetRoot =
        Path.GetFullPath(Path.Combine(Path.GetDirectoryName(typeof(object).Assembly.Location)!, "../../.."));

    /// <summary>What every program needs to read: .NET, and our own files beside the worker.</summary>
    private static readonly string[] AlwaysReadable =
        [Path.Combine(DotnetRoot, "host"), Path.Combine(DotnetRoot, "shared", "Microsoft.NETCore.App"), AppContext.BaseDirectory];

    /// <summary>The program can read the given paths and write only to the folder, which is also where it starts.</summary>
    public async Task<ChildResult> Run(
        string program, string[] arguments, string input, string folder, string[] readable, CancellationToken cancel)
    {
        var memoryLimit = (long)(memoryMb * 1024 * 1024);
        cancel.ThrowIfCancellationRequested();
        var file = Path.Combine(AppContext.BaseDirectory, OperatingSystem.IsWindows() ? $"{program}.exe" : program);
        var (wrapper, wrapped) = sandbox.Wrap(file, arguments, [.. AlwaysReadable, .. readable], folder);
        var start = new ProcessStartInfo(wrapper, wrapped)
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

        var filesInMemory = OperatingSystem.IsLinux() ? new FilesInMemory(folder) : null;
        using var process = Start(start);
        using var launched = OperatingSystem.IsWindows() && wrapper != file ? new LaunchedProgram(process, Path.GetFileName(file)) : null;
        using var stop = cancel.Register(() => Kill(process, launched));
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
        try
        {
            while (await Task.WhenAny(ended, Task.Delay(MemoryCheck, CancellationToken.None)) != ended)
            {
                if (outOfMemory || (launched?.Memory() ?? ProcessMemory.Used(process)) + (filesInMemory?.Used() ?? 0) <= memoryLimit)
                    continue;
                outOfMemory = true;
                Kill(process, launched);
            }
        }
        catch
        {
            // Nothing may run without a limit on its memory.
            process.Kill(entireProcessTree: true);
            KillGroup(process.Id);
            throw;
        }
        KillGroup(process.Id); // Anything it left running.
        OpenFolders(folder);
        await Task.WhenAny(Task.WhenAll(output.Finished, errors.Finished), Task.Delay(LastOutput, CancellationToken.None));
        var printed = output.ToString();
        var started = printed.StartsWith(StartMarker.Line, StringComparison.Ordinal);
        if (started)
            printed = printed[StartMarker.Line.Length..];
        else if (process.ExitCode == Sandbox.Refused)
            throw Sandbox.Unavailable(errors.ToString().Replace("Refusing to run without a sandbox. ", "").Trim());
        else if (launched is not null && process.ExitCode == CouldNotStart)
            throw Sandbox.Unavailable("Windows stopped the program before it started. Restart the computer and try again. If that doesn't help, report it at https://github.com/nabeel-w/Patina/issues.");
        if (cancel.IsCancellationRequested)
            throw new StoppedException(printed + errors, cancel);
        return new ChildResult(process.ExitCode, printed, errors.ToString(), outOfMemory);
    }

    // Starts from nothing, so that a key or token in the worker's environment can never reach generated code.
    private static void SetEnvironment(IDictionary<string, string?> environment, string folder, long memoryLimit)
    {
        var windowsFolder = Environment.GetEnvironmentVariable("SystemRoot");
        environment.Clear();
        environment["DOTNET_ROOT"] = DotnetRoot;
        environment["DOTNET_EnableDiagnostics"] = "0"; // Otherwise .NET opens a debugging channel.
        // Makes .NET's own memory fail cleanly. Memory used by PicoGK is only caught by watching the process.
        environment["DOTNET_GCHeapHardLimit"] = $"0x{memoryLimit:X}";
        environment["TMPDIR"] = environment["TEMP"] = environment["TMP"] = folder;
        if (windowsFolder is not null)
            environment["SystemRoot"] = windowsFolder;
    }

    private static Process Start(ProcessStartInfo start)
    {
        try
        {
            return Process.Start(start)!;
        }
        catch (Win32Exception error)
        {
            throw Sandbox.Unavailable($"The sandbox launcher could not be started: {error.Message}. Run \"bun run build\", or replace the Patina folder if you didn't build it yourself. Then try again.");
        }
    }

    private static void Kill(Process process, LaunchedProgram? launched)
    {
        try
        {
            if (launched is not null)
                launched.Kill();
            else
                process.Kill(entireProcessTree: true); // The tree first. Once the parent has ended, nothing links it to its children any more.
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

    /// <summary>A program can lock a folder that it made, and then nobody could delete it.</summary>
    private static void OpenFolders(string folder)
    {
        if (OperatingSystem.IsWindows())
            return;
        try
        {
            if (File.GetAttributes(folder).HasFlag(FileAttributes.ReparsePoint))
                return; // A link leads to a folder that isn't ours to change.
            const UnixFileMode ours = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;
            if ((File.GetUnixFileMode(folder) & ours) != ours)
                File.SetUnixFileMode(folder, ours);
            foreach (var inside in Directory.EnumerateDirectories(folder))
                OpenFolders(inside);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // Deleting it says what is wrong.
        }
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
