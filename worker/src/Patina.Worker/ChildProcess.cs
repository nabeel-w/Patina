using System.ComponentModel;
using System.Diagnostics;
using System.Text;

namespace Patina.Worker;

internal sealed record ChildResult(int ExitCode, string Output, string Errors);

/// <summary>Runs one of our own programs that sits next to the worker, and stops everything it started when cancelled.</summary>
internal static class ChildProcess
{
    /// <summary>
    /// How long to wait for the last output after a process ends. Something it started may still hold the stream open.
    /// </summary>
    private static readonly TimeSpan LastOutput = TimeSpan.FromSeconds(1);

    public static async Task<ChildResult> Run(string program, string[] arguments, string input, string folder, CancellationToken cancel)
    {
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
        SetEnvironment(start.Environment, folder);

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
        await process.WaitForExitAsync(CancellationToken.None);
        cancel.ThrowIfCancellationRequested();
        await Task.WhenAny(Task.WhenAll(output.Finished, errors.Finished), Task.Delay(LastOutput, CancellationToken.None));
        return new ChildResult(process.ExitCode, output.ToString(), errors.ToString());
    }

    // Starts from nothing, so that a key or token in the worker's environment can never reach generated code.
    private static void SetEnvironment(IDictionary<string, string?> environment, string folder)
    {
        var windowsFolder = Environment.GetEnvironmentVariable("SystemRoot");
        environment.Clear();
        // The runtime we are using is in <root>/shared/Microsoft.NETCore.App/<version>.
        environment["DOTNET_ROOT"] = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(typeof(object).Assembly.Location)!, "../../.."));
        environment["DOTNET_EnableDiagnostics"] = "0"; // Otherwise .NET opens a debugging channel.
        environment["TMPDIR"] = environment["TEMP"] = environment["TMP"] = folder;
        if (windowsFolder is not null)
            environment["SystemRoot"] = windowsFolder;
    }

    private static void Kill(Process process)
    {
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
    }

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
